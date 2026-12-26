/**
 * 单份「重新生成」对比弹窗：左=上一次生成，右=本次生成，顶部显示相似度。
 * 相似度算法见 utils/similarity.ts（归一化去空白/标点后字符级 Levenshtein）。
 */
import { useMemo } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Grid from '@mui/material/Grid';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import { similarityPercent } from '../utils/similarity';

export interface RecordCompareDialogProps {
  open: boolean;
  /** 点击「重新生成」前编辑区里的正文 */
  previous: string;
  /** 本次生成返回的正文 */
  current: string;
  onClose: () => void;
  /** 一键复制本次生成内容（由页面负责保存与重复检测） */
  onCopy?: (text: string) => void;
}

/** 单栏正文展示盒（只读、保留换行、内容超长可滚动） */
function CompareColumn({ title, text }: { title: string; text: string }) {
  return (
    <Box
      sx={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: 2,
        bgcolor: 'rgba(255,255,255,0.03)',
        overflow: 'hidden',
      }}
    >
      <Box
        sx={{
          px: 1.5,
          py: 1,
          borderBottom: '1px solid',
          borderColor: 'divider',
          bgcolor: 'rgba(216,180,106,0.14)',
        }}
      >
        <Typography variant="subtitle2">{title}</Typography>
      </Box>
      <Box
        sx={{
          p: 1.5,
          flexGrow: 1,
          maxHeight: '52vh',
          overflow: 'auto',
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
          fontSize: 14,
          lineHeight: 1.8,
          color: text ? 'text.primary' : 'text.disabled',
        }}
      >
        {text || '（无内容）'}
      </Box>
    </Box>
  );
}

export default function RecordCompareDialog({ open, previous, current, onClose, onCopy }: RecordCompareDialogProps) {
  const similarity = useMemo(() => similarityPercent(previous, current), [previous, current]);
  const highSimilarity = similarity >= 90;

  return (
    <Dialog open={open} onClose={onClose} maxWidth="lg" fullWidth aria-labelledby="record-compare-title">
      <DialogTitle id="record-compare-title">重新生成对比</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={1.5}>
          <Stack direction="row" spacing={1} alignItems="center" useFlexGap flexWrap="wrap">
            <Typography variant="body2" color="text.secondary">
              左为上一次生成、右为本次生成（相似度按正文归一化后的字符编辑距离计算）
            </Typography>
            <Chip
              size="small"
              color={highSimilarity ? 'warning' : 'success'}
              label={`相似度 ${similarity}%`}
              aria-label={`相似度 ${similarity}%`}
            />
            {highSimilarity ? (
              <Typography variant="caption" color="warning.main">
                与上一次高度相似，如不希望内容重复可再次生成或手动修改
              </Typography>
            ) : null}
          </Stack>

          <Grid container spacing={2}>
            <Grid item xs={12} md={6}>
              <CompareColumn title="上一次生成" text={previous} />
            </Grid>
            <Grid item xs={12} md={6}>
              <CompareColumn title="本次生成" text={current} />
            </Grid>
          </Grid>

          <Alert severity="warning" icon={false} sx={{ py: 0.25 }}>
            <Typography variant="caption">AI 生成内容为模拟病历，须由医师审核后使用；相似度仅供参考。</Typography>
          </Alert>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} autoFocus>
          关闭
        </Button>
        {onCopy ? (
          <Button
            variant="contained"
            startIcon={<ContentCopyIcon />}
            disabled={!current.trim()}
            onClick={() => onCopy(current)}
          >
            一键复制
          </Button>
        ) : null}
      </DialogActions>
    </Dialog>
  );
}
