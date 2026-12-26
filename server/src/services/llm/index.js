/**
 * LLM 客户端工厂。
 * 职责：对外提供统一的 chat 入口；按配置/用户参数决定是否启用 Mock 模式。
 * 约定：真实调用由 deepseekClient 完成；Mock 逻辑内置于 deepseekClient（LLM_MOCK=1 时生效）。
 */
import { config } from '../../config/index.js';
import { deepseekClient } from './deepseekClient.js';

/**
 * 获取 LLM 客户端（当前固定返回 deepseekClient，便于后续替换为其他供应商）。
 * @returns {typeof deepseekClient}
 */
export function getLlmClient() {
  return deepseekClient;
}

/**
 * 是否启用 Mock 模式。
 * @param {boolean} [override] 调用级覆盖
 * @returns {boolean}
 */
export function isMockEnabled(override) {
  return override !== undefined ? Boolean(override) : config.llmMock;
}

/**
 * 便捷入口：直接对话补全。
 * @param {Array<{role:string,content:string}>} messages
 * @param {object} [options]
 *   options 原样透传给 deepseekClient.chat，其中 `options.baseUrl` 会继续透传到
 *   requestOnce 用于拼装 OpenAI 兼容接口地址（缺省用 config.deepseekBaseUrl）。
 * @returns {Promise<{content:string, raw:string, usage:object, model:string, _mock?:boolean}>}
 */
export function chat(messages, options = {}) {
  return deepseekClient.chat(messages, options);
}

export { deepseekClient };
export default { getLlmClient, isMockEnabled, chat, deepseekClient };
