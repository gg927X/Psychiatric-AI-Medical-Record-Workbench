/**
 * 用户设置路由。
 * 职责：读取/保存用户配置（绝不回传明文 Key）、测试当前/所选 Provider 的 Key 有效性。
 * 说明：test 接口复用统一 LLM 客户端（deepseekClient），错误由 llm 层归一化为 3001~3006。
 */
import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middlewares/validate.js';
import { auth } from '../middlewares/auth.js';
import { settingsService } from '../services/settingsService.js';
import { ok } from '../utils/response.js';
import { AppError, ErrorCode } from '../utils/errors.js';
import { config } from '../config/index.js';
import { chat, isMockEnabled } from '../services/llm/index.js';

const router = Router();

// 所有设置接口均需登录
router.use(auth);

const patchSchema = z.object({
  apiKey: z.string().trim().optional(),
  customApiKey: z.string().trim().optional(),
  provider: z.enum(['deepseek', 'openai_compatible']).optional(),
  baseUrl: z.string().trim().optional(),
  modelName: z.string().trim().min(1, '模型名不能为空').optional(),
  genParams: z.record(z.any()).optional(),
  onboardingCompleted: z.boolean().optional(),
});

const testSchema = z.object({
  provider: z.enum(['deepseek', 'openai_compatible']).optional(),
  apiKey: z.string().trim().optional(),
  customApiKey: z.string().trim().optional(),
  baseUrl: z.string().trim().optional(),
  modelName: z.string().trim().min(1).optional(),
});

// GET /api/settings —— 读取配置（不含明文 Key）
router.get('/', (req, res, next) => {
  try {
    return ok(res, settingsService.getPublic(req.user.id));
  } catch (err) {
    return next(err);
  }
});

// PUT /api/settings —— 保存配置（即时生效）
router.put('/', validate({ body: patchSchema }), (req, res, next) => {
  try {
    const saved = settingsService.saveConfig(req.user.id, req.body);
    return ok(res, saved, '配置已保存');
  } catch (err) {
    return next(err);
  }
});

// POST /api/settings/test —— 校验 Key（复用统一 LLM 客户端，按 provider 解析并发 ping）
router.post('/test', validate({ body: testSchema }), (req, res, next) => {
  const stored = settingsService.getConfig(req.user.id);
  const provider = req.body.provider || stored.provider;
  const isCustom = provider === 'openai_compatible';

  // body 非空字段 > 已存配置；跨 provider 的 Key 不混用（仅取与所选 provider 一致的存量 Key）
  const bodyKey = isCustom ? req.body.customApiKey : req.body.apiKey;
  const storedKey = stored.provider === provider ? stored.apiKey : '';
  const apiKey = (bodyKey && bodyKey.trim()) || storedKey;
  const baseUrl = (req.body.baseUrl && req.body.baseUrl.trim()) || stored.baseUrl;
  const modelName = req.body.modelName || stored.modelName || config.deepseekDefaultModel;

  // Mock 模式下不发起真实请求，直接视为可用（便于离线联调）
  if (isMockEnabled()) {
    return ok(res, { ok: true, model: modelName, mock: true }, '连接成功（Mock 模式，未发起真实请求）');
  }

  if (!apiKey) {
    return next(new AppError(ErrorCode.DEEPSEEK_INVALID_KEY, '未配置 API Key，请前往设置页配置', 400));
  }

  chat([{ role: 'user', content: 'ping' }], {
    apiKey,
    modelName,
    baseUrl,
    retry: 0, // 校验场景不重试，快速反馈
    timeout: config.llmTimeoutMs,
  })
    .then(() => ok(res, { ok: true, model: modelName }, '连接成功'))
    .catch(next);
});

export default router;
