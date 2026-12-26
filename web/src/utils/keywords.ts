/**
 * 关键词文本 ↔ 数组的转换（病种模板编辑/新增共用）。
 *
 * 约定：管理员用中文逗号、英文逗号、分号、顿号或空白分隔关键词；
 * 这里统一切分、去首尾空白、去重（保持首次出现顺序）。
 */

/** 把「逗号分隔文本」解析为去重后的关键词数组 */
export function parseKeywordText(text: string): string[] {
  if (!text) return [];
  const parts = text
    .split(/[,，、;；\s]+/)
    .map((item) => item.trim())
    .filter((item) => item !== '');
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    if (seen.has(part)) continue;
    seen.add(part);
    out.push(part);
  }
  return out;
}

/** 关键词数组 → 编辑框展示文本（中文逗号分隔） */
export function formatKeywordText(keywords: string[] | null | undefined): string {
  return Array.isArray(keywords) ? keywords.join('，') : '';
}
