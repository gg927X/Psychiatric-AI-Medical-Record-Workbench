/**
 * 统一响应包装工具。
 * 职责：提供 ok()/fail() 两个函数，保证所有接口返回统一结构 { code, message, data }。
 */
import { ErrorCode, httpStatusByCode } from './errors.js';

/**
 * 成功响应。
 * @param {import('express').Response} res
 * @param {*} [data=null] 响应数据
 * @param {string} [message='ok'] 可读提示
 * @returns {import('express').Response}
 */
export function ok(res, data = null, message = 'ok') {
  return res.status(200).json({ code: ErrorCode.OK, message, data });
}

/**
 * 失败响应（当需要手动返回错误、而不走 errorHandler 时使用）。
 * @param {import('express').Response} res
 * @param {number} code 业务错误码
 * @param {string} message 可读错误信息
 * @param {*} [data=null] 附加数据
 * @param {number} [httpStatus] 覆盖默认 HTTP 状态码
 * @returns {import('express').Response}
 */
export function fail(res, code, message, data = null, httpStatus) {
  const status = httpStatus || httpStatusByCode[code] || 400;
  return res.status(status).json({ code, message, data });
}

export default { ok, fail };
