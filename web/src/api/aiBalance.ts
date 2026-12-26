/**
 * DeepSeek API 余额接口封装。
 * 数据源：后端 `/api/ai-balance`；前端不接触 API Key。
 */
import { get } from './client';

export type AiBalanceReason =
  | 'no_key'
  | 'unsupported_provider'
  | 'mock'
  | 'invalid_key'
  | 'insufficient'
  | 'rate_limited'
  | 'upstream_error'
  | 'bad_response'
  | 'timeout'
  | 'network_error';

export interface AiBalance {
  available: boolean;
  currency?: string;
  total?: string;
  granted?: string;
  toppedUp?: string;
  checkedAt?: string;
  source?: string;
  reason?: AiBalanceReason | string;
  message?: string;
}

/** 读取 DeepSeek 余额；refresh=true 时要求后端绕过缓存重新查询 */
export function fetchAiBalance(refresh = false): Promise<AiBalance> {
  return get<AiBalance>('/ai-balance', refresh ? { refresh: 1 } : undefined, { silentError: true });
}
