/**
 * 用户配置服务。
 * 职责：按 user_id 读写 user_settings；对外只暴露 hasApiKey，绝不返回明文 API Key。
 * 约定：所有读取实时查库（不做进程缓存），保证 PUT 保存后下一次请求即生效。
 * 多 Provider：deepseek_api_key 与 custom_api_key 双列并存（零迁移）；getConfig 按 provider
 *            解析出「当前生效」的 {apiKey, baseUrl}，LLM 层与调用方无感。
 */
import { getDb } from '../db/connection.js';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';
import { PROVIDERS } from '../utils/promptKeys.js';

/** 确保 user_settings 行存在，返回该行 */
function ensureRow(userId) {
  const db = getDb();
  let row = db.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(userId);
  if (!row) {
    db.prepare(
      'INSERT INTO user_settings (user_id, model_name, gen_params) VALUES (?, ?, ?)',
    ).run(userId, config.deepseekDefaultModel, '{}');
    row = db.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(userId);
  }
  return row;
}

/** 安全解析 gen_params JSON */
function parseGenParams(raw) {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** 归一 provider：非法值兜底回 deepseek（默认/第一顺位） */
function normalizeProvider(value) {
  return PROVIDERS.includes(value) ? value : 'deepseek';
}

export const settingsService = {
  /**
   * 内部使用：返回完整配置（含明文 apiKey）。仅供服务端调用（生成/分析/test 使用）。
   * @param {number} userId
   * @returns {{provider:string, apiKey:string, baseUrl:string, modelName:string,
   *   genParams:object, onboardingCompleted:boolean}}
   */
  getConfig(userId) {
    const row = ensureRow(userId);
    const provider = normalizeProvider(row.provider);
    const isCustom = provider === 'openai_compatible';
    return {
      provider,
      apiKey: isCustom ? row.custom_api_key || '' : row.deepseek_api_key || '',
      baseUrl: isCustom ? row.base_url || config.deepseekBaseUrl : config.deepseekBaseUrl,
      modelName: row.model_name || config.deepseekDefaultModel,
      genParams: parseGenParams(row.gen_params),
      onboardingCompleted: Boolean(row.onboarding_completed),
    };
  },

  /**
   * 对外返回：不含明文 Key。baseUrl 仅自定义 provider 返回用户配置值，否则 null。
   * @param {number} userId
   */
  getPublic(userId) {
    const row = ensureRow(userId);
    const provider = normalizeProvider(row.provider);
    const cfg = this.getConfig(userId);
    return {
      hasApiKey: Boolean(cfg.apiKey && cfg.apiKey.trim()),
      provider,
      baseUrl: provider === 'openai_compatible' ? row.base_url || null : null,
      modelName: cfg.modelName,
      genParams: cfg.genParams,
      onboardingCompleted: cfg.onboardingCompleted,
    };
  },

  /** 是否已配置「当前生效 provider」的 API Key */
  hasApiKey(userId) {
    const cfg = this.getConfig(userId);
    return Boolean(cfg.apiKey && cfg.apiKey.trim());
  },

  /**
   * 保存配置（局部更新）。Key 留空字符串视为「清除」；缺省字段保持不变。
   * @param {number} userId
   * @param {{apiKey?:string, customApiKey?:string, provider?:string, baseUrl?:string,
   *   modelName?:string, genParams?:object, onboardingCompleted?:boolean}} patch
   * @returns {{hasApiKey:boolean, provider:string, baseUrl:string|null, modelName:string,
   *   genParams:object, onboardingCompleted:boolean}}
   */
  saveConfig(userId, patch = {}) {
    const row = ensureRow(userId);

    // DeepSeek Key（原 apiKey 字段）：undefined=保持，空串/null=清除
    let deepseekKey = row.deepseek_api_key || '';
    if (patch.apiKey !== undefined) {
      deepseekKey = patch.apiKey === null || String(patch.apiKey).trim() === '' ? '' : String(patch.apiKey).trim();
    }

    // 自定义 provider Key：与 DeepSeek Key 双列独立，切回 DeepSeek 不触碰
    let customKey = row.custom_api_key || '';
    if (patch.customApiKey !== undefined) {
      customKey =
        patch.customApiKey === null || String(patch.customApiKey).trim() === ''
          ? ''
          : String(patch.customApiKey).trim();
    }

    let provider = normalizeProvider(row.provider);
    if (patch.provider !== undefined) {
      provider = normalizeProvider(patch.provider);
    }

    let baseUrl = row.base_url || '';
    if (patch.baseUrl !== undefined) {
      baseUrl = patch.baseUrl === null ? '' : String(patch.baseUrl).trim();
    }

    let modelName = row.model_name || config.deepseekDefaultModel;
    if (patch.modelName !== undefined && String(patch.modelName).trim() !== '') {
      modelName = String(patch.modelName).trim();
    }

    let genParams = parseGenParams(row.gen_params);
    if (patch.genParams !== undefined && patch.genParams !== null) {
      genParams = { ...genParams, ...patch.genParams };
    }

    let onboardingCompleted = Boolean(row.onboarding_completed);
    if (patch.onboardingCompleted !== undefined) {
      onboardingCompleted = Boolean(patch.onboardingCompleted);
    }

    getDb()
      .prepare(
        `UPDATE user_settings SET
           deepseek_api_key = ?, custom_api_key = ?, provider = ?, base_url = ?,
           model_name = ?, gen_params = ?, onboarding_completed = ?
         WHERE user_id = ?`,
      )
      .run(
        deepseekKey || null,
        customKey || null,
        provider,
        baseUrl || null,
        modelName,
        JSON.stringify(genParams || {}),
        onboardingCompleted ? 1 : 0,
        userId,
      );

    logger.debug(`用户 ${userId} 配置已更新: provider=${provider} model=${modelName}`);
    return this.getPublic(userId);
  },
};

export default settingsService;
