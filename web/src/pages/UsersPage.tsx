/**
 * 用户管理页（管理员专用）。
 * 职责：账号列表展示 + 新建账号 + 重置密码 + 删除账号。
 * 安全：前端只展示「是否已配置 Key」，绝不接触密码哈希或明文 API Key。
 * 说明：列表始终隐藏普通用户访问入口（由 App/AppLayout 按角色控制），本页所有写操作均需管理员权限。
 */
import { useState } from 'react';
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
import MenuItem from '@mui/material/MenuItem';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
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
import { usersApi } from '../api/users';
import { useApi } from '../hooks/useApi';
import { useDialogCloseGuard } from '../hooks/useDialogCloseGuard';
import { useAuthStore } from '../store/authStore';
import { notify } from '../api/notify';
import LoadingState from '../components/LoadingState';
import type { ManagedUser, UserRole } from '../types';

// 密码策略：**不做复杂度限制**（与自助注册同源，见 server/src/utils/credentialRules.js），
// 只要求非空。上限 72 字节来自 bcrypt 的有效输入长度，由后端校验并给提示。

/** 角色 → Chip 展示 */
function RoleChip({ role }: { role: ManagedUser['role'] }) {
  if (role === 'admin') return <Chip size="small" color="primary" label="管理员" />;
  if (role === 'editor') return <Chip size="small" color="warning" label="内容编辑" />;
  return <Chip size="small" variant="outlined" label="普通用户" />;
}

/** 新建账号表单初始值 */
const EMPTY_FORM = { username: '', displayName: '', role: 'user' as UserRole, password: '', confirm: '' };

export default function UsersPage() {
  const me = useAuthStore((s) => s.user);
  const { data, loading, error, reload } = useApi(() => usersApi.list(), []);
  const users = data ?? [];

  // 新建对话框
  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({ ...EMPTY_FORM });
  const [creating, setCreating] = useState(false);

  // 重置密码对话框
  const [resetTarget, setResetTarget] = useState<ManagedUser | null>(null);
  const [resetPwd, setResetPwd] = useState('');
  const [resetConfirm, setResetConfirm] = useState('');
  const [resetting, setResetting] = useState(false);

  // 两个表单弹窗都用「防误关」：点遮罩不再关窗，避免刚输入的密码被一键清空
  const closeCreate = useDialogCloseGuard({
    dirty: form.username !== '' || form.displayName !== '' || form.password !== '' || form.confirm !== '',
    busy: creating,
    onClose: () => setCreateOpen(false),
    message: '账号信息尚未提交，确定关闭并放弃吗？',
  });
  const closeReset = useDialogCloseGuard({
    dirty: resetPwd !== '' || resetConfirm !== '',
    busy: resetting,
    onClose: () => setResetTarget(null),
    message: '新密码尚未提交，确定关闭并放弃吗？',
  });

  // 删除确认对话框
  const [deleteTarget, setDeleteTarget] = useState<ManagedUser | null>(null);
  const [deleting, setDeleting] = useState(false);

  function openCreate() {
    setForm({ ...EMPTY_FORM });
    setCreateOpen(true);
  }

  async function handleCreate() {
    const username = form.username.trim();
    if (!username) {
      notify('请输入用户名', 'warning');
      return;
    }
    if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) {
      notify('用户名需 3~32 位，仅支持字母、数字、下划线、点、短横线', 'warning');
      return;
    }
    if (form.password.length === 0) {
      notify('请输入密码', 'warning');
      return;
    }
    if (form.password !== form.confirm) {
      notify('两次输入的密码不一致', 'warning');
      return;
    }

    setCreating(true);
    try {
      await usersApi.create({
        username,
        password: form.password,
        displayName: form.displayName.trim() || undefined,
        role: form.role,
      });
      notify('账号创建成功', 'success');
      setCreateOpen(false);
      await reload();
    } catch {
      /* 错误已由拦截器统一 toast */
    } finally {
      setCreating(false);
    }
  }

  function openReset(user: ManagedUser) {
    setResetTarget(user);
    setResetPwd('');
    setResetConfirm('');
  }

  async function handleReset() {
    if (!resetTarget) return;
    if (resetPwd.length === 0) {
      notify('请输入新密码', 'warning');
      return;
    }
    if (resetPwd !== resetConfirm) {
      notify('两次输入的密码不一致', 'warning');
      return;
    }

    setResetting(true);
    try {
      await usersApi.update(resetTarget.id, { password: resetPwd });
      notify(`已重置「${resetTarget.username}」的密码`, 'success');
      setResetTarget(null);
      await reload();
    } catch {
      /* 错误已由拦截器统一 toast */
    } finally {
      setResetting(false);
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await usersApi.remove(deleteTarget.id);
      notify(`已删除账号「${deleteTarget.username}」`, 'success');
      setDeleteTarget(null);
      await reload();
    } catch {
      /* 错误已由拦截器统一 toast */
    } finally {
      setDeleting(false);
    }
  }

  /** 是否为自己当前登录账号 */
  const isSelf = (row: ManagedUser) => me?.id === row.id;

  return (
    <Box>
      {/* 管理区二级导航：管理中心 / 用户管理 / 公告管理 */}
      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 2 }}>
        <Typography variant="h5">用户管理</Typography>
        <Button variant="contained" startIcon={<AddIcon />} onClick={openCreate}>
          新建账号
        </Button>
      </Stack>

      <Card variant="outlined">
        <CardContent>
          <LoadingState loading={loading} error={error} onRetry={reload} empty={users.length === 0} emptyText="暂无账号">
            <TableContainer component={Paper} variant="outlined">
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>用户ID</TableCell>
                    <TableCell>用户名</TableCell>
                    <TableCell>显示名</TableCell>
                    <TableCell>角色</TableCell>
                    <TableCell align="center">是否已配 Key</TableCell>
                    <TableCell>创建时间</TableCell>
                    <TableCell align="right">操作</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {users.map((row) => (
                    <TableRow key={row.id} hover>
                      <TableCell
                        sx={{
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                          color: 'text.secondary',
                        }}
                      >
                        {row.userNo || '—'}
                      </TableCell>
                      <TableCell>
                        <Stack direction="row" spacing={1} alignItems="center">
                          <span>{row.username}</span>
                          {isSelf(row) ? <Chip size="small" label="当前登录" /> : null}
                        </Stack>
                      </TableCell>
                      <TableCell>{row.displayName || '—'}</TableCell>
                      <TableCell>
                        <RoleChip role={row.role} />
                      </TableCell>
                      <TableCell align="center">
                        {row.hasApiKey ? (
                          <Chip size="small" color="success" label="已配置" />
                        ) : (
                          <Chip size="small" color="warning" variant="outlined" label="未配置" />
                        )}
                      </TableCell>
                      <TableCell>{row.createdAt}</TableCell>
                      <TableCell align="right">
                        <Stack direction="row" spacing={1} justifyContent="flex-end">
                          <Button size="small" onClick={() => openReset(row)}>
                            重置密码
                          </Button>
                          <Tooltip title={isSelf(row) ? '不能删除当前登录的账号' : ''} disableHoverListener={!isSelf(row)}>
                            <span>
                              <Button
                                size="small"
                                color="error"
                                disabled={isSelf(row)}
                                onClick={() => setDeleteTarget(row)}
                              >
                                删除
                              </Button>
                            </span>
                          </Tooltip>
                        </Stack>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          </LoadingState>
        </CardContent>
      </Card>

      {/* 新建账号 */}
      <Dialog open={createOpen} onClose={closeCreate} fullWidth maxWidth="xs">
        <DialogTitle>新建账号</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ mt: 1 }}>
            <TextField
              label="用户名"
              value={form.username}
              onChange={(e) => setForm((f) => ({ ...f, username: e.target.value }))}
              placeholder="3~32 位字母、数字、下划线、点、短横线"
              fullWidth
              autoFocus
            />
            <TextField
              label="显示名"
              value={form.displayName}
              onChange={(e) => setForm((f) => ({ ...f, displayName: e.target.value }))}
              fullWidth
            />
            <TextField
              label="角色"
              select
              value={form.role}
              onChange={(e) => setForm((f) => ({ ...f, role: e.target.value as UserRole }))}
              helperText="内容编辑：仅能进入「站点管理」，不能访问临床业务"
              fullWidth
            >
              <MenuItem value="user">普通用户</MenuItem>
              <MenuItem value="editor">内容编辑（站点管理）</MenuItem>
              <MenuItem value="admin">管理员</MenuItem>
            </TextField>
            <TextField
              label="密码"
              type="password"
              value={form.password}
              onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
              placeholder="不限复杂度，任意字符"
              fullWidth
            />
            <TextField
              label="确认密码"
              type="password"
              value={form.confirm}
              onChange={(e) => setForm((f) => ({ ...f, confirm: e.target.value }))}
              error={form.confirm.length > 0 && form.password !== form.confirm}
              helperText={
                form.confirm.length > 0 && form.password !== form.confirm ? '两次输入的密码不一致' : ' '
              }
              fullWidth
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => closeCreate()} disabled={creating}>
            取消
          </Button>
          <Button variant="contained" onClick={handleCreate} disabled={creating}>
            {creating ? '创建中…' : '创建'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* 重置密码 */}
      <Dialog open={Boolean(resetTarget)} onClose={closeReset} fullWidth maxWidth="xs">
        <DialogTitle>重置密码</DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ mb: 2 }}>
            为账号「{resetTarget?.username}」设置新密码（不限复杂度，任意字符即可）。
          </DialogContentText>
          <Stack spacing={2}>
            <TextField
              label="新密码"
              type="password"
              value={resetPwd}
              onChange={(e) => setResetPwd(e.target.value)}
              fullWidth
              autoFocus
            />
            <TextField
              label="确认新密码"
              type="password"
              value={resetConfirm}
              onChange={(e) => setResetConfirm(e.target.value)}
              error={resetConfirm.length > 0 && resetPwd !== resetConfirm}
              helperText={resetConfirm.length > 0 && resetPwd !== resetConfirm ? '两次输入的密码不一致' : ' '}
              fullWidth
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => closeReset()} disabled={resetting}>
            取消
          </Button>
          <Button variant="contained" onClick={handleReset} disabled={resetting}>
            {resetting ? '提交中…' : '确认重置'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* 删除确认 */}
      <Dialog open={Boolean(deleteTarget)} onClose={deleting ? undefined : () => setDeleteTarget(null)}>
        <DialogTitle>删除账号</DialogTitle>
        <DialogContent>
          <DialogContentText>
            确认删除账号「{deleteTarget?.username}」？该操作不可恢复，其名下的患者、检验报告与生成记录将一并删除。
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteTarget(null)} disabled={deleting}>
            取消
          </Button>
          <Button color="error" variant="contained" onClick={handleDelete} disabled={deleting}>
            {deleting ? '删除中…' : '确认删除'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
