/**
 * 提示条目「自助投稿」路由（任何已登录账号可用，含普通临床用户）。
 *
 * 为什么要单独一个路由：统一后台的 /api/site 大部分接口只给 admin/editor，
 * 但科室同事需要「投稿 → 审核 → 发布」的投稿能力。这里只开放：
 *   GET  /notes             已发布 + 我的草稿
 *   GET  /notes/:key        单条（已发布正文 + 我的草稿）
 *   PUT  /notes/:key        保存草稿 / 提交审核
 *   POST /notes/:key/withdraw 撤回自己的待审
 * 审核、删除、排序、分区/导航编辑仍只属于 admin/editor。
 *
 * 挂载顺序必须早于 site.routes.js，否则会被其 requireSiteAccess 拦下。
 */
import { Router } from 'express';
import { auth } from '../middlewares/auth.js';
import { ok } from '../utils/response.js';
import * as noteService from '../services/site/noteService.js';

const router = Router();
router.use(auth);

/** 被管理端占用的保留字，不能当作提示 id */
const RESERVED = ['review', 'trash', 'history', 'reorder'];

router.get('/notes', (req, res, next) => {
  try {
    return ok(res, noteService.listNotes(req.user));
  } catch (err) {
    return next(err);
  }
});

router.get('/notes/:key', (req, res, next) => {
  try {
    if (RESERVED.includes(req.params.key)) return next();
    return ok(res, noteService.getNote(req.params.key, req.user));
  } catch (err) {
    return next(err);
  }
});

router.put('/notes/:key', (req, res, next) => {
  try {
    if (RESERVED.includes(req.params.key)) return next();
    return ok(res, noteService.saveDraft(req.params.key, req.body || {}, req.user), '草稿已保存');
  } catch (err) {
    return next(err);
  }
});

router.post('/notes/:key/withdraw', (req, res, next) => {
  try {
    if (RESERVED.includes(req.params.key)) return next();
    return ok(res, noteService.withdrawDraft(req.params.key, req.user), '已撤回');
  } catch (err) {
    return next(err);
  }
});

export default router;
