/**
 * 轻量文本差异（用于现病史改写前后对照，纯本地计算）。
 * 以词/字为粒度求 LCS，生成 equal / added / removed 片段；
 * 仅用于高亮变更位置，不影响保存内容。
 */
export interface DiffSegment {
  type: 'equal' | 'added' | 'removed';
  text: string;
}

function tokenize(text: string): string[] {
  const source = String(text ?? '');
  try {
    const Segmenter = (Intl as unknown as { Segmenter?: new (locale: string, opts: { granularity: 'word' }) => { segment: (s: string) => Iterable<{ segment: string }> } }).Segmenter;
    if (Segmenter) {
      const seg = new Segmenter('zh-CN', { granularity: 'word' });
      return Array.from(seg.segment(source), (item) => item.segment);
    }
  } catch {
    /* fallback to characters */
  }
  return Array.from(source);
}

function mergeSegments(segments: DiffSegment[]): DiffSegment[] {
  const out: DiffSegment[] = [];
  for (const seg of segments) {
    if (!seg.text) continue;
    const last = out[out.length - 1];
    if (last && last.type === seg.type) last.text += seg.text;
    else out.push({ ...seg });
  }
  return out;
}

export function diffText(original: string, rewritten: string): DiffSegment[] {
  const a = tokenize(original);
  const b = tokenize(rewritten);

  // 先剥离公共前后缀，显著降低长现病史的 DP 规模
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  const n = aMid.length;
  const m = bMid.length;

  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = aMid[i] === bMid[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const middle: DiffSegment[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (aMid[i] === bMid[j]) {
      middle.push({ type: 'equal', text: aMid[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      middle.push({ type: 'removed', text: aMid[i] });
      i += 1;
    } else {
      middle.push({ type: 'added', text: bMid[j] });
      j += 1;
    }
  }
  while (i < n) {
    middle.push({ type: 'removed', text: aMid[i] });
    i += 1;
  }
  while (j < m) {
    middle.push({ type: 'added', text: bMid[j] });
    j += 1;
  }

  return mergeSegments([
    ...(prefix ? [{ type: 'equal' as const, text: a.slice(0, prefix).join('') }] : []),
    ...middle,
    ...(suffix ? [{ type: 'equal' as const, text: a.slice(a.length - suffix).join('') }] : []),
  ]);
}
