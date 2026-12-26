/**
 * 日期时间工具。
 * 职责：统一时间格式为 'YYYY-MM-DD HH:mm:ss'（本地时间），并提供多格式解析与边界计算。
 * 支持解析：Date 对象、Excel 日期序列号、"YYYY-MM-DD"、"YYYY-MM-DD HH:mm"、
 * "YYYY/MM/DD"、"YYYY.MM.DD HH:mm:ss"、纯数字字符串（Excel 序列号）。
 */

/** Excel 日期基准：1899-12-30 对应序列号 0（Excel 1900 闰年 bug 兼容基准） */
/** 序列号原点 1970-01-01 相对 1899-12-30 的天数差 */
const EXCEL_SERIAL_1970 = 25569;

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * 将 Date 格式化为 'YYYY-MM-DD HH:mm:ss'。
 * @param {Date} date
 * @returns {string}
 */
export function formatDateTime(date) {
  const d = date instanceof Date ? date : new Date(date);
  return (
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
  );
}

/** 当前本地时间字符串 'YYYY-MM-DD HH:mm:ss' */
export function now() {
  return formatDateTime(new Date());
}

/**
 * Excel 序列号 → 本地 Date。
 * @param {number} serial
 * @returns {Date|null}
 */
function excelSerialToDate(serial) {
  if (!Number.isFinite(serial) || serial <= 0) return null;
  // 序列号 → UTC 毫秒（以 1970-01-01 为原点）
  const ms = Math.round((serial - EXCEL_SERIAL_1970) * 86400000);
  const asUtc = new Date(ms);
  if (Number.isNaN(asUtc.getTime())) return null;
  // 使用 UTC 分量构造本地时间，避免时区偏移导致日期漂移
  const local = new Date(
    asUtc.getUTCFullYear(),
    asUtc.getUTCMonth(),
    asUtc.getUTCDate(),
    asUtc.getUTCHours(),
    asUtc.getUTCMinutes(),
    asUtc.getUTCSeconds(),
  );
  return Number.isNaN(local.getTime()) ? null : local;
}

/**
 * 解析多种时间输入为统一格式字符串。
 * @param {*} value Date | number(Excel序列号) | string
 * @returns {string|null} 无法解析时返回 null
 */
export function parseDateTime(value) {
  if (value === null || value === undefined || value === '') return null;

  // 1) Date 实例
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : formatDateTime(value);
  }

  // 2) 数值：Excel 序列号
  if (typeof value === 'number') {
    const d = excelSerialToDate(value);
    return d ? formatDateTime(d) : null;
  }

  const s = String(value).trim();
  if (!s) return null;

  // 3) 纯数字字符串 → 尝试按 Excel 序列号解析（合理区间：1 ~ 100000 天）
  if (/^\d+(\.\d+)?$/.test(s)) {
    const d = excelSerialToDate(Number(s));
    if (d) return formatDateTime(d);
    return null;
  }

  // 4) 常见文本日期：YYYY-MM-DD / YYYY/MM/DD / YYYY.MM.DD [+ HH:mm[:ss]]
  const m = s.match(
    /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/,
  );
  if (!m) return null;

  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4] || 0);
  const minute = Number(m[5] || 0);
  const second = Number(m[6] || 0);

  const dt = new Date(year, month - 1, day, hour, minute, second);
  if (Number.isNaN(dt.getTime())) return null;
  // 校验无进位（如 2024-13-45 会被 Date 回滚，需拒绝）
  if (
    dt.getFullYear() !== year ||
    dt.getMonth() !== month - 1 ||
    dt.getDate() !== day ||
    dt.getHours() !== hour ||
    dt.getMinutes() !== minute ||
    dt.getSeconds() !== second
  ) {
    return null;
  }
  return formatDateTime(dt);
}

/**
 * 取某日期时间字符串所在日的 00:00:00。
 * @param {string} dateTimeStr 'YYYY-MM-DD HH:mm:ss'
 * @returns {string}
 */
export function startOfDay(dateTimeStr) {
  const parsed = parseDateTime(dateTimeStr);
  if (!parsed) return null;
  return `${parsed.slice(0, 10)} 00:00:00`;
}

/**
 * 取某日期时间字符串所在日的 23:59:59。
 * @param {string} dateTimeStr 'YYYY-MM-DD HH:mm:ss'
 * @returns {string}
 */
export function endOfDay(dateTimeStr) {
  const parsed = parseDateTime(dateTimeStr);
  if (!parsed) return null;
  return `${parsed.slice(0, 10)} 23:59:59`;
}

/**
 * 取今天的 23:59:59。
 * @returns {string}
 */
export function endOfToday() {
  const d = new Date();
  return `${formatDateTime(d).slice(0, 10)} 23:59:59`;
}

/**
 * 在给定时间上加/减天数，返回同格式字符串。
 * @param {string} dateTimeStr
 * @param {number} days
 * @returns {string|null}
 */
export function addDays(dateTimeStr, days) {
  const parsed = parseDateTime(dateTimeStr);
  if (!parsed) return null;
  const d = new Date(parsed.replace(' ', 'T'));
  d.setDate(d.getDate() + days);
  return formatDateTime(d);
}

export default {
  formatDateTime,
  now,
  parseDateTime,
  startOfDay,
  endOfDay,
  endOfToday,
  addDays,
};
