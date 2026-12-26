/**
 * AI 按钮统一前置检查。
 *
 * 为什么放在 api 层而不是页面里：
 *   「AI 生成」按钮分布在病历生成 / 检验分析 / 趋势对比 / 影像解读 / 影像综合评估五处，
 *   若每个页面各写一遍 `if (服务异常) return`，新增 AI 功能时必然漏掉。
 *   这里把检查焊在 5 个 AI 接口函数的入口，**任何页面只要走这些接口就自动具备拦截**，
 *   与本项目「6001 未配置 Key 由统一 http 客户端兜底」是同一套路子。
 *
 * 行为：
 *   - 官方状态正常 / 状态未知（状态源不可达）→ 直接放行，请求照常发出；
 *   - 官方通告为进行中事件 → 打开全局 `AiStatusDialog`（展示官方原文），并抛出 6020，
 *     调用方页面的 catch 已约定「业务错误由拦截器/全局弹窗提示，页面不再 toast」，
 *     因此不会出现「弹窗 + toast」双重提示。
 *
 * 注意：6020 只在前端使用（后端不产生该码），仅用于让页面知道「这次没发请求」。
 */
import { useAiStatusStore } from '../store/aiStatusStore';

/** 前端专用标记：AI 服务按官方状态判定为不可用（请求未发出） */
export const AI_SERVICE_BLOCKED = 6020;

export interface AiBlockedError {
  code: number;
  message: string;
}

/**
 * 发请求前检查官方服务状态。
 * @throws {{ code: number, message: string }} 官方通告为进行中事件时抛出（同时已打开全局提示弹窗）
 */
export async function ensureAiAvailable(): Promise<void> {
  const status = await useAiStatusStore.getState().ensureFresh();
  // status 为 null（网络不可达/接口异常）时 fail-open，绝不阻断业务
  if (!status || !status.blocked) return;

  useAiStatusStore.getState().openDialog();
  const err: AiBlockedError = { code: AI_SERVICE_BLOCKED, message: status.message };
  throw err;
}
