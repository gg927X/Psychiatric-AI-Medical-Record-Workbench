/**
 * 弹窗「防误关」。
 *
 * 解决的现象：编辑病情资料时鼠标一抖点到弹窗外的灰色遮罩，弹窗立刻关闭，
 * 刚敲进去的一大段病史全丢——用户的原话是「任意单击页面其他区域会导致意外退出」。
 *
 * 规则（越界操作与明确操作区别对待）：
 *   - 点遮罩（backdropClick）→ **一律不关**。这是最常见的误触，弹窗留在原地，
 *     不弹确认框打断输入，用户可以直接接着写；
 *   - 按 Esc / 点「取消」→ 有未保存修改时先确认，没改过才直接关（尊重键盘习惯）；
 *   - 提交中（busy）→ 忽略一切关闭请求，避免请求回来时弹窗已经没了；
 *   - 保存成功后的关闭由调用方直接调 onClose，不走本守卫。
 */
import { useCallback } from 'react';
import { requestConfirm } from '../components/ConfirmDialogHost';

export interface DialogCloseGuardOptions {
  /** 是否有未保存的修改 */
  dirty: boolean;
  /** 真正关闭弹窗 */
  onClose: () => void;
  /** 有修改时的确认文案 */
  message?: string;
  /** 提交中：忽略关闭请求 */
  busy?: boolean;
}

/** 默认确认文案 */
export const DISCARD_CHANGES_MESSAGE = '有未保存的修改，确定关闭并放弃吗？';

/**
 * 生成可用于 `<Dialog onClose>` 与「取消」按钮的关闭处理器。
 * 同时兼容两种调用方式：
 *   - MUI 内部调用 `onClose(event, reason)`；
 *   - 按钮点击 `onClick={() => requestClose()}`（无 reason，视为用户明确操作）。
 */
export function useDialogCloseGuard({
  dirty,
  onClose,
  message = DISCARD_CHANGES_MESSAGE,
  busy = false,
}: DialogCloseGuardOptions): (event?: unknown, reason?: string) => void {
  return useCallback(
    (_event?: unknown, reason?: string) => {
      if (busy) return;
      if (reason === 'backdropClick') return;
      if (dirty) {
        void requestConfirm({
          title: '放弃未保存的修改？',
          message,
          confirmText: '放弃修改',
          cancelText: '继续编辑',
        }).then((confirmed) => {
          if (confirmed) onClose();
        });
        return;
      }
      onClose();
    },
    [busy, dirty, message, onClose],
  );
}

export default useDialogCloseGuard;
