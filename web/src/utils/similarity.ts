/**
 * 病历正文相似度（供「重新生成」前后对比）。
 *
 * 算法（与后端批量去重口径保持一致，便于理解）：
 *   1. 归一化：去掉所有空白（含全角空格）与标点/符号；
 *   2. 字符级 Levenshtein 编辑距离；
 *   3. 相似度 = round((1 - 距离 / 较长文本长度) * 100)，限制在 0-100。
 *
 * 注意：
 *  - 不用 Intl.Segmenter 等新 API（Chrome 90 不保证），纯字符（UTF-16 code unit）计算；
 *  - 超长文本（正常病历 180-260 字，这里给到 5000 字）截断后再算，避免 O(n*m) 卡死界面。
 */

/** 归一化时剔除：空白（含 U+3000）、Unicode 标点、Unicode 符号 */
const NORMALIZE_RE = /[\s\u3000\p{P}\p{S}]/gu;

/** 参与编辑距离计算的最大字符数（超出部分截断，仅用于超长异常文本兜底） */
const MAX_SIMILARITY_CHARS = 5000;

/** 归一化正文：去空白 + 去标点符号 */
export function normalizeRecordText(text: string | null | undefined): string {
  if (!text) return '';
  return text.replace(NORMALIZE_RE, '');
}

/**
 * 字符级 Levenshtein 编辑距离。
 * 使用两行滚动数组，空间 O(min(n,m))；纯字符比较，中文按 UTF-16 单元处理。
 */
export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  // 让较短字符串作为列，进一步压缩内存
  let source = a;
  let target = b;
  if (source.length > target.length) {
    source = b;
    target = a;
  }

  const n = source.length;
  const m = target.length;
  let prev: number[] = new Array(m + 1);
  let curr: number[] = new Array(m + 1);
  for (let j = 0; j <= m; j += 1) prev[j] = j;

  for (let i = 1; i <= n; i += 1) {
    curr[0] = i;
    const code = source.charCodeAt(i - 1);
    for (let j = 1; j <= m; j += 1) {
      const cost = code === target.charCodeAt(j - 1) ? 0 : 1;
      const deletion = prev[j] + 1;
      const insertion = curr[j - 1] + 1;
      const substitution = prev[j - 1] + cost;
      let best = deletion < insertion ? deletion : insertion;
      if (substitution < best) best = substitution;
      curr[j] = best;
    }
    const swap = prev;
    prev = curr;
    curr = swap;
  }

  return prev[m];
}

/** 两段正文的相似度百分比（0-100 的整数）；两段归一化后均为空返回 100 */
export function similarityPercent(previous: string | null | undefined, current: string | null | undefined): number {
  const rawA = normalizeRecordText(previous);
  const rawB = normalizeRecordText(current);
  const a = rawA.length > MAX_SIMILARITY_CHARS ? rawA.slice(0, MAX_SIMILARITY_CHARS) : rawA;
  const b = rawB.length > MAX_SIMILARITY_CHARS ? rawB.slice(0, MAX_SIMILARITY_CHARS) : rawB;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 100;

  const distance = levenshteinDistance(a, b);
  const percent = Math.round((1 - distance / maxLen) * 100);
  if (percent < 0) return 0;
  if (percent > 100) return 100;
  return percent;
}
