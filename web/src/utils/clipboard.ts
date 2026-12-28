/**
 * 一键复制：优先 Clipboard API，非安全上下文（内网 http）回落到 textarea + execCommand。
 * 复制结果统一 toast，调用方不需要再关心成功/失败。
 */
import { notify } from '../api/notify';

/**
 * 兼容非安全上下文的复制实现。
 *
 * 关键点：弹窗（MUI Dialog / FocusTrap）打开时，如果把临时 textarea 挂到 body，
 * 焦点会被弹窗抢回去，execCommand 可能复制到旧选区或返回 true 但实际没写入剪贴板。
 * 因此优先把 textarea 挂到最上层可见 dialog 内部，再 focus + select 后执行 copy。
 */
function legacyCopy(text: string): boolean {
  const previousActive = document.activeElement as HTMLElement | null;
  const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).filter((el) => {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  });
  const host = dialogs.length > 0 ? dialogs[dialogs.length - 1] : document.body;
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.setAttribute('aria-hidden', 'true');
  ta.style.cssText =
    'position:fixed;top:0;left:-9999px;width:1px;height:1px;padding:0;border:0;outline:0;opacity:0;font-size:12px;';
  host.appendChild(ta);
  try {
    ta.focus({ preventScroll: true });
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    return document.execCommand('copy');
  } finally {
    ta.remove();
    try {
      previousActive?.focus?.({ preventScroll: true });
    } catch {
      /* 忽略焦点恢复失败 */
    }
  }
}

/** 复制文本；空文本提示「暂无可复制的内容」并返回 false */
export async function copyText(text: string, successMessage = '已复制到剪贴板'): Promise<boolean> {
  if (!text) {
    notify('暂无可复制的内容', 'warning');
    return false;
  }
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const copied = legacyCopy(text);
      if (!copied) throw new Error('legacy copy failed');
    }
    notify(successMessage, 'success');
    return true;
  } catch {
    notify('复制失败，请手动选择文本复制', 'error');
    return false;
  }
}
