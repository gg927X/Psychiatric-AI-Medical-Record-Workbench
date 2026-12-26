/**
 * 现病史改写服务（AI 辅助，不落库）。
 *
 * 与「生成模拟病历」完全分开：
 *  - 独立提示词 key：present-illness-rewrite（管理员可在系统设置单独编辑）；
 *  - 只输入现病史原文，只输出改写后的现病史；不生成完整病历、不下诊断；
 *  - 不修改患者档案，不写入历史；前端审阅后通过现有「保存到历史」流程落库；
 *  - 不执行相似度检查，由医生人工审阅。
 */
import { AppError, ErrorCode } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { patientService } from './patientService.js';
import { settingsService } from './settingsService.js';
import { systemPromptService } from './systemPromptService.js';
import { build as buildPrompt } from '../prompts/index.js';
import { chat, isMockEnabled } from './llm/index.js';

const MAX_SOURCE_LENGTH = 4000;

/** 生成时校验模型 Key（Mock 模式不校验，与病历生成保持一致） */
function assertLlmConfigured(cfg) {
  if (!cfg.apiKey && !isMockEnabled()) {
    throw new AppError(ErrorCode.LLM_KEY_MISSING, '未配置 API Key，请前往设置页配置后再改写', 400);
  }
}

/** 清理模型输出：去掉代码围栏、常见引导语、回声标签，只保留改写正文 */
function cleanRewriteOutput(raw) {
  let s = String(raw ?? '').replace(/\r\n/g, '\n').trim();
  if (!s) return '';
  s = s.replace(/^```[a-zA-Z0-9_-]*\s*\n?/, '').replace(/\n?```\s*$/, '').trim();
  s = s.replace(/^<present_illness>\s*/i, '').replace(/\s*<\/present_illness>$/i, '').trim();
  s = s.replace(
    /^(?:(?:好的|好)[，,。\s]*)?(?:以下是|下面是)?\s*(?:改写后(?:的)?现病史|改写结果|润色后(?:的)?现病史|改写正文|现病史)\s*[:：]\s*/i,
    '',
  );
  return s.trim();
}

export const presentIllnessRewriteService = {
  /**
   * 改写现病史（只返回建议，不写数据库）。
   * @param {number} userId
   * @param {number} patientId
   * @param {string} text 当前要改写的现病史原文
   */
  async rewrite(userId, patientId, text) {
    // 归属校验；改写本身只使用传入文本，不读取也不修改患者档案
    patientService.get(userId, patientId);

    const source = String(text ?? '').replace(/\r\n/g, '\n').trim();
    if (!source) {
      throw new AppError(ErrorCode.INVALID_PARAM, '现病史内容不能为空', 400);
    }
    if (source.length > MAX_SOURCE_LENGTH) {
      throw new AppError(ErrorCode.INVALID_PARAM, `现病史内容不能超过 ${MAX_SOURCE_LENGTH} 字`, 400);
    }

    const cfg = settingsService.getConfig(userId);
    assertLlmConfigured(cfg);

    const global = systemPromptService.getOverride('present-illness-rewrite');
    const prompt = buildPrompt(
      'present-illness-rewrite',
      { presentIllness: source },
      cfg.genParams?.templateOverride || {},
      global,
    );

    const resp = await chat(
      [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user },
      ],
      {
        apiKey: cfg.apiKey,
        modelName: cfg.modelName,
        baseUrl: cfg.baseUrl,
        mockKind: 'present-illness-rewrite',
        mockVars: { presentIllness: source },
        maxTokens: 4096,
      },
    );

    const content = cleanRewriteOutput(resp.content);
    if (!content) {
      throw new AppError(ErrorCode.INTERNAL_ERROR, '模型未能返回现病史改写结果，请重试', 502);
    }
    if (/^(抱歉|很抱歉|对不起|我无法|我不能|无法完成|作为(?:一个)?\s*AI)/i.test(content)) {
      throw new AppError(
        ErrorCode.INTERNAL_ERROR,
        '模型未能完成现病史改写，请调整原文或稍后重试',
        502,
      );
    }
    if (content.length > 8000 || content.length > source.length * 4 + 1000) {
      throw new AppError(
        ErrorCode.INTERNAL_ERROR,
        '改写结果异常偏长，可能混入了非正文内容，请重试',
        502,
      );
    }

    logger.debug(
      `用户 ${userId} 改写现病史: model=${resp.model} mock=${Boolean(resp._mock)} chars=${source.length}→${content.length}`,
    );
    return {
      original: source,
      content,
      raw: resp.raw ?? resp.content,
      templateVersion: prompt.templateVersion,
      modelName: resp.model || cfg.modelName,
      mock: Boolean(resp._mock),
      promptKey: 'present-illness-rewrite',
    };
  },
};

export default presentIllnessRewriteService;
