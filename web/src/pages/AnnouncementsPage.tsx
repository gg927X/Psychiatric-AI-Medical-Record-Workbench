/**
 * 公告管理页（管理员专用）。
 *
 * 职责：公告的查看 / 新建 / 编辑 / 启用停用 / 删除。
 * 说明：
 *  - 保存或增删后广播 `ANNOUNCEMENTS_CHANGED_EVENT`，根部的公告台会立即刷新（可直接看到效果）；
 *  - 表单弹窗走 `useDialogCloseGuard`：点遮罩不会丢掉刚敲的正文；
 *  - 正文按纯文本保存，页面与弹窗都按文本渲染，不解析 HTML。
 */
import { useMemo, useState } from 'react';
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
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AddIcon from '@mui/icons-material/Add';
import { announcementsApi, broadcastAnnouncementsChanged } from '../api/announcements';
import { notify } from '../api/notify';
import { useApi } from '../hooks/useApi';
import { useDialogCloseGuard } from '../hooks/useDialogCloseGuard';
import LoadingState from '../components/LoadingState';
import type { Announcement, AnnouncementLevel } from '../types';

const TITLE_MAX = 60;
const CONTENT_MAX = 2000;

/** 表单初始值（编辑时用公告内容回填） */
interface FormState {
  title: string;
  content: string;
  level: AnnouncementLevel;
  enabled: boolean;
  sortOrder: string;
}

const EMPTY_FORM: FormState = {
  title: '',
  content: '',
  level: 'info',
  enabled: true,
  sortOrder: '0',
};

function toForm(a: Announcement): FormState {
  return {
    title: a.title,
    content: a.content,
    level: a.level,
    enabled: a.enabled,
    sortOrder: String(a.sortOrder ?? 0),
  };
}

/** 级别标签 */
function LevelChip({ level }: { level: AnnouncementLevel }) {
  return level === 'important' ? (
    <Chip
      size="small"
      label="重要"
      sx={{
        height: 20,
        fontSize: 11,
        color: '#ffb74d',
        bgcolor: 'transparent',
        border: '1px solid rgba(255,183,77,0.45)',
      }}
    />
  ) : (
    <Chip
      size="small"
      label="通知"
      sx={{
        height: 20,
        fontSize: 11,
        color: '#3291b4',
        bgcolor: 'transparent',
        border: '1px solid rgba(50,145,180,0.45)',
      }}
    />
  );
}

export default function AnnouncementsPage() {
  const { data, loading, error, reload } = useApi(() => announcementsApi.list(), []);
  const list = useMemo(() => data ?? [], [data]);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Announcement | null>(null);
  const [form, setForm] = useState<FormState>({ ...EMPTY_FORM });
  const [saving, setSaving] = useState(false);
  const [togglingId, setTogglingId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Announcement | null>(null);
  const [deleting, setDeleting] = useState(false);

  const dirty = useMemo(() => {
    if (!dialogOpen) return false;
    const base = editing ? toForm(editing) : EMPTY_FORM;
    return (
      form.title.trim() !== base.title.trim() ||
      form.content.trim() !== base.content.trim() ||
      form.level !== base.level ||
      form.enabled !== base.enabled ||
      form.sortOrder !== base.sortOrder
    );
  }, [dialogOpen, editing, form]);

  const requestClose = useDialogCloseGuard({
    dirty,
    busy: saving,
    onClose: () => setDialogOpen(false),
    message: '公告内容尚未保存，确定关闭并放弃吗？',
  });

  function openCreate() {
    setEditing(null);
    setForm({ ...EMPTY_FORM });
    setDialogOpen(true);
  }

  function openEdit(a: Announcement) {
    setEditing(a);
    setForm(toForm(a));
    setDialogOpen(true);
  }

  async function handleSave() {
    const title = form.title.trim();
    const content = form.content.trim();
    if (!title) {
      notify('请填写公告标题', 'warning');
      return;
    }
    if (!content) {
      notify('请填写公告正文', 'warning');
      return;
    }
    const sortOrder = Number.parseInt(form.sortOrder, 10);
    if (Number.isNaN(sortOrder)) {
      notify('排序需要填写整数（数值小的排前面）', 'warning');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        title,
        content,
        level: form.level,
        enabled: form.enabled,
        sortOrder,
      };
      if (editing) {
        await announcementsApi.update(editing.id, payload);
        notify('公告已更新', 'success');
      } else {
        await announcementsApi.create(payload);
        notify('公告已发布', 'success');
      }
      setDialogOpen(false);
      await reload();
      broadcastAnnouncementsChanged();
    } catch {
      /* 已由拦截器统一 toast */
    } finally {
      setSaving(false);
    }
  }

  async function handleToggle(a: Announcement) {
    setTogglingId(a.id);
    try {
      await announcementsApi.update(a.id, { enabled: !a.enabled });
      notify(a.enabled ? '已停用，该公告不再弹出' : '已启用，登录后会弹出', 'success');
      await reload();
      broadcastAnnouncementsChanged();
    } catch {
      /* 已由拦截器统一 toast */
    } finally {
      setTogglingId(null);
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await announcementsApi.remove(deleteTarget.id);
      notify('公告已删除', 'success');
      setDeleteTarget(null);
      await reload();
      broadcastAnnouncementsChanged();
    } catch {
      /* 已由拦截器统一 toast */
    } finally {
      setDeleting(false);
    }
  }

  return (
    <Box>
      {/* 管理区二级导航：管理中心 / 用户管理 / 公告管理 */}      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        spacing={1}
        alignItems={{ xs: 'flex-start', sm: 'center' }}
        justifyContent="space-between"
        sx={{ mb: 2 }}
      >
        <Box>
          <Typography variant="h6" sx={{ fontSize: 18 }}>
            公告管理
          </Typography>
          <Typography variant="caption" color="text.secondary">
            启用中的公告会在用户进入登录页与系统任意页面时，以底部弹窗形式展示；关闭后右下角保留「公告」入口可再次呼出。
          </Typography>
        </Box>
        <Button variant="contained" startIcon={<AddIcon />} onClick={openCreate}>
          新增公告
        </Button>
      </Stack>

      <Card>
        <CardContent sx={{ p: { xs: 1.5, md: 2 } }}>
          <LoadingState loading={loading} error={error} empty={!loading && !error && list.length === 0} emptyText="暂无公告，点击「新增公告」发布第一条">
            <TableContainer>
              <Table size="small" sx={{ minWidth: 720 }}>
                <TableHead>
                  <TableRow>
                    <TableCell>标题</TableCell>
                    <TableCell width={90}>级别</TableCell>
                    <TableCell width={110}>状态</TableCell>
                    <TableCell width={80} align="right">
                      排序
                    </TableCell>
                    <TableCell width={160}>更新时间</TableCell>
                    <TableCell width={130} align="right">
                      操作
                    </TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {list.map((a) => (
                    <TableRow key={a.id} hover>
                      <TableCell>
                        <Typography variant="body2" sx={{ fontWeight: 500 }}>
                          {a.title}
                        </Typography>
                        <Typography
                          variant="caption"
                          color="text.secondary"
                          sx={{
                            display: 'block',
                            maxWidth: 520,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {a.content}
                        </Typography>
                      </TableCell>
                      <TableCell>
                        <LevelChip level={a.level} />
                      </TableCell>
                      <TableCell>
                        <Tooltip title={a.enabled ? '点击停用（不再弹出）' : '点击启用（登录后弹出）'}>
                          <FormControlLabel
                            sx={{ m: 0 }}
                            control={
                              <Switch
                                size="small"
                                checked={a.enabled}
                                disabled={togglingId === a.id}
                                onChange={() => handleToggle(a)}
                              />
                            }
                            label={
                              <Typography variant="caption" color="text.secondary">
                                {a.enabled ? '展示中' : '已停用'}
                              </Typography>
                            }
                          />
                        </Tooltip>
                      </TableCell>
                      <TableCell align="right">{a.sortOrder}</TableCell>
                      <TableCell>
                        <Typography variant="caption" color="text.secondary">
                          {a.updatedAt?.slice(0, 16) || '—'}
                        </Typography>
                      </TableCell>
                      <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                        <Button size="small" sx={{ minWidth: 0, px: 1 }} onClick={() => openEdit(a)}>
                          编辑
                        </Button>
                        <Button
                          size="small"
                          color="error"
                          sx={{ minWidth: 0, px: 1 }}
                          onClick={() => setDeleteTarget(a)}
                        >
                          删除
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          </LoadingState>
        </CardContent>
      </Card>

      {/* 新建 / 编辑 */}
      <Dialog open={dialogOpen} onClose={requestClose} fullWidth maxWidth="sm">
        <DialogTitle>{editing ? '编辑公告' : '新增公告'}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ mt: 1 }}>
            <TextField
              label="标题"
              value={form.title}
              onChange={(e) => setForm((f) => ({ ...f, title: e.target.value.slice(0, TITLE_MAX) }))}
              placeholder="例如：系统维护通知"
              helperText={`${form.title.length} / ${TITLE_MAX}`}
              FormHelperTextProps={{ sx: { textAlign: 'right' } }}
              fullWidth
              autoFocus
            />
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
              <TextField
                label="级别"
                select
                value={form.level}
                onChange={(e) => setForm((f) => ({ ...f, level: e.target.value as AnnouncementLevel }))}
                sx={{ minWidth: 170 }}
              >
                <MenuItem value="info">通知（蓝色）</MenuItem>
                <MenuItem value="important">重要提醒（琥珀色）</MenuItem>
              </TextField>
              <TextField
                label="排序"
                type="number"
                value={form.sortOrder}
                onChange={(e) => setForm((f) => ({ ...f, sortOrder: e.target.value }))}
                helperText="数值小的排前面"
                sx={{ width: 150 }}
              />
            </Stack>
            <FormControlLabel
              control={
                <Switch
                  checked={form.enabled}
                  onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.checked }))}
                />
              }
              label={
                <Typography variant="body2" color="text.secondary">
                  启用（保存后立即向用户弹出；关闭则仅保存不展示）
                </Typography>
              }
              sx={{ ml: 0 }}
            />
            <TextField
              label="正文"
              value={form.content}
              onChange={(e) => setForm((f) => ({ ...f, content: e.target.value.slice(0, CONTENT_MAX) }))}
              placeholder="支持换行，按纯文本展示"
              helperText={`${form.content.length} / ${CONTENT_MAX}`}
              FormHelperTextProps={{ sx: { textAlign: 'right' } }}
              multiline
              minRows={6}
              maxRows={14}
              fullWidth
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => requestClose()} disabled={saving}>
            取消
          </Button>
          <Button variant="contained" onClick={handleSave} disabled={saving}>
            {saving ? '保存中…' : '保存'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* 删除确认 */}
      <Dialog open={Boolean(deleteTarget)} onClose={() => !deleting && setDeleteTarget(null)} maxWidth="xs" fullWidth>
        <DialogTitle>删除公告</DialogTitle>
        <DialogContent>
          <DialogContentText>
            确定删除公告「{deleteTarget?.title}」？删除后用户端立即不再展示。
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteTarget(null)} disabled={deleting}>
            取消
          </Button>
          <Button color="error" variant="contained" onClick={handleDelete} disabled={deleting}>
            {deleting ? '删除中…' : '删除'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
