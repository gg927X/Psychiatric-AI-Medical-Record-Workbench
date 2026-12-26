/**
 * 住院记录路由：编辑、出院、手工调整业务数据归属。
 */
import { Router } from 'express';
import { z } from 'zod';
import { auth } from '../middlewares/auth.js';
import { validate } from '../middlewares/validate.js';
import { visitService } from '../services/visitService.js';
import { ok } from '../utils/response.js';

const router = Router();
router.use(auth);

const idSchema = z.object({ id: z.coerce.number().int().positive() });
const updateSchema = z.object({
  admissionTime: z.string().trim().optional(),
  dischargeTime: z.union([z.string().trim(), z.null()]).optional(),
  bedNo: z.string().trim().max(50).optional(),
  ageAtAdmission: z.union([z.number().int().min(0).max(150), z.null()]).optional(),
  primaryDiagnosis: z.string().trim().max(2000).optional(),
  inpatientSerialNo: z.string().trim().max(100).optional(),
});
const dischargeSchema = z.object({ dischargeTime: z.string().trim().optional() });
const reassignSchema = z.object({
  type: z.enum(['record', 'lab', 'imaging']),
  itemId: z.coerce.number().int().positive(),
  visitId: z.coerce.number().int().positive(),
});

router.put('/:id', validate({ params: idSchema, body: updateSchema }), (req, res, next) => {
  try {
    return ok(res, visitService.updateVisit(req.user.id, req.params.id, req.body), '住院记录已更新');
  } catch (err) {
    return next(err);
  }
});

router.post('/:id/discharge', validate({ params: idSchema, body: dischargeSchema }), (req, res, next) => {
  try {
    return ok(
      res,
      visitService.dischargeVisit(req.user.id, req.params.id, req.body.dischargeTime || null),
      '已办理出院',
    );
  } catch (err) {
    return next(err);
  }
});

router.post('/:id/recall', validate({ params: idSchema }), (req, res, next) => {
  try {
    return ok(res, visitService.recallVisit(req.user.id, req.params.id), '已召回出院');
  } catch (err) {
    return next(err);
  }
});

router.post('/reassign', validate({ body: reassignSchema }), (req, res, next) => {
  try {
    const { type, itemId, visitId } = req.body;
    return ok(res, visitService.reassign(req.user.id, type, itemId, visitId), '归属已更新');
  } catch (err) {
    return next(err);
  }
});

export default router;
