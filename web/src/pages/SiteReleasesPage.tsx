/**
 * 发布记录（/site/releases）。
 *
 * 契约：docs/CONSOLE-DESIGN.md 第 5.1 节（GET /releases、POST /releases/:id/rollback）。
 * 职责：列表展示每次发布（时间 / 操作者 / 涉及类别 / 文件 / 备注），
 *   支持查看详情（发布前后载荷摘要）与一键回滚（二次确认，回滚会再记一条新发布）。
 */
import { useMemo, useState } from 'react';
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
import Divider from '@mui/material/Divider';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import RefreshIcon from '@mui/icons-material/Refresh';
import RestoreIcon from '@mui/icons-material/Restore';
import VisibilityIcon from '@mui/icons-material/Visibility';
import { siteApi } from '../api/site';
import { notify } from '../api/notify';
import LoadingState from '../components/LoadingState';
import { useApi } from '../hooks/useApi';
import { useAuthStore } from '../store/authStore';
import type { SiteRelease } from '../types';
import { contentKindLabel, formatDateTime, shortSha } from '../utils/siteFormat';

/** 载荷摘要：对象只列顶层 key（避免把整段正文铺进弹窗） */
function payloadSummary(payload?: Record<string, unknown> | null): string {
  if (!payload) return '—';
  const keys = Object.keys(payload);
  if (keys.length === 0) return '（空）';
  return keys
    .map((key) => {
      const value = payload[key];
      if (Array.isArray(value)) return `${key}[${value.length}]`;
      if (value && typeof value === 'object') return `${key}{…}`;
      return key;
    })
    .join('、');
}

/** 原始 JSON 预览（限制高度、等宽字体） */
function JsonPreview({ value }: { value: unknown }) {
  let text: string;
  try {
    text = JSON.stringify(value, null, 2);
    if (text.length > 20000) text = `${text.slice(0, 20000)}\n…（已截断）`;
  } catch {
    text = String(value);
  }
  return (
    <Box
      component="pre"
      sx={{
        m: 0,
        p: 1.25,
        maxHeight: 220,
        overflow: 'auto',
        borderRadius: '10px',
        bgcolor: 'rgba(0,0,0,0.25)',
        border: '1px solid',
        borderColor: 'divider',
        fontSize: 11.5,
        lineHeight: 1.6,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-all',
      }}
    >
      {text || '（空）'}
    </Box>
  );
}

export default function SiteReleasesPage() {
  const role = useAuthStore((s) => s.user?.role);
  /** 回滚在后端是 requireAdmin（editor 只能查看发布记录） */
  const isAdmin = role === 'admin';

  const { data, loading, error, reload } = useApi(() => siteApi.releases(100), []);
  const releases = useMemo(() => data ?? [], [data]);

  const [detailTarget, setDetailTarget] = useState<SiteRelease | null>(null);
  const [rollbackTarget, setRollbackTarget] = useState<SiteRelease | null>(null);
  const [rolling, setRolling] = useState(false);

  async function doRollback() {
    if (!rollbackTarget) return;
    setRolling(true);
    try {
      await siteApi.rollback(rollbackTarget.id);
      notify(`已回滚到发布 #${rollbackTarget.id} 之前的状态`, 'success');
      setRollbackTarget(null);
      await reload();
    } catch {
      /* 已由 client 拦截器统一 toast */
    } finally {
      setRolling(false);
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
            发布记录
          </Typography>
          <Typography variant="caption" color="text.secondary">
            每次发布都会记录发布前/后的内容快照与备份目录；回滚即恢复该次发布之前的状态（并再记一条新发布）。
          </Typography>
        </Box>
        <Button size="small" startIcon={<RefreshIcon />} onClick={() => void reload()} disabled={loading}>
          刷新
        </Button>
      </Stack>

      <Card>
        <CardContent sx={{ p: { xs: 1.5, md: 2 } }}>
          {error ? <Alert severity="error" sx={{ mb: 1.5 }}>{error}</Alert> : null}
          <LoadingState
            loading={loading}
            empty={!loading && !error && releases.length === 0}
            emptyText="暂无发布记录，先在内容中心发布一次内容"
            onRetry={reload}
          >
            <TableContainer>
              <Table size="small" sx={{ minWidth: 760 }}>
                <TableHead>
                  <TableRow>
                    <TableCell width={70}>#</TableCell>
                    <TableCell width={170}>发布时间</TableCell>
                    <TableCell width={150}>操作者</TableCell>
                    <TableCell>涉及类别</TableCell>
                    <TableCell>文件</TableCell>
                    <TableCell width={150}>备份目录</TableCell>
                    <TableCell width={160} align="right">
                      操作
                    </TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {releases.map((release) => (
                    <TableRow key={release.id} hover>
                      <TableCell>{release.id}</TableCell>
                      <TableCell>
                        <Typography variant="caption">{formatDateTime(release.createdAt)}</Typography>
                      </TableCell>
                      <TableCell>
                        <Typography variant="caption">
                          {release.actorName || (release.actorId ? `#${release.actorId}` : '—')}
                        </Typography>
                      </TableCell>
                      <TableCell>
                        <Stack direction="row" spacing={0.5} sx={{ flexWrap: 'wrap', gap: 0.5 }}>
                          {release.kinds.length === 0 ? (
                            <Typography variant="caption" color="text.secondary">
                              —
                            </Typography>
                          ) : (
                            release.kinds.map((kind) => (
                              <Chip key={kind} size="small" variant="outlined" label={contentKindLabel(kind)} />
                            ))
                          )}
                        </Stack>
                      </TableCell>
                      <TableCell>
                        <Typography variant="caption" color="text.secondary">
                          {release.files.length > 0 ? release.files.length + ' 个' : '—'}
                        </Typography>
                      </TableCell>
                      <TableCell>
                        <Typography
                          variant="caption"
                          color="text.secondary"
                          sx={{
                            display: 'block',
                            maxWidth: 150,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                          title={release.backupDir}
                        >
                          {release.backupDir || '—'}
                        </Typography>
                      </TableCell>
                      <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                        <Button
                          size="small"
                          sx={{ minWidth: 0, px: 1 }}
                          startIcon={<VisibilityIcon fontSize="small" />}
                          onClick={() => setDetailTarget(release)}
                        >
                          详情
                        </Button>
                        {isAdmin ? (
                          <Button
                            size="small"
                            color="error"
                            sx={{ minWidth: 0, px: 1 }}
                            startIcon={<RestoreIcon fontSize="small" />}
                            onClick={() => setRollbackTarget(release)}
                          >
                            回滚
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          </LoadingState>
        </CardContent>
      </Card>

      {/* 发布详情 */}
      <Dialog open={Boolean(detailTarget)} onClose={() => setDetailTarget(null)} fullWidth maxWidth="md">
        <DialogTitle>发布详情 #{detailTarget?.id}</DialogTitle>
        <DialogContent>
          {detailTarget ? (
            <Stack spacing={1.5} sx={{ mt: 1 }}>
              <Stack direction="row" spacing={2} sx={{ flexWrap: 'wrap', gap: 1 }}>
                <Typography variant="caption" color="text.secondary">
                  发布时间：{formatDateTime(detailTarget.createdAt)}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  操作者：{detailTarget.actorName || (detailTarget.actorId ? `#${detailTarget.actorId}` : '—')}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  备份目录：{detailTarget.backupDir || '—'}
                </Typography>
              </Stack>
              {detailTarget.note ? (
                <Typography variant="caption" color="text.secondary">
                  备注：{detailTarget.note}
                </Typography>
              ) : null}
              <Divider />
              <Box>
                <Typography variant="subtitle2" sx={{ mb: 0.75 }}>
                  涉及类别
                </Typography>
                <Stack direction="row" spacing={0.5} sx={{ flexWrap: 'wrap', gap: 0.5 }}>
                  {detailTarget.kinds.map((kind) => (
                    <Chip key={kind} size="small" variant="outlined" label={contentKindLabel(kind)} />
                  ))}
                  {detailTarget.kinds.length === 0 ? (
                    <Typography variant="caption" color="text.secondary">
                      —
                    </Typography>
                  ) : null}
                </Stack>
              </Box>
              <Box>
                <Typography variant="subtitle2" sx={{ mb: 0.75 }}>
                  写入文件（{detailTarget.files.length} 个）
                </Typography>
                <Stack spacing={0.5}>
                  {detailTarget.files.length === 0 ? (
                    <Typography variant="caption" color="text.secondary">
                      —
                    </Typography>
                  ) : (
                    detailTarget.files.map((file) => (
                      <Stack key={file.file} direction="row" spacing={1} alignItems="center" sx={{ flexWrap: 'wrap' }}>
                        <Chip size="small" label={file.file} />
                        {file.sha256 ? (
                          <Typography
                            variant="caption"
                            sx={{ color: 'rgba(255,255,255,0.45)', fontFamily: 'ui-monospace, Menlo, monospace' }}
                          >
                            sha256 {shortSha(file.sha256)}
                          </Typography>
                        ) : null}
                        {typeof file.size === 'number' ? (
                          <Typography variant="caption" color="text.secondary">
                            {file.size} B
                          </Typography>
                        ) : null}
                      </Stack>
                    ))
                  )}
                </Stack>
              </Box>
              {detailTarget.before || detailTarget.after ? (
                <>
                  <Box>
                    <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                      发布前快照（before）
                    </Typography>
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.75 }}>
                      顶层字段：{payloadSummary(detailTarget.before)}
                    </Typography>
                    <JsonPreview value={detailTarget.before ?? {}} />
                  </Box>
                  <Box>
                    <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                      发布后快照（after）
                    </Typography>
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.75 }}>
                      顶层字段：{payloadSummary(detailTarget.after)}
                    </Typography>
                    <JsonPreview value={detailTarget.after ?? {}} />
                  </Box>
                </>
              ) : (
                <Alert severity="info" sx={{ py: 0.5 }}>
                  当前发布记录未返回发布前/后快照（列表接口只返回文件摘要）。回滚按该记录发布前的文件备份执行，仍可正常使用。
                </Alert>
              )}
            </Stack>
          ) : null}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDetailTarget(null)}>关闭</Button>
          {detailTarget && isAdmin ? (
            <Button
              color="error"
              variant="contained"
              startIcon={<RestoreIcon />}
              onClick={() => {
                setRollbackTarget(detailTarget);
                setDetailTarget(null);
              }}
            >
              回滚到此次发布之前
            </Button>
          ) : null}
        </DialogActions>
      </Dialog>

      {/* 回滚二次确认 */}
      <Dialog
        open={Boolean(rollbackTarget)}
        onClose={() => (rolling ? undefined : setRollbackTarget(null))}
        fullWidth
        maxWidth="sm"
      >
        <DialogTitle>回滚确认</DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ whiteSpace: 'pre-wrap' }}>
            将把站点回滚到发布 #{rollbackTarget?.id}（{formatDateTime(rollbackTarget?.createdAt)}）之前的状态：
            {'\n'}1. 后端先把 DB 内容恢复为该次发布之前的快照；
            {'\n'}2. 再写回站点 data/*.json（写前会再备份一次）；
            {'\n'}3. 回滚本身会记录一条新的发布记录。
            {'\n\n'}确 定 要 回 滚 吗？
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRollbackTarget(null)} disabled={rolling}>
            取消
          </Button>
          <Button
            color="error"
            variant="contained"
            startIcon={rolling ? <CircularProgress size={14} color="inherit" /> : <RestoreIcon />}
            onClick={() => void doRollback()}
            disabled={rolling}
          >
            {rolling ? '回滚中…' : '确认回滚'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
