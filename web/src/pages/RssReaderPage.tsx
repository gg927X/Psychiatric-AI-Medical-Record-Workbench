/**
 * 资讯订阅（RSS / Atom）：用户勾选服务器预置订阅源，查看标题摘要，
 * 管理已读/未读和收藏。订阅源由管理员维护。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Checkbox from '@mui/material/Checkbox';
import Chip from '@mui/material/Chip';
import Divider from '@mui/material/Divider';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Stack from '@mui/material/Stack';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Typography from '@mui/material/Typography';
import IconButton from '@mui/material/IconButton';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import StarIcon from '@mui/icons-material/Star';
import StarBorderIcon from '@mui/icons-material/StarBorder';
import RefreshIcon from '@mui/icons-material/Refresh';
import RssFeedIcon from '@mui/icons-material/RssFeed';
import { rssApi } from '../api/rss';
import { notify } from '../api/notify';
import { useApi } from '../hooks/useApi';
import LoadingState from '../components/LoadingState';
import type { RssItem, RssUserSource } from '../types';

export default function RssReaderPage() {
  const sourcesState = useApi(() => rssApi.sources(), []);
  const sources: RssUserSource[] = sourcesState.data ?? [];
  const [selectedSourceIds, setSelectedSourceIds] = useState<number[]>([]);
  const [filter, setFilter] = useState<'all' | 'unread' | 'favorite'>('all');
  const [category, setCategory] = useState('');
  const initialized = useRef(false);

  useEffect(() => {
    if (!initialized.current && sources.length > 0) {
      initialized.current = true;
      setSelectedSourceIds(sources.filter((source) => source.subscribed).map((source) => source.id));
    }
  }, [sources]);

  const itemsState = useApi(
    () =>
      rssApi.items({
        sourceIds: selectedSourceIds,
        unread: filter === 'unread',
        favorite: filter === 'favorite',
        category,
      }),
    [selectedSourceIds.join(','), filter, category],
  );
  const items = itemsState.data ?? [];

  const categories = useMemo(
    () => [...new Set(sources.map((source) => source.category).filter(Boolean))],
    [sources],
  );

  useEffect(() => {
    const timer = window.setInterval(() => {
      sourcesState.reload();
      itemsState.reload();
    }, 120_000);
    return () => window.clearInterval(timer);
  }, [sourcesState, itemsState]);

  async function handleToggleSource(sourceId: number, checked: boolean) {
    const next = checked
      ? [...new Set([...selectedSourceIds, sourceId])]
      : selectedSourceIds.filter((id) => id !== sourceId);
    setSelectedSourceIds(next);
    try {
      await rssApi.setSubscriptions(next);
      sourcesState.reload();
    } catch {
      setSelectedSourceIds(selectedSourceIds);
    }
  }

  async function handleMarkRead(item: RssItem) {
    if (item.read) return;
    setItems((prev) => prev.map((row) => (row.id === item.id ? { ...row, read: true } : row)));
    try {
      await rssApi.markRead(item.id, true);
      sourcesState.reload();
    } catch {
      /* 已 toast */
    }
  }

  async function handleFavorite(item: RssItem) {
    const nextFavorite = !item.favorite;
    setItems((prev) => prev.map((row) => (row.id === item.id ? { ...row, favorite: nextFavorite } : row)));
    try {
      await rssApi.setFavorite(item.id, nextFavorite);
      notify(nextFavorite ? '已收藏' : '已取消收藏', 'success');
    } catch {
      setItems((prev) => prev.map((row) => (row.id === item.id ? { ...row, favorite: item.favorite } : row)));
    }
  }

  // useApi 的 data 不能直接 setItems；本地状态单独维护，便于已读/收藏即时反馈
  const [localItems, setItems] = useState<RssItem[]>([]);
  useEffect(() => {
    setItems(items);
  }, [items]);
  const visibleItems = localItems.length === items.length && localItems.every((x, i) => x.id === items[i]?.id) ? localItems : items;

  async function refreshNow() {
    await sourcesState.reload();
    await itemsState.reload();
  }

  const subscribedCount = sources.filter((source) => selectedSourceIds.includes(source.id)).length;

  return (
    <Box>
      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 2 }}>
        <Box>
          <Typography variant="h5" sx={{ fontWeight: 700 }}>资讯订阅</Typography>
          <Typography variant="caption" color="text.secondary">
            勾选服务器提供的 RSS / Atom 订阅源，查看最新标题与摘要。
          </Typography>
        </Box>
        <Button size="small" startIcon={<RefreshIcon />} onClick={() => void refreshNow()}>
          刷新
        </Button>
      </Stack>

      <Box sx={{ display: 'flex', gap: 2, alignItems: 'flex-start' }}>
        <Card variant="outlined" sx={{ width: { xs: 220, md: 280 }, flexShrink: 0 }}>
          <CardContent sx={{ pb: 1 }}>
            <Typography variant="subtitle1" sx={{ fontWeight: 700, mb: 0.5 }}>订阅源</Typography>
            <Typography variant="caption" color="text.secondary">已订阅 {subscribedCount} 个</Typography>
          </CardContent>
          <Divider />
          <Box sx={{ maxHeight: 'calc(100vh - 330px)', overflowY: 'auto', p: 1 }}>
            <LoadingState
              loading={sourcesState.loading}
              error={sourcesState.error}
              onRetry={sourcesState.reload}
              empty={sources.length === 0}
              emptyText="管理员还没有配置订阅源"
              minHeight={120}
            >
              <Stack spacing={0.5}>
                {sources.map((source) => (
                  <Box
                    key={source.id}
                    sx={{ display: 'flex', alignItems: 'center', gap: 0.5, px: 0.5, borderRadius: 1, '&:hover': { bgcolor: 'rgba(255,255,255,0.04)' } }}
                  >
                    <Checkbox
                      size="small"
                      checked={selectedSourceIds.includes(source.id)}
                      onChange={(e) => void handleToggleSource(source.id, e.target.checked)}
                    />
                    <Box sx={{ minWidth: 0, flex: 1 }}>
                      <Typography variant="body2" noWrap>{source.name}</Typography>
                      <Typography variant="caption" color="text.secondary">
                        {source.category}
                        {source.lastError ? ' · 刷新失败' : ''}
                      </Typography>
                    </Box>
                    {source.unreadCount > 0 ? <Chip size="small" color="primary" label={source.unreadCount} sx={{ height: 20 }} /> : null}
                  </Box>
                ))}
              </Stack>
            </LoadingState>
          </Box>
        </Card>

        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Card variant="outlined" sx={{ mb: 1.5 }}>
            <CardContent sx={{ py: 1, display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap' }}>
              <Tabs value={filter} onChange={(_, value: typeof filter) => setFilter(value)} sx={{ minHeight: 36 }}>
                <Tab value="all" label="全部" sx={{ minHeight: 36 }} />
                <Tab value="unread" label="未读" sx={{ minHeight: 36 }} />
                <Tab value="favorite" label="收藏" sx={{ minHeight: 36 }} />
              </Tabs>
              <Box sx={{ flexGrow: 1 }} />
              <Select size="small" value={category} onChange={(e) => setCategory(e.target.value)} displayEmpty sx={{ minWidth: 130 }}>
                <MenuItem value="">全部分类</MenuItem>
                {categories.map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}
              </Select>
            </CardContent>
          </Card>

          {subscribedCount === 0 ? (
            <Alert severity="info">请在左侧勾选至少一个订阅源后查看内容。</Alert>
          ) : (
            <LoadingState
              loading={itemsState.loading}
              error={itemsState.error}
              onRetry={itemsState.reload}
              empty={visibleItems.length === 0}
              emptyText={filter === 'unread' ? '没有未读内容' : filter === 'favorite' ? '还没有收藏内容' : '暂无订阅内容，等待后台刷新'}
              minHeight={200}
            >
              <Stack spacing={1.25} sx={{ maxHeight: 'calc(100vh - 390px)', overflowY: 'auto', pr: 0.5 }}>
                {visibleItems.map((item) => (
                  <Card key={item.id} variant="outlined" sx={{ flexShrink: 0, opacity: item.read ? 0.68 : 1 }}>
                    <CardContent sx={{ py: 1.5 }}>
                      <Stack direction="row" spacing={1} alignItems="flex-start">
                        <RssFeedIcon fontSize="small" sx={{ color: item.read ? 'text.secondary' : '#f5be78', mt: 0.25 }} />
                        <Box sx={{ minWidth: 0, flex: 1 }}>
                          <Stack direction="row" spacing={1} alignItems="center" useFlexGap flexWrap="wrap">
                            <Typography variant="subtitle2" sx={{ fontWeight: item.read ? 500 : 700, wordBreak: 'break-word' }}>
                              {item.title}
                            </Typography>
                            <Chip size="small" variant="outlined" label={item.category} />
                            {!item.read ? <Chip size="small" color="primary" label="未读" /> : null}
                          </Stack>
                          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.25 }}>
                            {item.sourceName} · {item.publishedAt || '时间未知'}
                          </Typography>
                          {item.summary ? (
                            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75, lineHeight: 1.7, wordBreak: 'break-word' }}>
                              {item.summary}
                            </Typography>
                          ) : null}
                          <Stack direction="row" spacing={0.5} sx={{ mt: 0.75 }}>
                            {item.link ? (
                              <Button
                                size="small"
                                endIcon={<OpenInNewIcon />}
                                component="a"
                                href={item.link}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={() => void handleMarkRead(item)}
                              >
                                阅读原文
                              </Button>
                            ) : null}
                            {!item.read ? (
                              <Button size="small" onClick={() => void handleMarkRead(item)}>标记已读</Button>
                            ) : null}
                          </Stack>
                        </Box>
                        <IconButton size="small" aria-label={item.favorite ? '取消收藏' : '收藏'} onClick={() => void handleFavorite(item)}>
                          {item.favorite ? <StarIcon fontSize="small" sx={{ color: '#f5be78' }} /> : <StarBorderIcon fontSize="small" />}
                        </IconButton>
                      </Stack>
                    </CardContent>
                  </Card>
                ))}
              </Stack>
            </LoadingState>
          )}
        </Box>
      </Box>
    </Box>
  );
}
