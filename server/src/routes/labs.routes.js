/**
 * 检验路由。
 * 职责：检验拉取、报告查询、手工录入、趋势数据；全部接口需登录并按 user_id 归属隔离。
 */
import { Router } from 'express';
import { z } from 'zod';
import { auth } from '../middlewares/auth.js';
import { validate } from '../middlewares/validate.js';
import { labService } from '../services/labService.js';
import { trendService } from '../services/trendService.js';
import { ok } from '../utils/response.js';

const router = Router();

router.use(auth);

const fetchSchema = z.object({
  patientId: z.coerce.number().int().positive(),
  visitId: z.coerce.number().int().positive().optional(),
  force: z.coerce.boolean().optional().default(false),
  startTime: z.string().trim().optional(),
  endTime: z.string().trim().optional(),
  mode: z.enum(['auto', 'http', 'manual']).optional(),
});

const reportsQuerySchema = z.object({
  patientId: z.coerce.number().int().positive(),
  visitId: z.coerce.number().int().positive().optional(),
});

const idParamSchema = z.object({ id: z.coerce.number().int().positive() });

const manualSchema = z.object({
  patientId: z.coerce.number().int().positive(),
  visitId: z.coerce.number().int().positive().optional(),
  rawText: z.string().min(1, 'rawText 不能为空'),
  reportTime: z.string().trim().min(1, 'reportTime 不能为空'),
  reportType: z.string().trim().optional(),
  reportNo: z.string().trim().optional(),
});

const trendSchema = z.object({
  patientId: z.coerce.number().int().positive(),
  reportIds: z.array(z.coerce.number().int().positive()).min(1, 'reportIds 不能为空'),
  // 可选：只返回指定指标（seriesKey 形如 `WBC|血|10^9/L`）；缺省返回全部指标
  seriesKeys: z.array(z.string()).max(100).optional(),
});

// POST /api/labs/fetch —— 拉取检验结果（http 通道；manual 走 /manual）
router.post('/fetch', validate({ body: fetchSchema }), (req, res, next) => {
  const { patientId, visitId, force, startTime, endTime, mode } = req.body;
  labService
    .fetchReports(req.user.id, patientId, force, { startTime, endTime, mode, visitId })
    .then((result) => ok(res, result, result.cached ? '命中缓存' : '拉取完成'))
    .catch(next);
});

// GET /api/labs/reports?patientId= —— 报告简要列表
router.get('/reports', validate({ query: reportsQuerySchema }), (req, res, next) => {
  try {
    return ok(res, labService.listReports(req.user.id, req.query.patientId, req.query.visitId));
  } catch (err) {
    return next(err);
  }
});

// GET /api/labs/reports/:id —— 报告详情
router.get('/reports/:id', validate({ params: idParamSchema }), (req, res, next) => {
  try {
    return ok(res, labService.getReport(req.user.id, req.params.id));
  } catch (err) {
    return next(err);
  }
});

// POST /api/labs/manual —— 手工录入检验结果（manual 通道）
router.post('/manual', validate({ body: manualSchema }), (req, res, next) => {
  try {
    return ok(res, labService.saveManual(req.user.id, req.body), '手工录入成功');
  } catch (err) {
    return next(err);
  }
});

// POST /api/labs/trend-data —— 纵向趋势数据（对齐时间轴与指标序列）
router.post('/trend-data', validate({ body: trendSchema }), (req, res, next) => {
  try {
    const { patientId, reportIds, seriesKeys } = req.body;
    return ok(res, trendService.buildTrend(req.user.id, patientId, reportIds, seriesKeys));
  } catch (err) {
    return next(err);
  }
});

export default router;
