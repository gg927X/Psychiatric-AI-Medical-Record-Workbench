/**
 * 结构化（JSON / WCF 信封）报告列表解析器。
 * 职责：把院内 WCF 接口返回的「报告列表」结构转为 LabReport[]，并完成字段映射与时间归一。
 * 背景：智方 ReportFormService.svc 采用 WCF 双层编码 —— 外层 JSON 的 ResultDataValue 字段是「JSON 字符串」，
 *       内层才是 { total, rows:[...] } 的列表。每个 row 即一份报告单（含核收日期/检验项目/样本号等），
 *       但不含逐项检验值；逐项结果需再按 ReportFormID 拉取明细（见 jsonDetailParser.js 与 lab-page.http.json 的 detail 段）。
 *       本解析器在映射 reportFormId/sectionType/sectionNo 时一并带出，供上层串联明细请求；未配置时 items 置空，绝不伪造。
 *       内层 JSON 字符串经 parseEnvelopeValue 做长整数保护后解析（SECTIONNO 为 19 位裸数字，避免精度丢失）。
 */
import { AppError, ErrorCode } from '../../../utils/errors.js';
import { parseDateTime } from '../../../utils/datetime.js';
import { getByPath, maybeJson, parseEnvelopeValue } from './wcf.js';

export const jsonReportParser = {
  /**
   * 解析响应为 LabReport[]。
   * @param {object|string} data 已解析对象或响应文本
   * @param {object} response lab-page.http.json 的 response 段（含 envelope/itemsPath/fieldMapping）
   * @returns {Array<object>|null} 无 fieldMapping 时返回 null，交由调用方按文本解析兜底
   */
  parse(data, response = {}) {
    if (data === null || data === undefined || data === '') {
      throw new AppError(ErrorCode.LAB_PARSE_FAILED, '响应内容为空，无法解析', 422);
    }

    let payload = maybeJson(data);
    if (typeof payload === 'string') {
      throw new AppError(ErrorCode.LAB_PARSE_FAILED, '响应不是合法 JSON', 422);
    }

    // WCF 信封解包：{ ResultDataFormatType, ResultDataValue:"<json>", success, ErrorInfo }
    const env = response.envelope || {};
    if (env.dataPath) {
      if (env.successPath) {
        const okFlag = getByPath(payload, env.successPath);
        if (okFlag === false) {
          const errInfo = getByPath(payload, 'ErrorInfo') || getByPath(payload, env.errorPath || 'ErrorInfo');
          throw new AppError(ErrorCode.LAB_PARSE_FAILED, `接口返回失败：${errInfo || '未知错误'}`, 422);
        }
      }
      payload = parseEnvelopeValue(getByPath(payload, env.dataPath));
    }

    const itemsNode = response.itemsPath ? getByPath(payload, response.itemsPath) : payload;
    const rows = Array.isArray(itemsNode) ? itemsNode : Array.isArray(payload) ? payload : [];

    const mapping = response.fieldMapping;
    if (!mapping) return null; // 无字段映射 → 交调用方兜底

    return rows
      .map((row) => this._toReport(row, mapping, response))
      .filter((report) => report && report.reportTime);
  },

  /**
   * 单行 → LabReport。
   * fieldMapping 的值可为字符串（单字段）或字符串数组（按序取首个非空值）。
   *
   * 报告时间特别处理（日期与时刻可能来自不同字段）：
   *   院内列表接口的 RECEIVEDATE（核收日期）实测为「日期 + 00:00:00」，**没有时分秒**；
   *   真实时刻在 CHECKTIME。但 CHECKTIME 可能跨天（如药物浓度：RECEIVEDATE=10/09 而
   *   CHECKTIME=10/11 17:12:56），若直接以 CHECKTIME 作为报告时间，同一批标本会被拆到
   *   不同日期，破坏「同日归并」与趋势分组。
   *   因此支持可选映射 `fieldMapping.reportTimeDateFrom`：
   *     - 已配置 → 最终报告时间 = `取该字段的日期` + `取 reportTime 字段的时刻`
   *       （日期口径与院内页面列表、查询时间范围过滤保持一致，时刻用于同日排序）
   *     - 未配置 → 沿用 reportTime 解析结果（向后兼容）
   *   取值时均优先选择「可解析且时刻非 00:00:00」的候选，避免被归零值抢占。
   * @param {object} row
   * @param {Record<string,string|string[]>} mapping
   * @param {object} response
   * @returns {object}
   */
  _toReport(row, mapping, response) {
    const pick = (spec) => {
      if (spec === undefined || spec === null) return null;
      const keys = Array.isArray(spec) ? spec : [spec];
      for (const key of keys) {
        const v = row ? row[key] : undefined;
        if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
      }
      return null;
    };

    /** 依次尝试候选时间字段，返回归一化时间串；优先「带真实时刻」的那个 */
    const pickParsedTime = (spec) => {
      if (spec === undefined || spec === null) return null;
      const keys = Array.isArray(spec) ? spec : [spec];
      let dayOnly = null;
      for (const key of keys) {
        const parsed = parseDateTime(row ? row[key] : undefined);
        if (!parsed) continue;
        if (parsed.slice(11) !== '00:00:00') return parsed; // 有真实时刻，优先采用
        if (!dayOnly) dayOnly = parsed;
      }
      return dayOnly;
    };

    // 日期与时刻分字段时拼装；仅配了 reportTime 时按原行为解析
    const timePart = pickParsedTime(mapping.reportTime);
    let reportTime = timePart;
    if (mapping.reportTimeDateFrom) {
      const datePart = pickParsedTime(mapping.reportTimeDateFrom);
      if (datePart) {
        reportTime = timePart
          ? `${datePart.slice(0, 10)} ${timePart.slice(11)}` // 日期取核收日期，时刻取检验时刻
          : datePart;
      }
    }
    return {
      reportTime,
      reportNo: pick(mapping.reportNo),
      reportType: pick(mapping.reportType),
      // 串联明细请求所需的报告标识（列表接口即已返回；未配置则为 null，明细通道据此跳过）
      reportFormId: pick(mapping.reportFormId),
      sectionType: pick(mapping.sectionType),
      sectionNo: pick(mapping.sectionNo),
      pageName: pick(mapping.pageName),
      patientName: pick(mapping.patientName),
      sourceUrl: response.sourceUrl || null,
      rawPayload: JSON.stringify(row ?? null),
      items: [], // 列表接口不含逐项结果，明细需按 ReportFormID 另行拉取（jsonDetailParser）
    };
  },
};

export default jsonReportParser;
