/**
 * 样本类别归一。
 * 职责：把院内「报告类别名」（`lab_reports.report_type`，如「血液分析」「血液分析+CRP」
 *       「尿液分析」「凝血常规四项,血浆D-二聚体（D-Dimer）」「肝功能九项,肾功能四项（含GFR）,…」）
 *       归一为**稳定的粗粒度样本桶**，供趋势对齐时区分「同英文缩写、不同样本类型」的检验项目
 *       （如血液 RBC/WBC 与尿液镜检 RBC/WBC，二者英文缩写相同但物理意义完全不同）。
 *
 * 约定：
 *   - 只做保守粗分桶；同一逻辑报告跨日期必须落入同一桶（故不能直接用完整 report_type，
 *     否则「血液分析」与「血液分析+CRP」会被拆成两组）。
 *   - 未识别的报告名，取第一个分隔符前的片段作为桶名（兜底稳定）。
 */

/** 分桶规则（顺序敏感：更具体的标记优先） */
const RULES = [
  { cat: '尿', re: /尿/ },
  { cat: '凝血', re: /凝血|D-?二聚体|D-?Dimer|纤维蛋白/i },
  { cat: '血', re: /血液分析|血常规|血细胞|血Rt|CBC/i },
  { cat: '生化', re: /生化|肝功能|肾功能|肝功|肾功|心肌酶|心肌|血脂|电解质|血糖/ },
  { cat: '药物浓度', re: /药物浓度|血药浓度/ },
  { cat: '内分泌', re: /泌乳素|甲状腺|激素|内分泌/ },
];

/**
 * 归一报告类别名为样本桶名。
 * @param {string|undefined|null} reportType
 * @returns {string} 样本类别（如 '血'/'尿'/'凝血'/'生化'/'其他'/自定义前缀）
 */
export function sampleCategoryOf(reportType) {
  const raw = String(reportType || '')
    .replace(/^[\s*※·•]+/, '')
    .trim();
  if (!raw) return '其他';
  for (const { cat, re } of RULES) {
    if (re.test(raw)) return cat;
  }
  // 未识别：取第一个分隔符前的片段作为桶名（保持稳定）
  const prefix = raw.split(/[,，;；()（）\s]/)[0].trim();
  return prefix || '其他';
}

export default { sampleCategoryOf };
