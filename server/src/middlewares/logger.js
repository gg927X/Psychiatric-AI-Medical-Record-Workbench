/**
 * 请求日志中间件。
 * 职责：基于 morgan 记录 HTTP 访问日志，并通过统一 logger 输出；健康检查与测试环境跳过。
 */
import morgan from 'morgan';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';

/**
 * 返回 morgan 中间件（test 环境返回 no-op）。
 * @returns {import('express').RequestHandler}
 */
export function requestLogger() {
  if (config.env === 'test') {
    return (req, res, next) => next();
  }
  return morgan(':method :url :status :res[content-length] - :response-time ms', {
    stream: {
      write: (message) => logger.info(message.trim()),
    },
    skip: (req) => req.originalUrl === '/api/health',
  });
}

export default requestLogger;
