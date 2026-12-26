/**
 * 全局 Toast 通知桥。
 * 说明：axios 拦截器等非组件环境无法直接调用 MUI/notistack hook，故用此桥接：
 * 由 main.tsx 中的 NotifierBridge 注册真实实现，业务代码统一调用 notify()。
 */
export type NotifyVariant = 'success' | 'error' | 'info' | 'warning';

type Handler = (message: string, variant: NotifyVariant) => void;

let handler: Handler = (message: string, variant: NotifyVariant) => {
  // 未注册前的兜底（开发期可见）
  // eslint-disable-next-line no-console
  console.warn('[notify]', message, variant);
};

export function setNotifier(next: Handler): void {
  handler = next;
}

export function notify(message: string, variant: NotifyVariant = 'info'): void {
  handler(message, variant);
}
