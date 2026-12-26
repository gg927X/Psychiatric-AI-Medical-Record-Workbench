/**
 * 文本/JSON 检验结果解析器（manual 通道核心）。
 * 职责：把粘贴的纯文本或 JSON 解析为 LabReport[]，并完成项目名标准化与异常标记归一。
 * 文本格式（推荐用 | 或 Tab 分隔，字段顺序：项目 | 结果 | 单位 | 参考区间 | 标记）：
 *   报告时间: 2026-10-02 08:30
 *   报告号: R001
 *   报告类型: 血常规
 *   白细胞计数 | 12.5 | 10^9/L | 3.5-9.5 | H
 *   血红蛋白 | 110 | g/L | 115-150 | L
 *   （空行或 --- 分隔多份报告）
 * JSON 格式：支持 { items:[...] }（单报告）、{ reports:[{reportTime,items:[...]}] }、或报告对象数组。
 */
import { AppError, ErrorCode } from '../../../utils/errors.js';
import { parseDateTime } from '../../../utils/datetime.js';
import { dictionary, normalizeName } from '../normalize/dictionary.js';
import { flag } from '../normalize/flag.js';

/**
 * 从结果文本中提取数值。
 * @param {*} value
 * @returns {number|null}
 */
function parseNumeric(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const s = String(value).replace(/[,，]/g, '').trim();
  const m = s.match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

/** 行内字段分隔符优先级 */
function splitFields(line) {
  if (line.includes('|')) return line.split('|');
  if (line.includes('\t')) return line.split('\t');
  if (line.includes(',')) return line.split(',');
  if (/\s{2,}/.test(line)) return line.split(/\s{2,}/);
  return line.split(/\s+/);
}

/** 元信息行匹配 */
const META_RULES = [
  { key: 'reportTime', re: /^(报告时间|采样时间|检验时间|时间)\s*[:：]\s*(.+)$/ },
  { key: 'reportNo', re: /^(报告号|报告编号|编号|样本号)\s*[:：]\s*(.+)$/ },
  { key: 'reportType', re: /^(报告类型|检验类型|项目类别|类型)\s*[:：]\s*(.+)$/ },
];

/** 表头行识别（如「项目 结果 单位 参考区间 标记」） */
function isHeaderLine(fields) {
  const f0 = String(fields[0] || '').toLowerCase();
  const f1 = String(fields[1] || '').toLowerCase();
  const nameLike = /项目|名称|item|name/.test(f0);
  const valueLike = /结果|检测值|数值|value|result/.test(f1);
  return nameLike && valueLike;
}

export const textParser = {
  /**
   * 解析入口。
   * @param {string|object|Array} input 文本或已结构化对象
   * @param {{reportTime?:string, reportNo?:string, reportType?:string, sourceUrl?:string}} [options]
   * @returns {Array<object>} LabReport[]
   */
  parse(input, options = {}) {
    if (input === null || input === undefined || input === '') {
      throw new AppError(ErrorCode.LAB_PARSE_FAILED, '未提供可解析的检验内容', 422);
    }
    if (typeof input === 'object') {
      return this._fromJson(input, options);
    }
    const text = String(input);
    const trimmed = text.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      let json = null;
      try {
        json = JSON.parse(trimmed);
      } catch {
        json = null; // 非合法 JSON，退化为文本解析
      }
      if (json !== null) return this._fromJson(json, options);
    }
    return this._fromText(text, options);
  },

  /** 结构化对象/数组解析 */
  _fromJson(data, options) {
    if (Array.isArray(data)) {
      if (data.length === 0) return []; // 结构合法但无数据 → 交由上层按空态(5003)处理
      const looksLikeReports = data.every(
        (el) => el && typeof el === 'object' && (Array.isArray(el.items) || el.reportTime || el.reportNo),
      );
      if (looksLikeReports) {
        return data
          .map((r) => this._buildReport(r, r.items || [], options, r))
          .filter((r) => r.items.length > 0);
      }
      // 视为单份报告的指标数组
      return [this._buildReport({}, data, options, data)].filter((r) => r.items.length > 0);
    }

    if (data && typeof data === 'object') {
      if (Array.isArray(data.reports)) {
        return data.reports
          .map((r) => this._buildReport(r, r.items || [], options, r))
          .filter((r) => r.items.length > 0);
      }
      if (Array.isArray(data.items)) {
        return [this._buildReport(data, data.items, options, data)].filter((r) => r.items.length > 0);
      }
      if (data.itemName || data.name) {
        return [this._buildReport({}, [data], options, data)].filter((r) => r.items.length > 0);
      }
    }
    throw new AppError(
      ErrorCode.LAB_PARSE_FAILED,
      '无法识别的 JSON 结构：需包含 items 或 reports 字段',
      422,
    );
  },

  /** 纯文本解析 */
  _fromText(text, options) {
    const lines = String(text).split(/\r?\n/);
    const reports = [];
    let meta = {};
    let items = [];

    const flush = () => {
      if (items.length) {
        const report = this._buildReport(meta, items, options, { source: 'manual-text', meta, items });
        if (report.items.length) reports.push(report);
      }
      items = [];
      meta = {};
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        flush();
        continue;
      }
      if (/^#|^\/\//.test(line)) continue; // 注释行
      if (/^-{2,}$/.test(line)) {
        flush();
        continue;
      }

      let matchedMeta = false;
      for (const rule of META_RULES) {
        const m = line.match(rule.re);
        if (m) {
          meta[rule.key] = m[2].trim();
          matchedMeta = true;
          break;
        }
      }
      if (matchedMeta) continue;

      const fields = splitFields(line).map((f) => f.trim());
      if (isHeaderLine(fields)) continue;
      const item = this._buildItem({
        itemName: fields[0],
        resultValue: fields[1],
        unit: fields[2],
        refRange: fields[3],
        abnormalFlag: fields[4],
      });
      if (item) items.push(item);
    }

    flush();

    if (!reports.length) {
      throw new AppError(
        ErrorCode.LAB_PARSE_FAILED,
        '文本解析失败：未识别到任何检验指标（请检查格式，字段用 | 或 Tab 分隔）',
        422,
      );
    }
    return reports;
  },

  /** 组装一份报告 */
  _buildReport(meta = {}, itemsRaw = [], options = {}, rawSource = null) {
    const rawTime = meta.reportTime ?? meta.time ?? meta.sampleTime ?? options.reportTime;
    const reportTime = parseDateTime(rawTime) || parseDateTime(options.reportTime) || null;
    const items = (itemsRaw || []).map((it) => this._buildItem(it)).filter(Boolean);
    return {
      reportTime,
      reportNo: meta.reportNo ?? meta.report_no ?? options.reportNo ?? null,
      reportType: meta.reportType ?? meta.report_type ?? options.reportType ?? null,
      sourceUrl: meta.sourceUrl ?? options.sourceUrl ?? null,
      rawPayload:
        typeof rawSource === 'string'
          ? rawSource
          : JSON.stringify(rawSource === null || rawSource === undefined ? options : rawSource),
      items,
    };
  },

  /** 组装单个指标（标准化 item_key + 异常标记归一） */
  _buildItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const itemName = String(raw.itemName ?? raw.name ?? raw.item ?? '').trim();
    if (!itemName) return null;

    const resultValue = raw.resultValue ?? raw.value ?? raw.result ?? null;
    const unit = raw.unit ?? raw.units ?? null;
    const refRange = raw.refRange ?? raw.ref_range ?? raw.referenceRange ?? raw.ref ?? null;
    const numericValue = parseNumeric(resultValue);
    const abnormalFlag = flag.resolve(
      raw.abnormalFlag ?? raw.flag ?? raw.abnormal,
      numericValue,
      refRange,
    );

    // item_key：优先采用院内提供的英文缩写（如明细接口的 ItemEname：ALT/WBC/…，天然适合跨报告对齐），
    // 缺失时回退到字典按项目名归一（未命中返回 null，由趋势按原名对齐）。
    const explicitKey = raw.itemKey ?? raw.itemEname ?? null;
    const itemKey =
      (explicitKey !== null && String(explicitKey).trim() !== ''
        ? normalizeName(String(explicitKey))
        : null) || dictionary.normalizeKey(itemName);

    return {
      itemName,
      itemKey,
      resultValue: resultValue === null || resultValue === undefined ? null : String(resultValue),
      numericValue,
      unit: unit === null || unit === undefined ? null : String(unit),
      refRange: refRange === null || refRange === undefined ? null : String(refRange),
      abnormalFlag,
    };
  },
};

export default textParser;
