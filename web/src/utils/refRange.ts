/**
 * 参考区间的「上下限虚线」配置（ECharts markLine）。
 *
 * 为什么不用 markArea 色带：当数值本身就在参考区间内时，色带会覆盖整个绘图区，
 * 看起来像一大片底色，反而干扰读数。两条虚线 + 文字标注在任何情况下都清晰。
 */
export interface RefMarkLineItem {
  yAxis: number;
  lineStyle: { color: string; type: 'dashed'; width: number };
  label: {
    formatter: string;
    color: string;
    fontSize: number;
    position: 'insideEndTop' | 'insideEndBottom';
  };
}

export function buildRefMarkLine(
  raw: string | null | undefined,
  labelColor: string,
  lineColor = 'rgba(50,145,180,0.55)',
): RefMarkLineItem[] {
  const ref = parseRefRange(raw);
  if (!ref) return [];
  const items: RefMarkLineItem[] = [];
  if (ref.high !== null) {
    items.push({
      yAxis: ref.high,
      lineStyle: { color: lineColor, type: 'dashed', width: 1 },
      label: { formatter: `上限 ${ref.high}`, color: labelColor, fontSize: 10, position: 'insideEndTop' },
    });
  }
  if (ref.low !== null) {
    items.push({
      yAxis: ref.low,
      lineStyle: { color: lineColor, type: 'dashed', width: 1 },
      label: { formatter: `下限 ${ref.low}`, color: labelColor, fontSize: 10, position: 'insideEndBottom' },
    });
  }
  return items;
}

/**
 * 参考区间解析（展示用）。
 * 院内检验系统的参考值写法并不统一，常见形态：
 *   区间：`3.5-9.5` / `3.5~9.5` / `3.5—9.5` / `1 - 3`
 *   单边：`<0.5` / `≤0.5` / `>1.0` / `≥1.0`
 *   非数值：`阴性` / `未见异常`（无法画区间，返回 null）
 * 带单位的写法（如 `3.5-9.5(10^9/L)`）会先剥离括号内容再解析。
 */

export interface RefRangeBounds {
  low: number | null;
  high: number | null;
}

const NUM = String.raw`-?\d+(?:\.\d+)?`;

/**
 * @param raw 参考区间原文
 * @returns 数值上下界；无法解析为数值区间时返回 null
 */
export function parseRefRange(raw?: string | null): RefRangeBounds | null {
  if (!raw) return null;
  const s = String(raw)
    .replace(/\u00a0/g, ' ')
    .replace(/[（(][^）)]*[）)]/g, ' ') // 去掉括号内的单位说明
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return null;

  // 单边区间
  const lt = s.match(new RegExp(String.raw`^[<≤]\s*(${NUM})$`));
  if (lt) return { low: null, high: Number(lt[1]) };
  const gt = s.match(new RegExp(String.raw`^[>≥]\s*(${NUM})$`));
  if (gt) return { low: Number(gt[1]), high: null };

  // 双边区间（分隔符可为 - ~ — － 至）
  const range = s.match(new RegExp(String.raw`^(${NUM})\s*(?:--|-|~|—|－|至)\s*(${NUM})$`));
  if (range) {
    const low = Number(range[1]);
    const high = Number(range[2]);
    if (Number.isFinite(low) && Number.isFinite(high) && low <= high) return { low, high };
    return null;
  }

  return null;
}
