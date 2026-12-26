/**
 * 认证路由。
 * 职责：登录（签发 HttpOnly Cookie JWT）、自助注册、退出（清除 Cookie）、获取当前用户。
 * 公开接口（无需登录）：/login、/register、/register-status、/logout。
 */
import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middlewares/validate.js';
import { auth } from '../middlewares/auth.js';
import { authService } from '../services/authService.js';
import { loginGuard } from '../services/loginGuard.js';
import { ok } from '../utils/response.js';
import { config } from '../config/index.js';
import { AppError, ErrorCode } from '../utils/errors.js';
import { displayNameSchema, passwordSchema, usernameSchema } from '../utils/credentialRules.js';

const router = Router();

const loginSchema = z.object({
  username: z.string().trim().min(1, '账号不能为空'),
  password: z.string().min(1, '密码不能为空'),
});

/**
 * 注册请求体：只认 username / password / displayName。
 * 刻意**不接受 role** —— zod 默认丢弃未声明字段，故伪造 `role:'admin'` 无效，
 * 注册出来的账号恒为普通用户（服务层 authService.register 也硬编码 role:'user'，双重保险）。
 */
const registerSchema = z.object({
  username: usernameSchema,
  password: passwordSchema,
  displayName: displayNameSchema.optional(),
});

/** 登录 Cookie 选项（HttpOnly + sameSite=lax） */
function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    path: '/',
    maxAge: config.cookieMaxAgeMs,
  };
}

/** 清除 Cookie 的选项（不含 maxAge） */
function clearCookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    path: '/',
  };
}

// POST /api/auth/login —— 账号密码登录（带失败限流：同 IP+用户名连续失败 5 次锁 15 分钟）
router.post('/login', validate({ body: loginSchema }), (req, res, next) => {
  try {
    const ip = req.ip || req.socket?.remoteAddress || '';
    const { username, password } = req.body;
    // 先判锁定（1006/429），再做密码校验；锁定期内即使密码正确也不放行
    loginGuard.assertNotLocked(ip, username);
    try {
      const { user, token } = authService.login(username, password);
      loginGuard.reset(ip, username);
      res.cookie(config.cookieName, token, cookieOptions());
      return ok(res, { user }, '登录成功');
    } catch (err) {
      // 只有「账号或密码错误」计失败；参数/服务端异常等不计入
      if (err instanceof AppError && err.code === ErrorCode.INVALID_CREDENTIALS) {
        loginGuard.recordFailure(ip, username);
      }
      throw err;
    }
  } catch (err) {
    return next(err);
  }
});

// GET /api/auth/register-status —— 是否开放自助注册（公开，供登录页决定是否显示入口）
router.get('/register-status', (req, res) =>
  ok(res, {
    enabled: config.allowRegistration,
    // 密码策略一并下发给前端渲染提示文案，避免前后端各写一份说明而说法不一致
    passwordPolicy: 'none',
  }),
);

// POST /api/auth/register —— 自助注册（注册成功即登录，直接下发 Cookie）
router.post('/register', validate({ body: registerSchema }), (req, res, next) => {
  try {
    if (!config.allowRegistration) {
      throw new AppError(ErrorCode.FORBIDDEN, '系统已关闭自助注册，请联系管理员添加账号', 403);
    }
    const { user, token } = authService.register(req.body);
    res.cookie(config.cookieName, token, cookieOptions());
    return ok(res, { user }, '注册成功');
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/logout —— 退出登录
router.post('/logout', (req, res) => {
  res.clearCookie(config.cookieName, clearCookieOptions());
  return ok(res, null, '已退出登录');
});

// GET /api/auth/me —— 当前登录用户
router.get('/me', auth, (req, res, next) => {
  try {
    return ok(res, authService.getUser(req.user.id));
  } catch (err) {
    return next(err);
  }
});

export default router;
