/**
 * 统一错误处理中间件。
 * 职责：把任意异常归一化为 { code, message, data }；处理 404、JSON 解析错误、multer 错误等。
 */
import { AppError, ErrorCode, httpStatusByCode } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

/**
 * 未匹配路由处理器：返回 404 + 9000。
 * @type {import('express').RequestHandler}
 */
export function notFoundHandler(req, res) {
  res.status(404).json({
    code: ErrorCode.INTERNAL_ERROR,
    message: `接口不存在：${req.method} ${req.originalUrl}`,
    data: null,
  });
}

/**
 * 全局错误处理器。
 * @type {import('express').ErrorRequestHandler}
 */
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    return next(err);
  }

  let code = ErrorCode.INTERNAL_ERROR;
  let message = '服务器内部错误';
  let httpStatus = 500;
  let data = null;

  if (err instanceof AppError || err?.isAppError) {
    code = err.code;
    message = err.message;
    httpStatus = err.httpStatus || httpStatusByCode[code] || 500;
    data = err.data ?? null;
  } else if (err?.type === 'entity.parse.failed') {
    code = ErrorCode.INVALID_PARAM;
    message = '请求体 JSON 解析失败';
    httpStatus = 400;
  } else if (err?.name === 'MulterError') {
    code = ErrorCode.FILE_FORMAT_ERROR;
    message = `文件上传失败：${err.message}`;
    httpStatus = 400;
  } else if (err?.status && Number.isInteger(err.status)) {
    // 其他带 status 的错误（如 body-parser 体积超限）
    httpStatus = err.status;
    code = err.status === 413 ? ErrorCode.FILE_FORMAT_ERROR : ErrorCode.INVALID_PARAM;
    message = err.message || message;
  }

  // 日志等级：
  //   AppError 是「已归一化的预期失败」（如上游 DeepSeek 返回 401/429/503、业务校验不通过），
  //   不是未处理异常 —— 记 warn + 简洁消息，不打堆栈、不出现「未处理异常」字样。
  //   此前对所有 httpStatus>=500 一律按未处理异常打 error+堆栈，导致上游 503 被误报成程序崩溃，
  //   误导排查方向。
  //   只有真正未预期的异常（非 AppError）才记 error + 堆栈。
  if (err instanceof AppError || err?.isAppError) {
    logger.warn(`${req.method} ${req.originalUrl} -> code=${code} ${message}`);
  } else if (httpStatus >= 500) {
    logger.error(`未处理异常 ${req.method} ${req.originalUrl}:`, err?.stack || err);
  } else {
    logger.warn(`${req.method} ${req.originalUrl} -> code=${code} ${message}`);
  }

  res.status(httpStatus).json({ code, message, data });
}

export default errorHandler;
