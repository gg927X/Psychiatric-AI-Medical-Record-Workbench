/**
 * 全局 MUI 确认框。
 *
 * 供非组件代码（如 useDialogCloseGuard）请求“是否放弃未保存修改”，
 * 替代浏览器内置 window.confirm。
 */
import { useEffect, useRef, useState } from 'react';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Typography from '@mui/material/Typography';

export interface ConfirmDialogOptions {
  title?: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
}

type ConfirmHandler = (options: ConfirmDialogOptions) => Promise<boolean>;

let activeHandler: ConfirmHandler | null = null;

/** 请求全局确认；未挂载宿主时默认取消，绝不退回浏览器 confirm。 */
export function requestConfirm(options: ConfirmDialogOptions): Promise<boolean> {
  if (!activeHandler) return Promise.resolve(false);
  return activeHandler(options);
}

interface PendingConfirm {
  options: ConfirmDialogOptions;
  resolve: (value: boolean) => void;
}

export default function ConfirmDialogHost() {
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const pendingRef = useRef<PendingConfirm | null>(null);

  useEffect(() => {
    pendingRef.current = pending;
  }, [pending]);

  useEffect(() => {
    activeHandler = (options) =>
      new Promise<boolean>((resolve) => {
        setPending({ options, resolve });
      });
    return () => {
      activeHandler = null;
      const current = pendingRef.current;
      if (current) {
        current.resolve(false);
        pendingRef.current = null;
      }
    };
  }, []);

  const finish = (confirmed: boolean) => {
    const current = pendingRef.current;
    setPending(null);
    pendingRef.current = null;
    current?.resolve(confirmed);
  };

  return (
    <Dialog
      open={pending !== null}
      onClose={() => finish(false)}
      maxWidth="xs"
      fullWidth
      aria-labelledby="confirm-dialog-title"
    >
      <DialogTitle id="confirm-dialog-title">
        {pending?.options.title || '未保存的修改'}
      </DialogTitle>
      <DialogContent>
        <Typography variant="body2" sx={{ color: 'text.secondary', lineHeight: 1.8, whiteSpace: 'pre-wrap' }}>
          {pending?.options.message}
        </Typography>
      </DialogContent>
      <DialogActions>
        <Button onClick={() => finish(false)}>
          {pending?.options.cancelText || '继续编辑'}
        </Button>
        <Button
          variant="outlined"
          onClick={() => finish(true)}
          sx={{ color: '#d8b46a', borderColor: 'rgba(216,180,106,0.5)' }}
        >
          {pending?.options.confirmText || '放弃修改'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
