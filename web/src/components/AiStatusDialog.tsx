/**
 * 「AI 服务异常」全局提示对话框。
 *
 * 触发：
 *   1) 点击任一 AI 生成按钮，而 `api/aiGuard.ts` 判定官方通告为进行中事件 → 未发请求，弹本框；
 *   2) 顶栏状态徽标被点击（正常/异常/未知都会打开，方便用户主动查看官方通告）。
 * 内容：**照官方原文展示**——标题、更新时间、受影响组件、正文、事件详情链接，
 *   另外明确告知「本次未发起 AI 请求」与「官方恢复后自动解除」，避免医生以为是系统故障。
 * 说明：正文由后端转纯文本，这里按纯文本渲染（`whiteSpace: pre-line`），不使用 innerHTML。
 */
import { type ReactNode } from 'react';
import Button from '@mui/material/Button';
import Box from '@mui/material/Box';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import CircularProgress from '@mui/material/CircularProgress';
import CloudOffIcon from '@mui/icons-material/CloudOff';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutline';
import HelpOutlineIcon from '@mui/icons-material/HelpOutline';
import { useAiStatusStore } from '../store/aiStatusStore';
import { notify } from '../api/notify';

/** 把官方 `updated` 原文转成本地时间（解析不了就原样显示，绝不吞掉信息） */
function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 一块小标签（受影响组件用） */
function Tag({ children }: { children: ReactNode }) {
  return (
    <Box
      component="span"
      sx={{
        display: 'inline-block',
        px: 0.9,
        py: 0.2,
        mr: 0.6,
        mb: 0.6,
        borderRadius: 1,
        fontSize: 11.5,
        color: 'rgba(255,255,255,0.86)',
        border: '1px solid rgba(170,220,235,0.28)',
        bgcolor: 'rgba(50,145,180,0.16)',
      }}
    >
      {children}
    </Box>
  );
}

export default function AiStatusDialog() {
  const open = useAiStatusStore((s) => s.dialogOpen);
  const close = useAiStatusStore((s) => s.closeDialog);
  const status = useAiStatusStore((s) => s.status);
  const loading = useAiStatusStore((s) => s.loading);
  const refresh = useAiStatusStore((s) => s.refresh);

  const level = status?.level ?? 'unknown';
  const blocked = Boolean(status?.blocked);
  const incident = status?.incident ?? null;

  async function handleRecheck() {
    const next = await refresh(true);
    if (!next) {
      notify('状态检查失败，请稍后再试', 'error');
      return;
    }
    if (!next.blocked) {
      notify('DeepSeek 官方服务已恢复，可以重新生成', 'success');
      close();
    } else {
      notify('官方服务仍未恢复，请稍后再试', 'warning');
    }
  }

  const titleIcon =
    level === 'operational' ? (
      <CheckCircleOutlineIcon fontSize="small" color="success" />
    ) : level === 'unknown' ? (
      <HelpOutlineIcon fontSize="small" color="disabled" />
    ) : (
      <CloudOffIcon fontSize="small" sx={{ color: '#ff7b7b' }} />
    );

  const titleText =
    level === 'operational'
      ? 'AI 服务运行正常'
      : level === 'unknown'
        ? '暂无法确认 AI 服务状态'
        : 'DeepSeek 官方服务异常';

  return (
    <Dialog
      open={open}
      onClose={close}
      maxWidth="sm"
      fullWidth
      // 压过公告台（公告台用 zIndex.modal - 1），与「未配置 Key」提示同级
      sx={{ zIndex: (theme) => theme.zIndex.modal }}
    >
      <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1, pr: 6 }}>
        {titleIcon}
        {titleText}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={1.4}>
          {/* 一句话结论：直接给官方标题，医生扫一眼就知道是 DeepSeek 侧的问题 */}
          <Typography variant="body2" sx={{ color: blocked ? '#ffb3b3' : 'text.secondary' }}>
            {status?.message || '尚未获取到服务状态'}
          </Typography>

          {incident ? (
            <Box
              sx={{
                p: 1.4,
                borderRadius: 1.5,
                border: '1px solid rgba(255,123,123,0.32)',
                bgcolor: 'rgba(255,123,123,0.08)',
              }}
            >
              <Typography variant="subtitle2" sx={{ fontWeight: 600, mb: 0.6 }}>
                {incident.title}
              </Typography>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.8 }}>
                官方更新于 {formatTime(incident.updatedAt)}
                {status?.statusText ? ` · 当前状态：${status.statusText}` : ''}
              </Typography>
              {incident.affectedComponents.length ? (
                <Box sx={{ mb: 0.8 }}>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
                    受影响组件
                  </Typography>
                  {incident.affectedComponents.map((c) => (
                    <Tag key={c}>{c}</Tag>
                  ))}
                </Box>
              ) : null}
              {incident.body ? (
                <Typography
                  variant="body2"
                  sx={{ whiteSpace: 'pre-line', color: 'rgba(255,255,255,0.86)', lineHeight: 1.65 }}
                >
                  {incident.body}
                </Typography>
              ) : null}
              {incident.link ? (
                <Typography variant="body2" sx={{ mt: 0.8 }}>
                  <Link href={incident.link} target="_blank" rel="noopener noreferrer" underline="hover">
                    查看官方事件详情
                  </Link>
                </Typography>
              ) : null}
            </Box>
          ) : null}

          {level === 'unknown' ? (
            <Typography variant="body2" color="text.secondary">
              系统暂时连不上 DeepSeek 官方状态页（status.deepseek.com），因此无法判断官方是否异常。
              {status?.degradeReason ? `原因：${status.degradeReason}。` : ''}
              <strong>AI 功能仍可正常尝试</strong>
              ，若生成失败，系统会按具体错误码提示（Key 无效 / 余额不足 / 限流 / 超时等）。
            </Typography>
          ) : null}

          {blocked ? (
            <Typography variant="body2" color="text.secondary">
              本次<strong>未发起 AI 请求</strong>。官方通告恢复后会自动解除该提示，无需修改任何配置；
              如确需尝试，可稍后点「重新检查」。
            </Typography>
          ) : null}

          {status?.stale ? (
            <Typography variant="caption" color="text.secondary">
              注：本条为最近一次成功获取的通告（本地缓存），当前未能再次确认官方状态。
            </Typography>
          ) : null}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={handleRecheck} disabled={loading} startIcon={loading ? <CircularProgress size={14} /> : null}>
          重新检查
        </Button>
        <Button variant="contained" onClick={close}>
          知道了
        </Button>
      </DialogActions>
    </Dialog>
  );
}
