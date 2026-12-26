/**
 * 「未配置 API Key」全局提示的开关状态（Zustand）。
 *
 * 背景：axios 拦截器是模块级、非组件环境，无法自己 setState；而「AI 生成」按钮分散在
 * 病历生成 / 检验分析 / 影像解读等多个页面。这里用一份全局状态做汇合点：
 *   拦截器命中 6001 → 调用 App 注册的处理器 → openDialog()
 *   ApiKeyMissingDialog 订阅 open → 无论点的是哪个页面的按钮，弹出的是同一个提示。
 * 好处：新增 AI 功能时只要走统一的 http 客户端，就自动具备该提示，不需要改页面。
 */
import { create } from 'zustand';

interface ApiKeyState {
  /** 对话框是否打开 */
  open: boolean;
  openDialog: () => void;
  closeDialog: () => void;
}

export const useApiKeyStore = create<ApiKeyState>((set, get) => ({
  open: false,
  openDialog: () => {
    // 已经打开就保持原状（连点生成按钮、或多个请求同时返回 6001 时，对话框不该闪一下重开）
    if (get().open) return;
    set({ open: true });
  },
  closeDialog: () => set({ open: false }),
}));
