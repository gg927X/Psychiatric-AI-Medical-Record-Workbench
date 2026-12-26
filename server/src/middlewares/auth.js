/**
 * 认证中间件。
 * 职责：从 HttpOnly Cookie（优先）或 Authorization: Bearer 解析 JWT，注入 req.user；未登录抛 1002。
 * 说明：解析 JWT 后会从库重读用户，保证角色变更/账号删除即时生效（role 为实时值而非令牌快照）。
 */
import { config } from '../config/index.js';
import { AppError, ErrorCode } from '../utils/errors.js';
import { authService } from '../services/authService.js';

/**
 * 受保护路由的鉴权中间件。
 * @type {import('express').RequestHandler}
 */
export function auth(req, res, next) {
  try {
    let token = null;

    if (req.cookies && req.cookies[config.cookieName]) {
      token = req.cookies[config.cookieName];
    }

    if (!token && req.headers.authorization) {
      const header = String(req.headers.authorization);
      if (header.toLowerCase().startsWith('bearer ')) {
        token = header.slice(7).trim();
      }
    }

    if (!token) {
      throw new AppError(ErrorCode.UNAUTHORIZED, '未登录或登录态失效', 401);
    }

    // 先校验令牌签名，再从库重读用户（令牌有效但账号已删除 → 1002）
    const payload = authService.verifyToken(token);
    const row = authService.findById(payload.id);
    if (!row) {
      throw new AppError(ErrorCode.UNAUTHORIZED, '用户不存在或登录态失效', 401);
    }
    // 令牌版本比对：改密/管理员重置密码会使 token_version +1，
    // 版本不一致说明令牌签发于改密之前 → 视为失效（防止改密后旧会话仍可用）
    if ((payload.tv ?? 0) !== (row.token_version || 0)) {
      throw new AppError(ErrorCode.UNAUTHORIZED, '密码已变更，请重新登录', 401);
    }

    req.user = {
      id: row.id,
      // 8 位纯数字业务编号：始终以库内实时值为准（老令牌里可能没有该字段）
      userNo: row.user_no || '',
      username: row.username,
      displayName: row.display_name || '',
      role: row.role || 'user',
    };

    // 内容编辑（editor）只能进统一后台的站点接口：
    // 临床业务（患者/检验/影像/病历/AI 分析/系统设置等）与用户管理一律 403。
    // 这里做全局兜底，避免新增业务路由时漏挂权限中间件。
    if (req.user.role === 'editor' && !isEditorAllowedPath(req)) {
      throw new AppError(ErrorCode.FORBIDDEN, '内容编辑账号仅可访问站点管理接口', 403);
    }

    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * editor 允许访问的接口前缀白名单。
 * - /api/site/*   统一后台站点内容
 * - /api/auth/me|logout|change-password  自身登录态
 * - /api/public/* 公共只读（天气/已发布内容，供静态站调用）
 * @param {import('express').Request} req
 * @returns {boolean}
 */
function isEditorAllowedPath(req) {
  const url = String(req.originalUrl || req.url || '');
  const pathOnly = url.split('?')[0];
  if (pathOnly === '/api/site' || pathOnly.startsWith('/api/site/')) return true;
  if (pathOnly === '/api/public' || pathOnly.startsWith('/api/public/')) return true;
  return [
    '/api/auth/me',
    '/api/auth/logout',
    '/api/auth/change-password',
  ].includes(pathOnly);
}

/**
 * 管理员权限中间件：需在 auth 之后使用。非 admin 抛 1005。
 * @type {import('express').RequestHandler}
 */
export function requireAdmin(req, res, next) {
  try {
    if (!req.user || req.user.role !== 'admin') {
      throw new AppError(ErrorCode.FORBIDDEN, '需要管理员权限', 403);
    }
    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * 站点管理权限中间件：admin 或 editor 可进，其余 1005。
 * @type {import('express').RequestHandler}
 */
export function requireSiteAccess(req, res, next) {
  try {
    const role = req.user && req.user.role;
    if (role !== 'admin' && role !== 'editor') {
      throw new AppError(ErrorCode.FORBIDDEN, '需要站点管理权限', 403);
    }
    return next();
  } catch (err) {
    return next(err);
  }
}

export default auth;
