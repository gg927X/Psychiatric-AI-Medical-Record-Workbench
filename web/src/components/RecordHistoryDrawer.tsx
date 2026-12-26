/**
 * 历史病历 Drawer：右侧半屏展示，按日期/编号倒序，正文完整显示，单条复制。
 */
import { useEffect, useMemo, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import CloseIcon from '@mui/icons-material/Close';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import { recordsApi } from '../api/records';
import { notify } from '../api/notify';
import { copyText } from '../utils/clipboard';
import { isPresentIllnessRewriteRecord, recordSequenceLabel } from '../utils/recordHistory';
import type { MedicalRecord, MedicalRecordBrief } from '../types';

function recordDate(rec: MedicalRecord): string {
  return rec.recordDate || rec.createdAt?.slice(0, 10) || '';
}

/** 历史病历只展示第一个诊断，避免长诊断挤压右侧操作按钮 */
function firstDiagnosis(diagnosis: string | null): string {
  return (
    String(diagnosis ?? '')
      .split(/[、,，;；/|｜\n\r]+/)
      .map((item) => item.trim())
      .filter(Boolean)[0] || ''
  );
}

export default function RecordHistoryDrawer({
  open,
  onClose,
  records,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  records: MedicalRecordBrief[];
  onChanged?: () => void;
}) {
  const [details, setDetails] = useState<MedicalRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<MedicalRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!open || records.length === 0) {
      setDetails([]);
      return;
    }
    let alive = true;
    setLoading(true);
    Promise.all(records.map((item) => recordsApi.detail(item.id)))
      .then((list) => {
        if (alive) setDetails(list);
      })
      .catch(() => {
        if (alive) setDetails([]);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, records]);

  /** 最近日期优先；同日期按编号倒序，从最近日期的最大编号开始 */
  const sorted = useMemo(
    () =>
      details.slice().sort((a, b) => {
        const byDate = recordDate(b).localeCompare(recordDate(a));
        if (byDate !== 0) return byDate;
        const sa = typeof a.seqNo === 'number' ? a.seqNo : 0;
        const sb = typeof b.seqNo === 'number' ? b.seqNo : 0;
        if (sa !== sb) return sb - sa;
        return b.id - a.id;
      }),
    [details],
  );

  async function handleDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await recordsApi.remove(deleteTarget.id);
      setDetails((prev) => prev.filter((item) => item.id !== deleteTarget.id));
      setDeleteTarget(null);
      notify('历史病历已删除', 'success');
      onChanged?.();
    } catch {
      /* 已由 axios 拦截器提示 */
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <Drawer
        anchor="right"
        open={open}
        onClose={onClose}
        PaperProps={{
          sx: { width: { xs: '100%', md: '50vw' }, minWidth: { md: 520 }, maxWidth: { md: 760 } },
        }}
      >
      <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            px: 2.5,
            py: 1.5,
            borderBottom: '1px solid',
            borderColor: 'divider',
          }}
        >
          <Box>
            <Typography variant="h6">历史病历</Typography>
            <Typography variant="caption" color="text.secondary">
              按最近日期与编号倒序展示，正文完整可复制
            </Typography>
          </Box>
          <IconButton aria-label="关闭历史病历" onClick={onClose}>
            <CloseIcon />
          </IconButton>
        </Box>

        <Box sx={{ flexGrow: 1, overflow: 'auto', p: 2 }}>
          {loading ? (
            <Stack alignItems="center" justifyContent="center" sx={{ py: 8 }} spacing={1}>
              <CircularProgress size={22} />
              <Typography variant="caption" color="text.secondary">
                正在加载病历正文…
              </Typography>
            </Stack>
          ) : sorted.length === 0 ? (
            <Typography variant="body2" color="text.secondary" sx={{ py: 4, textAlign: 'center' }}>
              暂无历史病历
            </Typography>
          ) : (
            <Stack spacing={1.5}>
              {sorted.map((item) => (
                <Box
                  key={item.id}
                  sx={{
                    border: '1px solid',
                    borderColor: 'divider',
                    borderRadius: '10px',
                    p: 1.5,
                    bgcolor: 'rgba(255,255,255,0.02)',
                  }}
                >
                  <Stack
                    direction="row"
                    alignItems="center"
                    justifyContent="space-between"
                    spacing={1}
                    sx={{ mb: 1 }}
                  >
                    <Stack direction="row" spacing={0.75} alignItems="center" useFlexGap flexWrap="wrap">
                      {isPresentIllnessRewriteRecord(item) ? (
                        <Chip
                          size="small"
                          color="secondary"
                          variant="outlined"
                          label="入院记录 · 现病史改写"
                        />
                      ) : null}
                      {recordSequenceLabel(item) ? (
                        <Chip size="small" color="primary" variant="outlined" label={recordSequenceLabel(item)} />
                      ) : null}
                      {firstDiagnosis(item.diagnosis) ? (
                        <Chip
                          size="small"
                          variant="outlined"
                          label={firstDiagnosis(item.diagnosis)}
                          sx={{
                            maxWidth: 220,
                            '& .MuiChip-label': {
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            },
                          }}
                        />
                      ) : null}
                    </Stack>
                    <Stack direction="row" spacing={0.5} alignItems="center" sx={{ flexShrink: 0 }}>
                      <Button
                        size="small"
                        startIcon={<ContentCopyIcon fontSize="small" />}
                        onClick={() => void copyText(item.content)}
                        sx={{ whiteSpace: 'nowrap' }}
                      >
                        复制正文
                      </Button>
                      <Button
                        size="small"
                        color="error"
                        startIcon={<DeleteOutlineIcon fontSize="small" />}
                        onClick={() => setDeleteTarget(item)}
                        sx={{ whiteSpace: 'nowrap' }}
                      >
                        删除
                      </Button>
                    </Stack>
                  </Stack>
                  <Box
                    component="pre"
                    sx={{
                      m: 0,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      fontFamily: 'inherit',
                      fontSize: 13,
                      lineHeight: 1.8,
                      color: 'text.primary',
                    }}
                  >
                    {item.content}
                  </Box>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
                    保存于 {item.createdAt}
                  </Typography>
                </Box>
              ))}
            </Stack>
          )}
        </Box>
      </Box>
      </Drawer>

      <Dialog open={deleteTarget !== null} onClose={() => !deleting && setDeleteTarget(null)} maxWidth="xs" fullWidth>
        <DialogTitle>删除历史病历</DialogTitle>
        <DialogContent>
          <Typography variant="body2" sx={{ color: 'text.secondary', lineHeight: 1.8 }}>
            {deleteTarget
              ? `确定删除「${recordSequenceLabel(deleteTarget) || deleteTarget.createdAt}」这份病历？删除后不可恢复。`
              : ''}
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteTarget(null)} disabled={deleting}>
            取消
          </Button>
          <Button variant="contained" color="error" onClick={() => void handleDelete()} disabled={deleting}>
            {deleting ? '删除中…' : '确认删除'}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
