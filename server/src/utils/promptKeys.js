/**
 * 多 Provider 与全局提示词的共享常量。
 * 职责：作为 provider 枚举、prompt key 白名单与项目分组的单一来源，避免多文件各自硬编码。
 */

/** 支持的 LLM Provider 枚举（DeepSeek 为默认/第一顺位） */
export const PROVIDERS = Object.freeze(['deepseek', 'openai_compatible']);

/** 全量提示词模板 key（白名单，管理员全局提示词编辑与后端校验共用） */
export const PROMPT_KEYS = Object.freeze([
  'medical-record',
  'present-illness-rewrite',
  'lab-interpret',
  'lab-summary',
  'lab-trend',
  'imaging-interpret',
  'imaging-summary',
  'comprehensive-summary',
]);

/** 模板 key → 展示标签 */
export const PROMPT_LABELS = Object.freeze({
  'medical-record': '病历生成',
  'present-illness-rewrite': '现病史改写',
  'lab-interpret': '检验解读',
  'lab-summary': '检验多报告综合分析',
  'lab-trend': '检验趋势',
  'imaging-interpret': '影像单份解读',
  'imaging-summary': '影像综合评估',
  'comprehensive-summary': '检验检查联合综合分析',
});

/**
 * 项目分组：一个「项目」→ 一组模板 key（可扩展；新增项目只需在此追加）。
 * 设置页管理员区按 project 分成四组：病历生成 / 检验分析 / 检查分析 / 综合分析。
 */
export const PROMPT_PROJECTS = Object.freeze({
  'medical-record': '病历生成',
  'present-illness-rewrite': '病历生成',
  'lab-interpret': '检验分析',
  'lab-summary': '检验分析',
  'lab-trend': '检验分析',
  'imaging-interpret': '检查分析',
  'imaging-summary': '检查分析',
  'comprehensive-summary': '综合分析',
});

export default { PROVIDERS, PROMPT_KEYS, PROMPT_LABELS, PROMPT_PROJECTS };
