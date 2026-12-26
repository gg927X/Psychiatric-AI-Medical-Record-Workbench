/**
 * 文本相似度工具（批量病历去重用）。
 * 职责：把病历正文归一化（去空白/标点/符号）后，用字符级 Levenshtein 距离计算相似度百分比。
 * 说明：
 *  - 中文病历约 180–260 字，O(n*m) 的 DP 在这里完全可接受（每次比较约 5 万次单元运算）；
 *  - 只用于「同一批次内不同份是否写重了」的判定，不承担语义相似度判断；
 *  - 阈值由调用方决定（批量生成使用 90%）。
 */

/** 需要剔除的标点/符号：Unicode 空白 + 标点（P）+ 符号（S），覆盖中英文标点 */
const PUNCTUATION_RE = /[\s\p{P}\p{S}]/gu;

/**
 * 文本归一化：去除全部空白与标点符号，英文转小写。
 * 这样「患者情绪稳定。」与「患者 情绪稳定！」会被视为同一串字符，避免标点差异掩盖重复。
 * @param {unknown} text
 * @returns {string}
 */
export function normalize(text) {
  return String(text ?? '')
    .replace(PUNCTUATION_RE, '')
    .toLowerCase();
}

/**
 * 字符级 Levenshtein 编辑距离（两行滚动数组，空间 O(min(n,m))）。
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function levenshtein(a, b) {
  const s = String(a ?? '');
  const t = String(b ?? '');
  if (s === t) return 0;
  if (!s.length) return t.length;
  if (!t.length) return s.length;
  // 让 s 为较短串，减少内存
  const [short, long] = s.length <= t.length ? [s, t] : [t, s];
  const n = short.length;
  const m = long.length;
  let prev = new Array(n + 1);
  let curr = new Array(n + 1);
  for (let i = 0; i <= n; i += 1) prev[i] = i;
  for (let j = 1; j <= m; j += 1) {
    curr[0] = j;
    const cj = long.charCodeAt(j - 1);
    for (let i = 1; i <= n; i += 1) {
      const cost = short.charCodeAt(i - 1) === cj ? 0 : 1;
      const del = prev[i] + 1;
      const ins = curr[i - 1] + 1;
      const sub = prev[i - 1] + cost;
      curr[i] = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

/**
 * 相似度百分比（0–100，四舍五入）：1 - 编辑距离 / 较长串长度。
 * 两个空串视为完全相似（100）；仅一侧为空视为 0。
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function similarityPercent(a, b) {
  const na = normalize(a);
  const nb = normalize(b);
  const maxLen = Math.max(na.length, nb.length);
  if (maxLen === 0) return 100;
  const dist = levenshtein(na, nb);
  return Math.max(0, Math.min(100, Math.round((1 - dist / maxLen) * 100)));
}

/**
 * 判断两段文本是否视为重复（相似度达到阈值）。
 * @param {string} a
 * @param {string} b
 * @param {number} [threshold=90]
 * @returns {boolean}
 */
export function isDuplicate(a, b, threshold = 90) {
  return similarityPercent(a, b) >= threshold;
}

export default { normalize, levenshtein, similarityPercent, isDuplicate };
