/**
 * 影像（RIS）路由。
 * 职责：拉取入库、手输号临时预览、报告列表/详情、单份正文补拉；全部接口需登录并按 user_id 归属隔离。
 *
 * 约定（与现有路由一致）：统一 `{code, message, data}`；参数非法 2001；越权/不存在 5110；
 * 空态（5103 / 5104 / 5120）走业务码 + HTTP 200，让前端能区分「空」与「错」。
 */
import { Router } from 'express';
import { z } from 'zod';
import { auth } from '../middlewares/auth.js';
import { validate } from '../middlewares/validate.js';
import { imagingService } from '../services/imaging/imagingService.js';
import { ok } from '../utils/response.js';

const router = Router();

router.use(auth);

/** 日期格式（仅日期，院内 RIS 的查询框也只到天） */
const dateSchema = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD');

const fetchSchema = z
  .object({
    patientId: z.coerce.number().int().positive(),
    visitId: z.coerce.number().int().positive().optional(),
    /** 影像默认每次真拉（增量 UPSERT 很便宜），显式传 false 才走本地缓存 */
    force: z.coerce.boolean().optional().default(true),
    startDate: dateSchema.optional(),
    endDate: dateSchema.optional(),
  })
  .refine((v) => !v.startDate || !v.endDate || v.startDate <= v.endDate, {
    message: 'startDate 不能晚于 endDate',
  });

const previewSchema = z
  .object({
    medicalRecordNo: z.string().trim().min(1, '病历号不能为空').max(32),
    startDate: dateSchema.optional(),
    endDate: dateSchema.optional(),
  })
  .refine((v) => !v.startDate || !v.endDate || v.startDate <= v.endDate, {
    message: 'startDate 不能晚于 endDate',
  });

const reportsQuerySchema = z.object({
  patientId: z.coerce.number().int().positive(),
  visitId: z.coerce.number().int().positive().optional(),
});

const idParamSchema = z.object({ id: z.coerce.number().int().positive() });

// POST /api/imaging/fetch —— 拉取影像列表并入库
router.post('/fetch', validate({ body: fetchSchema }), (req, res, next) => {
  const { patientId, visitId, force, startDate, endDate } = req.body;
  imagingService
    .fetchReports(req.user.id, { patientId, force, startDate, endDate, visitId })
    .then((result) =>
      ok(
        res,
        result,
        result.cached
          ? '命中本地缓存'
          : `拉取完成，共 ${result.parsedCount} 条${result.savedCount ? `（入库 ${result.savedCount} 条）` : ''}`,
      ),
    )
    .catch(next);
});

// POST /api/imaging/preview —— 手输病历号临时预览（不入库、不返回正文）
router.post('/preview', validate({ body: previewSchema }), (req, res, next) => {
  const { medicalRecordNo, startDate, endDate } = req.body;
  imagingService
    .preview({ medicalRecordNo, startDate, endDate })
    .then((result) => ok(res, result, '预览完成（结果未保存到本患者档案）'))
    .catch(next);
});

// GET /api/imaging/reports?patientId= —— 本地报告简要列表
router.get('/reports', validate({ query: reportsQuerySchema }), (req, res, next) => {
  try {
    return ok(res, imagingService.listReports(req.user.id, req.query.patientId, req.query.visitId));
  } catch (err) {
    return next(err);
  }
});

// GET /api/imaging/reports/:id —— 单份详情（含正文）
router.get('/reports/:id', validate({ params: idParamSchema }), (req, res, next) => {
  try {
    return ok(res, imagingService.getReport(req.user.id, req.params.id));
  } catch (err) {
    return next(err);
  }
});

// POST /api/imaging/reports/:id/detail —— 补拉单份正文（幂等）
router.post('/reports/:id/detail', validate({ params: idParamSchema }), (req, res, next) => {
  imagingService
    .ensureDetail(req.user.id, req.params.id)
    .then((report) => ok(res, report, '正文获取完成'))
    .catch(next);
});

export default router;
