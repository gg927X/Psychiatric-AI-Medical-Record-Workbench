/**
 * AI API 余额路由。
 * 鉴权：需要登录；按当前登录用户配置的 DeepSeek Key 查询，不返回 Key 本身。
 */
import { Router } from 'express';
import { auth } from '../middlewares/auth.js';
import { getBalance } from '../services/aiBalanceService.js';
import { ok } from '../utils/response.js';

const router = Router();

// GET /api/ai-balance —— DeepSeek API 余额
router.get('/', auth, async (req, res, next) => {
  try {
    const refresh = String(req.query.refresh ?? '') === '1';
    const data = await getBalance(req.user.id, { refresh });
    return ok(res, data);
  } catch (err) {
    return next(err);
  }
});

export default router;
