/**
 * 账号 / 密码校验规则的唯一来源。
 *
 * 职责：供「管理员新建账号」与「用户自助注册」两条路径共用同一套规则，
 *       避免两边各写一份而后逐渐漂移。
 *
 * 密码策略（按用户要求）：**不做复杂度限制**，任意非空字符串均可，
 * 不要求字母数字混合、不要求长度下限、不禁止特殊字符。
 * 唯一限制是上限：bcrypt 只处理前 72 字节，超出部分会被静默丢弃
 * （两个前 72 字节相同的长密码会变成同一个密码），故在此显式拦截而不是让用户误解。
 */
import { z } from 'zod';

/** 密码最大字节数（bcrypt 有效输入上限） */
export const PASSWORD_MAX_BYTES = 72;

/** 用户名规则：3~32 位字母 / 数字 / 下划线 / 点 / 短横线 */
export const usernameSchema = z
  .string()
  .trim()
  .min(3, '用户名至少 3 位')
  .max(32, '用户名最多 32 位')
  .regex(/^[A-Za-z0-9_.-]+$/, '用户名仅支持字母、数字、下划线、点、短横线');

/**
 * 密码规则：仅「非空」+ 字节上限，无复杂度要求。
 * 注意：不对密码做 trim —— 用户输入的首尾空格属于密码的一部分，去掉会导致登录不上。
 */
export const passwordSchema = z
  .string()
  .min(1, '密码不能为空')
  .refine((v) => Buffer.byteLength(v, 'utf8') <= PASSWORD_MAX_BYTES, {
    message: `密码过长（最多 ${PASSWORD_MAX_BYTES} 字节，约 24 个汉字）`,
  });

/** 显示名规则 */
export const displayNameSchema = z.string().trim().max(32, '显示名最多 32 位');

/** 角色规则（仅管理员新建账号时可用；自助注册一律为 user，不接受该字段） */
export const roleSchema = z.enum(['admin', 'editor', 'user'], {
  invalid_type_error: '角色仅支持 admin / editor / user',
});

export default { PASSWORD_MAX_BYTES, usernameSchema, passwordSchema, displayNameSchema, roleSchema };
