/**
 * 入院时间归一与业务校验。
 * 职责：把「新增患者 / 修改入院时间」拿到的多种格式输入统一成 'YYYY-MM-DD HH:mm:ss'，
 *       并拦住两类不合理取值（晚于当前时间、早于 1950 年）。
 *
 * 与前端 web/src/utils/admissionTime.ts 的规则、提示文案**一一对应**，
 * 改任何一条规则都必须同步另一处，否则会出现「前端放行、后端报错」或反之。
 *
 * 本文件额外兼容 Date / Excel 序列号（如 46000），是供 Excel 导入链路复用；
 * HTTP 入参经 zod 限定为 string，前端因此**刻意只实现文本格式**——
 * 避免用户在界面里贴 46000 被解释成 2025-12-09 这种反直觉结果。
 */
import { now, parseDateTime } from './datetime.js';

/** 允许的最早入院时间（防止把 1900 之类的误填值写进库） */
export const ADMISSION_MIN = '1950-01-01 00:00:00';

/**
 * 归一 + 业务校验入院时间。
 *
 * @param {*} raw 用户原始输入（通常为字符串，也兼容 Date / Excel 序列号）
 * @param {string} [nowStr] 当前时间字符串（同格式），默认取 now()；测试可注入固定值
 * @returns {{ value: string|null, error: string|null }}
 *   value 为规范化后的 'YYYY-MM-DD HH:mm:ss'（成功时），失败为 null；
 *   error 为中文提示（失败时），成功为 null。
 */
export function normalizeAdmissionTime(raw, nowStr = now()) {
  const isString = typeof raw === 'string';
  const trimmed = isString ? raw.trim() : raw;

  // 1) 空 / 全空白
  if (trimmed === null || trimmed === undefined || (isString && trimmed === '')) {
    return { value: null, error: '入院时间不能为空' };
  }

  // 2) 无法解析的格式
  const value = parseDateTime(trimmed);
  if (!value) {
    return {
      value: null,
      error: '入院时间格式无法识别，请使用 2026-10-05 或 2026-10-05 08:30 这样的格式',
    };
  }

  // 3) 未来时间。规范化结果是定长字符串，直接字典序比较即可，
  //    刻意不用 new Date(str) > new Date()：时区/格式差异都会让判断失真。
  if (value > nowStr) {
    return { value: null, error: '入院时间不能晚于当前时间' };
  }

  // 4) 过早
  if (value < ADMISSION_MIN) {
    return { value: null, error: '入院时间过早，请确认是否填写正确（不得早于 1950-01-01）' };
  }

  // 5) 通过
  return { value, error: null };
}

export default { normalizeAdmissionTime, ADMISSION_MIN };
