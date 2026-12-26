/**
 * AI 分析服务。
 * 职责：检验单次解读（lab_interpret）、纵向趋势（lab_trend）、影像单份解读（imaging_interpret）
 *       与影像综合评估（imaging_summary）的编排与归档，以及历史查询。
 * 约定：未配置 Key 抛 6001；LLM 失败由 llm 层归一化为 3001~3006。
 * 合规：提示词只取白名单字段（currentDiagnosis / currentMedication / pastHistory + 报告文本），
 *       **绝不**送患者姓名 / 病历号 / 入院时间 / 医院名 / 申请单号。
 */
import { getDb } from '../db/connection.js';
import { config } from '../config/index.js';
import { AppError, ErrorCode } from '../utils/errors.js';
import { now } from '../utils/datetime.js';
import { logger } from '../utils/logger.js';
import { patientService } from './patientService.js';
import { settingsService } from './settingsService.js';
import { systemPromptService } from './systemPromptService.js';
import { labService } from './labService.js';
import { trendService } from './trendService.js';
import { imagingService } from './imaging/imagingService.js';
import { parseImagingResult, IMAGING_DISCLAIMER, IMAGING_SCHEMA_VERSION } from './imaging/aiResultSchema.js';
import { build as buildPrompt } from '../prompts/index.js';
import { chat, isMockEnabled } from './llm/index.js';

/** 空值占位：让模型明确「该项确实没有资料」，而不是以为被截断 */
const UNKNOWN = '（未提供）';

/** 趋势分析单次最多送入的指标条数（防止 70+ 项检验把提示词撑爆、结果发散） */
const MAX_TREND_SERIES = 20;

/** 文本归一：空串/空白 → 占位符 */
function textOrUnknown(value) {
  const s = String(value ?? '').trim();
  return s || UNKNOWN;
}

/** 指标列表 → 文本 */
function formatItemsText(items) {
  return (items || [])
    .map(
      (it) =>
        `${it.itemName} | ${it.resultValue ?? ''} | ${it.unit ?? ''} | ${it.refRange ?? ''} | ${it.abnormalFlag}`,
    )
    .join('\n');
}

/** 多份检验报告中的单份报告 → 提示词文本 */
function formatLabReportBlock(report, index) {
  return [
    `【报告 ${index + 1}】`,
    `报告时间：${report.reportTime || '未知'}`,
    `报告类型：${report.reportType || '未分类'}`,
    `报告号：${report.reportNo || '—'}`,
    '检验指标（名称 | 结果 | 单位 | 参考区间 | 异常标记）：',
    formatItemsText(report.items),
  ].join('\n');
}

/** 时间轴 → 文本 */
function formatTimeline(timeline) {
  return (timeline || [])
    .map((t) => `${t.reportTime}${t.reportNo ? ` (${t.reportNo})` : ''}`)
    .join(' -> ');
}

/** 指标序列 → 文本（缺失以「—」占位；标注样本类别，避免同缩写不同样本混淆） */
function formatSeries(series) {
  return (series || [])
    .map((s) => {
      const pts = (s.points || [])
        .map((p) => `${p.reportTime}=${p.value === null || p.value === undefined ? '—' : p.value}`)
        .join('，');
      const tag = [s.sampleCategory, s.unit].filter(Boolean).join(' / ');
      return `${s.itemName}${tag ? `[${tag}]` : ''}: ${pts}`;
    })
    .join('\n');
}

/** 从数据库行构造对外分析对象 */
function toAnalysis(row) {
  let reportIds = [];
  try {
    reportIds = JSON.parse(row.report_ids || '[]');
  } catch {
    reportIds = [];
  }
  let resultJson = null;
  try {
    resultJson = JSON.parse(row.result_json || 'null');
  } catch {
    resultJson = null; // 结构化结果损坏时按 null 返回，原文 result 仍然可用
  }
  return {
    id: row.id,
    userId: row.user_id,
    patientId: row.patient_id,
    analysisType: row.analysis_type,
    reportIds,
    prompt: row.prompt,
    result: row.result,
    resultJson,
    modelName: row.model_name,
    createdAt: row.created_at,
  };
}

/** 数据库行 → 简要对象 */
function toAnalysisBrief(row) {
  const result = row.result || '';
  return {
    id: row.id,
    analysisType: row.analysis_type,
    reportIds: (() => {
      try {
        return JSON.parse(row.report_ids || '[]');
      } catch {
        return [];
      }
    })(),
    summary: result.length > 80 ? `${result.slice(0, 80)}…` : result,
    modelName: row.model_name,
    createdAt: row.created_at,
  };
}

/**
 * 归档一次分析。
 *
 * `opts.resultJson` 为结构化结果的 JSON 字符串（影像分析用）；检验类调用不传 → 写 NULL，
 * 对既有行为零影响（老库由 seed.js#migrateSchema 补列）。
 *
 * @param {number} userId
 * @param {number} patientId
 * @param {string} type
 * @param {number[]} reportIds
 * @param {string} promptText
 * @param {string} result
 * @param {string} modelName
 * @param {{resultJson?: string|null}} [opts]
 * @returns {number} analysisId
 */
function persist(userId, patientId, type, reportIds, promptText, result, modelName, opts = {}) {
  const info = getDb()
    .prepare(
      `INSERT INTO ai_analyses
         (user_id, patient_id, analysis_type, report_ids, prompt, result, result_json, model_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      userId,
      patientId,
      type,
      JSON.stringify(reportIds),
      promptText,
      result,
      opts.resultJson ?? null,
      modelName,
    );
  return Number(info.lastInsertRowid);
}

/** 断言已配置 Key（或处于 Mock 模式） */
function assertLlmReady(cfg) {
  if (!cfg.apiKey && !isMockEnabled()) {
    throw new AppError(
      ErrorCode.LLM_KEY_MISSING,
      '未配置 API Key，请前往设置页配置后再分析',
      400,
    );
  }
}

/** 报告是否具备可送模型的正文（影像描述或影像结论任一非空即可） */
function hasReportText(report) {
  return Boolean(
    String(report?.finding ?? '').trim() || String(report?.impression ?? '').trim(),
  );
}

/**
 * 逐份报告 → 提示词文本块。
 *
 * 白名单口径（与 PRD §5.4 一致）：只给检查日期 / 类型码 / 部位 / 方法 / 描述 / 结论；
 * **不含**医院名称、报告标题、申请单号、患者姓名与病历号——机构名与单号都属身份线索。
 *
 * @param {object} report imagingService 返回的详情对象
 * @param {number} index 从 0 起
 * @returns {string}
 */
function formatImagingReportBlock(report, index) {
  const meta = [
    report.examDate || '日期未知',
    report.examType || '类型未知',
    report.bodyPart || '部位未提供',
    report.examMethod || '方法未提供',
  ].join(' · ');
  return [
    `报告 ${index + 1}（${meta}）`,
    `影像描述：${textOrUnknown(report.finding)}`,
    `影像结论：${textOrUnknown(report.impression)}`,
  ].join('\n');
}

/**
 * 服务端强制对齐逐份摘要（不信模型自报的 id）。
 * 以实际纳入的报告为准，模型给出的 conclusion 若存在则保留，否则用该份影像结论首句兜底。
 *
 * @param {object[]} reports 实际纳入的报告
 * @param {Array<object>} [modelDigest] 模型自报的 reportDigest
 * @returns {Array<{reportId:number, examDate:string, examType:string|null, bodyPart:string|null, conclusion:string}>}
 */
function buildImagingDigest(reports, modelDigest) {
  const source = Array.isArray(modelDigest) ? modelDigest : [];
  return (reports || []).slice(0, 10).map((report, index) => {
    const modelItem = source[index] || {};
    const modelConclusion = String(modelItem.conclusion ?? '').trim();
    const fallback = String(report.impression ?? '')
      .replace(/\s+/g, ' ')
      .split(/[。；;！!？?]/)
      .map((s) => s.trim())
      .filter(Boolean)[0] || '';
    return {
      reportId: report.id,
      examDate: report.examDate || '',
      examType: report.examType ?? null,
      bodyPart: report.bodyPart ?? null,
      conclusion: modelConclusion || fallback,
    };
  });
}

/** 影像结构化输出的显式 token 上限（10 份报告 + 五板块实测约 2500 tokens，≥4096 留足余量） */
const IMAGING_MAX_TOKENS = 4096;

/** 修复重试时回喂的原文长度上限（避免把超长输出整段再发一遍） */
const REPAIR_CONTENT_LIMIT = 6000;

/**
 * 调用模型并完成「结构化解析 →（失败时）按校验错误修复重试一次」。
 *
 * 为什么要这一步：实测真实 Key 的单份解读 4 次里有 4 次结构不完全合规
 * （3 次把 riskAlerts 的 level 词用到 severity、1 次 JSON 被截断）。
 * 形状归一化已经能吸收绝大多数偏差，剩下真正校验不过的再回喂错误重试一次——
 * 成本是「失败时多一次调用」，收益是医生不必面对「一坨原始 JSON」。
 *
 * @param {object} cfg 用户 LLM 配置（apiKey/modelName）
 * @param {Array<{role:string,content:string}>} messages 首次请求的消息
 * @param {{mockKind:string, mockVars:object, mode:'single'|'comprehensive', logPrefix:string}} options
 * @returns {Promise<{resp:object, result:object|null, parseWarning:string|null, notes:string[]}>}
 *   `resp` 恒为**首次**响应（其 content 即归档的 resultText，不被修复结果替换）
 */
async function runImagingAnalysis(cfg, messages, { mockKind, mockVars, mode, logPrefix }) {
  const baseOptions = {
    apiKey: cfg.apiKey,
    modelName: cfg.modelName,
    baseUrl: cfg.baseUrl,
    mockKind,
    mockVars,
    jsonMode: true,
    maxTokens: IMAGING_MAX_TOKENS,
  };

  const resp = await chat(messages, baseOptions);
  let parsed = parseImagingResult(resp.content, { mode });
  if (parsed.notes.length) {
    logger.info(`${logPrefix} 结构化输出已自动收敛 ${parsed.notes.length} 处：${parsed.notes.join('；')}`);
  }
  if (parsed.result || resp._mock) return { resp, ...parsed };

  // 失败原因（zod 校验详情）原样回喂：模型据此自我修正比"重发同样的问题"有效得多
  const issues = parsed.parseWarning || '输出不是可解析的 JSON 对象';
  logger.warn(`${logPrefix} 结构化解析失败，按错误重试一次：${issues}`);
  const repairMessages = [
    ...messages,
    { role: 'assistant', content: String(resp.content ?? '').slice(0, REPAIR_CONTENT_LIMIT) },
    {
      role: 'user',
      content:
        `上面的输出无法通过结构校验：${issues}\n` +
        '请只输出修正后的完整 JSON 对象：字段名与层级必须与要求完全一致，' +
        '枚举值只能取要求中列出的值，数组长度不得超过规定上限；' +
        '不要输出任何解释文字，不要使用 Markdown 代码围栏。',
    },
  ];
  const repaired = await chat(repairMessages, baseOptions);
  parsed = parseImagingResult(repaired.content, { mode });
  logger.info(
    `${logPrefix} 修复重试${parsed.result ? '成功' : '仍未通过校验，将降级为纯文本展示'}`,
  );
  return { resp, ...parsed };
}


export const analysisService = {
  /**
   * 单次检验解读。
   * @param {number} userId
   * @param {number} patientId
   * @param {number} reportId
   * @returns {Promise<{analysisId:number, result:string, modelName:string, mock:boolean}>}
   */
  async interpretLab(userId, patientId, reportId) {
    const patient = patientService.get(userId, patientId); // 归属校验
    const report = labService.getReport(userId, reportId); // 归属校验
    if (report.patientId !== patient.id) {
      throw new AppError(ErrorCode.LAB_REPORT_NOT_FOUND, '检验报告不属于该患者', 404);
    }

    const cfg = settingsService.getConfig(userId);
    assertLlmReady(cfg);

    // 注意：只传病情资料与检验数据，不传姓名/病历号/入院时间
    const global = systemPromptService.getOverride('lab-interpret');
    const prompt = buildPrompt(
      'lab-interpret',
      {
        pastHistory: textOrUnknown(patient.pastHistory),
        currentDiagnosis: textOrUnknown(patient.currentDiagnosis),
        reportTime: report.reportTime,
        reportType: report.reportType || '',
        itemsText: formatItemsText(report.items),
      },
      cfg.genParams?.templateOverride || {},
      global,
    );

    const resp = await chat(
      [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user },
      ],
      {
        apiKey: cfg.apiKey,
        modelName: cfg.modelName,
        baseUrl: cfg.baseUrl,
        mockKind: 'lab-interpret',
        mockVars: {
          items: report.items,
          abnormalItems: report.items.filter((i) => i.abnormalFlag && i.abnormalFlag !== 'N'),
        },
      },
    );

    const analysisId = persist(
      userId,
      patient.id,
      'lab_interpret',
      [reportId],
      `[system]\n${prompt.system}\n\n[user]\n${prompt.user}`,
      resp.content,
      resp.model || cfg.modelName,
    );

    return {
      analysisId,
      result: resp.content,
      modelName: resp.model || cfg.modelName,
      mock: Boolean(resp._mock),
    };
  },

  /**
   * 多份检验报告综合分析（同一患者，最多 20 份）。
   * @param {number} userId
   * @param {number} patientId
   * @param {number[]} reportIds
   * @returns {Promise<{analysisId:number, result:string, modelName:string, mock:boolean}>}
   */
  async interpretLabSummary(userId, patientId, reportIds) {
    const patient = patientService.get(userId, patientId); // 归属校验
    const ids = [...new Set((reportIds || []).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0))];

    if (!ids.length) {
      throw new AppError(ErrorCode.LAB_REPORT_NOT_FOUND, '请至少选择一份检验报告', 404);
    }
    if (ids.length > 20) {
      throw new AppError(ErrorCode.LAB_REPORT_NOT_FOUND, '单次最多选择 20 份检验报告', 400);
    }

    const reports = labService.getReportsByIds(userId, patient.id, ids);
    if (reports.length !== ids.length) {
      throw new AppError(ErrorCode.LAB_REPORT_NOT_FOUND, '所选检验报告不存在或不属于该患者', 404);
    }

    const cfg = settingsService.getConfig(userId);
    assertLlmReady(cfg);

    const global = systemPromptService.getOverride('lab-summary');
    const prompt = buildPrompt(
      'lab-summary',
      {
        pastHistory: textOrUnknown(patient.pastHistory),
        currentDiagnosis: textOrUnknown(patient.currentDiagnosis),
        reportCount: String(reports.length),
        reportListText: reports.map((report, index) => formatLabReportBlock(report, index)).join('\n\n---\n\n'),
      },
      cfg.genParams?.templateOverride || {},
      global,
    );

    const resp = await chat(
      [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user },
      ],
      {
        apiKey: cfg.apiKey,
        modelName: cfg.modelName,
        baseUrl: cfg.baseUrl,
        mockKind: 'lab-summary',
        mockVars: { reports },
      },
    );

    const analysisId = persist(
      userId,
      patient.id,
      'lab_interpret',
      reports.map((report) => report.id),
      `[system]\n${prompt.system}\n\n[user]\n${prompt.user}`,
      resp.content,
      resp.model || cfg.modelName,
    );

    return {
      analysisId,
      result: resp.content,
      modelName: resp.model || cfg.modelName,
      mock: Boolean(resp._mock),
    };
  },

  /**
   * 检验 + 检查（影像）联合综合分析，输出一份纯文本综合结论。
   * 检查报告缺失正文时自动补拉；单份补拉失败会跳过并在结果中说明。
   * @param {number} userId
   * @param {number} patientId
   * @param {number[]} labReportIds
   * @param {number[]} imagingReportIds
   * @returns {Promise<{analysisId:number, result:string, modelName:string, mock:boolean}>}
   */
  async interpretComprehensive(userId, patientId, labReportIds, imagingReportIds) {
    const patient = patientService.get(userId, patientId); // 归属校验
    const labIds = [...new Set((labReportIds || []).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0))];
    const imagingIds = [...new Set((imagingReportIds || []).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0))];

    if (!labIds.length && !imagingIds.length) {
      throw new AppError(ErrorCode.LAB_REPORT_NOT_FOUND, '请至少选择一份检验或检查报告', 404);
    }
    if (labIds.length > 20) {
      throw new AppError(ErrorCode.LAB_REPORT_NOT_FOUND, '检验报告单次最多选择 20 份', 400);
    }
    if (imagingIds.length > 20) {
      throw new AppError(ErrorCode.LAB_REPORT_NOT_FOUND, '检查报告单次最多选择 20 份', 400);
    }

    const labReports = labIds.length
      ? labService.getReportsByIds(userId, patient.id, labIds)
      : [];
    if (labReports.length !== labIds.length) {
      throw new AppError(ErrorCode.LAB_REPORT_NOT_FOUND, '所选检验报告不存在或不属于该患者', 404);
    }

    let imagingReports = [];
    let omittedImagingCount = 0;
    if (imagingIds.length) {
      // 自动补拉影像正文（与影像综合评估同一入口；单份失败不阻断联合分析）
      await imagingService.ensureDetails(userId, patient.id, imagingIds, { max: 20 });
      imagingReports = imagingService
        .getReportsByIds(userId, patient.id, imagingIds)
        .filter(hasReportText);
      omittedImagingCount = imagingIds.length - imagingReports.length;
    }

    if (!labReports.length && !imagingReports.length) {
      throw new AppError(ErrorCode.LAB_REPORT_NOT_FOUND, '所选报告没有可用于分析的正文', 404);
    }

    const cfg = settingsService.getConfig(userId);
    assertLlmReady(cfg);

    const labReportListText = labReports.length
      ? labReports.map((report, index) => formatLabReportBlock(report, index)).join('\n\n---\n\n')
      : '（本次未选择检验报告）';
    const imagingReportListText = imagingReports.length
      ? imagingReports.map((report, index) => formatImagingReportBlock(report, index)).join('\n\n---\n\n')
      : '（本次未选择检查报告）';
    const omittedText =
      omittedImagingCount > 0
        ? `另有 ${omittedImagingCount} 份检查报告未能获取正文，已跳过；请勿推测其内容。`
        : '';

    const global = systemPromptService.getOverride('comprehensive-summary');
    const prompt = buildPrompt(
      'comprehensive-summary',
      {
        pastHistory: textOrUnknown(patient.pastHistory),
        currentDiagnosis: textOrUnknown(patient.currentDiagnosis),
        currentMedication: textOrUnknown(patient.currentMedication),
        labReportCount: String(labReports.length),
        labReportListText,
        imagingReportCount: String(imagingReports.length),
        imagingReportListText,
        omittedText,
      },
      cfg.genParams?.templateOverride || {},
      global,
    );

    const resp = await chat(
      [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user },
      ],
      {
        apiKey: cfg.apiKey,
        modelName: cfg.modelName,
        baseUrl: cfg.baseUrl,
        mockKind: 'comprehensive-summary',
        mockVars: { labReports, imagingReports },
      },
    );

    const analysisId = persist(
      userId,
      patient.id,
      'lab_imaging_summary',
      [...labReports.map((r) => r.id), ...imagingReports.map((r) => r.id)],
      `[system]\n${prompt.system}\n\n[user]\n${prompt.user}`,
      resp.content,
      resp.model || cfg.modelName,
    );

    return {
      analysisId,
      result: resp.content,
      modelName: resp.model || cfg.modelName,
      mock: Boolean(resp._mock),
    };
  },

  /**
   * 纵向趋势分析（≥2 次报告）。
   * @param {number} userId
   * @param {number} patientId
   * @param {number[]} reportIds
   * @param {string[]} [seriesKeys] 仅分析用户勾选的指标；缺省分析全部
   * @returns {Promise<{analysisId:number, result:string, modelName:string, mock:boolean}>}
   */
  async analyzeTrend(userId, patientId, reportIds, seriesKeys) {
    const patient = patientService.get(userId, patientId); // 归属校验
    const trend = trendService.buildTrend(userId, patientId, reportIds, seriesKeys); // 报告 <2 抛 5020

    const cfg = settingsService.getConfig(userId);
    assertLlmReady(cfg);

    // 输入长度保护：一次最多送 MAX_TREND_SERIES 个指标，超出部分显式说明（不静默丢弃）
    const seriesForPrompt = trend.series.slice(0, MAX_TREND_SERIES);
    const omitted = trend.series.length - seriesForPrompt.length;

    const global = systemPromptService.getOverride('lab-trend');
    const prompt = buildPrompt(
      'lab-trend',
      {
        pastHistory: textOrUnknown(patient.pastHistory),
        currentDiagnosis: textOrUnknown(patient.currentDiagnosis),
        timelineText: formatTimeline(trend.timeline),
        seriesText:
          formatSeries(seriesForPrompt) +
          (omitted > 0 ? `\n（另有 ${omitted} 个指标本次未提供，请勿推测其变化）` : ''),
      },
      cfg.genParams?.templateOverride || {},
      global,
    );

    const resp = await chat(
      [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user },
      ],
      {
        apiKey: cfg.apiKey,
        modelName: cfg.modelName,
        baseUrl: cfg.baseUrl,
        mockKind: 'lab-trend',
        mockVars: { timeline: trend.timeline, series: seriesForPrompt },
      },
    );

    const analysisId = persist(
      userId,
      patient.id,
      'lab_trend',
      trend.timeline.map((t) => t.reportId),
      `[system]\n${prompt.system}\n\n[user]\n${prompt.user}`,
      resp.content,
      resp.model || cfg.modelName,
    );

    return {
      analysisId,
      result: resp.content,
      modelName: resp.model || cfg.modelName,
      mock: Boolean(resp._mock),
    };
  },

  /**
   * 影像单份解读（imaging_interpret）。
   *
   * 与检验解读的差异：不截断、不补拉（正文为空直接 5120）、coverage 为 null；
   * 其余（Mock、错误码归一、归档与降级路径）与 interpretLab 完全同源。
   *
   * @param {number} userId
   * @param {number} patientId
   * @param {number} reportId
   * @returns {Promise<object>}
   */
  async interpretImaging(userId, patientId, reportId) {
    const patient = patientService.get(userId, patientId); // 归属校验
    const report = imagingService.getReport(userId, reportId); // 归属校验（不存在/越权 5110）
    if (report.patientId !== patient.id) {
      throw new AppError(ErrorCode.IMAGING_REPORT_NOT_FOUND, '影像报告不属于该患者', 404);
    }
    if (!hasReportText(report)) {
      throw new AppError(ErrorCode.IMAGING_REPORTS_EMPTY, '该报告正文为空，请先获取正文', 200);
    }

    const cfg = settingsService.getConfig(userId);
    assertLlmReady(cfg);

    // 只传病情资料 + 单份报告文本；不传姓名/病历号/入院时间/医院名/申请单号
    const global = systemPromptService.getOverride('imaging-interpret');
    const prompt = buildPrompt(
      'imaging-interpret',
      {
        pastHistory: textOrUnknown(patient.pastHistory),
        currentDiagnosis: textOrUnknown(patient.currentDiagnosis),
        currentMedication: textOrUnknown(patient.currentMedication),
        examDate: report.examDate || '',
        examType: report.examType || '',
        bodyPart: report.bodyPart || '',
        examMethod: report.examMethod || '',
        finding: textOrUnknown(report.finding),
        impression: textOrUnknown(report.impression),
      },
      cfg.genParams?.templateOverride || {},
      global,
    );

    const messages = [
      { role: 'system', content: prompt.system },
      { role: 'user', content: prompt.user },
    ];
    const { resp, result: rawResult, parseWarning, notes } = await runImagingAnalysis(cfg, messages, {
      mockKind: 'imaging-interpret',
      mockVars: { reports: [report] },
      mode: 'single',
      logPrefix: `影像单份解读（patientId=${patient.id}，reportId=${report.id}）`,
    });
    const result = this._normalizeImagingResult(rawResult, {
      mode: 'single',
      coverage: null,
      reports: [report],
    });
    const modelName = resp.model || cfg.modelName;

    const analysisId = persist(
      userId,
      patient.id,
      'imaging_interpret',
      [report.id],
      `[system]\n${prompt.system}\n\n[user]\n${prompt.user}`,
      resp.content,
      modelName,
      { resultJson: result ? JSON.stringify(result) : null },
    );

    logger.info(
      `用户 ${userId} 患者 ${patient.id} 影像单份解读：reportId=${report.id}，analysisId=${analysisId}` +
        `${parseWarning ? '（结构化解析失败，已降级为文本）' : ''}` +
        `${notes.length ? `（自动收敛 ${notes.length} 处）` : ''}`,
    );

    return this._buildImagingResponse({
      analysisId,
      analysisType: 'imaging_interpret',
      mode: 'single',
      reportIds: [report.id],
      modelName,
      mock: Boolean(resp._mock),
      result,
      resultText: resp.content,
      parseWarning,
    });
  },

  /**
   * 影像综合评估（imaging_summary）。
   *
   * 顺序很重要：归属校验 → 取本患者报告 → 按日期截断到上限 → 内联补正文 → 过滤可用文本
   * → 组装提示词 → chat → 容错解析 → 服务端覆盖 coverage/digest/disclaimer → 归档。
   *
   * @param {number} userId
   * @param {number} patientId
   * @param {number[]} reportIds
   * @returns {Promise<object>}
   */
  async summarizeImaging(userId, patientId, reportIds) {
    const patient = patientService.get(userId, patientId); // 归属校验

    const totalInDb = imagingService.countReports(userId, patientId);
    // 只取属于该患者的行（越权 id 直接忽略，不报错——避免用报错探测他人报告是否存在）
    const selected = imagingService.getReportsByIds(userId, patientId, reportIds);
    if (!selected.length) {
      throw new AppError(ErrorCode.IMAGING_REPORT_NOT_FOUND, '所选影像报告不存在或无权访问', 404);
    }

    // Key 校验放在归属校验之后：报告都不属于本患者时，提示「配置 Key」只会误导
    const cfg = settingsService.getConfig(userId);
    assertLlmReady(cfg);

    const maxReports = Math.max(1, config.imagingSummaryMaxReports);
    const covered = selected.slice(0, maxReports); // getReportsByIds 已按 exam_date DESC, id DESC 排序
    const overLimit = selected.length > maxReports;

    // 内联补正文：只对缺正文的项，单份失败静默跳过（不阻塞整体评估）
    const needsFetch = covered.filter((r) => r.detailStatus !== 'ok' || !hasReportText(r));
    if (needsFetch.length) {
      await imagingService.ensureDetails(
        userId,
        patientId,
        needsFetch.map((r) => r.id),
        { max: maxReports },
      );
    }
    const refreshed = imagingService.getReportsByIds(userId, patientId, covered.map((r) => r.id));
    const usable = refreshed.filter(hasReportText);
    if (!usable.length) {
      throw new AppError(ErrorCode.IMAGING_REPORTS_EMPTY, '所选报告均未取到正文，请先逐份获取', 200);
    }

    // 覆盖说明的"分母"用库内真实总数；未纳入份数含「未勾选」与「超上限」两类
    const totalReportCount = Math.max(totalInDb, usable.length);
    const omittedReportCount = Math.max(0, totalReportCount - usable.length);
    const omittedReason = omittedReportCount
      ? overLimit
        ? `超出单次分析上限（${maxReports} 份），已按检查日期取最近 ${usable.length} 份，其余 ${omittedReportCount} 份未纳入`
        : `本次选择了 ${usable.length} 份参与分析，其余 ${omittedReportCount} 份未纳入`
      : '';

    const reportListText =
      usable.map((report, index) => formatImagingReportBlock(report, index)).join('\n\n---\n\n') +
      (omittedReportCount > 0 ? `\n\n（另有 ${omittedReportCount} 份未提供，请勿推测）` : '');

    const global = systemPromptService.getOverride('imaging-summary');
    const prompt = buildPrompt(
      'imaging-summary',
      {
        pastHistory: textOrUnknown(patient.pastHistory),
        currentDiagnosis: textOrUnknown(patient.currentDiagnosis),
        currentMedication: textOrUnknown(patient.currentMedication),
        reportCount: String(usable.length),
        reportListText,
      },
      cfg.genParams?.templateOverride || {},
      global,
    );

    const messages = [
      { role: 'system', content: prompt.system },
      { role: 'user', content: prompt.user },
    ];
    const { resp, result: rawResult, parseWarning, notes } = await runImagingAnalysis(cfg, messages, {
      mockKind: 'imaging-summary',
      mockVars: { reports: usable },
      mode: 'comprehensive',
      logPrefix: `影像综合评估（patientId=${patient.id}，纳入 ${usable.length} 份）`,
    });
    const result = this._normalizeImagingResult(rawResult, {
      mode: 'comprehensive',
      coverage: {
        consideredReportCount: usable.length,
        totalReportCount,
        omittedReportCount,
        omittedReason,
      },
      reports: usable,
    });
    const modelName = resp.model || cfg.modelName;
    const includedIds = usable.map((r) => r.id);

    const analysisId = persist(
      userId,
      patient.id,
      'imaging_summary',
      includedIds,
      `[system]\n${prompt.system}\n\n[user]\n${prompt.user}`,
      resp.content,
      modelName,
      { resultJson: result ? JSON.stringify(result) : null },
    );

    logger.info(
      `用户 ${userId} 患者 ${patient.id} 影像综合评估：纳入 ${usable.length}/${totalReportCount} 份，` +
        `analysisId=${analysisId}${parseWarning ? '（结构化解析失败，已降级为文本）' : ''}` +
        `${notes.length ? `（自动收敛 ${notes.length} 处）` : ''}`,
    );

    return this._buildImagingResponse({
      analysisId,
      analysisType: 'imaging_summary',
      mode: 'comprehensive',
      reportIds: includedIds,
      modelName,
      mock: Boolean(resp._mock),
      result,
      resultText: resp.content,
      parseWarning,
    });
  },

  /**
   * 服务端强制覆盖项（不信模型自报）：schemaVersion / mode / coverage / reportDigest / disclaimer。
   * @param {object|null} raw zod 校验后的模型输出
   * @param {{mode:string, coverage:object|null, reports:object[]}} ctx
   * @returns {object|null}
   */
  _normalizeImagingResult(raw, { mode, coverage, reports }) {
    if (!raw) return null;
    return {
      ...raw,
      schemaVersion: IMAGING_SCHEMA_VERSION,
      mode,
      coverage: mode === 'comprehensive' ? coverage : null,
      reportDigest: mode === 'comprehensive' ? buildImagingDigest(reports, raw.reportDigest) : [],
      disclaimer: IMAGING_DISCLAIMER,
    };
  },

  /**
   * 组装影像分析接口响应（§3.6 包裹层）。
   * @param {object} params
   * @returns {object}
   */
  _buildImagingResponse({
    analysisId,
    analysisType,
    mode,
    reportIds,
    modelName,
    mock,
    result,
    resultText,
    parseWarning,
  }) {
    return {
      analysisId,
      analysisType,
      mode,
      reportIds,
      modelName,
      mock,
      createdAt: now(),
      schemaVersion: (result && result.schemaVersion) || IMAGING_SCHEMA_VERSION,
      result,
      resultText,
      parseWarning,
    };
  },

  /**
   * 分析记录列表（可按 type 过滤）。
   * @param {number} userId
   * @param {number} patientId
   * @param {string} [type]
   * @returns {object[]}
   */
  list(userId, patientId, type) {
    patientService.get(userId, patientId); // 归属校验
    const conditions = ['user_id = ?', 'patient_id = ?'];
    const params = [userId, patientId];
    if (type) {
      conditions.push('analysis_type = ?');
      params.push(type);
    }
    const rows = getDb()
      .prepare(
        `SELECT * FROM ai_analyses WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC, id DESC`,
      )
      .all(...params);
    return rows.map(toAnalysisBrief);
  },

  /**
   * 获取单条分析记录。
   * @param {number} userId
   * @param {number} id
   * @returns {object}
   */
  get(userId, id) {
    const row = getDb()
      .prepare('SELECT * FROM ai_analyses WHERE id = ? AND user_id = ?')
      .get(id, userId);
    if (!row) throw new AppError(ErrorCode.ANALYSIS_NOT_FOUND, '分析记录不存在或无权访问', 404);
    return toAnalysis(row);
  },
};

export default analysisService;
