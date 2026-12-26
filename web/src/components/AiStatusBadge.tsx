/**
 * 顶栏「AI 服务状态」提醒徽标。
 *
 * 作用：把 DeepSeek 官方状态（status.deepseek.com 订阅）常驻显示在顶栏，异常时不用等用户
 * 点了按钮才发现；点击徽标可打开官方通告详情（`AiStatusDialog`）。
 * 数据：与「点按钮前拦截」共用 `aiStatusStore`，60s 轮询一次（页面隐藏时跳过，避免无意义请求）。
 * 注意：**只做提示，不做拦截**——拦截在 `api/aiGuard.ts`，两者共用同一份状态，口径不会打架。
 */
import { useEffect } from 'react';
import Box from '@mui/material/Box';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { useAiStatusStore } from '../store/aiStatusStore';

/** 正常：暖金（与全站黑金主题一致）；异常：告警红；未知：半透明白 */
const COLOR_OK = '#d8b46a';
const COLOR_BAD = '#ff7b7b';
const COLOR_UNKNOWN = 'rgba(255,255,255,0.45)';

/** 本地 HH:mm:ss（顶部提示里说明「上次检查」时间） */
function hhmmss(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export default function AiStatusBadge() {
  const status = useAiStatusStore((s) => s.status);
  const refresh = useAiStatusStore((s) => s.refresh);
  const openDialog = useAiStatusStore((s) => s.openDialog);

  useEffect(() => {
    void refresh(false);
    const timer = window.setInterval(() => {
      // 切到后台标签页时不轮询：既省请求，也避免院内代理被无谓占用
      if (!document.hidden) void refresh(false);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const level = status?.level ?? 'unknown';
  const color = level === 'operational' ? COLOR_OK : level === 'unknown' ? COLOR_UNKNOWN : COLOR_BAD;
  // 底色/描边按等级写死（不能拿 color 拼透明度：unknown 用的是 rgba 字符串，拼出来非法）
  const bg = level === 'operational' ? 'rgba(216,180,106,0.10)' : level === 'unknown' ? 'rgba(255,255,255,0.06)' : 'rgba(255,123,123,0.12)';
  const bgHover = level === 'operational' ? 'rgba(216,180,106,0.22)' : level === 'unknown' ? 'rgba(255,255,255,0.12)' : 'rgba(255,123,123,0.22)';
  const border = level === 'operational' ? 'rgba(240,220,170,0.24)' : level === 'unknown' ? 'rgba(255,255,255,0.16)' : 'rgba(255,123,123,0.4)';
  const label =
    level === 'operational' ? 'AI 正常' : level === 'unknown' ? 'AI 状态未知' : 'AI 服务异常';
  const tip =
    level === 'operational'
      ? `DeepSeek 官方服务运行正常（检查于 ${hhmmss(status?.checkedAt)}）`
      : level === 'unknown'
        ? '无法获取 DeepSeek 官方服务状态，AI 功能仍可尝试；点击查看详情'
        : `${status?.message ?? 'DeepSeek 官方服务异常'}（检查于 ${hhmmss(status?.checkedAt)}）· 点击查看官方通告`;

  return (
    <Tooltip title={tip}>
      <Box
        component="button"
        type="button"
        onClick={openDialog}
        aria-label={`AI 服务状态：${label}`}
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 0.7,
          px: { xs: 0.7, sm: 1 },
          py: 0.35,
          mr: 0.5,
          borderRadius: 999,
          cursor: 'pointer',
          color: 'inherit',
          border: '1px solid',
          borderColor: border,
          bgcolor: bg,
          transition: 'background-color .18s ease, border-color .18s ease',
          '&:hover': {
            bgcolor: bgHover,
            borderColor: level === 'operational' ? 'rgba(240,220,170,0.46)' : color,
          },
        }}
      >
        <Box
          sx={{
            width: 7,
            height: 7,
            borderRadius: '50%',
            bgcolor: color,
            boxShadow: `0 0 6px ${color}`,
            flexShrink: 0,
          }}
        />
        {/* 窄屏只留圆点：顶栏标题、帮助、账号已占满，再加文字会挤压 */}
        <Typography
          component="span"
          sx={{
            display: { xs: 'none', sm: 'block' },
            fontSize: 11.5,
            lineHeight: 1.4,
            color: level === 'operational' ? 'rgba(255,255,255,0.72)' : color,
            whiteSpace: 'nowrap',
          }}
        >
          {label}
        </Typography>
      </Box>
    </Tooltip>
  );
}
