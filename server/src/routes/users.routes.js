/**
 * 用户管理路由（管理员专用）。
 * 职责：账号列表 / 新建 / 编辑（含重置密码）/ 删除。
 * 鉴权：全部接口先登录（auth）再要求管理员（requireAdmin），非管理员返回 1005。
 * 安全：响应体一律不含 password_hash 与明文 API Key。
 * 密码：不做复杂度限制（与自助注册同源规则，见 utils/credentialRules.js）。
 */
import { Router } from 'express';
import { z } from 'zod';
import { auth, requireAdmin } from '../middlewares/auth.js';
import { validate } from '../middlewares/validate.js';
import { userService } from '../services/userService.js';
import { ok } from '../utils/response.js';
import {
  displayNameSchema,
  passwordSchema,
  roleSchema,
  usernameSchema,
} from '../utils/credentialRules.js';

const router = Router();

// 所有用户管理接口均需登录 + 管理员权限
router.use(auth, requireAdmin);

const idParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

// 账号 / 密码 / 显示名 / 角色 的校验规则统一来自 utils/credentialRules.js
// （与自助注册共用，密码不做复杂度限制）

const createSchema = z.object({
  username: usernameSchema,
  password: passwordSchema,
  displayName: displayNameSchema.optional(),
  role: roleSchema.optional().default('user'),
});

const updateSchema = z
  .object({
    displayName: displayNameSchema.optional(),
    role: roleSchema.optional(),
    password: passwordSchema.optional(),
  })
  .refine((v) => v.displayName !== undefined || v.role !== undefined || v.password !== undefined, {
    message: '至少需要提供 displayName、role 或 password 之一',
  });

// GET /api/users —— 账号列表
router.get('/', (req, res, next) => {
  try {
    return ok(res, userService.list());
  } catch (err) {
    return next(err);
  }
});

// POST /api/users —— 新建账号
router.post('/', validate({ body: createSchema }), (req, res, next) => {
  try {
    const user = userService.create(req.body);
    return ok(res, user, '账号创建成功');
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/users/:id —— 修改显示名 / 角色 / 重置密码
router.patch('/:id', validate({ params: idParamSchema, body: updateSchema }), (req, res, next) => {
  try {
    const user = userService.update(req.params.id, req.body);
    return ok(res, user, '账号已更新');
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/users/:id —— 删除账号
router.delete('/:id', validate({ params: idParamSchema }), (req, res, next) => {
  try {
    userService.remove(req.params.id, req.user.id);
    return ok(res, null, '账号已删除');
  } catch (err) {
    return next(err);
  }
});

export default router;
