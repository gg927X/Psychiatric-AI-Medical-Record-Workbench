/**
 * 检验项目标准化字典。
 * 职责：把院内报告中的中文名/别名/英文缩写归一为稳定的 item_key（英文缩写），用于跨报告纵向对齐。
 * 依据：docs/ARCHITECTURE.md 第 8.5 节（20 项）。
 */

/** 标准化字典表：item_key ↔ 中文名 + 常见别名 */
export const ENTRIES = [
  { key: 'WBC', name: '白细胞计数', aliases: ['白细胞', 'WBC'] },
  { key: 'RBC', name: '红细胞计数', aliases: ['红细胞', 'RBC'] },
  { key: 'HGB', name: '血红蛋白', aliases: ['血红蛋白', 'Hb', 'HGB'] },
  { key: 'PLT', name: '血小板计数', aliases: ['血小板', 'PLT'] },
  { key: 'NEUT%', name: '中性粒细胞百分比', aliases: ['中性粒细胞比率', '中性粒细胞百分比', 'NEUT%'] },
  { key: 'LYMPH%', name: '淋巴细胞百分比', aliases: ['淋巴细胞比率', '淋巴细胞百分比', 'LYMPH%'] },
  { key: 'ALT', name: '丙氨酸氨基转移酶', aliases: ['谷丙转氨酶', 'ALT', 'GPT'] },
  { key: 'AST', name: '天门冬氨酸氨基转移酶', aliases: ['谷草转氨酶', 'AST', 'GOT'] },
  { key: 'TBIL', name: '总胆红素', aliases: ['总胆红素', 'TBIL'] },
  { key: 'ALB', name: '白蛋白', aliases: ['白蛋白', 'ALB'] },
  { key: 'GLU', name: '葡萄糖', aliases: ['血糖', '葡萄糖', 'GLU'] },
  { key: 'CREA', name: '肌酐', aliases: ['肌酐', 'CREA', 'Cr'] },
  { key: 'BUN', name: '尿素', aliases: ['尿素氮', '尿素', 'BUN'] },
  { key: 'CRP', name: 'C 反应蛋白', aliases: ['C反应蛋白', 'CRP'] },
  { key: 'K', name: '钾', aliases: ['血钾', '钾', 'K'] },
  { key: 'NA', name: '钠', aliases: ['血钠', '钠', 'NA'] },
  { key: 'CL', name: '氯', aliases: ['血氯', '氯', 'CL'] },
  { key: 'PRL', name: '泌乳素', aliases: ['泌乳素', 'PRL'] },
  { key: 'TSH', name: '促甲状腺激素', aliases: ['促甲状腺激素', 'TSH'] },
  { key: 'LITHIUM', name: '锂浓度', aliases: ['血锂', '锂浓度', 'Li', 'LITHIUM'] },
];

/**
 * 归一化名称：去空白与常见分隔/括号符号并转大写（保留 %）。
 * @param {string} raw
 * @returns {string}
 */
export function normalizeName(raw) {
  return String(raw === null || raw === undefined ? '' : raw)
    .replace(/[\s\u3000]/g, '')
    .replace(/[，,、。．·：:；;（）()\[\]【】{}<>《》"'`]/g, '')
    .replace(/\*+/g, '')
    .toUpperCase();
}

/** token（归一化）→ item_key */
const lookup = new Map();
/** 所有 token（含 key），按长度降序，用于包含匹配 */
const tokensDesc = [];
/** item_key → 中文名 */
const keyToName = new Map();

/**
 * 不参与「包含匹配」的样本标记。
 * 说明：尿液镜检等项目的英文缩写与血常规同名（如「镜检白细胞」含子串「白细胞」，
 *       若走包含匹配会被误归为血常规 WBC）。命中这些标记时只认精确匹配，否则不做字典归一
 *       （返回 null，由趋势按原名 + 样本类别 + 单位对齐）。
 */
const NO_CONTAINS_MARKERS = ['镜检', '尿'];

for (const entry of ENTRIES) {
  keyToName.set(entry.key, entry.name);
  const allTokens = [entry.key, entry.name, ...entry.aliases];
  for (const token of allTokens) {
    const norm = normalizeName(token);
    if (!norm) continue;
    if (!lookup.has(norm)) lookup.set(norm, entry.key);
    tokensDesc.push({ token: norm, key: entry.key });
  }
}
tokensDesc.sort((a, b) => b.token.length - a.token.length);

export const dictionary = {
  /**
   * 归一化项目名 → item_key；未命中返回 null（由调用方按原名对齐）。
   * @param {string} itemName
   * @returns {string|null}
   */
  normalizeKey(itemName) {
    const norm = normalizeName(itemName);
    if (!norm) return null;
    if (lookup.has(norm)) return lookup.get(norm);
    // 镜检 / 尿液项目不做包含匹配，避免「镜检白细胞」被误归为血常规 WBC
    if (NO_CONTAINS_MARKERS.some((mk) => norm.includes(mk))) return null;
    // 包含匹配（token 至少 2 字符，避免单字符误命中）
    for (const { token, key } of tokensDesc) {
      if (token.length >= 2 && norm.includes(token)) return key;
    }
    return null;
  },

  /**
   * item_key → 中文显示名（未命中返回原 key）。
   * @param {string} itemKey
   * @returns {string}
   */
  displayName(itemKey) {
    return keyToName.get(itemKey) || itemKey;
  },

  /** 返回字典条目（只读副本） */
  list() {
    return ENTRIES.map((e) => ({ ...e, aliases: [...e.aliases] }));
  },
};

export default dictionary;
