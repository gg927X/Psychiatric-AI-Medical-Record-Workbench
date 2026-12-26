/**
 * AI 服务状态接口封装。
 * 数据源：后端 `/api/ai-status`（再由后端去抓 DeepSeek 官方 Atom 订阅）。
 * 前端不直接访问 status.deepseek.com——院内客户机通常无外网直连或需代理，
 * 统一由后端抓取可复用同一套网络出口，也避免暴露客户端 IP。
 */
import { get } from './client';

export type AiServiceLevel = 'operational' | 'degraded' | 'outage' | 'unknown';

/** 官方通告（一起事件） */
export interface AiIncident {
  /** 官方标题（中英双语） */
  title: string;
  /** 官方正文（已由后端转纯文本，前端按纯文本渲染） */
  body: string;
  /** 受影响组件（官方原文，如「DeepSeek V4 Pro API服务(API Service)」） */
  affectedComponents: string[];
  /** 官方 updated 原文（ISO8601 带时区） */
  updatedAt: string;
  /** 事件详情页链接 */
  link: string;
}

export interface AiServiceStatus {
  provider: string;
  level: AiServiceLevel;
  /** true = 官方服务不可用/波动，前端应拦截 AI 按钮 */
  blocked: boolean;
  /** 给用户看的一句话（已含官方标题） */
  message: string;
  statusRaw: string;
  statusText: string;
  incident: AiIncident | null;
  feedUrl: string;
  fetchedAt: string | null;
  checkedAt: string;
  /** true = 本次是沿用上次成功结果（状态源暂时抓不到） */
  stale: boolean;
  degradeReason: string;
  enabled: boolean;
}

/** 读取当前状态；refresh=true 时要求后端绕过缓存重新抓取 */
export function fetchAiStatus(refresh = false): Promise<AiServiceStatus> {
  return get<AiServiceStatus>('/ai-status', refresh ? { refresh: 1 } : undefined);
}
