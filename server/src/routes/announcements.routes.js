/**
 * 系统公告路由。
 *
 * 端点：
 *   GET    /api/announcements/active  公开（登录页也要展示，无需登录）——仅启用中的公告
 *   GET    /api/announcements         管理员——全部公告（含停用）
 *   POST   /api/announcements         管理员——新建
 *   PATCH  /api/announcements/:id     管理员——修改（局部更新）
 *   DELETE /api/announcements/:id     管理员——删除
 *
 * 说明：`/active` 必须定义在需要鉴权的路由之前，且不挂 auth，否则登录页取不到公告。
 */
import { Router } from 'express';
import { z } from 'zod';
import { auth, requireAdmin } from '../middlewares/auth.js';
import { validate } from '../middlewares/validate.js';
import { announcementService, CONTENT_MAX, TITLE_MAX } from '../services/announcementService.js';
import { ok } from '../utils/response.js';

const router = Router();

const idParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

const titleSchema = z
  .string()
  .trim()
  .min(1, '标题不能为空')
  .max(TITLE_MAX, `标题最多 ${TITLE_MAX} 字`);

const contentSchema = z
  .string()
  .trim()
  .min(1, '正文不能为空')
  .max(CONTENT_MAX, `正文最多 ${CONTENT_MAX} 字`);

const levelSchema = z.enum(['info', 'important'], {
  invalid_type_error: '级别仅支持 info 或 important',
});

const enabledSchema = z.boolean();
const sortOrderSchema = z.number().int().min(-9999).max(9999);

const createSchema = z.object({
  title: titleSchema,
  content: contentSchema,
  level: levelSchema.optional().default('info'),
  enabled: enabledSchema.optional().default(true),
  sortOrder: sortOrderSchema.optional().default(0),
});

const updateSchema = z
  .object({
    title: titleSchema.optional(),
    content: contentSchema.optional(),
    level: levelSchema.optional(),
    enabled: enabledSchema.optional(),
    sortOrder: sortOrderSchema.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: '至少需要提供一个待修改字段' });

// ---------- 公开端点（登录页 / 全局公告台） ----------
router.get('/active', (req, res, next) => {
  try {
    return ok(res, announcementService.listActive());
  } catch (err) {
    return next(err);
  }
});

// ---------- 以下全部需要登录 + 管理员 ----------
router.get('/', auth, requireAdmin, (req, res, next) => {
  try {
    return ok(res, announcementService.list());
  } catch (err) {
    return next(err);
  }
});

router.post('/', auth, requireAdmin, validate({ body: createSchema }), (req, res, next) => {
  try {
    return ok(res, announcementService.create(req.body, req.user.id), '公告已发布');
  } catch (err) {
    return next(err);
  }
});

router.patch(
  '/:id',
  auth,
  requireAdmin,
  validate({ params: idParamSchema, body: updateSchema }),
  (req, res, next) => {
    try {
      return ok(res, announcementService.update(req.params.id, req.body), '公告已更新');
    } catch (err) {
      return next(err);
    }
  },
);

router.delete('/:id', auth, requireAdmin, validate({ params: idParamSchema }), (req, res, next) => {
  try {
    announcementService.remove(req.params.id);
    return ok(res, null, '公告已删除');
  } catch (err) {
    return next(err);
  }
});

export default router;
