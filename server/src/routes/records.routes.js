/**
 * 病历路由。
 * 职责：模拟病历生成（单份 / 同患者批量）、病种进展模板选项、保存（单份 / 批量）、
 *       历史列表与单条增删改查；全部接口需登录并按 user_id 隔离。
 */
import { Router } from 'express';
import { z } from 'zod';
import { auth } from '../middlewares/auth.js';
import { validate } from '../middlewares/validate.js';
import { recordService } from '../services/recordService.js';
import { recordProgressionService } from '../services/recordProgressionService.js';
import { presentIllnessRewriteService } from '../services/presentIllnessRewriteService.js';
import { ok } from '../utils/response.js';

const router = Router();

router.use(auth);

const idParamSchema = z.object({ id: z.coerce.number().int().positive() });

/** 生成参数（单份 / 批量共用） */
const genParamsSchema = z
  .object({
    wordRange: z.array(z.coerce.number().int()).length(2).optional(),
    style: z.string().trim().optional(),
  })
  .optional()
  .default({});

const generateSchema = z.object({
  patientId: z.coerce.number().int().positive(),
  visitId: z.coerce.number().int().positive().optional(),
  diagnosis: z.string().trim().optional().default(''),
  history: z.string().trim().optional().default(''),
  currentMedication: z.string().trim().optional().default(''),
  params: genParamsSchema,
});

/** 批量生成：份数 2-30（越界由 zod 统一转 2001） */
const generateBatchSchema = z.object({
  patientId: z.coerce.number().int().positive(),
  visitId: z.coerce.number().int().positive().optional(),
  count: z.coerce
    .number()
    .int('批量生成份数必须为整数')
    .min(2, '批量生成份数不能少于 2 份')
    .max(30, '批量生成份数不能超过 30 份'),
  diagnosis: z.string().trim().optional().default(''),
  history: z.string().trim().optional().default(''),
  currentMedication: z.string().trim().optional().default(''),
  /** 病种进展模板 key（可选；缺省按诊断自动匹配，未匹配返回 6011） */
  templateKey: z.string().trim().optional(),
  params: genParamsSchema,
});

/** 记录日期：可选，格式 YYYY-MM-DD */
const recordDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '记录日期格式应为 YYYY-MM-DD')
  .optional();

const saveSchema = z.object({
  patientId: z.coerce.number().int().positive(),
  visitId: z.coerce.number().int().positive().optional(),
  diagnosis: z.string().optional(),
  history: z.string().optional(),
  currentMedication: z.string().optional(),
  content: z.string().min(1, '病历正文不能为空'),
  contentRaw: z.string().optional(),
  /** 兼容把生成结果（字段名为 raw）直接提交保存 */
  raw: z.string().optional(),
  templateVersion: z.string().optional(),
  // 批量字段：单份保存也允许携带（兼容旧前端不传）
  recordDate: recordDateSchema,
  seqNo: z.coerce.number().int().positive().optional(),
  batchId: z.string().trim().optional(),
});

/** 批量保存的单条记录 */
const batchRecordSchema = z.object({
  seqNo: z.coerce.number().int().positive().optional(),
  recordDate: recordDateSchema,
  batchId: z.string().trim().optional(),
  diagnosis: z.string().optional(),
  history: z.string().optional(),
  currentMedication: z.string().optional(),
  content: z.string().min(1, '病历正文不能为空'),
  contentRaw: z.string().optional(),
  /** 兼容把生成结果（字段名为 raw）直接提交保存 */
  raw: z.string().optional(),
  templateVersion: z.string().optional(),
});

/** 批量保存：1-30 条，同一事务入库 */
const saveBatchSchema = z.object({
  patientId: z.coerce.number().int().positive(),
  visitId: z.coerce.number().int().positive().optional(),
  batchId: z.string().trim().optional(),
  diagnosis: z.string().optional(),
  history: z.string().optional(),
  currentMedication: z.string().optional(),
  records: z
    .array(batchRecordSchema)
    .min(1, '至少需要一条病历')
    .max(30, '单次最多保存 30 条病历'),
});

const listQuerySchema = z.object({
  patientId: z.coerce.number().int().positive(),
  visitId: z.coerce.number().int().positive().optional(),
});

/** 现病史改写：只传患者 ID 与当前现病史原文，不写数据库 */
const rewritePresentIllnessSchema = z.object({
  patientId: z.coerce.number().int().positive(),
  text: z
    .string()
    .trim()
    .min(1, '现病史内容不能为空')
    .max(4000, '现病史内容不能超过 4000 字'),
});

const updateSchema = z.object({
  content: z.string().min(1, '病历正文不能为空'),
});

// ---------- 固定路径必须放在 /:id 之前，否则会被当成 id 匹配 ----------

// GET /api/records/progression-templates —— 病种进展模板选项（前端下拉 / 6011 兜底选择）
router.get('/progression-templates', (req, res, next) => {
  try {
    return ok(res, { options: recordProgressionService.listTemplates() });
  } catch (err) {
    return next(err);
  }
});

// POST /api/records/generate —— 生成模拟病历（不落库）
router.post('/generate', validate({ body: generateSchema }), (req, res, next) => {
  const { patientId, diagnosis, history, currentMedication, params } = req.body;
  recordService
    .generate(req.user.id, patientId, diagnosis, history, currentMedication, params)
    .then((result) => ok(res, result, '生成成功'))
    .catch(next);
});

// POST /api/records/rewrite-present-illness —— 现病史改写（不落库、不修改患者档案）
router.post(
  '/rewrite-present-illness',
  validate({ body: rewritePresentIllnessSchema }),
  async (req, res, next) => {
    try {
      const result = await presentIllnessRewriteService.rewrite(
        req.user.id,
        req.body.patientId,
        req.body.text,
      );
      return ok(res, result, result.mock ? '现病史改写完成（Mock 模式）' : '现病史改写完成');
    } catch (err) {
      return next(err);
    }
  },
);

// POST /api/records/generate-batch —— 同一患者批量生成连续病历（不落库）
router.post('/generate-batch', validate({ body: generateBatchSchema }), (req, res, next) => {
  const { patientId, count, diagnosis, history, currentMedication, templateKey, params } = req.body;
  recordService
    .generateBatch(req.user.id, patientId, {
      count,
      diagnosis,
      history,
      currentMedication,
      templateKey,
      params,
    })
    .then((result) => ok(res, result, '生成成功'))
    .catch(next);
});

// POST /api/records/batch —— 批量保存选中记录到历史（同一事务）
router.post('/batch', validate({ body: saveBatchSchema }), (req, res, next) => {
  try {
    return ok(res, recordService.saveBatch(req.user.id, req.body), '已保存到历史');
  } catch (err) {
    return next(err);
  }
});

// POST /api/records —— 保存到历史
router.post('/', validate({ body: saveSchema }), (req, res, next) => {
  try {
    return ok(res, recordService.save(req.user.id, req.body), '已保存到历史');
  } catch (err) {
    return next(err);
  }
});

// POST /api/records/copy-check —— 保存并检查同患者历史相似度（相同正文不重复入库）
router.post('/copy-check', validate({ body: saveSchema }), (req, res, next) => {
  try {
    return ok(res, recordService.saveCopyWithSimilarityCheck(req.user.id, req.body));
  } catch (err) {
    return next(err);
  }
});

// GET /api/records?patientId= —— 历史列表
router.get('/', validate({ query: listQuerySchema }), (req, res, next) => {
  try {
    return ok(res, recordService.list(req.user.id, req.query.patientId, req.query.visitId));
  } catch (err) {
    return next(err);
  }
});

// GET /api/records/:id
router.get('/:id', validate({ params: idParamSchema }), (req, res, next) => {
  try {
    return ok(res, recordService.get(req.user.id, req.params.id));
  } catch (err) {
    return next(err);
  }
});

// PUT /api/records/:id
router.put('/:id', validate({ params: idParamSchema, body: updateSchema }), (req, res, next) => {
  try {
    return ok(res, recordService.update(req.user.id, req.params.id, req.body), '已更新');
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/records/:id
router.delete('/:id', validate({ params: idParamSchema }), (req, res, next) => {
  try {
    recordService.remove(req.user.id, req.params.id);
    return ok(res, null, '已删除');
  } catch (err) {
    return next(err);
  }
});

export default router;
