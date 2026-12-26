/**
 * 复制前重复风险提示：列出当前患者历史中相似度 >= 80% 的病历。
 */
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import type { RecordSimilarityMatch } from '../types';

function matchDate(item: RecordSimilarityMatch): string {
  return item.recordDate || (item.createdAt ? item.createdAt.slice(0, 10) : '—');
}

export default function RecordSimilarityDialog({
  open,
  matches,
  onCancel,
  onCopy,
}: {
  open: boolean;
  matches: RecordSimilarityMatch[];
  onCancel: () => void;
  onCopy: () => void;
}) {
  return (
    <Dialog open={open} onClose={onCancel} maxWidth="sm" fullWidth aria-labelledby="similarity-title">
      <DialogTitle id="similarity-title">内容重复风险</DialogTitle>
      <DialogContent dividers>
        <Alert severity="warning" sx={{ mb: 1.5 }}>
          本次内容与以下历史病历相似度达到 80% 以上。内容已自动保存到历史，请确认是否仍然复制。
        </Alert>
        <Stack spacing={1} sx={{ maxHeight: '40vh', overflow: 'auto', pr: 0.5 }}>
          {matches.map((item) => (
            <Box
              key={item.id}
              sx={{
                p: 1.25,
                borderRadius: '10px',
                border: '1px solid',
                borderColor: 'rgba(255,183,77,0.3)',
                bgcolor: 'rgba(255,183,77,0.06)',
              }}
            >
              <Stack direction="row" spacing={1} alignItems="center" useFlexGap flexWrap="wrap">
                <Typography variant="body2" sx={{ fontWeight: 700 }}>
                  相似度 {item.similarity}%
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  编号 {item.seqNo ?? '—'} · 日期 {matchDate(item)}
                </Typography>
                {item.diagnosis ? (
                  <Typography variant="caption" color="text.secondary">
                    {item.diagnosis}
                  </Typography>
                ) : null}
              </Stack>
            </Box>
          ))}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel}>取消</Button>
        <Button variant="contained" startIcon={<ContentCopyIcon />} onClick={onCopy}>
          仍然复制
        </Button>
      </DialogActions>
    </Dialog>
  );
}
