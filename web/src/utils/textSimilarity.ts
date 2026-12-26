/**
 * 前端文本相似度工具（批量病历勾选后的相似度提示）。
 *
 * 算法与后端 `server/src/utils/textSimilarity.js` 保持一致：
 * 去除空白/标点/符号后，用字符级 Levenshtein 距离计算 0–100 的相似度。
 * 仅用于同批次病历之间的“疑似相似”提示，不承担语义判断。
 */

const PUNCTUATION_RE = /[\s\p{P}\p{S}]/gu;

export function normalizeText(text: unknown): string {
  return String(text ?? '')
    .replace(PUNCTUATION_RE, '')
    .toLowerCase();
}

/** 字符级 Levenshtein 距离（两行滚动数组，空间 O(min(n,m))） */
export function levenshteinDistance(a: string, b: string): number {
  const s = String(a ?? '');
  const t = String(b ?? '');
  if (s === t) return 0;
  if (!s.length) return t.length;
  if (!t.length) return s.length;

  const [short, long] = s.length <= t.length ? [s, t] : [t, s];
  const n = short.length;
  const m = long.length;
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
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

/** 相似度百分比（0–100，四舍五入） */
export function similarityPercent(a: string, b: string): number {
  const na = normalizeText(a);
  const nb = normalizeText(b);
  const maxLen = Math.max(na.length, nb.length);
  if (maxLen === 0) return 100;
  const distance = levenshteinDistance(na, nb);
  return Math.max(0, Math.min(100, Math.round((1 - distance / maxLen) * 100)));
}

export default { normalizeText, levenshteinDistance, similarityPercent };
