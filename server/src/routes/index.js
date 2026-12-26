/**
 * 路由聚合。
 * 职责：挂载各业务子路由到 /api 前缀之下。
 */
import { Router } from 'express';
import { config } from '../config/index.js';
import { ok } from '../utils/response.js';
import { now } from '../utils/datetime.js';
import { getAppInfo } from '../utils/appInfo.js';
import authRoutes from './auth.routes.js';
import settingsRoutes from './settings.routes.js';
import usersRoutes from './users.routes.js';
import patientsRoutes from './patients.routes.js';
import labsRoutes from './labs.routes.js';
import imagingRoutes from './imaging.routes.js';
import recordsRoutes from './records.routes.js';
import analysesRoutes from './analyses.routes.js';
import chatRoutes from './chat.routes.js';
import rssRoutes from './rss.routes.js';
import visitsRoutes from './visits.routes.js';
import announcementsRoutes from './announcements.routes.js';
import systemRoutes from './system.routes.js';
import aiStatusRoutes from './aiStatus.routes.js';
import aiBalanceRoutes from './aiBalance.routes.js';
import adminRoutes from './admin.routes.js';
import siteRoutes from './site.routes.js';
import siteSubmitRoutes from './siteSubmit.routes.js';
import publicRoutes from './public.routes.js';

const router = Router();

// GET /api/health —— 健康检查
router.get('/health', (req, res) =>
  ok(res, {
    status: 'ok',
    env: config.env,
    time: now(),
    uptime: Number(process.uptime().toFixed(3)),
    llmMock: config.llmMock,
    labFetchMode: config.labFetchMode,
    ...getAppInfo(),
  }),
);

// GET /api/version —— 版本信息（公开只读，供部署核对/页面页脚）
router.get('/version', (req, res) => ok(res, getAppInfo()));

// ---------- 业务路由 ----------
router.use('/auth', authRoutes);
router.use('/settings', settingsRoutes);
router.use('/users', usersRoutes);
router.use('/patients', patientsRoutes);
router.use('/labs', labsRoutes);
router.use('/imaging', imagingRoutes);
router.use('/records', recordsRoutes);
router.use('/analyses', analysesRoutes);
router.use('/chat', chatRoutes);
router.use('/rss', rssRoutes);
router.use('/visits', visitsRoutes);
router.use('/announcements', announcementsRoutes);
router.use('/system', systemRoutes);
// AI 服务状态（DeepSeek 官方 Atom 订阅）：登录后即可读，供 AI 按钮点击前拦截
router.use('/ai-status', aiStatusRoutes);
// DeepSeek API 余额（登录后按当前用户 Key 查询，仅返回余额信息）
router.use('/ai-balance', aiBalanceRoutes);
// 管理台（管理员专用）：聚合统计，非管理员 1005
router.use('/admin', adminRoutes);
// 统一后台 · 提示自助投稿（任何登录账号；必须挂在 siteRoutes 之前）
router.use('/site', siteSubmitRoutes);
// 统一后台 · 站点内容（admin / editor；auth 中间件对 editor 做全局白名单）
router.use('/site', siteRoutes);
// 公共只读（供静态站/排障，无需登录）
router.use('/public', publicRoutes);

export default router;
