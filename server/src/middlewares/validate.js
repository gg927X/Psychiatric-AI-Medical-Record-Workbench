/**
 * zod 校验中间件工厂。
 * 职责：按 { body, query, params } 对请求进行 schema 校验，校验失败抛出 2001 由 errorHandler 统一返回。
 */
import { ZodError } from 'zod';
import { AppError, ErrorCode } from '../utils/errors.js';

/**
 * 生成校验中间件。
 * @param {{ body?: import('zod').ZodTypeAny, query?: import('zod').ZodTypeAny, params?: import('zod').ZodTypeAny }} schemas
 * @returns {import('express').RequestHandler}
 */
export function validate(schemas = {}) {
  return (req, res, next) => {
    try {
      if (schemas.body) {
        req.body = schemas.body.parse(req.body ?? {});
      }
      if (schemas.query) {
        // Express 4 允许直接赋值 req.query
        req.query = schemas.query.parse(req.query ?? {});
      }
      if (schemas.params) {
        req.params = schemas.params.parse(req.params ?? {});
      }
      return next();
    } catch (err) {
      if (err instanceof ZodError) {
        const detail = err.issues
          .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
          .join('; ');
        return next(
          new AppError(ErrorCode.INVALID_PARAM, `请求参数非法：${detail}`, 400, {
            issues: err.issues,
          }),
        );
      }
      return next(err);
    }
  };
}

export default validate;
