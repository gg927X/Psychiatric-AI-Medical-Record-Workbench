/**
 * WCF 双层信封解码工具（列表接口 SelectReportSort 与明细接口 ResultMhistory 共用）。
 *
 * 背景：院内智方 ReportFormService.svc 采用双层编码 —— 外层 JSON 的 `ResultDataValue` 字段是
 *       「JSON 字符串」，内层才是真正的业务 JSON。内层的部分标识字段是超长裸数字
 *       （如列表的 `SECTIONNO` 实测为 19 位：477833970837910...），超过 IEEE-754 双精度
 *       安全整数范围（2^53-1 = 9007199254740991），直接 `JSON.parse` 会丢失末位精度。
 *       故需先对「内层字符串」做长整数保护（把 ≥16 位整数包成字符串），再做 JSON.parse。
 *
 * 关键坑（实测踩过）：必须在「内层字符串」上做保护，**不能**在整段原始响应上做 ——
 *       外层字符串里内层引号是 `\"` 转义形态，若直接在原始响应文本上替换会破坏转义。
 *
 * 对照：`ReportFormID` / `FormNo` / `Serialno` 本身就是字符串，不受影响；仅裸数字字段需要保护。
 */

/**
 * 长整数保护：把 JSON 文本中「字符串之外」的连续 ≥16 位整数包裹为字符串，避免 JSON.parse 精度丢失。
 * 说明：字符串字面量（含 `\"` 等转义）由 `"(?:\\.|[^"\\])*"` 整段匹配并原样保留，不会误伤内部数字。
 * @param {string} str JSON 文本
 * @returns {string} 长整数已加引号的 JSON 文本
 */
export function fixBigInts(str) {
  return String(str).replace(/"(?:\\.|[^"\\])*"|(-?\d{16,})/g, (m, n) => (n ? `"${n}"` : m));
}

/**
 * 若为 JSON 字符串（以 { 或 [ 开头）则尝试解析，否则原样返回。
 * 用于外层信封对象本身（已是对象则直通）。
 * @param {*} value
 * @returns {*}
 */
export function maybeJson(value) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

/**
 * 解析 WCF 内层 JSON 字符串：先做长整数保护（fixBigInts）再 JSON.parse。
 * @param {*} value 通常为内层 `ResultDataValue`
 * @returns {*} 解析后的对象/数组；非 JSON 字符串则原样返回
 */
export function parseEnvelopeValue(value) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return value;
  try {
    return JSON.parse(fixBigInts(trimmed));
  } catch {
    return value;
  }
}

/**
 * 按点路径取值（如 'ResultDataValue' / 'rows'）。
 * @param {*} obj
 * @param {string} [path]
 * @returns {*}
 */
export function getByPath(obj, path) {
  if (!path) return obj;
  return String(path)
    .split('.')
    .reduce((acc, key) => (acc === null || acc === undefined ? acc : acc[key]), obj);
}

export default { fixBigInts, maybeJson, parseEnvelopeValue, getByPath };
