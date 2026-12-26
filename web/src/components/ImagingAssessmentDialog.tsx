/**
 * 影像综合评估弹窗。
 *
 * 交互约定（PRD §6.3）：
 *  - 底部免责条与操作按钮**固定**（DialogActions 不随内容滚动），医生滚到哪都能看到合规提示；
 *  - 分析中忽略一切关闭请求（`useDialogCloseGuard({ busy })`）——结果其实已归档，
 *    但当场关掉会让医生以为没生成，进而重复消耗额度；
 *  - 失败保留错误原文 + 「重试」，不清空已选范围；
 *  - 模型返回非 JSON 时降级为纯文本展示（绝不因为格式问题丢结果）。
 */
import { useCallback, useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import LinearProgress from '@mui/material/LinearProgress';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import RefreshIcon from '@mui/icons-material/Refresh';
import { analysesApi } from '../api/analyses';
import { notify } from '../api/notify';
import { useDialogCloseGuard } from '../hooks/useDialogCloseGuard';
import ImagingAnalysisSections from './ImagingAnalysisSections';
import { IMAGING_DISCLAIMER, buildImagingFallbackText, buildImagingPlainText } from '../utils/imagingText';
import type { ImagingAnalysisResult } from '../types';

export interface ImagingAssessmentDialogProps {
  open: boolean;
  onClose: () => void;
  patientId: number;
  /** 参与评估的报告 id（单选范围由页面控制） */
  reportIds: number[];
  /** 范围文案，如「基于 8 份报告（2026-08-12 ~ 2026-09-09）」 */
  rangeText: string;
  /** 点击「来源报告 #id」时跳回该份报告 */
  onJumpReport?: (reportId: number) => void;
}

export default function ImagingAssessmentDialog({
  open,
  onClose,
  patientId,
  reportIds,
  rangeText,
  onJumpReport,
}: ImagingAssessmentDialogProps) {
  const [analyzing, setAnalyzing] = useState(false);
  const [result, setResult] = useState<ImagingAnalysisResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const requestClose = useDialogCloseGuard({
    dirty: false,
    busy: analyzing,
    onClose,
    message: '分析尚未完成，确定关闭吗？',
  });

  /** 发起综合评估（打开弹窗时自动执行一次；失败后由「重试」按钮再次调用） */
  const run = useCallback(async () => {
    if (!reportIds.length) {
      setError('请先勾选至少 1 份影像报告');
      return;
    }
    setAnalyzing(true);
    setError(null);
    setResult(null);
    try {
      const res = await analysesApi.summarizeImaging(patientId, reportIds);
      setResult(res);
      notify(res.mock ? '综合评估完成（Mock 模式）' : '综合评估完成', 'success');
    } catch (err) {
      const e = err as { message?: string };
      // 5120（所选报告均无正文）/ 3001~3006 / 6001 由拦截器统一 toast，这里保留原文供重试参考
      setError(e?.message || '分析失败，请重试');
    } finally {
      setAnalyzing(false);
    }
  }, [patientId, reportIds]);

  // 打开弹窗（或勾选范围变化）时自动跑一次；关闭时清空上一次结果，避免串档
  const reportKey = reportIds.join(',');
  useEffect(() => {
    if (!open) {
      setResult(null);
      setError(null);
      setAnalyzing(false);
      return;
    }
    run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, reportKey]);

  async function handleCopy() {
    if (!result) return;
    // 结构可解析就导出结构化全文；不可解析则导出原文（绝不让医生"带不走"结果）
    const text = result.result
      ? buildImagingPlainText(result.result, {
          modelName: result.modelName,
          createdAt: result.createdAt,
        })
      : buildImagingFallbackText(result.resultText, {
          modelName: result.modelName,
          createdAt: result.createdAt,
          parseWarning: result.parseWarning,
        });
    try {
      await navigator.clipboard.writeText(text);
      notify('已复制全文（纯文本，可直接粘贴进病程记录）', 'success');
    } catch {
      notify('复制失败，请手动选择文本复制', 'error');
    }
  }

  return (
    <Dialog open={open} onClose={requestClose} maxWidth="md" fullWidth scroll="paper">
      <DialogTitle>AI 影像综合评估</DialogTitle>

      <DialogContent dividers>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1.5 }}>
          {rangeText}
          {result ? ` · ${result.modelName} · ${result.createdAt}` : ''}
        </Typography>

        {analyzing ? (
          <Box sx={{ py: 5, textAlign: 'center' }}>
            <LinearProgress sx={{ mb: 3 }} />
            <CircularProgress size={28} />
            <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
              {rangeText}，正在进行归纳，预计 10–30 秒…
            </Typography>
          </Box>
        ) : null}

        {!analyzing && error ? (
          <Alert
            severity="error"
            action={
              <Button color="inherit" size="small" startIcon={<RefreshIcon />} onClick={run}>
                重试
              </Button>
            }
          >
            {error}
          </Alert>
        ) : null}

        {!analyzing && !error && result ? (
          <Stack spacing={1.5}>
            {result.parseWarning ? (
              <Alert severity="warning" icon={false}>
                {result.parseWarning}
              </Alert>
            ) : null}
            {result.result ? (
              <ImagingAnalysisSections result={result.result} onJumpReport={onJumpReport} />
            ) : (
              // 降级：模型没给出可解析的 JSON，按纯文本原样展示（绝不丢结果）
              <Typography
                component="div"
                variant="body2"
                sx={{ whiteSpace: 'pre-wrap', lineHeight: 1.9 }}
              >
                {result.resultText}
              </Typography>
            )}
          </Stack>
        ) : null}
      </DialogContent>

      <DialogActions sx={{ px: 2, py: 1.25, gap: 1, flexWrap: 'wrap' }}>
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ flexGrow: 1, minWidth: 200, display: 'flex', alignItems: 'center', gap: 0.5 }}
        >
          ⚠ {IMAGING_DISCLAIMER}
        </Typography>
        <Button
          variant="outlined"
          startIcon={<ContentCopyIcon />}
          onClick={handleCopy}
          disabled={!result}
        >
          复制全文
        </Button>
        <Button onClick={() => requestClose()} disabled={analyzing}>
          关闭
        </Button>
      </DialogActions>
    </Dialog>
  );
}
