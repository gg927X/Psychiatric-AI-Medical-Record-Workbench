/**
 * LLM 错误码定义与归一化。
 * 职责：把 DeepSeek 调用的各类失败统一映射为 AppError（3001~3006），避免抛出裸异常；
 *       并把上游原始报错（含 request_id）与响应体保留在 err.data 中，便于事后诊断。
 *
 * 设计要点：
 *  - 503「服务繁忙」与 504「网关超时」语义不同，分别归 3005 / 3004，不可混为一谈
 *    （此前把所有 5xx 一律当 3004「超时」并对外返回 504，会误导用户以为是我们超时）。
 *  - 5xx 与响应体异常属**可重试**，由 deepseekClient 做指数退避重试；
 *    认证/余额类错误不可重试，需立即反馈用户。
 */
import { AppError, ErrorCode } from '../../utils/errors.js';

/** LLM 相关错误码（与架构 8.1 一致，3005/3006 为本次新增） */
export const LLM_ERROR_CODES = Object.freeze({
  INVALID_KEY: ErrorCode.DEEPSEEK_INVALID_KEY, // 3001
  INSUFFICIENT_BALANCE: ErrorCode.DEEPSEEK_INSUFFICIENT_BALANCE, // 3002
  RATE_LIMIT: ErrorCode.DEEPSEEK_RATE_LIMIT, // 3003
  TIMEOUT: ErrorCode.DEEPSEEK_TIMEOUT, // 3004
  SERVICE_BUSY: ErrorCode.DEEPSEEK_SERVICE_BUSY, // 3005
  BAD_RESPONSE: ErrorCode.DEEPSEEK_BAD_RESPONSE, // 3006
});

/**
 * 可重试的错误码集合。
 * 说明：限流、超时、上游 5xx、响应体异常都可以通过「稍后重试」改善；
 *       认证/余额/未配置 Key 属确定性失败，重试无意义。
 */
export const RETRYABLE_LLM_CODES = new Set([
  ErrorCode.DEEPSEEK_RATE_LIMIT, // 3003
  ErrorCode.DEEPSEEK_TIMEOUT, // 3004
  ErrorCode.DEEPSEEK_SERVICE_BUSY, // 3005
  ErrorCode.DEEPSEEK_BAD_RESPONSE, // 3006
]);

/**
 * 从上游响应体中尽力提取结构化错误信息。**任何异常都不得抛出**。
 * 支持 DeepSeek 的 `{ error: { message, type, code } }` 结构，并从 message 文本中兜底抓取
 * `request_id: xxx`（便于用户向 DeepSeek 反馈定位）。
 * @param {string} bodyText 原始响应体
 * @returns {{ message:string, type:string, code:string, requestId:string }}
 */
export function extractUpstreamError(bodyText) {
  const empty = { message: '', type: '', code: '', requestId: '' };
  if (!bodyText) return empty;
  const text = String(bodyText);
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* 非 JSON（如网关 HTML 错误页），仅尝试从文本抓 request_id */
  }

  const err = parsed && typeof parsed === 'object' ? parsed.error || parsed : null;
  const message = err && typeof err === 'object' ? String(err.message || '') : '';
  const type = err && typeof err === 'object' ? String(err.type || '') : '';
  const code = err && typeof err === 'object' ? String(err.code || '') : '';

  // request_id 常见于 message 文本内，形如「(request_id: dfdd88e0-...)」
  const m = /request_id["'\s:]+([A-Za-z0-9_-]+)/i.exec(`${message}\n${text}`);
  const requestId = m ? m[1] : '';

  return { message, type, code, requestId };
}

/**
 * 依据 HTTP 状态码归一化为 AppError，并把上游细节放进 data（供前端展示与排障）。
 * @param {number} status
 * @param {string} [bodyText]
 * @returns {AppError}
 */
export function mapHttpStatus(status, bodyText = '') {
  const upstream = extractUpstreamError(bodyText);
  const detail = String(bodyText || '').slice(0, 500);
  const meta = {
    status,
    requestId: upstream.requestId || null,
    upstreamType: upstream.type || null,
    upstreamCode: upstream.code || null,
    detail: detail || null,
  };
  // 上游自己给的原因，优先展示给用户看
  const reason = upstream.message ? `：${upstream.message.slice(0, 300)}` : '';
  // request_id 常已包含在上游 message 文本内，避免重复追加（如「…is invalid (request_id: xxx)（request_id: xxx）」）
  const ridTip =
    upstream.requestId && !String(upstream.message || '').includes(upstream.requestId)
      ? `（request_id: ${upstream.requestId}）`
      : '';

  if (status === 401 || status === 403) {
    return new AppError(
      ErrorCode.DEEPSEEK_INVALID_KEY,
      `API Key 无效或无权限（${status}）${reason}${ridTip}。请确认 Key 是否复制完整、是否已失效或被停用。`,
      400,
      meta,
    );
  }
  if (status === 402) {
    return new AppError(
      ErrorCode.DEEPSEEK_INSUFFICIENT_BALANCE,
      `账户余额不足（402）${reason}${ridTip}`,
      402,
      meta,
    );
  }
  if (status === 429) {
    return new AppError(
      ErrorCode.DEEPSEEK_RATE_LIMIT,
      `请求被限流（429），请稍后重试${reason}${ridTip}`,
      429,
      meta,
    );
  }
  if (status === 504) {
    return new AppError(
      ErrorCode.DEEPSEEK_TIMEOUT,
      `网关超时（504），已自动重试仍失败${reason}${ridTip}`,
      504,
      meta,
    );
  }
  if (status >= 500) {
    // 500 / 502 / 503：上游服务异常或繁忙 —— 与「超时」区分开，HTTP 也返回 503 而非 504
    return new AppError(
      ErrorCode.DEEPSEEK_SERVICE_BUSY,
      `模型服务暂时不可用（${status}），已自动重试仍失败，请稍后再试${reason}${ridTip}`,
      503,
      meta,
    );
  }
  return new AppError(
    ErrorCode.DEEPSEEK_INVALID_KEY,
    `模型请求校验失败（${status}）${reason}${ridTip}`,
    400,
    meta,
  );
}

/**
 * 将任意异常（网络错误 / 超时 / 已有 AppError）归一化为 AppError。
 * 网络不可达与超时统一归 3004。
 * @param {unknown} err
 * @param {string} [context]
 * @returns {AppError}
 */
export function normalizeLlmError(err, context = '模型调用失败') {
  if (err instanceof AppError) return err;
  if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
    return new AppError(ErrorCode.DEEPSEEK_TIMEOUT, `${context}：请求超时`, 504, {
      detail: String(err?.message || ''),
    });
  }
  return new AppError(
    ErrorCode.DEEPSEEK_TIMEOUT,
    `${context}：${err?.message || '网络错误或无法连接'}`,
    504,
    { detail: String(err?.message || '') },
  );
}

export default {
  LLM_ERROR_CODES,
  RETRYABLE_LLM_CODES,
  extractUpstreamError,
  mapHttpStatus,
  normalizeLlmError,
};
