/**
 * 一键复制：优先 Clipboard API，非安全上下文（内网 http）回落到 textarea + execCommand。
 * 复制结果统一 toast，调用方不需要再关心成功/失败。
 */
import { notify } from '../api/notify';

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
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    notify(successMessage, 'success');
    return true;
  } catch {
    notify('复制失败，请手动选择文本复制', 'error');
    return false;
  }
}
