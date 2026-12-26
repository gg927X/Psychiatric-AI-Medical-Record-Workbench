/**
 * AI 服务状态全局状态（Zustand）。
 *
 * 为什么需要全局：
 *   1) 「AI 生成」按钮分布在病历生成 / 检验分析 / 趋势对比 / 影像解读 / 影像综合评估五处，
 *      拦截逻辑不能每个页面写一遍（会漏、会不一致）；
 *   2) 顶栏提醒徽标与「AI 服务异常」弹窗在路由之外，需要跨页面共享同一份状态；
 *   3) 拦截发生在 api 模块（非组件环境），只能用 getState() 取值。
 *
 * 缓存：客户端 60s。顶栏徽标每分钟刷新一次，点击按钮时的检查基本都命中缓存，不会额外加延迟。
 * 失败：拉不到状态时返回 null，调用方（aiGuard）按 fail-open 放行——不能因为状态源不可达而阻止医生使用 AI。
 */
import { create } from 'zustand';
import { fetchAiStatus, type AiServiceStatus } from '../api/aiStatus';

/** 客户端缓存时长（与后端默认 AI_STATUS_TTL_MS 对齐） */
const CLIENT_TTL_MS = 60_000;

interface AiStatusState {
  status: AiServiceStatus | null;
  /** 正在拉取（弹窗里的「重新检查」按钮据此显示 loading） */
  loading: boolean;
  /** 弹窗开关 */
  dialogOpen: boolean;
  lastError: string | null;
  /** 拉取状态；force=true 要求后端绕过缓存 */
  refresh: (force?: boolean) => Promise<AiServiceStatus | null>;
  /** 需要时再拉（命中客户端缓存则直接返回） */
  ensureFresh: () => Promise<AiServiceStatus | null>;
  openDialog: () => void;
  closeDialog: () => void;
}

/** 上次成功拉取的时间戳（模块级：不进 state，避免无意义重渲染） */
let lastFetchedAt = 0;
/** 进行中的请求（并发去重：多个按钮同时点、或徽标轮询与点击撞在一起，只发一次） */
let inflight: Promise<AiServiceStatus | null> | null = null;

export const useAiStatusStore = create<AiStatusState>((set, get) => ({
  status: null,
  loading: false,
  dialogOpen: false,
  lastError: null,

  refresh: (force = false) => {
    if (inflight) return inflight;
    set({ loading: true });
    inflight = fetchAiStatus(force)
      .then((status) => {
        lastFetchedAt = Date.now();
        set({ status, lastError: null });
        return status;
      })
      .catch((err: { message?: string }) => {
        // 不弹 toast：状态源不可达不是用户操作错误，由徽标显示「状态未知」即可
        set({ lastError: err?.message || '状态获取失败' });
        return null;
      })
      .finally(() => {
        set({ loading: false });
        inflight = null;
      });
    return inflight;
  },

  ensureFresh: () => {
    const { status, refresh } = get();
    if (status && Date.now() - lastFetchedAt < CLIENT_TTL_MS) return Promise.resolve(status);
    return refresh(false);
  },

  openDialog: () => {
    if (get().dialogOpen) return;
    set({ dialogOpen: true });
  },
  closeDialog: () => set({ dialogOpen: false }),
}));
