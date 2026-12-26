/**
 * 页面资源（/site/assets）——目录浏览 + 上传 / 覆盖 / 删除（admin | editor）。
 *
 * 契约：docs/CONSOLE-DESIGN.md 第 5.3 节 + docs/CONSOLE-OPS.md「页面资源」。
 *  - GET    /api/site/assets?dir=   → { dir, dirs, files, allowedDirs }
 *  - POST   /api/site/assets/upload multipart：file、dir（如 assets/images）、relPath（可选，覆盖用）
 *  - DELETE /api/site/assets?path=   （仅管理员）
 *
 * 安全边界都在后端：目录白名单、扩展名白名单、路径越界校验、覆盖前自动备份。
 * 前端只负责交互：目录下钻/返回、覆盖前二次确认、上传进度、管理员删除入口。
 */
import { useMemo, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import LinearProgress from '@mui/material/LinearProgress';
import Link from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import RefreshIcon from '@mui/icons-material/Refresh';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import { SITE_ASSET_DIRS, siteApi } from '../api/site';
import { notify } from '../api/notify';
import LoadingState from '../components/LoadingState';
import { useApi } from '../hooks/useApi';
import { useAuthStore } from '../store/authStore';
import type { SiteAsset } from '../types';
import { formatBytes, formatDateTime } from '../utils/siteFormat';

/** 默认浏览目录（真实站点里一般已存在） */
const DEFAULT_DIR = 'assets/images';
/** 与后端 assetService.ALLOWED_EXT 对应的文件选择器过滤（后端仍会再校验一次） */
const UPLOAD_ACCEPT =
  '.png,.jpg,.jpeg,.gif,.svg,.webp,.ico,.bmp,.pdf,.mp4,.webm,.vtt,.txt,.csv,.xlsx,.xls,.docx,.doc,.pptx,.ppt,.zip';

/** rel 是否落在白名单目录内（与后端 assertDirAllowed 同口径） */
function isAllowedDir(rel: string, allowed: string[]): boolean {
  return allowed.some((base) => rel === base || rel.startsWith(`${base}/`));
}

/** 取上级目录（已在顶层则原样返回） */
function parentDir(dir: string): string {
  const idx = dir.lastIndexOf('/');
  return idx > 0 ? dir.slice(0, idx) : dir;
}

export default function SiteAssetsPage() {
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin');

  const [dir, setDir] = useState<string>(DEFAULT_DIR);
  const { data, loading, error, errorCode, reload } = useApi(() => siteApi.assets.list(dir), [dir]);

  // useApi 失败时不会清空旧 data，这里按 dir 对齐，避免把上一个目录的文件显示到当前目录
  const listing = data && data.dir === dir ? data : null;
  const dirs = useMemo(() => listing?.dirs ?? [], [listing]);
  const files = useMemo(() => listing?.files ?? [], [listing]);
  const dirOptions =
    listing?.allowedDirs && listing.allowedDirs.length > 0
      ? listing.allowedDirs
      : SITE_ASSET_DIRS.slice();
  /** 目录下拉始终包含当前目录（下钻到子目录时不会出现「out-of-range value」） */
  const selectDirOptions = dirOptions.indexOf(dir) >= 0 ? dirOptions : [dir, ...dirOptions];
  /** 目录不存在（9002）：上传会自动创建，页面不当作致命错误 */
  const dirMissing = !loading && errorCode === 9002;
  const canGoUp = isAllowedDir(parentDir(dir), dirOptions) && parentDir(dir) !== dir;

  const crumbs = useMemo(() => {
    const out: string[] = [];
    let acc = '';
    for (const part of dir.split('/')) {
      acc = acc ? `${acc}/${part}` : part;
      out.push(acc);
    }
    return out;
  }, [dir]);

  /* ---------------- 上传 ---------------- */
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const targetNamesReqRef = useRef(0);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadDir, setUploadDir] = useState<string>(DEFAULT_DIR);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [targetNames, setTargetNames] = useState<string[]>([]);
  const [targetLoading, setTargetLoading] = useState(false);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [overwritePending, setOverwritePending] = useState<File | null>(null);

  async function loadTargetNames(nextDir: string) {
    const reqId = targetNamesReqRef.current + 1;
    targetNamesReqRef.current = reqId;
    setTargetLoading(true);
    try {
      const res = await siteApi.assets.list(nextDir);
      if (targetNamesReqRef.current === reqId) setTargetNames(res.files.map((f) => f.name));
    } catch {
      // 目录不存在 / 无权限：按「无同名文件」处理（上传时后端会再兜底备份）
      if (targetNamesReqRef.current === reqId) setTargetNames([]);
    } finally {
      if (targetNamesReqRef.current === reqId) setTargetLoading(false);
    }
  }

  function openUpload() {
    setUploadDir(dir);
    setUploadFile(null);
    setProgress(null);
    setUploadOpen(true);
    void loadTargetNames(dir);
  }

  function handleChooseUploadDir(nextDir: string) {
    setUploadDir(nextDir);
    setUploadFile(null);
    void loadTargetNames(nextDir);
  }

  const overwriteName = uploadFile && targetNames.indexOf(uploadFile.name) >= 0 ? uploadFile.name : '';

  async function doUpload(file: File) {
    setUploadBusy(true);
    setProgress(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('dir', uploadDir);
      const result = await siteApi.assets.upload(formData, setProgress);
      notify(
        result.backupPath
          ? `已覆盖上传 ${result.path}（覆盖前已备份）`
          : `已上传 ${result.path}`,
        'success',
      );
      setUploadOpen(false);
      setOverwritePending(null);
      setUploadFile(null);
      // 切换到上传目录，让用户直接看到新文件
      if (uploadDir === dir) await reload();
      else setDir(uploadDir);
    } catch {
      /* 已由 client 拦截器统一 toast */
    } finally {
      setUploadBusy(false);
      setProgress(null);
    }
  }

  function submitUpload() {
    if (!uploadFile) {
      notify('请先选择要上传的文件', 'warning');
      return;
    }
    // 当前目录已有同名文件 → 二次确认（后端覆盖前会备份）
    if (overwriteName) {
      setOverwritePending(uploadFile);
      return;
    }
    void doUpload(uploadFile);
  }

  /* ---------------- 删除（管理员） ---------------- */
  const [deleteTarget, setDeleteTarget] = useState<SiteAsset | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await siteApi.assets.remove(deleteTarget.path);
      notify(`已删除 ${deleteTarget.path}（删除前已备份）`, 'success');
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
            页面资源
          </Typography>
          <Typography variant="caption" color="text.secondary">
            浏览 / 上传 / 替换站点白名单目录下的图片、文档与媒体文件；覆盖与删除前都会自动备份。
          </Typography>
        </Box>
        <Stack direction="row" spacing={1} alignItems="center">
          <TextField
            select
            size="small"
            label="目录"
            value={dir}
            onChange={(e) => setDir(e.target.value)}
            sx={{ minWidth: 190 }}
          >
            {selectDirOptions.map((item) => (
              <MenuItem key={item} value={item}>
                {item}
              </MenuItem>
            ))}
          </TextField>
          <Button size="small" startIcon={<RefreshIcon />} onClick={() => void reload()} disabled={loading}>
            刷新
          </Button>
        </Stack>
      </Stack>

      <Alert severity="info" sx={{ mb: 2 }}>
        安全边界由后端强制：只允许白名单目录（{dirOptions.join('、')}）与白名单扩展名
        （图片 / PDF / 音视频字幕 / 文本 / Office / zip），路径越界会被拒绝；覆盖前自动备份到站点同级 backup 目录。
      </Alert>

      <Card>
        <CardContent sx={{ p: { xs: 1.5, md: 2 } }}>
          <Stack
            direction={{ xs: 'column', sm: 'row' }}
            spacing={1}
            alignItems={{ sm: 'center' }}
            justifyContent="space-between"
            sx={{ mb: 1.5 }}
          >
            <Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: 'wrap', gap: 0.75 }}>
              <Button
                size="small"
                startIcon={<ArrowUpwardIcon />}
                onClick={() => setDir(parentDir(dir))}
                disabled={!canGoUp}
              >
                返回上级
              </Button>
              <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.25 }}>
                {crumbs.map((crumb, index) => {
                  const clickable = isAllowedDir(crumb, dirOptions) && crumb !== dir;
                  return (
                    <Box key={crumb} sx={{ display: 'flex', alignItems: 'center' }}>
                      {index > 0 ? (
                        <Typography variant="caption" color="text.secondary" sx={{ px: 0.5 }}>
                          /
                        </Typography>
                      ) : null}
                      {clickable ? (
                        <Link
                          component="button"
                          type="button"
                          variant="caption"
                          underline="hover"
                          onClick={() => setDir(crumb)}
                        >
                          {crumb.split('/').slice(-1)[0]}
                        </Link>
                      ) : (
                        <Typography variant="caption" color="text.secondary">
                          {crumb.split('/').slice(-1)[0]}
                        </Typography>
                      )}
                    </Box>
                  );
                })}
              </Box>
              <Typography variant="caption" color="text.secondary">
                子目录 {dirs.length} 个 · 文件 {files.length} 个
              </Typography>
            </Stack>
            <Button
              size="small"
              variant="contained"
              startIcon={<UploadFileIcon />}
              onClick={openUpload}
              sx={{ flexShrink: 0 }}
            >
              上传文件
            </Button>
          </Stack>

          {dirMissing ? (
            <Alert severity="warning" sx={{ mb: 1.5 }}>
              目录「{dir}」当前不存在：直接上传文件会自动创建该目录；也可以返回上级或选择其他白名单目录。
            </Alert>
          ) : null}

          <LoadingState
            loading={loading}
            error={dirMissing ? null : error}
            empty={!loading && !error && dirs.length === 0 && files.length === 0}
            emptyText="该目录下暂无文件"
            onRetry={reload}
          >
            {dirs.length > 0 ? (
              <Stack direction="row" spacing={0.75} sx={{ flexWrap: 'wrap', gap: 0.75, mb: 1.5 }}>
                {dirs.map((sub) => (
                  <Chip
                    key={sub.path}
                    icon={<FolderOpenIcon />}
                    label={sub.name}
                    variant="outlined"
                    onClick={() => setDir(sub.path)}
                    sx={{ cursor: 'pointer' }}
                  />
                ))}
              </Stack>
            ) : null}

            {files.length > 0 ? (
              <TableContainer>
                <Table size="small" sx={{ minWidth: 760 }}>
                  <TableHead>
                    <TableRow>
                      <TableCell>文件名</TableCell>
                      <TableCell>相对路径</TableCell>
                      <TableCell width={80}>类型</TableCell>
                      <TableCell width={110} align="right">
                        大小
                      </TableCell>
                      <TableCell width={170}>修改时间</TableCell>
                      <TableCell width={isAdmin ? 160 : 90} align="right">
                        操作
                      </TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {files.map((asset) => (
                      <TableRow key={asset.path || asset.name} hover>
                        <TableCell>
                          <Typography variant="body2">{asset.name}</Typography>
                        </TableCell>
                        <TableCell>
                          <Typography
                            variant="caption"
                            color="text.secondary"
                            sx={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' }}
                          >
                            {asset.path}
                          </Typography>
                        </TableCell>
                        <TableCell>
                          <Typography variant="caption" color="text.secondary">
                            {asset.ext || '—'}
                          </Typography>
                        </TableCell>
                        <TableCell align="right">{formatBytes(asset.size)}</TableCell>
                        <TableCell>
                          <Typography variant="caption" color="text.secondary">
                            {formatDateTime(asset.mtime)}
                          </Typography>
                        </TableCell>
                        <TableCell align="right">
                          <Stack direction="row" spacing={0.75} justifyContent="flex-end">
                            {asset.url ? (
                              <Link
                                href={asset.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                underline="hover"
                                variant="body2"
                                title={asset.url}
                                aria-label={`预览 ${asset.name}`}
                              >
                                预览
                              </Link>
                            ) : (
                              <Typography variant="caption" color="text.secondary">
                                —
                              </Typography>
                            )}
                            {isAdmin ? (
                              <Button
                                size="small"
                                color="error"
                                startIcon={<DeleteOutlineIcon />}
                                onClick={() => setDeleteTarget(asset)}
                              >
                                删除
                              </Button>
                            ) : null}
                          </Stack>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
            ) : null}
          </LoadingState>
        </CardContent>
      </Card>

      {/* 上传弹窗 */}
      <Dialog
        open={uploadOpen}
        onClose={() => (uploadBusy ? undefined : setUploadOpen(false))}
        fullWidth
        maxWidth="sm"
      >
        <DialogTitle>上传文件</DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ mb: 1.5 }}>
            文件会写入所选白名单目录；同名文件将覆盖（覆盖前自动备份）。不支持 html/js/css 等可执行/可注入类型。
          </DialogContentText>
          <Stack spacing={1.5}>
            <TextField
              select
              size="small"
              label="目标目录"
              value={uploadDir}
              onChange={(e) => handleChooseUploadDir(e.target.value)}
              disabled={uploadBusy}
              fullWidth
            >
              {dirOptions.map((item) => (
                <MenuItem key={item} value={item}>
                  {item}
                </MenuItem>
              ))}
            </TextField>

            <input
              ref={fileInputRef}
              type="file"
              accept={UPLOAD_ACCEPT}
              style={{ display: 'none' }}
              onChange={(e) => {
                const next = e.target.files && e.target.files[0] ? e.target.files[0] : null;
                setUploadFile(next);
              }}
            />
            <Stack direction="row" spacing={1.25} alignItems="center">
              <Button
                size="small"
                variant="outlined"
                startIcon={<UploadFileIcon />}
                onClick={() => fileInputRef.current?.click()}
                disabled={uploadBusy}
                sx={{ flexShrink: 0 }}
              >
                选择文件
              </Button>
              <Box sx={{ minWidth: 0, flexGrow: 1 }}>
                <Typography variant="body2" sx={{ wordBreak: 'break-all' }}>
                  {uploadFile ? `${uploadFile.name}（${formatBytes(uploadFile.size)}）` : '未选择文件'}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  目标：{uploadDir}/{uploadFile ? uploadFile.name : '<文件名>'}
                </Typography>
              </Box>
            </Stack>

            {targetLoading ? (
              <Typography variant="caption" color="text.secondary">
                正在检查目标目录是否已有同名文件…
              </Typography>
            ) : overwriteName ? (
              <Alert severity="warning" sx={{ py: 0.5 }}>
                目标目录已存在同名文件「{overwriteName}」，继续上传将覆盖它（覆盖前自动备份，上传时会再次确认）。
              </Alert>
            ) : null}

            {uploadBusy ? (
              <Box>
                <LinearProgress
                  variant={progress === null ? 'indeterminate' : 'determinate'}
                  value={progress ?? 0}
                  sx={{ height: 6, borderRadius: 1 }}
                />
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
                  {progress === null ? '上传中…' : `上传中… ${progress}%`}
                </Typography>
              </Box>
            ) : null}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setUploadOpen(false)} disabled={uploadBusy}>
            取消
          </Button>
          <Button
            variant="contained"
            onClick={() => submitUpload()}
            disabled={uploadBusy || !uploadFile || targetLoading}
          >
            {uploadBusy ? <CircularProgress size={16} color="inherit" /> : '上传'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* 覆盖二次确认 */}
      <Dialog
        open={overwritePending !== null}
        onClose={() => (uploadBusy ? undefined : setOverwritePending(null))}
        fullWidth
        maxWidth="xs"
      >
        <DialogTitle>覆盖已有文件？</DialogTitle>
        <DialogContent>
          <DialogContentText>
            目标目录「{uploadDir}」已存在文件「{overwritePending?.name}」，继续上传会覆盖原文件
            （覆盖前后端会自动备份到 backup 目录）。确定覆盖吗？
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOverwritePending(null)} disabled={uploadBusy}>
            取消
          </Button>
          <Button
            color="warning"
            variant="contained"
            onClick={() => {
              if (overwritePending) void doUpload(overwritePending);
            }}
            disabled={uploadBusy}
          >
            {uploadBusy ? '上传中…' : '确认覆盖'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* 删除二次确认（管理员） */}
      <Dialog
        open={deleteTarget !== null}
        onClose={() => (deleteBusy ? undefined : setDeleteTarget(null))}
        fullWidth
        maxWidth="xs"
      >
        <DialogTitle>删除文件</DialogTitle>
        <DialogContent>
          <DialogContentText>
            确定删除「{deleteTarget?.path}」？删除前会自动备份，站点将不再提供该文件。
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteTarget(null)} disabled={deleteBusy}>
            取消
          </Button>
          <Button color="error" variant="contained" onClick={() => void confirmDelete()} disabled={deleteBusy}>
            {deleteBusy ? '删除中…' : '确认删除'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
