/**
 * RSS / Atom 订阅路由。
 * 用户只能管理自己的订阅选择与已读/收藏状态；订阅源由管理员维护。
 */
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { auth, requireAdmin } from '../middlewares/auth.js';
import { validate } from '../middlewares/validate.js';
import { rssService } from '../services/rssService.js';
import { AppError, ErrorCode } from '../utils/errors.js';
import { ok } from '../utils/response.js';

const router = Router();
router.use(auth);

const opmlUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    const filename = String(file.originalname || '').toLowerCase();
    if (!filename.endsWith('.opml') && !filename.endsWith('.xml')) {
      cb(new AppError(ErrorCode.INVALID_PARAM, '只支持 .opml 或 .xml 文件', 400));
      return;
    }
    cb(null, true);
  },
});

const idSchema = z.object({ id: z.coerce.number().int().positive() });
const sourceSchema = z.object({
  name: z.string().trim().min(1, '名称不能为空').max(80),
  url: z.string().trim().min(1, '订阅地址不能为空').max(2000),
  category: z.string().trim().max(40).optional(),
  enabled: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});
const subscriptionsSchema = z.object({
  sourceIds: z.array(z.coerce.number().int().positive()).max(100),
});
const itemsQuerySchema = z.object({
  sourceIds: z.string().optional().default(''),
  unread: z.coerce.number().int().min(0).max(1).optional().default(0),
  favorite: z.coerce.number().int().min(0).max(1).optional().default(0),
  category: z.string().trim().max(40).optional().default(''),
});

function parseSourceIds(value) {
  return String(value || '')
    .split(',')
    .map((n) => Number(n))
    .filter((n) => Number.isInteger(n) && n > 0);
}

// ---------------- 用户：订阅源 / 订阅选择 / 内容 ----------------
router.get('/sources', (req, res, next) => {
  try {
    return ok(res, rssService.listUserSources(req.user.id));
  } catch (err) {
    return next(err);
  }
});

router.put('/subscriptions', validate({ body: subscriptionsSchema }), (req, res, next) => {
  try {
    return ok(res, rssService.setSubscriptions(req.user.id, req.body.sourceIds), '订阅已更新');
  } catch (err) {
    return next(err);
  }
});

router.get('/items', validate({ query: itemsQuerySchema }), (req, res, next) => {
  try {
    return ok(
      res,
      rssService.listItems(req.user.id, {
        sourceIds: parseSourceIds(req.query.sourceIds),
        unreadOnly: req.query.unread === 1,
        favoriteOnly: req.query.favorite === 1,
        category: req.query.category || '',
      }),
    );
  } catch (err) {
    return next(err);
  }
});

router.post(
  '/items/:id/read',
  validate({ params: idSchema, body: z.object({ read: z.boolean().optional() }) }),
  (req, res, next) => {
    try {
      rssService.markRead(req.user.id, req.params.id, req.body.read !== false);
      return ok(res, null, '已更新已读状态');
    } catch (err) {
      return next(err);
    }
  },
);

router.post(
  '/items/:id/favorite',
  validate({ params: idSchema, body: z.object({ favorite: z.boolean() }) }),
  (req, res, next) => {
    try {
      rssService.setFavorite(req.user.id, req.params.id, req.body.favorite);
      return ok(res, null, '已更新收藏状态');
    } catch (err) {
      return next(err);
    }
  },
);

// ---------------- 管理员：订阅源维护 / 手动刷新 ----------------
router.get('/admin/sources', requireAdmin, (req, res, next) => {
  try {
    return ok(res, rssService.listAdminSources());
  } catch (err) {
    return next(err);
  }
});

router.post('/admin/opml', requireAdmin, opmlUpload.single('file'), (req, res, next) => {
  try {
    if (!req.file) throw new AppError(ErrorCode.INVALID_PARAM, '请选择 OPML 文件', 400);
    const result = rssService.importOpml(req.file.buffer);
    return ok(
      res,
      result,
      `OPML 导入完成：新增 ${result.imported} 个，跳过重复 ${result.duplicates} 个`,
    );
  } catch (err) {
    return next(err);
  }
});

router.post('/admin/sources', requireAdmin, validate({ body: sourceSchema }), (req, res, next) => {
  try {
    return ok(res, rssService.createSource(req.body), '订阅源已创建');
  } catch (err) {
    return next(err);
  }
});

router.put(
  '/admin/sources/:id',
  requireAdmin,
  validate({ params: idSchema, body: sourceSchema.partial() }),
  (req, res, next) => {
    try {
      return ok(res, rssService.updateSource(req.params.id, req.body), '订阅源已更新');
    } catch (err) {
      return next(err);
    }
  },
);

router.delete('/admin/sources/:id', requireAdmin, validate({ params: idSchema }), (req, res, next) => {
  try {
    rssService.removeSource(req.params.id);
    return ok(res, null, '订阅源已删除');
  } catch (err) {
    return next(err);
  }
});

router.post('/admin/refresh', requireAdmin, (req, res, next) => {
  const id = Number(req.body?.id) || 0;
  const task = id ? rssService.refreshSource(id).then((result) => [result]) : rssService.refreshAll();
  task
    .then((result) => ok(res, result, '刷新完成'))
    .catch(next);
});

export default router;
