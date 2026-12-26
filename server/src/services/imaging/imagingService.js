/**
 * 影像报告服务。
 * 职责：拉取编排（RIS 查询 → 幂等入库）、本地列表/详情查询、单份与批量补正文、AI 编排所需的批量取数。
 *
 * 约定（与检验模块并列且互不依赖）：
 *  - RIS 故障只影响影像模块，绝不牵连检验与病历生成（本文件所有网络调用各自 try/catch）；
 *  - 空态用 5103、报告不存在/越权用 5110、单份正文失败用 5104（均为业务码，HTTP 200 的走空态约定）；
 *  - 日志只记 userId / patientId / reportId / 耗时 / 失败原因，**不记姓名、病历号、正文**。
 */
import crypto from 'node:crypto';
import { getDb } from '../../db/connection.js';
import { config } from '../../config/index.js';
import { AppError, ErrorCode } from '../../utils/errors.js';
import { now } from '../../utils/datetime.js';
import { logger } from '../../utils/logger.js';
import { patientService } from '../patientService.js';
import { visitService } from '../visitService.js';
import { risClient } from './risClient.js';

/**
 * 幂等键前缀。`row_key` **永远只有 `meta:` 一种形态，且写一次后不再变更**。
 *
 * 历史教训（QA 缺陷 D1）：曾设计成「取到正文后把 key 升级为 `req:<requisitionid>`」。
 * 但列表页拿不到 requisitionid（它只出现在取正文那一步返回的 ViewPDF URL 里），
 * 所以第二次拉取仍用 `meta:` 去匹配——已经变成 `req:` 的行永远匹配不上，必然新插一行。
 * 键一旦会变，任何"合并重复行"的补丁都只是止血；正确做法是让键**恒定**。
 */
const META_PREFIX = 'meta:';

/** 单次最多补拉的报告数（防止误传大量 id 把院内服务器打爆） */
const MAX_DETAIL_BATCH = 50;

/** 正文保护 UPSERT：本条为空时保留旧值，避免院内偶发空页冲掉已取到的正文 */
const UPSERT_SQL = `
INSERT INTO imaging_reports
  (patient_id, visit_id, row_key, requisition_id, exam_date, exam_type, body_part, exam_method, exam_dept,
   hospital_name, report_title, finding, impression, detail_status, detail_error,
   detail_fetched_at, fetched_at, source_url, raw_payload)
VALUES (@patient_id, @visit_id, @row_key, @requisition_id, @exam_date, @exam_type, @body_part, @exam_method, @exam_dept,
        @hospital_name, @report_title, @finding, @impression, @detail_status, @detail_error,
        @detail_fetched_at, @fetched_at, @source_url, @raw_payload)
ON CONFLICT(patient_id, row_key) DO UPDATE SET
  visit_id          = COALESCE(excluded.visit_id, imaging_reports.visit_id),
  requisition_id    = COALESCE(excluded.requisition_id, imaging_reports.requisition_id),
  exam_date         = excluded.exam_date,
  exam_type         = excluded.exam_type,
  body_part         = excluded.body_part,
  exam_method       = excluded.exam_method,
  exam_dept         = excluded.exam_dept,
  hospital_name     = excluded.hospital_name,
  report_title      = COALESCE(NULLIF(excluded.report_title, ''), imaging_reports.report_title),
  finding           = COALESCE(NULLIF(excluded.finding, ''), imaging_reports.finding),
  impression        = COALESCE(NULLIF(excluded.impression, ''), imaging_reports.impression),
  detail_status     = CASE WHEN excluded.detail_status = 'ok' OR imaging_reports.detail_status <> 'ok'
                           THEN excluded.detail_status ELSE imaging_reports.detail_status END,
  detail_error      = COALESCE(excluded.detail_error, imaging_reports.detail_error),
  detail_fetched_at = COALESCE(excluded.detail_fetched_at, imaging_reports.detail_fetched_at),
  fetched_at        = excluded.fetched_at,
  source_url        = COALESCE(excluded.source_url, imaging_reports.source_url),
  raw_payload       = COALESCE(excluded.raw_payload, imaging_reports.raw_payload)
`;

/** 文本归一（比较用）：去所有空白 */
function squeeze(value) {
  return String(value ?? '').replace(/\s+/g, '');
}

/** 是否已有正文 */
function hasBody(row) {
  return Boolean(String(row?.finding ?? '').trim() || String(row?.impression ?? '').trim());
}

/**
 * 取数据库行在「同元组」内的出现序号（`dupIndex`）。
 *
 * 表结构没有 `dupIndex` 列（它只参与 `row_key`），但 `_persist` 会把解析出的整行
 * 原文存进 `raw_payload`，其中就有 `dupIndex` —— 补正文时靠它区分
 * 「同日同类型同部位的两份检查」，否则单份取正文永远命中列表第一条（正文串份）。
 *
 * 两级取值，**绝不因取值失败让取正文失败**：
 *   1) `raw_payload.dupIndex`（正常路径，`_persist` 写入）；
 *   2) 兜底：按同元组兄弟行的 `id` 顺序推算（列表顺序 = 入库顺序，故 id 序即 dupIndex 序），
 *      覆盖「历史库 raw_payload 无该字段」的情况。
 *
 * @param {object} row 数据库行（snake_case）
 * @returns {number} 非负整数
 */
function dupIndexOf(row) {
  const raw = row?.raw_payload;
  if (raw) {
    try {
      const n = Number(JSON.parse(raw)?.dupIndex);
      if (Number.isInteger(n) && n >= 0) return n;
    } catch {
      /* 解析失败 → 走兄弟行推算 */
    }
  }
  try {
    const { c } = getDb()
      .prepare(
        `SELECT COUNT(*) AS c FROM imaging_reports
          WHERE patient_id = ?
            AND exam_date = ?
            AND COALESCE(exam_type, '')   = COALESCE(?, '')
            AND COALESCE(body_part, '')   = COALESCE(?, '')
            AND COALESCE(exam_method, '') = COALESCE(?, '')
            AND id < ?`,
      )
      .get(row.patient_id, row.exam_date, row.exam_type, row.body_part, row.exam_method, row.id);
    return Number.isInteger(c) && c >= 0 ? c : 0;
  } catch {
    return 0;
  }
}

/**
 * 列表元数据 → 幂等键 `meta:<sha1 前 16 位>`。
 *
 * 键的构成口径（顺序固定，改顺序等于全量换键，会重演 D1）：
 * `医院名 | patientId | 检查日期 | 类型 | 部位 | 方法 | 科室 | dupIndex`
 *
 * - `dupIndex` 是**同一元组内**的出现序号（见 risListParser.parseRows），用来区分
 *   「同日同类型同部位」的两次检查；**不能用全局行号**，否则院内增删一条报告
 *   会让其后所有键整体漂移（QA 缺陷 D3）；
 * - 不含 `requisitionid`：列表页拿不到它，且**取正文也不会把键改掉**（这是 D1 的根因）。
 *
 * @param {object} row 解析后的列表行
 * @param {number} patientId 数据库患者 id
 * @returns {string}
 */
function metaRowKey(row, patientId) {
  const parts = [
    row.hospitalName,
    patientId,
    row.examDate,
    row.examType,
    row.bodyPart,
    row.examMethod,
    row.examDept,
    row.dupIndex ?? 0,
  ].map((v) => String(v ?? '').trim());
  const hash = crypto.createHash('sha1').update(parts.join('|')).digest('hex');
  return `${META_PREFIX}${hash.slice(0, 16)}`;
}

/** 数据库行 → 列表简要对象 */
function toBrief(row, analyzedIds) {
  return {
    id: row.id,
    patientId: row.patient_id,
    visitId: row.visit_id ?? null,
    examDate: row.exam_date,
    examType: row.exam_type,
    bodyPart: row.body_part,
    examMethod: row.exam_method,
    examDept: row.exam_dept,
    reportTitle: row.report_title,
    detailStatus: row.detail_status,
    hasAnalysis: analyzedIds.has(row.id),
    fetchedAt: row.fetched_at,
  };
}

/** 数据库行 → 详情对象（含正文） */
function toDetail(row) {
  return {
    id: row.id,
    patientId: row.patient_id,
    visitId: row.visit_id ?? null,
    examDate: row.exam_date,
    examType: row.exam_type,
    bodyPart: row.body_part,
    examMethod: row.exam_method,
    examDept: row.exam_dept,
    hospitalName: row.hospital_name,
    reportTitle: row.report_title,
    requisitionId: row.requisition_id,
    finding: row.finding,
    impression: row.impression,
    detailStatus: row.detail_status,
    detailError: row.detail_error,
    detailFetchedAt: row.detail_fetched_at,
    fetchedAt: row.fetched_at,
    sourceUrl: row.source_url,
    rawPayload: row.raw_payload,
  };
}

/** 查询范围文案（用于空态 message） */
function rangeText(startDate, endDate) {
  if (startDate && endDate) return `${startDate} ~ ${endDate}`;
  if (startDate) return `${startDate} 起`;
  if (endDate) return `截至 ${endDate}`;
  return '不限日期';
}

/**
 * 在院内列表里定位本地这一行（用于补正文时取 `ctlIndex`）。
 *
 * 定位分两步，缺一不可：
 *   1) **元组过滤**：检查日期 + 类型 + 部位 + 方法（列表能稳定给到的全部字段）；
 *   2) **组内序号**：`wantDup` 指定要同元组里的第几条（对应 `risListParser` 算出的 `dupIndex`）。
 *
 * 为什么第 2 步必须按 `wantDup` 而不是「取第一个未认领的」：
 * 单份取正文（`ensureDetail`）每次只传 1 个目标，`used` 集合每次都是空的 ——
 * 若只认「第一个未认领」，则「同日同类型同部位」的第二份必然命中最前面那条 tr，
 * 把第一份的申请单号与正文写到第二份上（医疗数据串份）。批量路径下 `used` 也不够用：
 * 并发 worker 谁先跑谁拿第一条，两行归属随机互换。
 *
 * `used` 保留为**并发兜底**：`wantDup` 那条已被本轮认领时顺延到下一个未认领行，
 * 避免同一批量任务里两份报告抢同一条 tr。
 *
 * 导出仅供单元测试使用（生产调用方在 `_fetchDetails` 内部）。
 *
 * @param {Array<object>} rows risClient.query 返回的行
 * @param {object} target 数据库行
 * @param {Set<number>} [used] 已认领的 ctlIndex 集合
 * @param {number} [wantDup] 目标在同元组内的序号（来自 `raw_payload.dupIndex`）
 * @returns {object|null}
 */
export function matchListRow(rows, target, used = null, wantDup = 0) {
  const wanted = {
    examDate: squeeze(target.exam_date),
    examType: squeeze(target.exam_type),
    bodyPart: squeeze(target.body_part),
    examMethod: squeeze(target.exam_method),
  };
  const isFree = (r) => !(used && used.has(r.ctlIndex));
  const candidates = (rows || []).filter(
    (r) =>
      squeeze(r.examDate) === wanted.examDate &&
      squeeze(r.examType) === wanted.examType &&
      squeeze(r.bodyPart) === wanted.bodyPart &&
      squeeze(r.examMethod) === wanted.examMethod,
  );
  if (!candidates.length) return null;

  const dup = Number.isInteger(wantDup) && wantDup >= 0 ? wantDup : 0;
  const byDup = candidates.find(
    (r) => (Number.isInteger(r.dupIndex) ? r.dupIndex : 0) === dup && isFree(r),
  );
  if (byDup) return byDup;

  // 兜底：目标序号那条已被认领（并发/同一批次里重复目标）→ 顺延到下一个未认领的同元组行
  return candidates.find(isFree) || null;
}

/** 需要补正文：未取过、取失败、或取过但正文为空 */
function needsDetail(row) {
  return row.detail_status !== 'ok' || !hasBody(row);
}

export const imagingService = {
  /**
   * 拉取某患者的影像列表并入库（幂等 UPSERT）。
   *
   * @param {number} userId
   * @param {{patientId:number, force?:boolean, startDate?:string, endDate?:string}} dto
   * @returns {Promise<{reports:object[], fetchedAt:string, cached:boolean, savedCount:number,
   *   totalCount:number|null, parsedCount:number, warnings:string[]}>}
   */
  async fetchReports(userId, { patientId, force = true, startDate, endDate, visitId } = {}) {
    const patient = patientService.get(userId, patientId); // 归属校验
    const visit = visitService.resolveVisit(userId, patientId, visitId);
    const attachVisitId = visit ? visit.id : null;
    // 显式指定住院时，默认按该次住院的入院日 ~ 出院日（在院则今天）查询
    let queryStart = startDate;
    let queryEnd = endDate;
    if (visit && visitId && !queryStart && !queryEnd) {
      queryStart = visit.admissionTime.slice(0, 10);
      queryEnd = (visit.dischargeTime || now()).slice(0, 10);
    }
    const startedAt = Date.now();

    // 缓存命中：force=false 且本地已有数据时直接返回，不再打扰院内系统
    if (force === false) {
      const cached = this.listReports(userId, patientId, attachVisitId);
      if (cached.length > 0) {
        return {
          reports: cached,
          fetchedAt: cached[0].fetchedAt || now(),
          cached: true,
          savedCount: 0,
          totalCount: null,
          parsedCount: cached.length,
          warnings: [],
        };
      }
    }

    const result = await risClient.query({
      medicalRecordNo: patient.medicalRecordNo,
      startDate: queryStart,
      endDate: queryEnd,
    });
    const warnings = [...(result.warnings || [])];

    if (!result.rows.length) {
      throw new AppError(
        ErrorCode.IMAGING_NO_DATA,
        `该患者暂无影像检查记录（查询范围：${rangeText(queryStart, queryEnd)}）`,
        200,
      );
    }
    if (result.totalCount !== null && result.rows.length < result.totalCount) {
      // 不静默丢弃：条数不一致必须让医生看到（PRD §5.2）
      warnings.push(`本次解析 ${result.rows.length}/${result.totalCount} 条，可能有遗漏`);
    }

    // 只记录院内查询页地址（不含任何患者信息）；单份正文的 source_url 由 _applyDetail 回填
    const savedCount = this._persist(patient.id, result.rows, null, attachVisitId);
    logger.info(
      `用户 ${userId} 患者 ${patient.id} 拉取影像报告：解析 ${result.rows.length} 条、入库 ${savedCount} 条、` +
        `耗时 ${Date.now() - startedAt}ms`,
    );

    return {
      reports: this.listReports(userId, patientId, attachVisitId),
      fetchedAt: now(),
      cached: false,
      savedCount,
      totalCount: result.totalCount,
      parsedCount: result.rows.length,
      warnings,
    };
  },

  /**
   * 手输病历号临时预览（**不入库、不返回正文**）。
   *
   * 为什么必须"只看不存"：把他人影像报告写进当前患者档案属医疗数据串档，
   * 风险远大于便利性（PRD 假设 A1）。前端也不会把预览行 id 传给任何分析接口。
   *
   * @param {{medicalRecordNo:string, startDate?:string, endDate?:string}} dto
   * @returns {Promise<{medicalRecordNo:string, rows:object[], totalCount:number|null,
   *   parsedCount:number, warnings:string[]}>}
   */
  async preview({ medicalRecordNo, startDate, endDate } = {}) {
    const result = await risClient.query({ medicalRecordNo, startDate, endDate });
    const warnings = [...(result.warnings || [])];

    if (!result.rows.length) {
      throw new AppError(
        ErrorCode.IMAGING_NO_DATA,
        `该病历号暂无影像检查记录（查询范围：${rangeText(startDate, endDate)}）`,
        200,
      );
    }
    if (result.totalCount !== null && result.rows.length < result.totalCount) {
      warnings.push(`本次解析 ${result.rows.length}/${result.totalCount} 条，可能有遗漏`);
    }

    return {
      medicalRecordNo,
      rows: result.rows.map((row) => ({
        examDate: row.examDate,
        examType: row.examType,
        bodyPart: row.bodyPart,
        examMethod: row.examMethod,
        examDept: row.examDept,
        detailStatus: 'pending',
      })),
      totalCount: result.totalCount,
      parsedCount: result.rows.length,
      warnings,
    };
  },

  /**
   * 本地报告列表（检查日期倒序，同日期按 id 倒序）。
   * @param {number} userId
   * @param {number} patientId
   * @returns {object[]}
   */
  listReports(userId, patientId, visitId = null) {
    patientService.get(userId, patientId); // 归属校验
    const db = getDb();
    const visitFilter = visitId !== null && visitId !== undefined && visitId !== '' ? ' AND visit_id = ?' : '';
    const params = visitFilter ? [patientId, Number(visitId)] : [patientId];
    const rows = db
      .prepare(
        `SELECT * FROM imaging_reports
          WHERE patient_id = ?${visitFilter}
          ORDER BY exam_date DESC, id DESC`,
      )
      .all(...params);

    // hasAnalysis：精确到「这份报告被哪条影像分析引用过」。
    // 实现上把该患者的影像分析 report_ids 读出来在 JS 里展开成集合，避免依赖 SQLite JSON1（json_each）。
    const analyzedIds = new Set();
    const analyses = db
      .prepare(
        `SELECT report_ids FROM ai_analyses
          WHERE patient_id = ? AND analysis_type LIKE 'imaging_%'`,
      )
      .all(patientId);
    for (const analysis of analyses) {
      try {
        const ids = JSON.parse(analysis.report_ids || '[]');
        if (Array.isArray(ids)) ids.forEach((id) => analyzedIds.add(Number(id)));
      } catch {
        // report_ids 损坏不影响列表展示，忽略
      }
    }
    return rows.map((row) => toBrief(row, analyzedIds));
  },

  /**
   * 该患者的影像报告总数（供 AI 综合评估的覆盖说明使用）。
   * @param {number} userId
   * @param {number} patientId
   * @returns {number}
   */
  countReports(userId, patientId) {
    patientService.get(userId, patientId); // 归属校验
    return getDb()
      .prepare('SELECT COUNT(*) AS c FROM imaging_reports WHERE patient_id = ?')
      .get(patientId).c;
  },

  /**
   * 单份详情（含正文），越权/不存在抛 5110。
   * @param {number} userId
   * @param {number} reportId
   * @returns {object}
   */
  getReport(userId, reportId) {
    return toDetail(this._getRow(userId, reportId));
  },

  /**
   * 补拉单份正文（幂等：已 ok 且有正文时直接返回，不重复请求院内）。
   *
   * 失败时抛 5104（HTTP 200）并携带 `{reportId, detailStatus:'failed', error}`，
   * 让前端能原地标红并提供「重试」，同时不影响列表与其他报告。
   *
   * @param {number} userId
   * @param {number} reportId
   * @returns {Promise<object>} 详情
   */
  async ensureDetail(userId, reportId) {
    const row = this._getRow(userId, reportId);
    if (row.detail_status === 'ok' && hasBody(row)) {
      return toDetail(row);
    }

    const patient = patientService.get(userId, row.patient_id);
    const { failed, errors } = await this._fetchDetails(patient, [row]);
    if (failed.includes(reportId)) {
      const reason = errors[reportId] || '未知原因';
      throw new AppError(
        ErrorCode.IMAGING_DETAIL_FAILED,
        `该份报告正文获取失败：${reason}`,
        200,
        { reportId, detailStatus: 'failed', error: reason },
      );
    }
    return this.getReport(userId, reportId);
  },

  /**
   * 批量补正文（供 AI 综合评估内联调用）。
   *
   * 只对「未取过 / 取失败 / 正文为空」的项发起请求；单份失败静默跳过（记 failed 名单），
   * 并发度取 `IMAGING_DETAIL_CONCURRENCY`（默认 1 = 串行，避免给院内服务器加压）。
   *
   * @param {number} userId
   * @param {number} patientId
   * @param {number[]} reportIds
   * @param {{max?:number}} [options]
   * @returns {Promise<{ready:object[], failed:number[], fetched:number}>}
   */
  async ensureDetails(userId, patientId, reportIds, { max } = {}) {
    const patient = patientService.get(userId, patientId); // 归属校验
    const limit = Math.max(1, Number(max) || config.imagingSummaryMaxReports);
    // 补正文的判定与站内定位都要用「数据库行」（snake_case）：getReportsByIds 返回的是对外 camelCase 对象
    const rows = this._rowsByIds(patientId, reportIds).slice(0, limit);
    const targets = rows.filter(needsDetail);
    if (!targets.length) return { ready: [], failed: [], fetched: 0 };

    const outcome = await this._fetchDetails(patient, targets);
    const ready = targets
      .filter((row) => !outcome.failed.includes(row.id))
      .map((row) => this.getReport(userId, row.id));
    return { ready, failed: outcome.failed, fetched: outcome.fetched };
  },

  /**
   * 按患者归属批量取报告（对外 camelCase，越权 id 直接忽略，不报错）。
   * @param {number} userId
   * @param {number} patientId
   * @param {number[]} reportIds
   * @returns {object[]} 按 exam_date DESC, id DESC 排序
   */
  getReportsByIds(userId, patientId, reportIds) {
    patientService.get(userId, patientId); // 归属校验
    return this._rowsByIds(patientId, reportIds).map(toDetail);
  },

  /**
   * 批量取数据库行（内部用，snake_case）。
   * 排序 `exam_date DESC, id DESC`：AI 综合评估按这个顺序截断，保证「取最近 N 份」稳定可预期。
   * @param {number} patientId
   * @param {number[]} reportIds
   * @returns {object[]}
   */
  _rowsByIds(patientId, reportIds) {
    const ids = (reportIds || [])
      .map((n) => Number(n))
      .filter((n) => Number.isInteger(n) && n > 0)
      .slice(0, MAX_DETAIL_BATCH);
    if (!ids.length) return [];
    const placeholders = ids.map(() => '?').join(',');
    return getDb()
      .prepare(
        `SELECT * FROM imaging_reports
          WHERE patient_id = ? AND id IN (${placeholders})
          ORDER BY exam_date DESC, id DESC`,
      )
      .all(patientId, ...ids);
  },

  /**
   * 解析结果入库（事务内逐行 UPSERT(patient_id, row_key)）。
   *
   * 能直接 UPSERT 的前提是**键恒定**：`row_key` 只由列表元数据派生，取正文不会改它，
   * 因此「同一份列表再拉一次」必然命中同一个键 → 走 UPDATE，不可能新增行。
   *
   * 正文保护：新增行 `detail_status='pending'`；已存在的行只有在本次为 `ok` 时才改写状态，
   * 且 `finding` / `impression` 走 `COALESCE(NULLIF(...))`，空结果不会冲掉已有正文。
   *
   * @param {number} patientId
   * @param {object[]} rows 解析后的列表行
   * @param {string} [sourceUrl]
   * @returns {number} 命中行数（新增 + 更新）
   */
  _persist(patientId, rows, sourceUrl, visitId = null) {
    const db = getDb();
    const stmt = db.prepare(UPSERT_SQL);
    const fetchedAt = now();

    const tx = db.transaction((list) => {
      let count = 0;
      for (const row of list || []) {
        if (!row || !row.examDate) continue;
        stmt.run({
          patient_id: patientId,
          visit_id: visitId,
          row_key: metaRowKey(row, patientId),
          requisition_id: null,
          exam_date: row.examDate,
          exam_type: row.examType || null,
          body_part: row.bodyPart || null,
          exam_method: row.examMethod || null,
          exam_dept: row.examDept || null,
          hospital_name: row.hospitalName || null,
          report_title: null,
          finding: null,
          impression: null,
          detail_status: 'pending',
          detail_error: null,
          detail_fetched_at: null,
          fetched_at: fetchedAt,
          source_url: sourceUrl || null,
          raw_payload: JSON.stringify(row),
        });
        count += 1;
      }
      return count;
    });

    return tx(rows);
  },

  /**
   * 回写正文。
   *
   * **不得修改 `row_key`**——`requisition_id` 只是信息列（普通索引），不参与唯一键。
   * 早期实现把键升级为 `req:<id>` 并配一套「判重 → 合并 → 删重复行」的事务，
   * 那正是 D1 的成因；键恒定之后这套逻辑既无必要，也是额外风险源，已删除。
   *
   * 正文为空时保留旧值（`COALESCE(NULLIF(...))`）；`detail_status` 无论正文是否为空都记 ok——
   * 「取到了但院内为空」与「没取」必须能区分（RI-04）。
   *
   * @param {number} reportId
   * @param {{requisitionId?:string|null, title?:string, finding?:string, impression?:string, sourceUrl?:string}} result
   * @returns {number} 报告 id（键恒定后恒为入参 id）
   */
  _applyDetail(reportId, result = {}) {
    const requisitionId = result.requisitionId ? String(result.requisitionId).trim() || null : null;
    const info = getDb()
      .prepare(
        `UPDATE imaging_reports SET
           requisition_id    = COALESCE(?, requisition_id),
           report_title      = COALESCE(NULLIF(?, ''), report_title),
           finding           = COALESCE(NULLIF(?, ''), finding),
           impression        = COALESCE(NULLIF(?, ''), impression),
           detail_status     = 'ok',
           detail_error      = NULL,
           detail_fetched_at = ?,
           source_url        = COALESCE(?, source_url)
         WHERE id = ?`,
      )
      .run(
        requisitionId,
        String(result.title ?? '').trim(),
        String(result.finding ?? '').trim(),
        String(result.impression ?? '').trim(),
        now(),
        result.sourceUrl ? String(result.sourceUrl) : null,
        reportId,
      );

    if (info.changes === 0) {
      throw new AppError(ErrorCode.IMAGING_REPORT_NOT_FOUND, '影像报告不存在', 404);
    }
    return reportId;
  },

  /**
   * 批量取正文（内部实现）：建一次会话，按配置并发度串/并行取。
   *
   * 会话建立失败（RIS 不可达等）时不抛错，而是把所有待取行统一记 `failed`，
   * 由调用方决定是抛 5104 还是跳过——单份失败绝不能影响列表与其余报告。
   *
   * @param {object} patient
   * @param {object[]} targets 数据库行
   * @returns {Promise<{fetched:number, failed:number[], errors:Record<number,string>}>}
   */
  async _fetchDetails(patient, targets) {
    const list = (targets || []).slice(0, MAX_DETAIL_BATCH);
    const failed = [];
    const errors = {};
    if (!list.length) return { fetched: 0, failed, errors };

    let queried;
    try {
      queried = await risClient.query({ medicalRecordNo: patient.medicalRecordNo });
    } catch (err) {
      const reason = err?.message || 'RIS 会话建立失败';
      for (const row of list) {
        this._markFailed(row.id, reason);
        failed.push(row.id);
        errors[row.id] = reason;
      }
      return { fetched: 0, failed, errors };
    }

    const concurrency = Math.max(1, Math.min(5, Number(config.imagingDetailConcurrency) || 1));
    let cursor = 0;
    let fetched = 0;
    /**
     * 已被认领的院内列表行 —— **并发兜底**，不是主判据。
     * 主判据是每行自己的 `dupIndex`（见 matchListRow）：单份路径每次 `used` 都是空的，
     * 只靠集合排他会让「同元组第二份」永远命中第一条 tr（正文串份）。
     */
    const usedCtl = new Set();

    /** 单个 worker：不断领取下一份，直到队列空 */
    const worker = async () => {
      while (cursor < list.length) {
        const row = list[cursor];
        cursor += 1;
        // 匹配与占位在同一段同步代码里完成，多 worker 并发也不会重复认领同一行
        const matched = matchListRow(queried.rows, row, usedCtl, dupIndexOf(row));
        if (!matched) {
          const reason = '院内列表未找到该份报告（可能已撤回或已删除）';
          this._markFailed(row.id, reason);
          failed.push(row.id);
          errors[row.id] = reason;
          continue;
        }
        usedCtl.add(matched.ctlIndex);
        // eslint-disable-next-line no-await-in-loop
        const result = await risClient.fetchReport({
          session: queried.session,
          ctlIndex: matched.ctlIndex,
        });
        if (!result.ok) {
          const reason = result.error || '取报告正文失败';
          this._markFailed(row.id, reason);
          failed.push(row.id);
          errors[row.id] = reason;
          continue;
        }
        this._applyDetail(row.id, result);
        fetched += 1;
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, () => worker()));
    logger.info(
      `影像正文补拉（patientId=${patient.id}）：目标 ${list.length} 份、成功 ${fetched} 份、失败 ${failed.length} 份`,
    );
    return { fetched, failed, errors };
  },

  /**
   * 记一次正文获取失败（**不改正文**，避免空串覆盖已取到的内容）。
   * 调用方只会对「没有正文 / 未取过」的行调用，故这里直接改写状态即可。
   * @param {number} reportId
   * @param {string} reason
   */
  _markFailed(reportId, reason) {
    getDb()
      .prepare(
        `UPDATE imaging_reports SET detail_status = 'failed', detail_error = ?
          WHERE id = ?`,
      )
      .run(String(reason ?? '').slice(0, 500), reportId);
  },

  /**
   * 取数据库行（含归属校验），越权/不存在抛 5110。
   * @param {number} userId
   * @param {number} reportId
   * @returns {object}
   */
  _getRow(userId, reportId) {
    const row = getDb()
      .prepare(
        `SELECT r.* FROM imaging_reports r
           JOIN patients p ON p.id = r.patient_id
          WHERE r.id = ? AND p.user_id = ?`,
      )
      .get(reportId, userId);
    if (!row) {
      throw new AppError(ErrorCode.IMAGING_REPORT_NOT_FOUND, '影像报告不存在或无权访问', 404);
    }
    return row;
  },
};

export default imagingService;
