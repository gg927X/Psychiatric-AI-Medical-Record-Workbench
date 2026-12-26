/**
 * 患者路由。
 * 职责：患者 CRUD + Excel 导入；全部接口需登录，读写强制 user_id 归属隔离。
 */
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { auth } from '../middlewares/auth.js';
import { validate } from '../middlewares/validate.js';
import { patientService } from '../services/patientService.js';
import { visitService } from '../services/visitService.js';
import { importService } from '../services/importService.js';
import { ok } from '../utils/response.js';
import { AppError, ErrorCode } from '../utils/errors.js';
import { parseDateTime } from '../utils/datetime.js';
import { normalizeAdmissionTime } from '../utils/admissionTime.js';
import { config } from '../config/index.js';

const router = Router();

// 所有患者接口均需登录
router.use(auth);

// 上传使用内存存储（不落临时文件），限制体积
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.uploadMaxBytes },
});

const dateTimeString = z
  .string()
  .trim()
  .min(1, '入院时间不能为空')
  // 空串放行给上面的 min(1) 报错，否则空值会同时命中两条规则、返回重复提示
  .refine((v) => v === '' || parseDateTime(v) !== null, { message: '入院时间格式无法识别' });

const listQuerySchema = z.object({
  keyword: z.string().trim().optional().default(''),
  page: z.coerce.number().int().min(1).optional().default(1),
  size: z.coerce.number().int().min(1).max(100).optional().default(10),
  /** 0 = 当前患者，1 = 已归档患者 */
  archived: z.coerce.number().int().min(0).max(1).optional().default(0),
});

const idParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

/** 病情字段（对外 camelCase，与 patientService 的 CLINICAL_FIELDS 一一对应） */
const CLINICAL_KEYS = [
  'chiefComplaint', // 主诉
  'presentIllness', // 现病史
  'pastHistory', // 既往病史
  'currentDiagnosis', // 目前诊断
  'mentalExam', // 精神检查
  'currentMedication', // 目前用药
];

/** 病情文本：可空、去空白、限长（防止误贴大段内容把库和提示词撑爆） */
const clinicalText = z.string().trim().max(2000, '内容最多 2000 字').optional();

const clinicalShape = Object.fromEntries(CLINICAL_KEYS.map((key) => [key, clinicalText]));

/** 病人列表导入 / 患者档案新增字段 */
const PROFILE_KEYS = ['bedNo', 'gender', 'age', 'inpatientSerialNo'];
const profileShape = {
  bedNo: z.string().trim().max(50, '床号最多 50 字').optional(),
  gender: z.string().trim().max(10, '性别最多 10 字').optional(),
  age: z.union([z.number().int().min(0).max(150), z.null()]).optional(),
  inpatientSerialNo: z.string().trim().max(100, '住院流水号最多 100 字').optional(),
};

const createSchema = z.object({
  name: z.string().trim().min(1, '姓名不能为空'),
  medicalRecordNo: z.string().trim().min(1, '病历号不能为空'),
  admissionTime: dateTimeString,
  ...clinicalShape,
  ...profileShape,
});

const updateSchema = z
  .object({
    name: z.string().trim().min(1, '姓名不能为空').optional(),
    medicalRecordNo: z.string().trim().min(1, '病历号不能为空').optional(),
    admissionTime: dateTimeString.optional(),
    ...clinicalShape,
    ...profileShape,
  })
  .refine(
    (v) =>
      v.name !== undefined ||
      v.medicalRecordNo !== undefined ||
      v.admissionTime !== undefined ||
      CLINICAL_KEYS.some((k) => v[k] !== undefined) ||
      PROFILE_KEYS.some((k) => v[k] !== undefined),
    { message: '至少需要提供一个待更新字段' },
  );

// GET /api/patients —— 列表（当前用户，keyword 搜索 + 分页）
router.get('/', validate({ query: listQuerySchema }), (req, res, next) => {
  try {
    const { keyword, page, size, archived } = req.query;
    return ok(res, patientService.list(req.user.id, { keyword, page, size, archived: Number(archived) === 1 }));
  } catch (err) {
    return next(err);
  }
});

// POST /api/patients —— 手工新增
router.post('/', validate({ body: createSchema }), (req, res, next) => {
  try {
    // zod 的 dateTimeString 只保证「非空 + 可解析」，这里再做业务校验（未来时间 / 过早）
    const { value: admissionTime, error } = normalizeAdmissionTime(req.body.admissionTime);
    if (error) {
      throw new AppError(ErrorCode.INVALID_PARAM, error, 400);
    }
    const dto = {
      name: req.body.name,
      medicalRecordNo: req.body.medicalRecordNo,
      admissionTime,
    };
    for (const key of CLINICAL_KEYS) {
      if (req.body[key] !== undefined) dto[key] = req.body[key];
    }
    for (const key of PROFILE_KEYS) {
      if (req.body[key] !== undefined) dto[key] = req.body[key];
    }
    const patient = patientService.create(req.user.id, dto);
    return ok(res, patient, '患者创建成功');
  } catch (err) {
    return next(err);
  }
});

// POST /api/patients/import —— 病人列表导入（必须在 /:id 之前无冲突：方法不同，仍提前声明更清晰）
// 第一次上传如发现同名冲突，仅返回 needsConfirmation/conflicts，不写库；
// 前端让用户选择后带 conflictDecisions 再次提交同一文件才真正写入。
router.post('/import', upload.single('file'), (req, res, next) => {
  try {
    if (!req.file) {
      throw new AppError(ErrorCode.INVALID_PARAM, '请上传文件（表单字段名应为 file）', 400);
    }
    const conflictDecisions =
      req.body?.conflictDecisions ?? req.query?.conflictDecisions ?? null;
    const result = importService.parseAndImport(
      req.file.buffer,
      req.file.originalname,
      req.user.id,
      conflictDecisions,
    );
    if (result.needsConfirmation) {
      return ok(res, result, `发现 ${result.conflicts.length} 条同名患者冲突，请确认后继续`);
    }
    const message =
      `导入完成：新增 ${result.createdCount} 人，更新 ${result.updatedCount} 人` +
      (result.newVisitCount ? `，新增住院 ${result.newVisitCount} 次` : '') +
      (result.skippedCount ? `，跳过 ${result.skippedCount} 行` : '') +
      (result.failCount ? `，失败 ${result.failCount} 行` : '');
    return ok(res, result, message);
  } catch (err) {
    return next(err);
  }
});

/** 新增住院记录入参 */
const visitCreateSchema = z.object({
  admissionTime: z.string().trim().min(1, '入院时间不能为空'),
  dischargeTime: z.union([z.string().trim(), z.null()]).optional(),
  bedNo: z.string().trim().max(50).optional(),
  ageAtAdmission: z.union([z.number().int().min(0).max(150), z.null()]).optional(),
  primaryDiagnosis: z.string().trim().max(2000).optional(),
  inpatientSerialNo: z.string().trim().max(100).optional(),
  source: z.string().trim().max(30).optional(),
});

// GET /api/patients/:id/visits —— 该患者住院记录列表
router.get('/:id/visits', validate({ params: idParamSchema }), (req, res, next) => {
  try {
    return ok(res, visitService.listVisits(req.user.id, req.params.id));
  } catch (err) {
    return next(err);
  }
});

// POST /api/patients/:id/visits —— 手工新增住院记录（旧在院记录自动出院）
router.post(
  '/:id/visits',
  validate({ params: idParamSchema, body: visitCreateSchema }),
  (req, res, next) => {
    try {
      return ok(res, visitService.createVisit(req.user.id, req.params.id, req.body), '住院记录已创建');
    } catch (err) {
      return next(err);
    }
  },
);

// GET /api/patients/:id —— 详情
router.get('/:id', validate({ params: idParamSchema }), (req, res, next) => {
  try {
    return ok(res, patientService.getDetail(req.user.id, req.params.id));
  } catch (err) {
    return next(err);
  }
});

// PUT /api/patients/:id —— 编辑
router.put(
  '/:id',
  validate({ params: idParamSchema, body: updateSchema }),
  (req, res, next) => {
    try {
      const patch = {};
      if (req.body.name !== undefined) patch.name = req.body.name;
      if (req.body.medicalRecordNo !== undefined) patch.medicalRecordNo = req.body.medicalRecordNo;
      if (req.body.admissionTime !== undefined) {
        // 入院时间单独走业务校验：归一格式 + 拦住未来时间 / 1950 年以前
        const { value, error } = normalizeAdmissionTime(req.body.admissionTime);
        if (error) {
          throw new AppError(ErrorCode.INVALID_PARAM, error, 400);
        }
        patch.admissionTime = value;
      }
      for (const key of CLINICAL_KEYS) {
        if (req.body[key] !== undefined) patch[key] = req.body[key];
      }
      for (const key of PROFILE_KEYS) {
        if (req.body[key] !== undefined) patch[key] = req.body[key];
      }
      const patient = patientService.update(req.user.id, req.params.id, patch);
      return ok(res, patient, '患者信息已更新');
    } catch (err) {
      return next(err);
    }
  },
);

// POST /api/patients/:id/archive —— 归档（保留数据，从当前列表隐藏）
router.post('/:id/archive', validate({ params: idParamSchema }), (req, res, next) => {
  try {
    const patient = patientService.archive(req.user.id, req.params.id);
    return ok(res, patient, '患者已归档');
  } catch (err) {
    return next(err);
  }
});

// POST /api/patients/:id/restore —— 恢复归档患者
router.post('/:id/restore', validate({ params: idParamSchema }), (req, res, next) => {
  try {
    const patient = patientService.restore(req.user.id, req.params.id);
    return ok(res, patient, '患者已恢复');
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/patients/:id —— 删除
router.delete('/:id', validate({ params: idParamSchema }), (req, res, next) => {
  try {
    patientService.remove(req.user.id, req.params.id);
    return ok(res, null, '患者已删除');
  } catch (err) {
    return next(err);
  }
});

export default router;
