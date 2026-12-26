/**
 * 系统级配置路由（管理员专用）。
 * 职责：
 *  - 全局提示词的读 / 存 / 恢复默认（/prompts*，原有能力，保持不动）；
 *  - 病种进展模板（疾病种类 + 提示词）的增删改查 / 恢复内置默认（/progression-templates*），
 *    批量病历生成时使用这里维护的最新内容。
 * 鉴权：全部接口先登录（auth）再要求管理员（requireAdmin），非管理员返回 1005。
 */
import { Router } from 'express';
import { z } from 'zod';
import { auth, requireAdmin } from '../middlewares/auth.js';
import { validate } from '../middlewares/validate.js';
import { systemPromptService } from '../services/systemPromptService.js';
import { recordProgressionService } from '../services/recordProgressionService.js';
import { PROMPT_KEYS } from '../utils/promptKeys.js';
import { ok } from '../utils/response.js';

const router = Router();

router.use(auth, requireAdmin);

const keyParamSchema = z.object({ key: z.enum(PROMPT_KEYS) });

const saveSchema = z
  .object({
    system: z.string().optional(),
    user: z.string().optional(),
  })
  .refine((v) => Boolean(v.system?.trim() || v.user?.trim()), {
    message: 'system 与 user 至少填写一项（留空表示该段回落内置默认）',
  });

// ---------- 病种进展模板（病种管理） ----------

/** 病种模板 key：小写字母/数字/短横线，2-32 位 */
const PROGRESSION_KEY_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
const progressionKeyParamSchema = z.object({
  key: z.string().regex(PROGRESSION_KEY_RE, '病种模板 key 仅支持小写字母、数字、短横线（2-32 位）'),
});

/** 关键词：字符串（逗号/顿号/空格分隔）或字符串数组 */
const keywordsSchema = z.union([z.string().max(500, '关键词最多 500 字'), z.array(z.string())]);
/** enabled：布尔或 0/1（兼容前端表单） */
const enabledSchema = z.union([z.boolean(), z.literal(0), z.literal(1)]);

const progressionCreateSchema = z.object({
  label: z.string().trim().min(1, '病种名称不能为空').max(50, '病种名称最多 50 字'),
  keywords: keywordsSchema.optional(),
  prompt: z.string().trim().min(1, '病种进展提示词不能为空').max(20000, '病种进展提示词最多 20000 字'),
  enabled: enabledSchema.optional(),
});

const progressionUpdateSchema = z
  .object({
    label: z.string().trim().min(1, '病种名称不能为空').max(50, '病种名称最多 50 字').optional(),
    keywords: keywordsSchema.optional(),
    prompt: z.string().trim().min(1, '病种进展提示词不能为空').max(20000, '病种进展提示词最多 20000 字').optional(),
    enabled: enabledSchema.optional(),
  })
  .refine(
    (v) => v.label !== undefined || v.keywords !== undefined || v.prompt !== undefined || v.enabled !== undefined,
    { message: '至少需要提供一个待修改字段' },
  );

// GET /api/system/prompts —— 全部 key 的覆盖状态（含内置默认对照）
router.get('/prompts', (req, res, next) => {
  try {
    return ok(res, { list: systemPromptService.list() });
  } catch (err) {
    return next(err);
  }
});

// PUT /api/system/prompts/:key —— 保存全局提示词覆盖
router.put(
  '/prompts/:key',
  validate({ params: keyParamSchema, body: saveSchema }),
  (req, res, next) => {
    try {
      const saved = systemPromptService.save(req.params.key, req.body, req.user.id);
      return ok(res, saved, '已保存');
    } catch (err) {
      return next(err);
    }
  },
);

// DELETE /api/system/prompts/:key —— 恢复内置默认
router.delete('/prompts/:key', validate({ params: keyParamSchema }), (req, res, next) => {
  try {
    systemPromptService.remove(req.params.key);
    return ok(res, null, '已恢复默认');
  } catch (err) {
    return next(err);
  }
});

// ---------- 病种进展模板（批量病历使用的病种管理） ----------

// GET /api/system/progression-templates —— 全部病种模板（含停用、含 prompt 全文）
router.get('/progression-templates', (req, res, next) => {
  try {
    return ok(res, { items: recordProgressionService.listAdmin() });
  } catch (err) {
    return next(err);
  }
});

// POST /api/system/progression-templates —— 新建自定义病种模板
router.post(
  '/progression-templates',
  validate({ body: progressionCreateSchema }),
  (req, res, next) => {
    try {
      return ok(res, recordProgressionService.create(req.body, req.user.id), '已创建');
    } catch (err) {
      return next(err);
    }
  },
);

// PUT /api/system/progression-templates/:key —— 部分更新（内置可改，generic 强制保持启用）
router.put(
  '/progression-templates/:key',
  validate({ params: progressionKeyParamSchema, body: progressionUpdateSchema }),
  (req, res, next) => {
    try {
      return ok(res, recordProgressionService.update(req.params.key, req.body, req.user.id), '已保存');
    } catch (err) {
      return next(err);
    }
  },
);

// DELETE /api/system/progression-templates/:key —— 删除（内置不可删）
router.delete(
  '/progression-templates/:key',
  validate({ params: progressionKeyParamSchema }),
  (req, res, next) => {
    try {
      recordProgressionService.remove(req.params.key);
      return ok(res, null, '已删除');
    } catch (err) {
      return next(err);
    }
  },
);

// POST /api/system/progression-templates/:key/reset —— 恢复内置默认（仅内置）
router.post(
  '/progression-templates/:key/reset',
  validate({ params: progressionKeyParamSchema }),
  (req, res, next) => {
    try {
      return ok(res, recordProgressionService.resetBuiltin(req.params.key, req.user.id), '已恢复默认');
    } catch (err) {
      return next(err);
    }
  },
);

export default router;
