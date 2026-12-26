/**
 * DeepSeek API 余额查询。
 *
 * - 使用当前登录用户配置的 DeepSeek Key，只在服务端读取，绝不下发前端；
 * - 调用 https://api.deepseek.com/user/balance；
 * - 按用户缓存 60 秒，避免顶栏轮询频繁打上游；
 * - 查询失败只返回可读状态，不抛给全局错误提示（余额只是辅助信息）。
 */
import { settingsService } from './settingsService.js';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';

const TTL_MS = 60_000;
const cache = new Map(); // userId -> { at, data }
const inflight = new Map(); // userId -> Promise

function checkedAt() {
  return new Date().toISOString();
}

function unavailable(reason, message) {
  return { available: false, reason, message, checkedAt: checkedAt() };
}

function pickInfo(infos) {
  if (!Array.isArray(infos) || infos.length === 0) return null;
  return infos.find((x) => x && String(x.currency || '').toUpperCase() === 'CNY') || infos[0];
}

function normalizeBalance(payload) {
  const info = pickInfo(payload && payload.balance_infos);
  if (!info) return null;
  const total = info.total_balance == null ? '0' : String(info.total_balance);
  return {
    available: Boolean(payload.is_available),
    currency: String(info.currency || 'CNY').toUpperCase(),
    total,
    granted: info.granted_balance == null ? '0' : String(info.granted_balance),
    toppedUp: info.topped_up_balance == null ? '0' : String(info.topped_up_balance),
    checkedAt: checkedAt(),
    source: 'deepseek',
  };
}

async function requestBalance(apiKey) {
  const base = String(config.deepseekBaseUrl || 'https://api.deepseek.com').replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(10_000, config.llmTimeoutMs || 10_000));
  try {
    const resp = await fetch(`${base}/user/balance`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      signal: controller.signal,
    });
    const text = await resp.text().catch(() => '');
    if (!resp.ok) {
      if (resp.status === 401 || resp.status === 403) return unavailable('invalid_key', 'API Key 无效或已过期');
      if (resp.status === 402) return unavailable('insufficient', '账户余额不足');
      if (resp.status === 429) return unavailable('rate_limited', '余额查询过于频繁');
      logger.warn(`[ai-balance] DeepSeek HTTP ${resp.status}，响应体前 200 字：${text.slice(0, 200)}`);
      return unavailable('upstream_error', `余额查询失败（HTTP ${resp.status}）`);
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return unavailable('bad_response', '余额接口返回了无法解析的内容');
    }
    const normalized = normalizeBalance(data);
    if (!normalized) return unavailable('bad_response', '余额接口未返回余额信息');
    return normalized;
  } catch (err) {
    if (err && err.name === 'AbortError') return unavailable('timeout', '余额查询超时');
    logger.warn(`[ai-balance] 查询失败：${err && err.message ? err.message : err}`);
    return unavailable('network_error', '无法连接 DeepSeek 余额接口');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @param {number} userId
 * @param {{refresh?:boolean}} [opts]
 */
export async function getBalance(userId, opts = {}) {
  const userKey = Number(userId) || 0;
  const cached = cache.get(userKey);
  if (!opts.refresh && cached && Date.now() - cached.at < TTL_MS) return cached.data;

  const running = inflight.get(userKey);
  if (running) return running;

  const cfg = settingsService.getConfig(userKey);
  if (!cfg.apiKey || !cfg.apiKey.trim()) {
    return unavailable('no_key', '未配置 DeepSeek API Key');
  }
  if (cfg.provider !== 'deepseek') {
    return unavailable('unsupported_provider', '当前使用自定义 Provider，无法查询 DeepSeek 余额');
  }
  if (config.llmMock) {
    return unavailable('mock', 'Mock 模式不查询真实余额');
  }

  const task = requestBalance(cfg.apiKey.trim())
    .then((data) => {
      // 失败也短暂缓存，避免顶栏每隔一分钟连续打一个不可达接口
      cache.set(userKey, { at: Date.now(), data });
      return data;
    })
    .finally(() => {
      inflight.delete(userKey);
    });
  inflight.set(userKey, task);
  return task;
}

export function clearBalanceCache(userId) {
  if (userId == null) cache.clear();
  else cache.delete(Number(userId));
}

export default { getBalance, clearBalanceCache };
