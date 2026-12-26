/** 诊断拆分：逗号属于完整诊断名称，分号/换行才是多条诊断分隔符 */
export function splitDiagnoses(text: unknown): string[] {
  return String(text ?? '')
    .split(/[；;\r\n]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

export function firstDiagnosis(text: unknown): string {
  return splitDiagnoses(text)[0] || '';
}
