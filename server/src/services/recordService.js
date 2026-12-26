/**
 * 病历服务。
 * 职责：组装提示词调用 LLM 生成模拟病历、保存到历史、历史查询与归属校验；
 *       批量生成（同一患者连续多份，按病种进展推进且内容不重复）与批量保存。
 * 说明：生成失败不落库、不丢输入（由前端保留输入 + 统一错误码返回）。
 */
import { getDb } from '../db/connection.js';
import { AppError, ErrorCode } from '../utils/errors.js';
import { patientService } from './patientService.js';
import { visitService } from './visitService.js';
import { settingsService } from './settingsService.js';
import { systemPromptService } from './systemPromptService.js';
import { chat, isMockEnabled } from './llm/index.js';
import { build as buildPrompt } from '../prompts/index.js';
import { logger } from '../utils/logger.js';
import { addDays, now } from '../utils/datetime.js';
import { similarityPercent, normalize } from '../utils/textSimilarity.js';
import { recordProgressionService, DEFAULT_INTERVAL_DAYS } from './recordProgressionService.js';

/** 批量生成的份数范围（产品要求 2-30） */
const BATCH_MIN = 2;
const BATCH_MAX = 30;
/** 相似度 ≥ 该值视为「内容重复」，需要重试该份 */
const DUPLICATE_THRESHOLD = 90;
/** 单份因重复可额外重试的次数（最多重试 2 次，即最多生成 3 次） */
const DUPLICATE_MAX_RETRIES = 2;
/** 单次批量保存的条数上限（与生成上限一致） */
const SAVE_BATCH_MAX = 30;

/** 数据库行 → 对外病历对象 */
function toRecord(row) {
  if (!row) return null;
  return {
    id: row.id,
    patientId: row.patient_id,
    visitId: row.visit_id ?? null,
    userId: row.user_id,
    diagnosis: row.diagnosis,
    history: row.history,
    currentMedication: row.current_medication ?? null,
    content: row.content,
    contentRaw: row.content_raw,
    templateVersion: row.template_version,
    // 批量生成字段：单份保存的老记录为 null（前端按空处理即可）
    recordDate: row.record_date ?? null,
    seqNo: row.seq_no ?? null,
    batchId: row.batch_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** 数据库行 → 历史列表简要对象（不含正文全文，仅摘要） */
function toRecordBrief(row) {
  const content = row.content || '';
  return {
    id: row.id,
    patientId: row.patient_id,
    visitId: row.visit_id ?? null,
    diagnosis: row.diagnosis,
    summary: content.length > 60 ? `${content.slice(0, 60)}…` : content,
    templateVersion: row.template_version,
    recordDate: row.record_date ?? null,
    seqNo: row.seq_no ?? null,
    batchId: row.batch_id ?? null,
    createdAt: row.created_at,
  };
}

/** 空值占位：避免提示词里出现「主诉：」后面空一片，模型容易直接略过该段 */
const UNKNOWN = '（未提供）';

/** 文本归一：空串/空白 → 占位符 */
function textOrUnknown(value) {
  const s = String(value ?? '').trim();
  return s || UNKNOWN;
}

/**
 * 依据用户生成参数构造附加指令（字数区间 / 风格）。
 * @param {object} genParams
 * @param {object} requestParams
 * @returns {string}
 */
function buildExtraInstruction(genParams = {}, requestParams = {}) {
  const parts = [];
  const wordRange = requestParams.wordRange || genParams.wordRange;
  if (Array.isArray(wordRange) && wordRange.length === 2) {
    parts.push(`请将总字数控制在 ${wordRange[0]}–${wordRange[1]} 字之间。`);
  }
  const style = requestParams.style || genParams.style;
  if (style) parts.push(`语气与风格要求：${style}。`);
  return parts.join('\n');
}

/** 生成时校验模型 Key（Mock 模式不校验） */
function assertLlmConfigured(cfg) {
  if (!cfg.apiKey && !isMockEnabled()) {
    throw new AppError(ErrorCode.LLM_KEY_MISSING, '未配置 API Key，请前往设置页配置后再生成', 400);
  }
}

/** 构造批量标识：batch-<时间戳>-<随机串> */
function makeBatchId() {
  return `batch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 归一化可选日期：空 → null；非 YYYY-MM-DD → 2001 */
function normalizeRecordDate(value) {
  const s = String(value ?? '').trim();
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    throw new AppError(ErrorCode.INVALID_PARAM, `记录日期格式应为 YYYY-MM-DD：${s}`, 400);
  }
  return s;
}

/** 归一化可选序号：空 → null；非正整数 → 2001 */
function normalizeSeqNo(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) {
    throw new AppError(ErrorCode.INVALID_PARAM, `序号应为正整数：${value}`, 400);
  }
  return n;
}

/** 文本归一：去首尾空白，空串存 NULL */
function cleanText(value) {
  const s = String(value ?? '').trim();
  return s === '' ? null : s;
}

/**
 * 批量结果的格式校验：与主提示词硬约束保持一致。
 * 真实模型偶尔会超长/带 Markdown，这里作为兜底（不合格会重试，避免把不合规正文直接给医生）。
 * @param {string} content
 * @returns {string|null} 不合格原因；合格返回 null
 */
function validateBatchContent(content) {
  const text = String(content ?? '').trim();
  if (!text) return '生成内容为空';
  if (text.length < 180 || text.length > 260) {
    return `字数 ${text.length} 不在 180–260 范围`;
  }
  if (/^\s*#{1,6}\s/m.test(text) || text.includes('**')) {
    return '包含 Markdown 标题/加粗标记';
  }
  return null;
}

/**
 * 生成单份病历（内部复用：单份 generate 与批量 generateBatch 共用同一套提示词/覆盖/Mock 逻辑）。
 * @param {number} userId
 * @param {number} patientId
 * @param {object} opts
 * @param {string} [opts.diagnosis] 本次输入的诊断（未填回落患者档案）
 * @param {string} [opts.history] 本次输入的现病史
 * @param {string} [opts.currentMedication] 本次输入的用药
 * @param {object} [opts.params] 生成参数（wordRange/style）
 * @param {string} [opts.extraInstruction] 追加到主模板 {{extraInstruction}} 的附加指令（批量用）
 * @param {object} [opts.mockVars] Mock 变体变量（recordIndex/recordDate/templateKey）
 * @returns {Promise<{content:string, raw:string, templateVersion:string, modelName:string, mock:boolean}>}
 */
async function generateOne(userId, patientId, opts = {}) {
  const {
    diagnosis = '',
    history = '',
    currentMedication = '',
    params = {},
    extraInstruction = '',
    mockVars = {},
  } = opts;

  const patient = patientService.get(userId, patientId); // 归属校验
  const cfg = settingsService.getConfig(userId);
  assertLlmConfigured(cfg);

  // 页面输入优先（本次生成可临时覆盖），未填则回落到患者档案里的字段
  const effectiveDiagnosis = String(diagnosis || '').trim() || patient.currentDiagnosis || '';
  const effectivePresentIllness = String(history || '').trim() || patient.presentIllness || '';
  const effectiveMedication = String(currentMedication || '').trim() || patient.currentMedication || '';

  // 批量附加指令与用户参数指令拼接（主模板 medical-record.txt 不改）
  const extra = [buildExtraInstruction(cfg.genParams, params), extraInstruction]
    .map((s) => String(s || '').trim())
    .filter(Boolean)
    .join('\n');

  // 注意：只传病情资料，不传姓名/病历号/入院时间（避免身份信息外发）
  const global = systemPromptService.getOverride('medical-record');
  const prompt = buildPrompt(
    'medical-record',
    {
      chiefComplaint: textOrUnknown(patient.chiefComplaint),
      presentIllness: textOrUnknown(effectivePresentIllness),
      pastHistory: textOrUnknown(patient.pastHistory),
      currentDiagnosis: textOrUnknown(effectiveDiagnosis),
      mentalExam: textOrUnknown(patient.mentalExam),
      currentMedication: textOrUnknown(effectiveMedication),
      extraInstruction: extra,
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
      mockKind: 'medical-record',
      mockVars: { diagnosis: effectiveDiagnosis, history: effectivePresentIllness, ...mockVars },
    },
  );

  logger.debug(`用户 ${userId} 生成病历: model=${resp.model} mock=${Boolean(resp._mock)}`);
  return {
    content: resp.content,
    raw: resp.raw ?? resp.content,
    templateVersion: prompt.templateVersion,
    modelName: resp.model || cfg.modelName,
    mock: Boolean(resp._mock),
  };
}

export const recordService = {
  /**
   * 生成模拟病历（不落库）。
   * @param {number} userId
   * @param {number} patientId
   * @param {string} diagnosis
   * @param {string} history
   * @param {string} currentMedication 本次输入的用药（可空，未填回落档案 currentMedication）
   * @param {object} [params]
   * @returns {Promise<{content:string, raw:string, templateVersion:string, modelName:string, mock:boolean}>}
   */
  async generate(userId, patientId, diagnosis, history, currentMedication, params = {}) {
    return generateOne(userId, patientId, { diagnosis, history, currentMedication, params });
  },

  /**
   * 批量生成同一患者的连续病历（不落库）。
   *
   * 规则：
   *  - count 2..30；未配置 Key 且非 Mock → 6001；
   *  - 有效诊断 = 输入 || 患者目前诊断；自动匹配病种进展模板；
   *    无匹配且未指定 templateKey → 6011（data.options 供前端选择；generic 总是允许）；
   *  - 第 1 份日期 = 服务器本地当天，第 i 份 = 当天 + 3*(i-1) 天；
   *  - 每份与该批次之前成功记录做归一化相似度比对，≥90% 视为重复并最多重试 2 次；
   *    仍重复或调用失败 → 该份 status:'failed'，继续后续份。
   *
   * @param {number} userId
   * @param {number} patientId
   * @param {{count:number, diagnosis?:string, history?:string, currentMedication?:string,
   *   templateKey?:string, params?:object}} dto
   * @returns {Promise<{batchId:string, template:{key:string,label:string,matched:boolean},
   *   baseDate:string, intervalDays:number, items:object[], summary:{requested:number,succeeded:number,failed:number}}>}
   */
  async generateBatch(userId, patientId, dto = {}) {
    const count = Number(dto.count);
    if (!Number.isInteger(count) || count < BATCH_MIN || count > BATCH_MAX) {
      throw new AppError(
        ErrorCode.INVALID_PARAM,
        `批量生成份数必须是 ${BATCH_MIN}-${BATCH_MAX} 的整数，当前为 ${dto.count}`,
        400,
      );
    }

    const patient = patientService.get(userId, patientId); // 归属校验（4002）
    const cfg = settingsService.getConfig(userId);
    assertLlmConfigured(cfg); // 6001（Mock 模式跳过）

    const diagnosis = String(dto.diagnosis || '').trim() || patient.currentDiagnosis || '';

    // 模板解析：显式 templateKey 优先（generic 总是允许），否则按诊断自动匹配
    let template;
    const explicitKey = String(dto.templateKey || '').trim();
    if (explicitKey) {
      const explicit = recordProgressionService.getTemplate(explicitKey); // 非法 key → 2001
      const auto = recordProgressionService.match(diagnosis);
      template = { ...explicit, matched: Boolean(auto && auto.key === explicit.key) };
    } else {
      const auto = recordProgressionService.match(diagnosis);
      if (!auto) {
        throw new AppError(
          ErrorCode.RECORD_PROGRESSION_TEMPLATE_REQUIRED,
          `无法根据诊断「${diagnosis || '（空）'}」自动匹配病种进展模板，请选择病种后重试`,
          400,
          {
            options: recordProgressionService.listTemplates(),
            diagnosis,
          },
        );
      }
      template = { key: auto.key, label: auto.label, matched: true };
    }

    const batchId = makeBatchId();
    const baseDate = now().slice(0, 10); // 服务器本地当天
    const items = [];
    /** 本批次已成功生成的正文（用于相似度去重） */
    const successfulContents = [];

    for (let index = 1; index <= count; index += 1) {
      const seqNo = index;
      const recordDate = addDays(`${baseDate} 00:00:00`, DEFAULT_INTERVAL_DAYS * (index - 1)).slice(0, 10);
      let okItem = null;
      let failure = null;

      for (let attempt = 0; attempt <= DUPLICATE_MAX_RETRIES; attempt += 1) {
        const instruction = recordProgressionService.buildInstruction({
          index,
          count,
          recordDate,
          intervalDays: DEFAULT_INTERVAL_DAYS,
          template,
          priorRecords: successfulContents,
          attempt,
        });
        try {
          const one = await generateOne(userId, patientId, {
            diagnosis: dto.diagnosis,
            history: dto.history,
            currentMedication: dto.currentMedication,
            params: dto.params || {},
            extraInstruction: instruction,
            mockVars: { recordIndex: index, recordDate, templateKey: template.key },
          });

          // 先检查硬规范（字数/纯文本），不合规按“重试”处理，避免批量结果参差不齐
          const invalidReason = validateBatchContent(one.content);
          if (invalidReason) {
            failure = {
              code: ErrorCode.DEEPSEEK_BAD_RESPONSE,
              message: `第 ${seqNo} 份生成内容不符合格式要求（${invalidReason}），重试 ${attempt + 1}/${DUPLICATE_MAX_RETRIES + 1} 次`,
            };
            logger.warn(
              `用户 ${userId} 批量病历第 ${seqNo}/${count} 份格式不合规（${invalidReason}），第 ${attempt + 1} 次重试`,
            );
            continue;
          }

          const maxSimilarity = successfulContents.reduce(
            (max, prev) => Math.max(max, similarityPercent(prev, one.content)),
            0,
          );
          if (maxSimilarity < DUPLICATE_THRESHOLD) {
            okItem = { seqNo, recordDate, status: 'ok', ...one };
            break;
          }
          failure = {
            code: ErrorCode.DEEPSEEK_BAD_RESPONSE,
            message: `第 ${seqNo} 份生成内容与已有记录相似度 ${maxSimilarity}%（≥${DUPLICATE_THRESHOLD}%），重试 ${attempt + 1}/${DUPLICATE_MAX_RETRIES + 1} 次后仍重复`,
          };
          logger.warn(
            `用户 ${userId} 批量病历第 ${seqNo}/${count} 份内容重复（相似度 ${maxSimilarity}%），第 ${attempt + 1} 次重试`,
          );
        } catch (err) {
          failure = {
            code: err?.code || ErrorCode.INTERNAL_ERROR,
            message: err?.message || '生成失败',
          };
          // 确定性失败（未配置 Key / 患者无权访问 / 参数非法）重试无意义，直接中断整批
          if ([ErrorCode.LLM_KEY_MISSING, ErrorCode.PATIENT_NOT_FOUND, ErrorCode.INVALID_PARAM].includes(err?.code)) {
            throw err;
          }
          break;
        }
      }

      if (okItem) {
        successfulContents.push(okItem.content);
        items.push(okItem);
      } else {
        items.push({ seqNo, recordDate, status: 'failed', error: failure });
      }
    }

    const succeeded = items.filter((it) => it.status === 'ok').length;
    const summary = { requested: count, succeeded, failed: count - succeeded };
    logger.info(
      `用户 ${userId} 批量生成病历：batch=${batchId} template=${template.key} 成功 ${succeeded}/${count}`,
    );
    return {
      batchId,
      template,
      baseDate,
      intervalDays: DEFAULT_INTERVAL_DAYS,
      items,
      summary,
    };
  },

  /**
   * 批量保存病历到历史（同一事务，避免半批入库）。
   * @param {number} userId
   * @param {{patientId:number, batchId?:string, diagnosis?:string, history?:string,
   *   currentMedication?:string, records:Array<{seqNo?:number, recordDate?:string, batchId?:string,
   *   diagnosis?:string, history?:string, currentMedication?:string, content:string,
   *   contentRaw?:string, templateVersion?:string}>}} dto
   * @returns {object[]} 已保存的记录（含新字段）
   */
  saveBatch(userId, dto = {}) {
    const rows = Array.isArray(dto.records) ? dto.records : [];
    if (rows.length < 1 || rows.length > SAVE_BATCH_MAX) {
      throw new AppError(
        ErrorCode.INVALID_PARAM,
        `批量保存条数必须是 1-${SAVE_BATCH_MAX} 条，当前为 ${rows.length}`,
        400,
      );
    }
    patientService.get(userId, dto.patientId); // 归属校验
    const visitId = visitService.resolveVisitId(userId, dto.patientId, dto.visitId);

    const defaultBatchId = String(dto.batchId ?? '').trim() || null;
    const normalized = rows.map((row, i) => {
      const content = String(row?.content ?? '').trim();
      if (!content) {
        throw new AppError(ErrorCode.INVALID_PARAM, `第 ${i + 1} 条病历正文不能为空`, 400);
      }
      return {
        content,
        contentRaw: row.contentRaw ?? row.raw ?? null,
        templateVersion: row.templateVersion ?? null,
        diagnosis: cleanText(row.diagnosis ?? dto.diagnosis),
        history: cleanText(row.history ?? dto.history),
        currentMedication: cleanText(row.currentMedication ?? dto.currentMedication),
        recordDate: normalizeRecordDate(row.recordDate),
        seqNo: normalizeSeqNo(row.seqNo),
        batchId: String(row.batchId ?? defaultBatchId ?? '').trim() || null,
      };
    });

    const db = getDb();
    const insert = db.prepare(
      `INSERT INTO medical_records
         (patient_id, user_id, visit_id, diagnosis, history, current_medication, content, content_raw,
          template_version, record_date, seq_no, batch_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertMany = db.transaction((list) =>
      list.map((row) =>
        Number(
          insert.run(
            dto.patientId,
            userId,
            visitId,
            row.diagnosis,
            row.history,
            row.currentMedication,
            row.content,
            row.contentRaw,
            row.templateVersion,
            row.recordDate,
            row.seqNo,
            row.batchId,
          ).lastInsertRowid,
        ),
      ),
    );
    const ids = insertMany(normalized);
    return ids.map((id) => this.get(userId, id));
  },

  /**
   * 保存病历到历史（含本次用药快照；兼容批量字段的单份保存）。
   * @param {number} userId
   * @param {{patientId:number, diagnosis?:string, history?:string, currentMedication?:string,
   *   content:string, contentRaw?:string, templateVersion?:string,
   *   recordDate?:string, seqNo?:number, batchId?:string}} dto
   * @returns {object}
   */
  save(userId, dto) {
    patientService.get(userId, dto.patientId); // 归属校验
    const visitId = visitService.resolveVisitId(userId, dto.patientId, dto.visitId);
    const currentMedication = String(dto.currentMedication ?? '').trim() || null;
    const recordDate = normalizeRecordDate(dto.recordDate);
    const seqNo = normalizeSeqNo(dto.seqNo);
    const batchId = String(dto.batchId ?? '').trim() || null;
    const info = getDb()
      .prepare(
        `INSERT INTO medical_records
           (patient_id, user_id, visit_id, diagnosis, history, current_medication, content, content_raw,
            template_version, record_date, seq_no, batch_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        dto.patientId,
        userId,
        visitId,
        dto.diagnosis ?? null,
        dto.history ?? null,
        currentMedication,
        dto.content,
        dto.contentRaw ?? dto.raw ?? null,
        dto.templateVersion ?? null,
        recordDate,
        seqNo,
        batchId,
      );
    return this.get(userId, Number(info.lastInsertRowid));
  },

  /**
   * 复制前保存并比对：同一患者历史中若已有相同归一化正文则跳过重复保存，
   * 并返回相似度 >= 80% 的历史病历，供前端提示风险。
   *
   * @param {number} userId
   * @param {object} dto 与 save 相同
   * @returns {{ record: object, created: boolean, matches: object[] }}
   */
  saveCopyWithSimilarityCheck(userId, dto) {
    const patient = patientService.get(userId, dto.patientId); // 归属校验
    const rows = getDb()
      .prepare(
        'SELECT * FROM medical_records WHERE patient_id = ? AND user_id = ? ORDER BY created_at DESC, id DESC',
      )
      .all(patient.id, userId);

    const targetNormalized = normalize(dto.content);
    const exact = rows.find((row) => normalize(row.content) === targetNormalized);

    const matches = rows
      .map((row) => ({
        id: row.id,
        seqNo: row.seq_no ?? null,
        recordDate: row.record_date ?? null,
        createdAt: row.created_at,
        diagnosis: row.diagnosis ?? null,
        similarity: similarityPercent(dto.content, row.content),
      }))
      .filter((item) => item.similarity >= 80)
      .sort((a, b) => b.similarity - a.similarity || b.id - a.id);

    // 已存在相同正文：只复用历史记录，不再重复插入
    if (exact) {
      return {
        record: this.get(userId, exact.id),
        created: false,
        matches,
      };
    }

    const record = this.save(userId, dto);
    return { record, created: true, matches };
  },

  /**
   * 病历历史列表（时间倒序）。
   * @param {number} userId
   * @param {number} patientId
   * @returns {object[]}
   */
  list(userId, patientId, visitId = null) {
    patientService.get(userId, patientId); // 归属校验
    const visitFilter = visitId !== null && visitId !== undefined && visitId !== '' ? ' AND visit_id = ?' : '';
    const params = visitFilter ? [patientId, userId, Number(visitId)] : [patientId, userId];
    const rows = getDb()
      .prepare(
        `SELECT * FROM medical_records WHERE patient_id = ? AND user_id = ?${visitFilter} ORDER BY created_at DESC, id DESC`,
      )
      .all(...params);
    return rows.map(toRecordBrief);
  },

  /**
   * 获取单条病历（归属校验）。
   * @param {number} userId
   * @param {number} id
   * @returns {object}
   */
  get(userId, id) {
    const row = getDb()
      .prepare('SELECT * FROM medical_records WHERE id = ? AND user_id = ?')
      .get(id, userId);
    if (!row) throw new AppError(ErrorCode.RECORD_NOT_FOUND, '病历不存在或无权访问', 404);
    return toRecord(row);
  },

  /**
   * 更新病历正文。
   * @param {number} userId
   * @param {number} id
   * @param {{content:string}} patch
   * @returns {object}
   */
  update(userId, id, patch) {
    this.get(userId, id); // 归属校验
    getDb()
      .prepare('UPDATE medical_records SET content = ? WHERE id = ? AND user_id = ?')
      .run(patch.content, id, userId);
    return this.get(userId, id);
  },

  /**
   * 删除病历。
   * @param {number} userId
   * @param {number} id
   */
  remove(userId, id) {
    const info = getDb()
      .prepare('DELETE FROM medical_records WHERE id = ? AND user_id = ?')
      .run(id, userId);
    if (info.changes === 0) {
      throw new AppError(ErrorCode.RECORD_NOT_FOUND, '病历不存在或无权访问', 404);
    }
  },
};

export default recordService;
