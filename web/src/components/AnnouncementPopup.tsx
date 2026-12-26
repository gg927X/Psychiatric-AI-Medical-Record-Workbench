/**
 * 全局公告台（底部弹出式）。
 *
 * 行为约定：
 *  - 挂载在 App 根部，登录页与登录后的所有页面都会显示；进入页面时自动弹出启用中的公告；
 *  - 弹窗可关闭，关闭后由顶栏（AI 状态左侧）的高亮「公告」胶囊随时再次呼出；
 *  - 关闭状态按「公告版本指纹」记在 sessionStorage：关掉后不会一换页就弹回来，
 *    但管理员新增/编辑过公告（指纹变化）后会重新弹出一次；
 *  - 多条公告用 1/N 翻页展示，避免一次性铺满屏幕；
 *  - 正文按纯文本渲染（保留换行），不使用 innerHTML。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import Paper from '@mui/material/Paper';
import Slide from '@mui/material/Slide';
import Typography from '@mui/material/Typography';
import CloseIcon from '@mui/icons-material/Close';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import {
  announcementsApi,
  ANNOUNCEMENTS_CHANGED_EVENT,
  ANNOUNCEMENTS_OPEN_EVENT,
} from '../api/announcements';
import type { Announcement } from '../types';

/** 关闭状态（按公告版本指纹记录，session 级） */
const DISMISS_KEY = 'psy.announcementsDismissedVersion';

/** 重要提醒用琥珀色，普通通知用主题强调色 */
const LEVEL_STYLE = {
  important: { color: '#ffb74d', label: '重要提醒' },
  info: { color: '#3291b4', label: '通知' },
} as const;

function readDismissed(): string {
  try {
    return sessionStorage.getItem(DISMISS_KEY) || '';
  } catch {
    return '';
  }
}

function writeDismissed(value: string): void {
  try {
    sessionStorage.setItem(DISMISS_KEY, value);
  } catch {
    /* 隐私模式忽略 */
  }
}

/** 版本指纹：任一公告被新建 / 编辑 / 启停都会变化 */
function versionOf(list: Announcement[]): string {
  return list.map((a) => `${a.id}.${a.updatedAt}`).join('|');
}

export default function AnnouncementPopup() {
  const [list, setList] = useState<Announcement[]>([]);
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);

  const current = list[Math.min(index, Math.max(list.length - 1, 0))];
  const levelStyle = LEVEL_STYLE[current?.level ?? 'info'] ?? LEVEL_STYLE.info;

  /**
   * 拉取启用中的公告。
   * @param respectDismissed true=首次进入，尊重「已关闭」状态；false=用户主动呼出 / 管理员刚改过，直接弹
   */
  const load = useCallback(async (respectDismissed: boolean) => {
    try {
      const data = await announcementsApi.active();
      setList(data);
      if (data.length === 0) {
        setOpen(false);
        return;
      }
      if (!respectDismissed || versionOf(data) !== readDismissed()) {
        setIndex(0);
        setOpen(true);
      }
    } catch {
      /* 公告拿不到不应影响登录与正常使用：静默失败，不打扰用户 */
    }
  }, []);

  // 首次进入自动弹出
  useEffect(() => {
    load(true);
  }, [load]);

  // 管理员在「公告管理」页保存后，根部的公告台立即刷新
  useEffect(() => {
    const handler = () => load(false);
    window.addEventListener(ANNOUNCEMENTS_CHANGED_EVENT, handler);
    return () => window.removeEventListener(ANNOUNCEMENTS_CHANGED_EVENT, handler);
  }, [load]);

  const close = useCallback(() => {
    setOpen(false);
    writeDismissed(versionOf(list));
  }, [list]);

  // Esc 关闭（非模态弹窗，只监听键盘，不锁定焦点）
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);

  const reopen = useCallback(() => {
    setIndex(0);
    setOpen(true);
    load(false);
  }, [load]);

  // 顶栏公告胶囊点击：重新打开公告台并刷新公告
  useEffect(() => {
    const handler = () => reopen();
    window.addEventListener(ANNOUNCEMENTS_OPEN_EVENT, handler);
    return () => window.removeEventListener(ANNOUNCEMENTS_OPEN_EVENT, handler);
  }, [reopen]);

  const total = list.length;
  const counter = useMemo(() => (total > 1 ? `${index + 1} / ${total}` : ''), [index, total]);

  if (total === 0) return null;

  return (
    <>
      <Slide direction="up" in={open} mountOnEnter unmountOnExit timeout={260}>
        <Box
          sx={{
            position: 'fixed',
            right: { xs: 12, md: 24 },
            bottom: { xs: 12, md: 24 },
            display: 'flex',
            justifyContent: 'flex-end',
            maxWidth: 'calc(100vw - 24px)',
            pointerEvents: 'none',
            zIndex: (t) => t.zIndex.modal - 1,
          }}
        >
          <Paper
            role="dialog"
            aria-label="系统公告"
            elevation={0}
            sx={{
              pointerEvents: 'auto',
              width: { xs: 'calc(100vw - 24px)', md: 300 },
              maxWidth: 300,
              borderRadius: '14px',
              border: '1px solid',
              borderColor: 'divider',
              borderLeft: `3px solid ${levelStyle.color}`,
              background: 'rgba(12,28,48,0.94)',
              backdropFilter: 'blur(18px) saturate(130%)',
              WebkitBackdropFilter: 'blur(18px) saturate(130%)',
              boxShadow: '0 24px 60px -20px rgba(0,0,0,0.9), inset 0 1px 0 rgba(255,255,255,0.28)',
              overflow: 'hidden',
            }}
          >
            {/* 头部：级别 + 标题 + 关闭 */}
            <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, px: 2, pt: 1.5 }}>
              <Chip
                size="small"
                label={levelStyle.label}
                sx={{
                  mt: 0.25,
                  height: 22,
                  fontSize: 11,
                  color: levelStyle.color,
                  bgcolor: 'transparent',
                  border: `1px solid ${levelStyle.color}66`,
                }}
              />
              <Typography
                component="h2"
                sx={{ flexGrow: 1, fontSize: 15, fontWeight: 600, lineHeight: 1.5, color: 'text.primary' }}
              >
                {current?.title}
              </Typography>
              <IconButton size="small" aria-label="关闭公告" onClick={close} sx={{ mt: -0.25, mr: -0.5 }}>
                <CloseIcon fontSize="small" />
              </IconButton>
            </Box>

            {/* 正文：纯文本，保留换行 */}
            <Box sx={{ px: 2, pt: 0.75, pb: 1.5, maxHeight: '40vh', overflowY: 'auto' }}>
              <Typography
                variant="body2"
                sx={{ whiteSpace: 'pre-wrap', lineHeight: 1.75, color: 'text.secondary' }}
              >
                {current?.content}
              </Typography>
            </Box>

            {/* 底部：时间 + 翻页 + 确认 */}
            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 0.5,
                px: 1.5,
                py: 1,
                borderTop: '1px solid',
                borderColor: 'divider',
                bgcolor: 'rgba(255,255,255,0.02)',
              }}
            >
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{
                  flexGrow: 1,
                  minWidth: 0,
                  fontSize: 10,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {current?.updatedAt ? `更新 ${current.updatedAt.slice(0, 10)}` : ''}
              </Typography>
              {total > 1 ? (
                <>
                  <IconButton
                    size="small"
                    aria-label="上一条公告"
                    disabled={index <= 0}
                    onClick={() => setIndex((i) => Math.max(0, i - 1))}
                    sx={{ p: 0.25 }}
                  >
                    <ChevronLeftIcon fontSize="small" />
                  </IconButton>
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{ minWidth: 30, textAlign: 'center', fontSize: 10 }}
                  >
                    {counter}
                  </Typography>
                  <IconButton
                    size="small"
                    aria-label="下一条公告"
                    disabled={index >= total - 1}
                    onClick={() => setIndex((i) => Math.min(total - 1, i + 1))}
                    sx={{ p: 0.25 }}
                  >
                    <ChevronRightIcon fontSize="small" />
                  </IconButton>
                </>
              ) : null}
              <Button
                size="small"
                variant="contained"
                onClick={close}
                sx={{ ml: 0.25, px: 1, fontSize: 11, whiteSpace: 'nowrap' }}
              >
                我知道了
              </Button>
            </Box>
          </Paper>
        </Box>
      </Slide>
    </>
  );
}
