/**
 * 顶栏「DeepSeek API 余额」小胶囊。
 *
 * - 位于 AI 服务状态胶囊旁边；
 * - 使用当前登录用户配置的 DeepSeek Key，由后端查询，前端不接触 Key；
 * - 60 秒轮询，页面隐藏时跳过；点击可手动刷新；
 * - 余额查询失败不弹全局错误，只在胶囊和 tooltip 中显示状态。
 */
import { useCallback, useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { fetchAiBalance, type AiBalance } from '../api/aiBalance';

const COLOR_OK = '#d8b46a';
const COLOR_BAD = '#ff7b7b';
const COLOR_UNKNOWN = 'rgba(255,255,255,0.45)';

function hhmm(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

function moneySymbol(currency?: string): string {
  switch (String(currency || '').toUpperCase()) {
    case 'USD':
      return '$';
    case 'CNY':
    case 'RMB':
      return '¥';
    case 'EUR':
      return '€';
    default:
      return '';
  }
}

function shortLabel(data: AiBalance | null, loading: boolean): string {
  if (loading && !data) return '余额 …';
  if (!data) return '余额 —';
  if (data.available) {
    return `余额 ${moneySymbol(data.currency)}${data.total ?? '0'}`;
  }
  if (data.reason === 'no_key') return '余额未配置';
  if (data.reason === 'unsupported_provider') return '余额不可用';
  if (data.reason === 'insufficient' || data.reason === 'invalid_key') return '余额异常';
  if (data.reason === 'mock') return '余额 —';
  return '余额未知';
}

function fullLabel(data: AiBalance | null, loading: boolean): string {
  if (loading && !data) return '正在查询 DeepSeek API 余额…';
  if (!data) return '暂时无法查询 DeepSeek API 余额';
  if (data.available) {
    const money = `${moneySymbol(data.currency)}${data.total ?? '0'}`;
    const extras = [
      data.toppedUp != null && data.toppedUp !== '' ? `充值 ${moneySymbol(data.currency)}${data.toppedUp}` : '',
      data.granted != null && data.granted !== '' ? `赠送 ${moneySymbol(data.currency)}${data.granted}` : '',
    ].filter(Boolean).join(' / ');
    return `DeepSeek API 余额：${money}${extras ? `（${extras}）` : ''} · 更新于 ${hhmm(data.checkedAt)} · 点击刷新`;
  }
  return `${data.message || '余额不可用'} · 点击重试`;
}

export default function AiBalanceBadge() {
  const [data, setData] = useState<AiBalance | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async (force = false) => {
    setLoading(true);
    try {
      const next = await fetchAiBalance(force);
      setData(next);
    } catch {
      // 静默：余额只是辅助信息，不打断页面操作
      setData(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh(false);
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh(false);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const available = Boolean(data?.available);
  const bad = data?.reason === 'insufficient' || data?.reason === 'invalid_key';
  const color = available ? COLOR_OK : bad ? COLOR_BAD : COLOR_UNKNOWN;
  const bg = available ? 'rgba(216,180,106,0.10)' : bad ? 'rgba(255,123,123,0.12)' : 'rgba(255,255,255,0.06)';
  const bgHover = available ? 'rgba(216,180,106,0.22)' : bad ? 'rgba(255,123,123,0.22)' : 'rgba(255,255,255,0.12)';
  const border = available ? 'rgba(240,220,170,0.24)' : bad ? 'rgba(255,123,123,0.4)' : 'rgba(255,255,255,0.16)';
  const label = shortLabel(data, loading);

  return (
    <Tooltip title={fullLabel(data, loading)}>
      <Box
        component="button"
        type="button"
        onClick={() => void refresh(true)}
        aria-label={`DeepSeek API ${label}`}
        aria-busy={loading ? 'true' : 'false'}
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
          opacity: loading && !data ? 0.7 : 1,
          transition: 'background-color .18s ease, border-color .18s ease, opacity .18s ease',
          '&:hover': {
            bgcolor: bgHover,
            borderColor: available ? 'rgba(240,220,170,0.46)' : color,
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
        <Typography
          component="span"
          sx={{
            display: { xs: 'none', sm: 'inline' },
            fontSize: 11.5,
            lineHeight: 1.4,
            color: available ? 'rgba(255,255,255,0.72)' : color,
            whiteSpace: 'nowrap',
          }}
        >
          余额
        </Typography>
        <Typography
          component="span"
          sx={{
            display: 'inline',
            fontSize: 11.5,
            lineHeight: 1.4,
            fontWeight: 600,
            color: available ? COLOR_OK : color,
            whiteSpace: 'nowrap',
          }}
        >
          {data?.available
            ? `${moneySymbol(data.currency)}${data.total ?? '0'}`
            : data?.reason === 'no_key'
              ? '未配置'
              : data?.reason === 'unsupported_provider'
                ? '不可用'
                : bad
                  ? '异常'
                  : loading
                    ? '…'
                    : '未知'}
        </Typography>
      </Box>
    </Tooltip>
  );
}
