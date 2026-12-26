/**
 * 检验服务。
 * 职责：检验拉取编排（http / manual 两通道）、时间边界校验、缓存与 force 刷新、解析入库、手工录入、查询。
 * 说明：原 browser（Playwright 模拟页面操作）通道已下线——实测拉取恒为空、稳定性不可接受。
 * 约定：严禁伪造数据；空态返回 5003、页面不可达 5001、解析失败 5002、时间越界 5004。
 */
import { getDb } from '../db/connection.js';
import { config } from '../config/index.js';
import { AppError, ErrorCode } from '../utils/errors.js';
import { now, parseDateTime, endOfDay } from '../utils/datetime.js';
import { patientService } from './patientService.js';
import { visitService } from './visitService.js';
import { getAdapter } from './lab/adapters/index.js';
import { manualAdapter } from './lab/adapters/manualAdapter.js';
import { logger } from '../utils/logger.js';

/** 报告行 → 简要对象 */
function toBrief(row) {
  return {
    id: row.id,
    patientId: row.patient_id,
    visitId: row.visit_id ?? null,
    reportTime: row.report_time,
    reportNo: row.report_no,
    reportType: row.report_type,
    fetchedAt: row.fetched_at,
    itemCount: row.item_count ?? 0,
    abnormalCount: row.abnormal_count ?? 0,
  };
}

/** 指标行 → 对外对象 */
function toItem(row) {
  return {
    id: row.id,
    itemName: row.item_name,
    itemKey: row.item_key,
    resultValue: row.result_value,
    numericValue: row.numeric_value,
    unit: row.unit,
    refRange: row.ref_range,
    abnormalFlag: row.abnormal_flag,
  };
}

export const labService = {
  /**
   * 校验并返回合法查询区间。
   * 下界 ≥ 入院时间；上界 ≤ 当天 23:59:59；越界抛 5004。
   * @param {string} admissionTime 'YYYY-MM-DD HH:mm:ss'
   * @param {string} [nowStr] 当前时间
   * @param {{startTime?:string, endTime?:string}} [requested]
   * @returns {{startTime:string, endTime:string}}
   */
  validateTimeRange(admissionTime, nowStr, requested = {}) {
    const upper = endOfDay(nowStr || now());
    const startRaw = requested.startTime ?? admissionTime;
    const endRaw = requested.endTime ?? upper;

    const start = parseDateTime(startRaw);
    const end = parseDateTime(endRaw);
    if (!start || !end) {
      throw new AppError(ErrorCode.LAB_TIME_OUT_OF_RANGE, '查询时间格式非法', 400);
    }
    if (start < admissionTime) {
      throw new AppError(
        ErrorCode.LAB_TIME_OUT_OF_RANGE,
        `查询起始时间早于入院时间（${admissionTime}）`,
        400,
      );
    }
    if (end > upper) {
      throw new AppError(
        ErrorCode.LAB_TIME_OUT_OF_RANGE,
        `查询结束时间晚于当天 23:59:59（${upper}）`,
        400,
      );
    }
    if (start > end) {
      throw new AppError(ErrorCode.LAB_TIME_OUT_OF_RANGE, '查询起始时间晚于结束时间', 400);
    }
    return { startTime: start, endTime: end };
  },

  /**
   * 拉取检验报告（多通道编排 + 自动降级 + 缓存）。
   * mode:
   *  - auto / http（默认）：走院内接口（复刻浏览器 XHR）；auto 与 http 等价（browser 通道已下线）。
   *  - manual：手工录入通道（需携带 rawText）。
   *  通道可用但无数据(5003)视为终态，不降级。
   * 返回值含 channelUsed：实际产出数据的通道（缓存命中为 'cache'）。
   * @param {number} userId
   * @param {number} patientId
   * @param {boolean} [force=false]
   * @param {{startTime?:string, endTime?:string, mode?:string, rawText?:string, reportTime?:string, reportType?:string, reportNo?:string}} [options]
   * @returns {Promise<{reports:object[], fetchedAt:string, mode:string, channelUsed:string, cached:boolean}>}
   */
  async fetchReports(userId, patientId, force = false, options = {}) {
    const patient = patientService.get(userId, patientId); // 归属校验
    const visit = visitService.resolveVisit(userId, patientId, options.visitId);
    const baseAdmission = visit ? visit.admissionTime : patient.admissionTime;
    const range = this.validateTimeRange(baseAdmission, now(), {
      startTime: options.startTime ?? (visit ? visit.admissionTime : undefined),
      endTime: options.endTime ?? (visit && visit.dischargeTime ? visit.dischargeTime : undefined),
    });
    const visitId = visit ? visit.id : null;
    const mode = String(options.mode || config.labFetchMode).toLowerCase();

    // 缓存命中（非 force 且已存在报告）
    const cached = this.listReports(userId, patientId, visitId);
    if (!force && cached.length > 0) {
      return {
        reports: cached,
        fetchedAt: cached[0].fetchedAt || now(),
        mode,
        channelUsed: 'cache',
        cached: true,
      };
    }

    // manual 通道：引导使用手工录入端点（若携带 rawText 则直接解析入库）
    if (mode === 'manual') {
      return this._fetchManual(userId, patient, range, options, mode, visitId);
    }

    // browser 通道已下线：旧客户端若仍传 browser，一律按 http 处理（不让旧调用直接失败）
    if (mode === 'browser') {
      logger.warn('请求了已下线的 browser 通道，已自动改用 http 通道');
    }

    // 只剩 http 一个自动通道：不再有降级链，失败即上抛（空态 5003 / 不可达 5001 / 解析失败 5002）
    try {
      const parsed = await this._fetchByChannel('http', patient, range);
      if (!Array.isArray(parsed) || parsed.length === 0) {
        // 通道可用但无数据：终态空态
        throw new AppError(ErrorCode.LAB_NO_DATA, '查询区间内未查询到检验数据', 200);
      }
      const savedCount = this._persist(patient.id, parsed, config.labPageUrl, visitId);
      logger.info(`用户 ${userId} 患者 ${patientId} 拉取检验：mode=${mode} channel=http 入库 ${savedCount} 份`);
      return {
        reports: this.listReports(userId, patientId, visitId),
        fetchedAt: now(),
        mode,
        channelUsed: 'http',
        cached: false,
        savedCount,
      };
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(
        ErrorCode.LAB_PAGE_UNREACHABLE,
        `检验拉取失败：${err?.message || '未知错误'}。可稍后重试，或使用「手工录入检验结果」。`,
        502,
      );
    }
  },

  /**
   * 经指定通道拉取（不解空态/不入库）。
   * @param {'http'|'manual'} channel
   * @param {object} patient
   * @param {{startTime:string, endTime:string}} range
   * @returns {Promise<Array<object>>}
   */
  _fetchByChannel(channel, patient, range) {
    const adapter = getAdapter(channel);
    return adapter.fetchLabReports({
      medicalRecordNo: patient.medicalRecordNo,
      startTime: range.startTime,
      endTime: range.endTime,
    });
  },

  /**
   * manual 通道：解析并入库（供 fetchReports 与前端引导复用）。
   * @param {number} userId
   * @param {object} patient
   * @param {{startTime:string, endTime:string}} range
   * @param {object} options
   * @param {string} mode
   * @returns {object}
   */
  _fetchManual(userId, patient, range, options, mode, visitId = null) {
    if (!options.rawText) {
      throw new AppError(
        ErrorCode.INVALID_PARAM,
        '当前为 manual 通道，请使用「手工录入检验结果」接口（POST /api/labs/manual）',
        400,
      );
    }
    const parsed = manualAdapter.parse(options.rawText, {
      reportTime: options.reportTime || range.startTime,
      reportType: options.reportType,
      reportNo: options.reportNo,
      sourceUrl: 'manual',
    });
    if (!parsed.length) {
      throw new AppError(ErrorCode.LAB_PARSE_FAILED, '未解析到任何检验指标', 422);
    }
    const savedCount = this._persist(patient.id, parsed, 'manual', visitId);
    return {
      reports: this.listReports(userId, patient.id, visitId),
      fetchedAt: now(),
      mode,
      channelUsed: 'manual',
      cached: false,
      savedCount,
    };
  },

  /**
   * 手工录入检验结果（manual 通道）。
   * @param {number} userId
   * @param {{patientId:number, rawText:string, reportTime:string, reportType?:string, reportNo?:string}} dto
   * @returns {object} 最近一份报告详情
   */
  saveManual(userId, dto) {
    const patient = patientService.get(userId, dto.patientId); // 归属校验
    const reportTime = parseDateTime(dto.reportTime);
    if (!reportTime) {
      throw new AppError(ErrorCode.INVALID_PARAM, 'reportTime 格式非法（应为 YYYY-MM-DD HH:mm:ss）', 400);
    }
    const parsed = manualAdapter.parse(dto.rawText, {
      reportTime,
      reportType: dto.reportType,
      reportNo: dto.reportNo,
      sourceUrl: 'manual',
    });
    if (!parsed.length) {
      throw new AppError(ErrorCode.LAB_PARSE_FAILED, '未解析到任何检验指标', 422);
    }
    const visitId = visitService.resolveVisitId(userId, patient.id, dto.visitId);
    this._persist(patient.id, parsed, 'manual', visitId);
    const list = this.listReports(userId, patient.id, visitId);
    if (!list.length) {
      throw new AppError(ErrorCode.LAB_PARSE_FAILED, '手工录入未产生有效报告', 422);
    }
    return this.getReport(userId, list[0].id);
  },

  /**
   * 报告简要列表（时间倒序，含指标数与异常项数）。
   * @param {number} userId
   * @param {number} patientId
   * @returns {object[]}
   */
  listReports(userId, patientId, visitId = null) {
    patientService.get(userId, patientId); // 归属校验
    const visitFilter = visitId !== null && visitId !== undefined && visitId !== '' ? ' AND r.visit_id = ?' : '';
    const params = visitFilter ? [patientId, Number(visitId)] : [patientId];
    const rows = getDb()
      .prepare(
        `SELECT r.*,
                (SELECT COUNT(*) FROM lab_items i WHERE i.report_id = r.id) AS item_count,
                (SELECT COUNT(*) FROM lab_items i WHERE i.report_id = r.id AND i.abnormal_flag <> 'N') AS abnormal_count
         FROM lab_reports r
         WHERE r.patient_id = ?${visitFilter}
         ORDER BY r.report_time DESC, r.id DESC`,
      )
      .all(...params);
    return rows.map(toBrief);
  },

  /**
   * 报告详情（含指标），越权/不存在抛 5010。
   * @param {number} userId
   * @param {number} reportId
   * @returns {object}
   */
  getReport(userId, reportId) {
    const db = getDb();
    const row = db
      .prepare(
        `SELECT r.* FROM lab_reports r
         JOIN patients p ON p.id = r.patient_id
         WHERE r.id = ? AND p.user_id = ?`,
      )
      .get(reportId, userId);
    if (!row) {
      throw new AppError(ErrorCode.LAB_REPORT_NOT_FOUND, '检验报告不存在或无权访问', 404);
    }
    const items = db
      .prepare('SELECT * FROM lab_items WHERE report_id = ? ORDER BY id ASC')
      .all(reportId);
    return {
      id: row.id,
      patientId: row.patient_id,
      visitId: row.visit_id ?? null,
      reportTime: row.report_time,
      reportNo: row.report_no,
      reportType: row.report_type,
      fetchedAt: row.fetched_at,
      sourceUrl: row.source_url,
      rawPayload: row.raw_payload,
      items: items.map(toItem),
    };
  },

  /**
   * 按患者归属批量获取报告详情（供趋势服务/分析服务使用）。
   * @param {number} userId
   * @param {number} patientId
   * @param {number[]} reportIds
   * @returns {object[]} 详情数组（按 reportTime 升序）
   */
  getReportsByIds(userId, patientId, reportIds) {
    patientService.get(userId, patientId); // 归属校验
    const ids = (reportIds || []).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0);
    if (!ids.length) return [];
    const placeholders = ids.map(() => '?').join(',');
    const rows = getDb()
      .prepare(
        `SELECT r.* FROM lab_reports r
         WHERE r.patient_id = ? AND r.id IN (${placeholders})
         ORDER BY r.report_time ASC, r.id ASC`,
      )
      .all(patientId, ...ids);
    return rows.map((row) => ({
      id: row.id,
      patientId: row.patient_id,
      reportTime: row.report_time,
      reportNo: row.report_no,
      reportType: row.report_type,
      items: getDb()
        .prepare('SELECT * FROM lab_items WHERE report_id = ? ORDER BY id ASC')
        .all(row.id)
        .map(toItem),
    }));
  },

  /**
   * 解析结果入库（事务：UPSERT 报告 + 重建指标）。
   *
   * 去重键分两级（保证「重复拉取幂等」，且能自动修复历史数据）：
   *  ① 精确键 (patient_id, report_time, report_no) —— 完全一致，直接复用该行。
   *  ② 同日键 (patient_id, date(report_time), report_no, report_type) —— 同一份报告但
   *     `report_time` 精度变了（历史遗留：早期只取到日期，值为 00:00:00），此时**就地更新
   *     report_time**，而不是插入新行。
   *     背景：院内列表接口的 RECEIVEDATE 只到「天」，真实时刻在 CHECKTIME。修正字段映射后
   *     同一份报告的 report_time 会从 `YYYY-MM-DD 00:00:00` 变为带时刻的值；若只按精确键匹配，
   *     重复拉取会把每份报告都插成两条（旧 00:00:00 + 新带时刻），故必须做同日归并。
   * @param {number} patientId
   * @param {object[]} reports
   * @param {string} sourceUrl
   * @returns {number} 入库报告数
   */
  _persist(patientId, reports, sourceUrl, visitId = null) {
    const db = getDb();
    const fetchedAt = now();

    const findExactReport = db.prepare(
      "SELECT id FROM lab_reports WHERE patient_id = ? AND report_time = ? AND IFNULL(report_no,'') = IFNULL(?,'') LIMIT 1",
    );
    // 同日归并：仅按「日期 + 报告号 + 报告类型」定位，用于修正 report_time 精度
    const findSameDayReport = db.prepare(
      `SELECT id, report_time FROM lab_reports
        WHERE patient_id = ?
          AND substr(report_time, 1, 10) = substr(?, 1, 10)
          AND IFNULL(report_no,'') = IFNULL(?,'')
          AND IFNULL(report_type,'') = IFNULL(?,'')
        LIMIT 1`,
    );
    const insertReport = db.prepare(
      `INSERT INTO lab_reports (patient_id, visit_id, report_time, report_no, report_type, fetched_at, source_url, raw_payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const updateReport = db.prepare(
      `UPDATE lab_reports SET visit_id = COALESCE(?, visit_id), report_time = ?, report_type = ?, fetched_at = ?, source_url = ?, raw_payload = ? WHERE id = ?`,
    );
    const deleteReport = db.prepare('DELETE FROM lab_reports WHERE id = ?');
    const deleteItems = db.prepare('DELETE FROM lab_items WHERE report_id = ?');
    const insertItem = db.prepare(
      `INSERT INTO lab_items (report_id, item_name, item_key, result_value, numeric_value, unit, ref_range, abnormal_flag)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const tx = db.transaction((list) => {
      let count = 0;
      for (const report of list) {
        if (!report || !report.reportTime) {
          throw new AppError(
            ErrorCode.LAB_PARSE_FAILED,
            '存在缺少报告时间的检验报告，无法入库',
            422,
          );
        }
        const reportNo = report.reportNo ?? null;
        const reportType = report.reportType ?? null;
        const rawPayload =
          typeof report.rawPayload === 'string'
            ? report.rawPayload
            : JSON.stringify(report.rawPayload ?? null);

        // ① 精确命中
        let existing = findExactReport.get(patientId, report.reportTime, reportNo);

        // ② 未命中则尝试「同日归并」（修正 report_time 精度）
        if (!existing) {
          const sameDay = findSameDayReport.get(patientId, report.reportTime, reportNo, reportType);
          if (sameDay) {
            // 目标 (patient_id, report_time, report_no) 若已被另一行占用，则合并到该行并删除旧行，
            // 避免触发 UNIQUE(patient_id, report_no, report_time) 约束错误。
            const occupant = findExactReport.get(patientId, report.reportTime, reportNo);
            if (occupant && occupant.id !== sameDay.id) {
              deleteItems.run(occupant.id);
              deleteReport.run(occupant.id);
              existing = occupant;
            } else {
              existing = sameDay;
            }
          }
        }

        let reportId;
        if (existing) {
          reportId = existing.id;
          updateReport.run(
            visitId,
            report.reportTime,
            reportType,
            fetchedAt,
            sourceUrl,
            rawPayload,
            reportId,
          );
          deleteItems.run(reportId);
        } else {
          const info = insertReport.run(
            patientId,
            visitId,
            report.reportTime,
            reportNo,
            reportType,
            fetchedAt,
            sourceUrl,
            rawPayload,
          );
          reportId = Number(info.lastInsertRowid);
        }

        for (const item of report.items || []) {
          insertItem.run(
            reportId,
            item.itemName,
            item.itemKey ?? null,
            item.resultValue ?? null,
            item.numericValue ?? null,
            item.unit ?? null,
            item.refRange ?? null,
            item.abnormalFlag || 'N',
          );
        }
        count += 1;
      }
      return count;
    });

    return tx(reports || []);
  },
};

export default labService;
