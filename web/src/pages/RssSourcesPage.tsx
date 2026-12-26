/**
 * 管理员：RSS / Atom 订阅源维护。
 */
import { useEffect, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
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
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import EditIcon from '@mui/icons-material/Edit';
import RefreshIcon from '@mui/icons-material/Refresh';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import { rssApi } from '../api/rss';
import { notify } from '../api/notify';
import { useApi } from '../hooks/useApi';
import LoadingState from '../components/LoadingState';
import type { RssAdminSource, RssOpmlImportResult } from '../types';

interface FormState {
  name: string;
  url: string;
  category: string;
  enabled: boolean;
  sortOrder: string;
}

const EMPTY_FORM: FormState = {
  name: '',
  url: '',
  category: '综合',
  enabled: true,
  sortOrder: '0',
};

export default function RssSourcesPage() {
  const { data, loading, error, reload } = useApi(() => rssApi.adminSources(), []);
  const sources = data ?? [];
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<RssAdminSource | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<RssOpmlImportResult | null>(null);
  const opmlInputRef = useRef<HTMLInputElement | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RssAdminSource | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!dialogOpen) return;
    setForm(
      editing
        ? {
            name: editing.name,
            url: editing.url,
            category: editing.category,
            enabled: editing.enabled,
            sortOrder: String(editing.sortOrder),
          }
        : EMPTY_FORM,
    );
  }, [dialogOpen, editing]);

  function openCreate() {
    setEditing(null);
    setDialogOpen(true);
  }

  function openEdit(source: RssAdminSource) {
    setEditing(source);
    setDialogOpen(true);
  }

  async function handleSave() {
    if (!form.name.trim() || !form.url.trim()) {
      notify('请填写名称和订阅地址', 'warning');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        name: form.name.trim(),
        url: form.url.trim(),
        category: form.category.trim() || '综合',
        enabled: form.enabled,
        sortOrder: Number(form.sortOrder) || 0,
      };
      if (editing) await rssApi.updateSource(editing.id, payload);
      else await rssApi.createSource(payload);
      notify(editing ? '订阅源已更新' : '订阅源已创建', 'success');
      setDialogOpen(false);
      await reload();
    } catch {
      /* 已 toast */
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await rssApi.removeSource(deleteTarget.id);
      setDeleteTarget(null);
      notify('订阅源已删除', 'success');
      await reload();
    } catch {
      /* 已 toast */
    } finally {
      setDeleting(false);
    }
  }

  async function handleRefreshAll() {
    setRefreshing(true);
    try {
      await rssApi.refreshAll();
      notify('订阅源刷新完成', 'success');
      await reload();
    } catch {
      /* 已 toast */
    } finally {
      setRefreshing(false);
    }
  }

  async function handleOpmlFile(file: File | null) {
    if (!file) return;
    setImporting(true);
    setImportResult(null);
    try {
      const result = await rssApi.importOpml(file);
      setImportResult(result);
      notify(
        `OPML 导入完成：新增 ${result.imported} 个，跳过重复 ${result.duplicates} 个`,
        'success',
      );
      await reload();
    } catch {
      /* 已 toast */
    } finally {
      setImporting(false);
    }
  }

  return (
    <Box>
      <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ xs: 'stretch', sm: 'center' }} spacing={1.5} sx={{ mb: 2 }}>
        <Box>
          <Typography variant="h5" sx={{ fontWeight: 700 }}>RSS 订阅源</Typography>
          <Typography variant="caption" color="text.secondary">
            维护服务器预置的 RSS / Atom 订阅源；用户只能订阅这里启用的源。
          </Typography>
        </Box>
        <Stack direction="row" spacing={1}>
          <input
            ref={opmlInputRef}
            type="file"
            accept=".opml,.xml,application/xml,text/xml"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0] ?? null;
              e.target.value = '';
              void handleOpmlFile(file);
            }}
          />
          <Button
            variant="outlined"
            startIcon={<UploadFileIcon />}
            onClick={() => opmlInputRef.current?.click()}
            disabled={importing}
          >
            {importing ? '导入中…' : '导入 OPML'}
          </Button>
          <Button variant="outlined" startIcon={<RefreshIcon />} onClick={() => void handleRefreshAll()} disabled={refreshing}>
            {refreshing ? '刷新中…' : '立即刷新'}
          </Button>
          <Button variant="contained" startIcon={<AddIcon />} onClick={openCreate}>新增订阅源</Button>
        </Stack>
      </Stack>

      {importResult ? (
        <Alert severity="info" sx={{ mb: 2 }} onClose={() => setImportResult(null)}>
          OPML 共解析 {importResult.total} 个：新增 {importResult.imported} 个，重复跳过 {importResult.duplicates} 个，
          无效地址 {importResult.invalid} 个。
        </Alert>
      ) : null}

      <LoadingState loading={loading} error={error} onRetry={reload} empty={sources.length === 0} emptyText="还没有订阅源" minHeight={180}>
        <TableContainer>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>名称</TableCell>
                <TableCell>分类</TableCell>
                <TableCell>订阅地址</TableCell>
                <TableCell align="right">内容数</TableCell>
                <TableCell>状态</TableCell>
                <TableCell>最近刷新</TableCell>
                <TableCell align="right">操作</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {sources.map((source) => (
                <TableRow key={source.id} hover>
                  <TableCell sx={{ fontWeight: 600 }}>{source.name}</TableCell>
                  <TableCell><Chip size="small" variant="outlined" label={source.category} /></TableCell>
                  <TableCell><Typography variant="caption" sx={{ wordBreak: 'break-all' }}>{source.url}</Typography></TableCell>
                  <TableCell align="right">{source.itemCount}</TableCell>
                  <TableCell>
                    <Chip size="small" color={source.enabled ? 'success' : 'default'} variant="outlined" label={source.enabled ? '启用' : '停用'} />
                  </TableCell>
                  <TableCell>
                    <Typography variant="caption" color={source.lastError ? 'error' : 'text.secondary'}>
                      {source.lastError ? `失败：${source.lastError.slice(0, 40)}` : source.lastFetchAt || '未刷新'}
                    </Typography>
                  </TableCell>
                  <TableCell align="right">
                    <Tooltip title="编辑">
                      <IconButton size="small" onClick={() => openEdit(source)}><EditIcon fontSize="small" /></IconButton>
                    </Tooltip>
                    <Tooltip title="删除">
                      <IconButton size="small" color="error" onClick={() => setDeleteTarget(source)}><DeleteOutlineIcon fontSize="small" /></IconButton>
                    </Tooltip>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      </LoadingState>

      <Dialog open={dialogOpen} onClose={() => !saving && setDialogOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>{editing ? '编辑订阅源' : '新增订阅源'}</DialogTitle>
        <DialogContent dividers>
          <Stack spacing={2} sx={{ mt: 1 }}>
            <TextField label="名称" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} fullWidth />
            <TextField label="订阅地址" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} fullWidth helperText="支持 http/https，或本站相对路径" />
            <Stack direction="row" spacing={2}>
              <TextField label="分类" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} fullWidth />
              <TextField label="排序" value={form.sortOrder} onChange={(e) => setForm({ ...form, sortOrder: e.target.value.replace(/[^\d-]/g, '') })} fullWidth />
            </Stack>
            <FormControlLabel
              control={<Switch checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />}
              label="启用（用户可选）"
            />
            <Alert severity="info">订阅源内容只作为纯文本摘要展示；不会执行源内 HTML 或脚本。</Alert>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDialogOpen(false)} disabled={saving}>取消</Button>
          <Button variant="contained" onClick={() => void handleSave()} disabled={saving}>{saving ? '保存中…' : '保存'}</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={deleteTarget !== null} onClose={() => !deleting && setDeleteTarget(null)} maxWidth="xs" fullWidth>
        <DialogTitle>删除订阅源</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary">
            确定删除「{deleteTarget?.name}」及其全部内容？用户订阅关系也会同时删除。
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteTarget(null)} disabled={deleting}>取消</Button>
          <Button color="error" variant="contained" onClick={() => void handleDelete()} disabled={deleting}>{deleting ? '删除中…' : '确认删除'}</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
