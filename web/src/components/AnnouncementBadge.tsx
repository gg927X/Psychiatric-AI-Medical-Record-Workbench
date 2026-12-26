/**
 * 顶栏「公告」高亮胶囊。
 * 位于 AI 状态胶囊左侧，沿用其圆角/字号/间距，但使用更亮的金色描边、底色与数量徽标，
 * 让用户在收起公告台后仍能一眼看到入口。点击后请求根部 AnnouncementPopup 重新打开。
 */
import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import CampaignIcon from '@mui/icons-material/Campaign';
import {
  announcementsApi,
  ANNOUNCEMENTS_CHANGED_EVENT,
  requestOpenAnnouncements,
} from '../api/announcements';

export default function AnnouncementBadge() {
  const [count, setCount] = useState(0);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const list = await announcementsApi.active();
        if (alive) setCount(Array.isArray(list) ? list.length : 0);
      } catch {
        /* 公告数只是入口提示，拿不到不打断页面 */
      }
    };
    void load();
    const onChanged = () => void load();
    window.addEventListener(ANNOUNCEMENTS_CHANGED_EVENT, onChanged);
    const timer = window.setInterval(() => {
      if (!document.hidden) void load();
    }, 60_000);
    return () => {
      alive = false;
      window.removeEventListener(ANNOUNCEMENTS_CHANGED_EVENT, onChanged);
      window.clearInterval(timer);
    };
  }, []);

  if (count <= 0) return null;

  return (
    <Tooltip title={`查看系统公告（${count} 条）`}>
      <Box
        component="button"
        type="button"
        onClick={requestOpenAnnouncements}
        aria-label={`查看系统公告（${count} 条）`}
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 0.7,
          px: { xs: 0.7, sm: 1 },
          py: 0.35,
          mr: 0.5,
          borderRadius: 999,
          cursor: 'pointer',
          color: '#fff0c8',
          border: '1px solid #e7c377',
          background: 'linear-gradient(180deg, rgba(255,224,150,0.28) 0%, rgba(216,180,106,0.17) 100%)',
          boxShadow: '0 0 0 1px rgba(255,223,150,0.10), 0 0 14px rgba(216,180,106,0.24)',
          transition: 'background-color .18s ease, border-color .18s ease, box-shadow .18s ease',
          '&:hover': {
            borderColor: '#ffe1a1',
            background: 'rgba(216,180,106,0.34)',
            boxShadow: '0 0 0 1px rgba(255,223,150,0.18), 0 0 18px rgba(216,180,106,0.38)',
          },
        }}
      >
        <CampaignIcon sx={{ fontSize: 14, color: '#ffe2a6', flexShrink: 0 }} />
        <Typography
          component="span"
          sx={{
            display: { xs: 'none', sm: 'inline' },
            fontSize: 11.5,
            lineHeight: 1.4,
            fontWeight: 700,
            color: '#fff0c8',
            whiteSpace: 'nowrap',
          }}
        >
          公告
        </Typography>
        <Box
          component="span"
          sx={{
            minWidth: 16,
            height: 16,
            px: 0.45,
            borderRadius: 999,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            bgcolor: '#f2cf7f',
            color: '#231a08',
            fontSize: 10,
            fontWeight: 800,
            lineHeight: 1,
          }}
        >
          {count > 99 ? '99+' : count}
        </Box>
      </Box>
    </Tooltip>
  );
}
