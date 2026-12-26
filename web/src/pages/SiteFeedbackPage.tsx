/**
 * 留言反馈（/site/feedback，仅管理员）。
 *
 * 契约：docs/CONSOLE-DESIGN.md「留言反馈」段（第 5.x 节）。
 *  - GET  /api/site/feedback?status=  → { items, counts }
 *  - POST /api/site/feedback/:id/reply  { reply }  回复即 done；空回复 = 清除回复（状态不变）
 *  - POST /api/site/feedback/:id/status { status: new|done|hidden }
 *  - DELETE /api/site/feedback/:id
 *
 * 留言正文只存纯文本，前端按文本渲染（whitespace: pre-wrap），不使用 innerHTML。
 */
import { useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import DoneAllIcon from '@mui/icons-material/DoneAll';
import ReplayIcon from '@mui/icons-material/Replay';
import RefreshIcon from '@mui/icons-material/Refresh';
import ReplyIcon from '@mui/icons-material/Reply';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import { siteApi } from '../api/site';
import { notify } from '../api/notify';
import LoadingState from '../components/LoadingState';
import { useApi } from '../hooks/useApi';
import type { SiteFeedbackItem, SiteFeedbackStatus } from '../types';
import { formatDateTime } from '../utils/siteFormat';

type FilterValue = '' | SiteFeedbackStatus;

const STATUS_META: Record<
  SiteFeedbackStatus,
  { label: string; color: 'warning' | 'success' | 'default'; hint: string }
> = {
  new: { label: '待处理', color: 'warning', hint: '新提交的留言，尚未处理' },
  done: { label: '已处理', color: 'success', hint: '已回复或人工标记为已处理' },
  hidden: { label: '已隐藏', color: 'default', hint: '不显示在主页留言板（管理端仍可见）' },
};

const FILTERS: Array<{ value: FilterValue; label: string }> = [
  { value: '', label: '全部' },
  { value: 'new', label: '待处理' },
  { value: 'done', label: '已处理' },
  { value: 'hidden', label: '已隐藏' },
];

function statusMeta(status?: string | null) {
  if (status === 'new' || status === 'done' || status === 'hidden') return STATUS_META[status];
  return { label: status || '—', color: 'default' as const, hint: '未知状态' };
}

export default function SiteFeedbackPage() {
  const [filter, setFilter] = useState<FilterValue>('');
  const { data, loading, error, reload } = useApi(() => siteApi.feedback.list(filter), [filter]);
  const items = data?.items ?? [];
  const counts = data?.counts ?? {};
  const totalCount = (counts.new ?? 0) + (counts.done ?? 0) + (counts.hidden ?? 0);

  // 回复弹窗
  const [replyTarget, setReplyTarget] = useState<SiteFeedbackItem | null>(null);
  const [replyText, setReplyText] = useState('');
  const [replyBusy, setReplyBusy] = useState(false);

  // 标记状态 / 删除
  const [statusBusyId, setStatusBusyId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SiteFeedbackItem | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  function openReply(item: SiteFeedbackItem) {
    setReplyTarget(item);
    setReplyText(item.reply || '');
  }

  async function submitReply() {
    if (!replyTarget) return;
    const text = replyText.trim();
    setReplyBusy(true);
    try {
      await siteApi.feedback.reply(replyTarget.id, text);
      notify(
        text ? '回复已保存，该留言已标记为「已处理」' : '已清除回复（留言状态保持不变）',
        'success',
      );
      setReplyTarget(null);
      await reload();
    } catch {
      /* 已由 client 拦截器统一 toast */
    } finally {
      setReplyBusy(false);
    }
  }

  async function markStatus(item: SiteFeedbackItem, status: SiteFeedbackStatus) {
    if (item.status === status) return;
    setStatusBusyId(item.id);
    try {
      await siteApi.feedback.setStatus(item.id, status);
      notify(`已标记为「${STATUS_META[status].label}」`, 'success');
      await reload();
    } catch {
      /* 已由 client 拦截器统一 toast */
    } finally {
      setStatusBusyId(null);
    }
  }

  async function removeItem() {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await siteApi.feedback.remove(deleteTarget.id);
      notify('留言已删除', 'success');
      setDeleteTarget(null);
      await reload();
    } catch {
      /* 已由 client 拦截器统一 toast */
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <Box>
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        spacing={1}
        alignItems={{ xs: 'flex-start', sm: 'center' }}
        justifyContent="space-between"
        sx={{ mb: 2 }}
      >
        <Box>
          <Typography variant="h6" sx={{ fontSize: 18 }}>
            留言反馈
          </Typography>
          <Typography variant="caption" color="text.secondary">
            院内导航站「问题反馈」留言管理：回复、标记（待处理 / 已处理 / 已隐藏）、删除。仅管理员可用。
          </Typography>
        </Box>
        <Button size="small" startIcon={<RefreshIcon />} onClick={() => void reload()} disabled={loading}>
          刷新
        </Button>
      </Stack>

      {/* 状态筛选 chips + 计数 */}
      <Stack direction="row" spacing={1} sx={{ mb: 2, flexWrap: 'wrap', gap: 1 }}>
        {FILTERS.map((f) => {
          const count = f.value === '' ? totalCount : counts[f.value] ?? 0;
          const active = filter === f.value;
          return (
            <Chip
              key={f.value || 'all'}
              label={`${f.label} ${count}`}
              color={active ? 'primary' : 'default'}
              variant={active ? 'filled' : 'outlined'}
              onClick={() => setFilter(f.value)}
              aria-pressed={active}
            />
          );
        })}
      </Stack>

      {error ? <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert> : null}

      {loading ? (
        <LoadingState loading minHeight={280} />
      ) : items.length === 0 ? (
        <LoadingState
          empty
          emptyText={filter === '' ? '暂无留言反馈' : '该状态下暂无留言'}
          minHeight={220}
        />
      ) : (
        <Stack spacing={1.5}>
          {items.map((item) => {
            const meta = statusMeta(item.status);
            return (
              <Card key={item.id} variant="outlined">
                <CardContent sx={{ p: { xs: 1.5, md: 2 }, '&:last-child': { pb: { xs: 1.5, md: 2 } } }}>
                  <Stack
                    direction={{ xs: 'column', sm: 'row' }}
                    spacing={1}
                    alignItems={{ xs: 'flex-start', sm: 'center' }}
                    justifyContent="space-between"
                  >
                    <Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: 'wrap', gap: 0.75 }}>
                      <Chip size="small" color={meta.color} label={meta.label} title={meta.hint} />
                      <Typography variant="subtitle2">{item.name || '匿名'}</Typography>
                      {item.dept ? (
                        <Chip size="small" variant="outlined" label={item.dept} />
                      ) : null}
                      {item.contact ? (
                        <Typography variant="caption" color="text.secondary">
                          联系方式：{item.contact}
                        </Typography>
                      ) : null}
                      <Typography variant="caption" color="text.secondary">
                        {formatDateTime(item.created_at)}
                      </Typography>
                    </Stack>
                    <Stack direction="row" spacing={0.5} sx={{ flexWrap: 'wrap' }}>
                      <Button
                        size="small"
                        variant="outlined"
                        startIcon={<ReplyIcon />}
                        onClick={() => openReply(item)}
                      >
                        回复
                      </Button>
                      <Button
                        size="small"
                        startIcon={<ReplayIcon />}
                        onClick={() => void markStatus(item, 'new')}
                        disabled={item.status === 'new' || statusBusyId === item.id}
                      >
                        待处理
                      </Button>
                      <Button
                        size="small"
                        startIcon={<DoneAllIcon />}
                        onClick={() => void markStatus(item, 'done')}
                        disabled={item.status === 'done' || statusBusyId === item.id}
                      >
                        已处理
                      </Button>
                      <Button
                        size="small"
                        startIcon={<VisibilityOffIcon />}
                        onClick={() => void markStatus(item, 'hidden')}
                        disabled={item.status === 'hidden' || statusBusyId === item.id}
                      >
                        隐藏
                      </Button>
                      <Button
                        size="small"
                        color="error"
                        startIcon={<DeleteOutlineIcon />}
                        onClick={() => setDeleteTarget(item)}
                      >
                        删除
                      </Button>
                    </Stack>
                  </Stack>

                  <Typography
                    variant="body2"
                    sx={{ mt: 1.25, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
                  >
                    {item.content}
                  </Typography>

                  {item.reply ? (
                    <>
                      <Divider sx={{ my: 1.25 }} />
                      <Box sx={{ pl: 1.25, borderLeft: '3px solid', borderColor: 'success.main' }}>
                        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                          管理员回复 · {item.replied_by || '—'} · {formatDateTime(item.replied_at)}
                        </Typography>
                        <Typography
                          variant="body2"
                          sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', mt: 0.25 }}
                        >
                          {item.reply}
                        </Typography>
                      </Box>
                    </>
                  ) : (
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
                      未回复
                    </Typography>
                  )}

                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{ display: 'block', mt: 1, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' }}
                  >
                    留言 ID {item.id}
                    {item.client ? ` · 客户端指纹 ${item.client}` : ''}
                  </Typography>
                </CardContent>
              </Card>
            );
          })}
        </Stack>
      )}

      {/* 回复弹窗 */}
      <Dialog
        open={replyTarget !== null}
        onClose={() => (replyBusy ? undefined : setReplyTarget(null))}
        fullWidth
        maxWidth="sm"
      >
        <DialogTitle>回复留言</DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ mb: 1.5 }}>
            留言人：{replyTarget?.name || '匿名'}
            {replyTarget?.dept ? `（${replyTarget.dept}）` : ''} ·{' '}
            {formatDateTime(replyTarget?.created_at)}
          </DialogContentText>
          <Box
            sx={{
              mb: 1.5,
              p: 1.25,
              borderRadius: '10px',
              border: '1px solid',
              borderColor: 'divider',
              maxHeight: 140,
              overflowY: 'auto',
            }}
          >
            <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
              {replyTarget?.content}
            </Typography>
          </Box>
          <TextField
            label="回复内容"
            value={replyText}
            onChange={(e) => setReplyText(e.target.value.slice(0, 500))}
            helperText={`${replyText.length} / 500 · 有内容保存后自动标记「已处理」；留空保存 = 清除回复（状态不变）`}
            FormHelperTextProps={{ sx: { textAlign: 'right' } }}
            multiline
            minRows={4}
            fullWidth
            autoFocus
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setReplyTarget(null)} disabled={replyBusy}>
            取消
          </Button>
          <Button variant="contained" onClick={() => void submitReply()} disabled={replyBusy}>
            {replyBusy ? '保存中…' : '保存回复'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* 删除二次确认 */}
      <Dialog
        open={deleteTarget !== null}
        onClose={() => (deleteBusy ? undefined : setDeleteTarget(null))}
        fullWidth
        maxWidth="xs"
      >
        <DialogTitle>删除留言</DialogTitle>
        <DialogContent>
          <DialogContentText>
            确定删除「{deleteTarget?.name || '匿名'}」的这条留言？删除后不可恢复，主页留言板也不再展示。
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteTarget(null)} disabled={deleteBusy}>
            取消
          </Button>
          <Button color="error" variant="contained" onClick={() => void removeItem()} disabled={deleteBusy}>
            {deleteBusy ? '删除中…' : '确认删除'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
