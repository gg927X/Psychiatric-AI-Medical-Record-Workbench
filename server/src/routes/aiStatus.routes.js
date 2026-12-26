/**
 * AI 服务状态路由。
 * 职责：把 DeepSeek 官方状态订阅的判定结果暴露给前端，供「点击 AI 按钮前拦截」与顶栏提醒使用。
 * 鉴权：需要登录（所有登录用户都可能点 AI 按钮，状态本身不含敏感信息）。
 * 说明：`?refresh=1` 绕过进程内缓存，供前端「重新检查」按钮使用；服务层自带并发去重，不会打爆官方站点。
 */
import { Router } from 'express';
import { auth } from '../middlewares/auth.js';
import { aiStatusService } from '../services/aiStatusService.js';
import { ok } from '../utils/response.js';

const router = Router();

// GET /api/ai-status —— 当前 AI 服务状态
router.get('/', auth, async (req, res, next) => {
  try {
    const refresh = String(req.query.refresh ?? '') === '1';
    const status = await aiStatusService.getStatus({ refresh });
    return ok(res, status);
  } catch (err) {
    return next(err);
  }
});

export default router;
