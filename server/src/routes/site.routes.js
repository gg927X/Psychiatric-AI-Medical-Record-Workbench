/**
 * 统一后台 · 站点管理路由（/api/site）。
 *
 * 权限：
 *   - admin：全部（含分区内容、提示审核/删除/直接发布、回滚、删除资源）；
 *   - editor：导航 / 通知 / 排班 的编辑与发布、提示草稿提交、资源上传；
 *   - 其他角色由 auth 全局拦截（1005）。
 */
import { Router } from 'express';
import multer from 'multer';
import { auth, requireAdmin, requireSiteAccess } from '../middlewares/auth.js';
import { ok } from '../utils/response.js';
import { AppError, ErrorCode } from '../utils/errors.js';
import { config } from '../config/index.js';
import * as contentService from '../services/site/siteContentService.js';
import * as publishService from '../services/site/sitePublish.js';
import * as noteService from '../services/site/noteService.js';
import * as assetService from '../services/site/assetService.js';
import * as deployService from '../services/site/deployService.js';
import * as feedbackService from '../services/site/feedbackService.js';
import * as weatherService from '../services/site/weatherService.js';
import { getStatus } from '../services/site/statusService.js';
import { EDITABLE_SECTIONS } from '../services/site/validate.js';

const router = Router();
router.use(auth, requireSiteAccess);

/** 上传中间件：内存存储，大小上限来自配置 */
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.siteUploadMaxBytes, files: 1 },
});

/** 更新包上传：独立上限（默认 300MB） */
const deployUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.siteMaxPackageBytes, files: 1 },
});

/** 当前用户是否管理员 */
function isAdmin(user) {
  return Boolean(user && user.role === 'admin');
}

/** editor 只允许发布内容类（不含分区/提示/回滚） */
function assertPublishAllowed(kinds, user) {
  if (isAdmin(user)) return;
  const denied = (kinds || []).filter((k) => k === 'sections' || k === 'notes');
  if (denied.length) {
    throw new AppError(ErrorCode.FORBIDDEN, '编辑账号不能发布分区内容或提示条目', 403);
  }
}

// ---------------- 元信息 ----------------
router.get('/meta', (req, res, next) => {
  try {
    return ok(res, publishService.getSiteMeta());
  } catch (err) {
    return next(err);
  }
});

// ---------------- 内容（导航/通知/排班/分区） ----------------
router.get('/contents', (req, res, next) => {
  try {
    return ok(res, { items: contentService.listContents(), sections: EDITABLE_SECTIONS });
  } catch (err) {
    return next(err);
  }
});

router.get('/contents/:kind', (req, res, next) => {
  try {
    const kind = String(req.params.kind);
    const key = kind === 'section' ? String(req.query.key || '') : 'main';
    if (kind === 'section' && !EDITABLE_SECTIONS.includes(key)) {
      throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, `不支持的分区：${key}`, 400);
    }
    const item = contentService.getContent(kind, key);
    if (!item) throw new AppError(ErrorCode.SITE_CONTENT_NOT_FOUND, '内容不存在', 404);
    return ok(res, item);
  } catch (err) {
    return next(err);
  }
});

router.put('/contents/:kind', (req, res, next) => {
  try {
    const kind = String(req.params.kind);
    const body = req.body || {};
    const key = kind === 'section' ? String(body.key || req.query.key || '') : 'main';
    if (kind === 'section' && !isAdmin(req.user)) {
      throw new AppError(ErrorCode.FORBIDDEN, '分区内容仅管理员可编辑', 403);
    }
    const item = contentService.saveContent(kind, key, body.payload, req.user.id);
    return ok(res, item, '已保存（尚未发布）');
  } catch (err) {
    return next(err);
  }
});

router.post('/contents/:kind/publish', (req, res, next) => {
  try {
    const kind = String(req.params.kind);
    const map = {
      nav: ['nav'],
      notices: ['notices'],
      schedule: ['schedule'],
      sections: ['sections'],
    };
    const kinds = map[kind];
    if (!kinds) throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, `未知内容类型：${kind}`, 400);
    assertPublishAllowed(kinds, req.user);
    const result = publishService.publishContent({
      kinds,
      actorId: req.user.id,
      note: `发布 ${kind}（单项）`,
    });
    return ok(res, result, '发布成功');
  } catch (err) {
    return next(err);
  }
});

router.post('/publish', (req, res, next) => {
  try {
    const body = req.body || {};
    let kinds = body.kinds;
    if (kinds === undefined) {
      kinds = isAdmin(req.user)
        ? undefined
        : ['nav', 'notices', 'schedule'];
    }
    assertPublishAllowed(Array.isArray(kinds) ? kinds : [], req.user);
    const result = publishService.publishContent({
      kinds,
      actorId: req.user.id,
      note: String(body.note || '全量发布'),
    });
    return ok(res, result, '发布成功');
  } catch (err) {
    return next(err);
  }
});

router.get('/releases', (req, res, next) => {
  try {
    return ok(res, { items: publishService.listReleases(req.query.limit) });
  } catch (err) {
    return next(err);
  }
});

router.post('/releases/:id/rollback', requireAdmin, (req, res, next) => {
  try {
    const result = publishService.rollbackRelease(Number(req.params.id), req.user.id);
    return ok(res, result, '已回滚');
  } catch (err) {
    return next(err);
  }
});

// ---------------- 提示条目 ----------------
router.get('/notes', (req, res, next) => {
  try {
    return ok(res, noteService.listNotes(req.user));
  } catch (err) {
    return next(err);
  }
});

router.get('/notes/review', requireAdmin, (req, res, next) => {
  try {
    return ok(res, { items: noteService.listPending() });
  } catch (err) {
    return next(err);
  }
});

router.get('/notes/history/:key', requireAdmin, (req, res, next) => {
  try {
    return ok(res, { items: noteService.getHistory(req.params.key) });
  } catch (err) {
    return next(err);
  }
});

// ---------------- 提示回收站（管理员） ----------------
router.get('/notes/trash', requireAdmin, (req, res, next) => {
  try {
    return ok(res, { items: noteService.listTrash() });
  } catch (err) {
    return next(err);
  }
});

router.post('/notes/trash/:id/restore', requireAdmin, (req, res, next) => {
  try {
    return ok(res, noteService.restoreTrash(req.params.id, req.user), '已还原并发布');
  } catch (err) {
    return next(err);
  }
});

router.delete('/notes/trash/:id', requireAdmin, (req, res, next) => {
  try {
    return ok(res, noteService.purgeTrash(req.params.id), '已彻底删除');
  } catch (err) {
    return next(err);
  }
});

router.get('/notes/:key', (req, res, next) => {
  try {
    return ok(res, noteService.getNote(req.params.key, req.user));
  } catch (err) {
    return next(err);
  }
});

router.put('/notes/:key', (req, res, next) => {
  try {
    return ok(res, noteService.saveDraft(req.params.key, req.body || {}, req.user), '草稿已保存');
  } catch (err) {
    return next(err);
  }
});

router.post('/notes/:key/withdraw', (req, res, next) => {
  try {
    return ok(res, noteService.withdrawDraft(req.params.key, req.user), '已撤回');
  } catch (err) {
    return next(err);
  }
});

router.post('/notes/:key/publish', requireAdmin, (req, res, next) => {
  try {
    return ok(res, noteService.publishDirect(req.params.key, req.body || {}, req.user), '已发布');
  } catch (err) {
    return next(err);
  }
});

router.delete('/notes/:key', requireAdmin, (req, res, next) => {
  try {
    return ok(res, noteService.removeNote(req.params.key, req.user), '已删除并发布');
  } catch (err) {
    return next(err);
  }
});

router.post('/notes/reorder', requireAdmin, (req, res, next) => {
  try {
    return ok(res, noteService.reorderNotes((req.body || {}).keys, req.user), '顺序已更新');
  } catch (err) {
    return next(err);
  }
});

router.post('/notes/:key/color', requireAdmin, (req, res, next) => {
  try {
    return ok(
      res,
      noteService.setNoteColor(req.params.key, (req.body || {}).color, req.user),
      '颜色已更新并发布',
    );
  } catch (err) {
    return next(err);
  }
});

router.post('/notes/review/:id/approve', requireAdmin, (req, res, next) => {
  try {
    return ok(res, noteService.approveDraft(req.params.id, req.body || {}, req.user), '已通过并发布');
  } catch (err) {
    return next(err);
  }
});

router.post('/notes/review/:id/reject', requireAdmin, (req, res, next) => {
  try {
    return ok(
      res,
      noteService.rejectDraft(req.params.id, (req.body || {}).reason, req.user),
      '已驳回',
    );
  } catch (err) {
    return next(err);
  }
});

// ---------------- 资源 ----------------
router.get('/assets', (req, res, next) => {
  try {
    return ok(res, assetService.listAssets(req.query.dir));
  } catch (err) {
    return next(err);
  }
});

router.post('/assets/upload', upload.single('file'), (req, res, next) => {
  try {
    if (!req.file) throw new AppError(ErrorCode.SITE_UPLOAD_REJECTED, '缺少 file 字段', 400);
    const result = assetService.uploadAsset({
      dir: (req.body || {}).dir,
      relPath: (req.body || {}).relPath,
      originalName: req.file.originalname,
      buffer: req.file.buffer,
      actorId: req.user.id,
    });
    return ok(res, result, '上传成功');
  } catch (err) {
    return next(err);
  }
});

router.delete('/assets', requireAdmin, (req, res, next) => {
  try {
    return ok(res, assetService.deleteAsset(req.query.path, req.user.id), '已删除');
  } catch (err) {
    return next(err);
  }
});

// ---------------- 更新中心（站点更新包，仅管理员） ----------------
router.get('/deploy/meta', requireAdmin, (req, res, next) => {
  try {
    return ok(res, deployService.getDeployMeta());
  } catch (err) {
    return next(err);
  }
});

router.get('/deploy/jobs', requireAdmin, (req, res, next) => {
  try {
    return ok(res, { items: deployService.listJobs(req.query.limit) });
  } catch (err) {
    return next(err);
  }
});

router.get('/deploy/jobs/:id', requireAdmin, (req, res, next) => {
  try {
    return ok(res, deployService.getJobDetail(req.params.id));
  } catch (err) {
    return next(err);
  }
});

router.post('/deploy/upload', requireAdmin, deployUpload.single('file'), (req, res, next) => {
  try {
    if (!req.file) throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, '缺少 file 字段', 400);
    const job = deployService.createUploadJob({
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      // 默认自动识别（auto）；也兼容前端显式传 site / aisite
      target: (req.body || {}).target || 'auto',
      actorId: req.user.id,
      note: (req.body || {}).note || '',
    });
    return ok(res, job, '更新包已上传（尚未部署）');
  } catch (err) {
    return next(err);
  }
});

router.post('/deploy/jobs/:id/apply', requireAdmin, async (req, res, next) => {
  try {
    const job = await deployService.applyJob(req.params.id, req.user.id);
    // AI站更新会停服重启：接口立即返回 running，前端提示稍后刷新
    return ok(
      res,
      job,
      job.restarting ? '已开始更新，服务将短暂重启，请稍后刷新页面' : '部署成功',
    );
  } catch (err) {
    return next(err);
  }
});

router.post('/deploy/jobs/:id/rollback', requireAdmin, (req, res, next) => {
  try {
    const job = deployService.rollbackJob(req.params.id, req.user.id);
    return ok(
      res,
      job,
      job.restarting ? '已开始回滚，服务将短暂重启，请稍后刷新页面' : '已回滚',
    );
  } catch (err) {
    return next(err);
  }
});

// ---------------- 留言反馈（管理） ----------------
router.get('/feedback', requireAdmin, (req, res, next) => {
  try {
    return ok(res, feedbackService.listAdmin(String(req.query.status || '')));
  } catch (err) {
    return next(err);
  }
});

router.post('/feedback/:id/status', requireAdmin, (req, res, next) => {
  try {
    return ok(res, feedbackService.setStatus(req.params.id, (req.body || {}).status), '已更新');
  } catch (err) {
    return next(err);
  }
});

router.post('/feedback/:id/reply', requireAdmin, (req, res, next) => {
  try {
    const actor = req.user.displayName || req.user.username;
    return ok(res, feedbackService.reply(req.params.id, (req.body || {}).reply, actor), '已回复');
  } catch (err) {
    return next(err);
  }
});

router.delete('/feedback/:id', requireAdmin, (req, res, next) => {
  try {
    return ok(res, feedbackService.remove(req.params.id), '已删除');
  } catch (err) {
    return next(err);
  }
});

// ---------------- 天气（管理，强制刷新缓存） ----------------
router.get('/weather', requireAdmin, async (req, res, next) => {
  try {
    return ok(res, await weatherService.getWeather(false));
  } catch (err) {
    return next(err);
  }
});

router.post('/weather/refresh', requireAdmin, async (req, res, next) => {
  try {
    return ok(res, await weatherService.getWeather(true), '已刷新');
  } catch (err) {
    return next(err);
  }
});

// ---------------- 状态 ----------------
router.get('/status', async (req, res, next) => {
  try {
    return ok(res, await getStatus());
  } catch (err) {
    return next(err);
  }
});

export default router;
