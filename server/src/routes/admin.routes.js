/**
 * 管理台路由（管理员专用）。
 *
 * 端点：
 *   GET /api/admin/overview   管理台总览：账号 / 患者 / 病历 / 检验 / 影像 / 分析 / 公告的聚合统计
 *
 * 鉴权：整个路由先 auth 再 requireAdmin，**未登录 1002、非管理员 1005**。
 * 说明：前端「管理」分组只对管理员渲染，但那只是展示层；真正的闸门在这里，
 *       普通用户直接手输 /admin 或直接打接口都拿不到数据。
 */
import { Router } from 'express';
import { auth, requireAdmin } from '../middlewares/auth.js';
import { adminService } from '../services/adminService.js';
import { ok } from '../utils/response.js';

const router = Router();

router.use(auth, requireAdmin);

// GET /api/admin/overview —— 管理台总览
router.get('/overview', (req, res) => ok(res, adminService.overview()));

// GET /api/admin/usage?days=30 —— 分账号功能用量（days=0 表示累计）
router.get('/usage', (req, res) => ok(res, adminService.usage(Number(req.query.days) || 0)));

export default router;
