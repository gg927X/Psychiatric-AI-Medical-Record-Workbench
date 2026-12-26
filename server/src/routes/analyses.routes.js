/**
 * AI 分析路由。
 * 职责：检验单次解读、纵向趋势分析、影像单份解读与综合评估、分析记录查询；
 *       全部接口需登录并按 user_id 隔离。
 */
import { Router } from 'express';
import { z } from 'zod';
import { auth } from '../middlewares/auth.js';
import { validate } from '../middlewares/validate.js';
import { analysisService } from '../services/analysisService.js';
import { ok } from '../utils/response.js';

const router = Router();

router.use(auth);

const interpretSchema = z.object({
  patientId: z.coerce.number().int().positive(),
  reportId: z.coerce.number().int().positive(),
});

const trendSchema = z.object({
  patientId: z.coerce.number().int().positive(),
  reportIds: z.array(z.coerce.number().int().positive()).min(2, '趋势分析至少需要 2 次报告'),
  // 可选：仅分析用户勾选的指标（seriesKey 形如 `WBC|血|10^9/L`）；缺省分析全部指标
  seriesKeys: z.array(z.string()).max(100).optional(),
});

const listQuerySchema = z.object({
  patientId: z.coerce.number().int().positive(),
  // 影像新增两个取值：不扩展这里，历史回看会直接 400（设计 §9.1 R7）
  type: z
    .enum(['lab_interpret', 'lab_trend', 'imaging_interpret', 'imaging_summary'])
    .optional(),
});

/** 影像单份解读 */
const imagingInterpretSchema = z.object({
  patientId: z.coerce.number().int().positive(),
  reportId: z.coerce.number().int().positive(),
});

/** 影像综合评估（1-50 份，服务端再按 IMAGING_SUMMARY_MAX_REPORTS 截断） */
const imagingSummarySchema = z.object({
  patientId: z.coerce.number().int().positive(),
  reportIds: z.array(z.coerce.number().int().positive()).min(1, '至少选择 1 份报告').max(50),
});

/** 检验多份报告综合分析（1-20 份） */
const labSummarySchema = z.object({
  patientId: z.coerce.number().int().positive(),
  reportIds: z.array(z.coerce.number().int().positive()).min(1, '至少选择 1 份检验报告').max(20),
});

/** 检验 + 检查联合综合分析（两类各 0-20 份，合计至少 1 份） */
const comprehensiveSchema = z
  .object({
    patientId: z.coerce.number().int().positive(),
    labReportIds: z.array(z.coerce.number().int().positive()).max(20).default([]),
    imagingReportIds: z.array(z.coerce.number().int().positive()).max(20).default([]),
  })
  .refine((v) => v.labReportIds.length + v.imagingReportIds.length > 0, {
    message: '至少选择 1 份检验或检查报告',
  });

const idParamSchema = z.object({ id: z.coerce.number().int().positive() });

// POST /api/analyses/lab-interpret —— 单次检验解读
router.post('/lab-interpret', validate({ body: interpretSchema }), (req, res, next) => {
  const { patientId, reportId } = req.body;
  analysisService
    .interpretLab(req.user.id, patientId, reportId)
    .then((result) => ok(res, result, '分析完成'))
    .catch(next);
});

// POST /api/analyses/lab-summary —— 多份检验报告综合分析
router.post('/lab-summary', validate({ body: labSummarySchema }), (req, res, next) => {
  const { patientId, reportIds } = req.body;
  analysisService
    .interpretLabSummary(req.user.id, patientId, reportIds)
    .then((result) => ok(res, result, '分析完成'))
    .catch(next);
});

// POST /api/analyses/comprehensive —— 检验 + 检查联合综合分析
router.post('/comprehensive', validate({ body: comprehensiveSchema }), (req, res, next) => {
  const { patientId, labReportIds, imagingReportIds } = req.body;
  analysisService
    .interpretComprehensive(req.user.id, patientId, labReportIds, imagingReportIds)
    .then((result) => ok(res, result, '分析完成'))
    .catch(next);
});

// POST /api/analyses/lab-trend —— 纵向趋势分析
router.post('/lab-trend', validate({ body: trendSchema }), (req, res, next) => {
  const { patientId, reportIds, seriesKeys } = req.body;
  analysisService
    .analyzeTrend(req.user.id, patientId, reportIds, seriesKeys)
    .then((result) => ok(res, result, '分析完成'))
    .catch(next);
});

// POST /api/analyses/imaging-interpret —— 影像单份解读
router.post('/imaging-interpret', validate({ body: imagingInterpretSchema }), (req, res, next) => {
  const { patientId, reportId } = req.body;
  analysisService
    .interpretImaging(req.user.id, patientId, reportId)
    .then((result) => ok(res, result, '分析完成'))
    .catch(next);
});

// POST /api/analyses/imaging-summary —— 影像综合评估（含建议处理方案）
router.post('/imaging-summary', validate({ body: imagingSummarySchema }), (req, res, next) => {
  const { patientId, reportIds } = req.body;
  analysisService
    .summarizeImaging(req.user.id, patientId, reportIds)
    .then((result) => ok(res, result, '分析完成'))
    .catch(next);
});

// GET /api/analyses?patientId=&type= —— 分析记录列表
router.get('/', validate({ query: listQuerySchema }), (req, res, next) => {
  try {
    return ok(res, analysisService.list(req.user.id, req.query.patientId, req.query.type));
  } catch (err) {
    return next(err);
  }
});

// GET /api/analyses/:id —— 分析记录详情
router.get('/:id', validate({ params: idParamSchema }), (req, res, next) => {
  try {
    return ok(res, analysisService.get(req.user.id, req.params.id));
  } catch (err) {
    return next(err);
  }
});

export default router;
