/**
 * 异常标记归一与区间判定。
 * 职责：把院内各种标记（↑/↓/H/L/高/低/正常…）归一为 H/L/N；当缺失标记时按参考区间与数值判定。
 * 依据：docs/ARCHITECTURE.md 第 8.6 节。
 */

/** 各类标记 → 内部取值 H/L/N */
const FLAG_ALIASES = new Map();
function register(flag, values) {
  for (const v of values) FLAG_ALIASES.set(v.toUpperCase(), flag);
}
register('H', ['H', '↑', '↑↑', '高', '偏高', '过高', 'HIGH', '阳性(+)']);
register('L', ['L', '↓', '↓↓', '低', '偏低', '过低', 'LOW']);
register('N', ['N', '正常', '正常范围', '阴性', '-', '--', '—', 'NORMAL', '阴性(-)']);

/**
 * 把原始标记归一为 H/L/N；无法识别返回 null。
 * @param {*} raw
 * @returns {'H'|'L'|'N'|null}
 */
export function normalize(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s) return null;
  return FLAG_ALIASES.get(s.toUpperCase()) ?? null;
}

/**
 * 解析参考区间为 { min, max }（可为 null 表示该侧无界）。
 * 支持：'3.5-9.5'、'3.5~9.5'、'3.5—9.5'、'3.5～9.5'、'<5'、'≤5'、'>1'、'≥1'。
 * @param {*} refRange
 * @returns {{min:number|null, max:number|null}|null}
 */
export function parseRange(refRange) {
  if (refRange === null || refRange === undefined) return null;
  const t = String(refRange).replace(/[\s\u3000]/g, '');
  if (!t) return null;

  let m = t.match(/^[<≤](-?\d+(?:\.\d+)?)$/);
  if (m) return { min: null, max: Number(m[1]) };

  m = t.match(/^[>≥](-?\d+(?:\.\d+)?)$/);
  if (m) return { min: Number(m[1]), max: null };

  m = t.match(/^(-?\d+(?:\.\d+)?)[~\-—～到至](-?\d+(?:\.\d+)?)$/);
  if (m) return { min: Number(m[1]), max: Number(m[2]) };

  return null;
}

/**
 * 按参考区间与数值判定异常标记。
 * @param {number|null} numericValue
 * @param {*} refRange
 * @returns {'H'|'L'|'N'|null}
 */
export function judgeByRange(numericValue, refRange) {
  if (numericValue === null || numericValue === undefined || Number.isNaN(numericValue)) return null;
  const range = parseRange(refRange);
  if (!range) return null;
  if (range.min !== null && numericValue < range.min) return 'L';
  if (range.max !== null && numericValue > range.max) return 'H';
  return 'N';
}

/**
 * 综合判定：优先使用院内原始标记，缺失时按参考区间判定，仍无法判定则为 N。
 * @param {*} rawFlag
 * @param {number|null} numericValue
 * @param {*} refRange
 * @returns {'H'|'L'|'N'}
 */
export function resolve(rawFlag, numericValue, refRange) {
  const normalized = normalize(rawFlag);
  if (normalized) return normalized;
  const judged = judgeByRange(numericValue, refRange);
  return judged || 'N';
}

/**
 * 内部取值 → 展示符号。
 * @param {'H'|'L'|'N'} flag
 * @returns {string}
 */
export function toSymbol(flag) {
  if (flag === 'H') return '↑';
  if (flag === 'L') return '↓';
  return '';
}

export const flag = { normalize, parseRange, judgeByRange, resolve, toSymbol };
export default flag;
