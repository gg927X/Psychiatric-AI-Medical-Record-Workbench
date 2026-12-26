/**
 * 批量生成结果中的单份卡片（纯展示 + 受控回调，状态由 RecordBatchPanel 持有）。
 * - 标题「编号 X · YYYY-MM-DD」；
 * - 成功项正文可编辑、可复制、可勾选保存；
 * - 失败项显示失败原因、不可勾选、不可保存。
 */
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Checkbox from '@mui/material/Checkbox';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import type { BatchRecordItem } from '../types';

/** 前端持有的单份草稿（把成功/失败两种后端项拉平成一种可编辑结构） */
export interface BatchRecordDraft {
  seqNo: number;
  recordDate: string;
  status: 'ok' | 'failed';
  /** 当前编辑区正文（失败项为空串） */
  content: string;
  /** 模型原始返回（保存时作为 contentRaw；编辑后仍保留原始值） */
  raw: string | null;
  templateVersion: string | null;
  modelName: string | null;
  mock: boolean;
  error: { code: number; message: string } | null;
  /** 已保存到历史（保存后锁定编辑与勾选） */
  saved: boolean;
}

/** 后端批量项 → 前端草稿 */
export function draftFromBatchItem(item: BatchRecordItem): BatchRecordDraft {
  if (item.status === 'failed') {
    return {
      seqNo: item.seqNo,
      recordDate: item.recordDate,
      status: 'failed',
      content: '',
      raw: null,
      templateVersion: null,
      modelName: null,
      mock: false,
      error: item.error,
      saved: false,
    };
  }
  return {
    seqNo: item.seqNo,
    recordDate: item.recordDate,
    status: 'ok',
    content: item.content,
    raw: item.raw,
    templateVersion: item.templateVersion,
    modelName: item.modelName,
    mock: item.mock,
    error: null,
    saved: false,
  };
}

export interface RecordBatchCardProps {
  draft: BatchRecordDraft;
  checked: boolean;
  /** 勾选后与其它选中病历的相似匹配（≥80%） */
  similarMatches?: Array<{ seqNo: number; similarity: number }>;
  /** 批量生成/保存中：禁止编辑与勾选 */
  disabled?: boolean;
  onCheck: (checked: boolean) => void;
  onChangeContent: (content: string) => void;
  onCopy: () => void;
}

export default function RecordBatchCard({
  draft,
  checked,
  similarMatches = [],
  disabled = false,
  onCheck,
  onChangeContent,
  onCopy,
}: RecordBatchCardProps) {
  const failed = draft.status === 'failed';
  const checkable = !failed && !draft.saved && !disabled;
  const hasSimilar = similarMatches.length > 0;
  const visibleSimilarMatches = similarMatches.slice(0, 3);
  const hiddenSimilarCount = similarMatches.length - visibleSimilarMatches.length;

  return (
    <Card
      variant="outlined"
      sx={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        borderColor: failed ? 'rgba(255,107,107,0.45)' : hasSimilar ? 'warning.main' : undefined,
        bgcolor: hasSimilar ? 'rgba(245,190,120,0.045)' : undefined,
        boxShadow: hasSimilar ? '0 0 0 1px rgba(245,190,120,0.35)' : undefined,
      }}
    >
      <CardContent sx={{ p: 1.5, display: 'flex', flexDirection: 'column', height: '100%' }}>
        <Stack direction="row" spacing={0.75} alignItems="center" useFlexGap flexWrap="wrap">
          <Tooltip
            title={
              failed
                ? '生成失败项不可保存'
                : draft.saved
                  ? '已保存到历史'
                  : disabled
                    ? '生成/保存中，暂不可勾选'
                    : '勾选后点「保存选中」'
            }
          >
            <span>
              <Checkbox
                size="small"
                checked={checked}
                disabled={!checkable}
                onChange={(e) => onCheck(e.target.checked)}
                inputProps={{ 'aria-label': `选择编号 ${draft.seqNo}` }}
                sx={{ p: 0.25 }}
              />
            </span>
          </Tooltip>
          <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
            编号 {draft.seqNo} · {draft.recordDate || '（无日期）'}
          </Typography>
          <Box sx={{ flexGrow: 1 }} />
          {failed ? <Chip size="small" color="error" label="生成失败" /> : null}
          {draft.saved ? <Chip size="small" color="success" label="已保存" /> : null}
          {draft.mock ? <Chip size="small" variant="outlined" label="Mock" /> : null}
          {draft.templateVersion ? (
            <Chip size="small" variant="outlined" label={`模板 ${draft.templateVersion}`} />
          ) : null}
          <Tooltip title="复制正文">
            <span>
              <IconButton
                size="small"
                onClick={onCopy}
                disabled={!draft.content}
                aria-label={`复制编号 ${draft.seqNo} 的正文`}
              >
                <ContentCopyIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
        </Stack>

        {hasSimilar ? (
          <Stack direction="row" spacing={0.5} useFlexGap flexWrap="wrap" sx={{ mt: 0.75 }}>
            {visibleSimilarMatches.map((match) => (
              <Tooltip
                key={match.seqNo}
                title={`与编号 ${match.seqNo} 的正文相似度 ${match.similarity}%，请人工核对`}
              >
                <Chip
                  size="small"
                  color="warning"
                  variant="outlined"
                  label={`疑似相似 ${match.similarity}% · 编号 ${match.seqNo}`}
                  sx={{ height: 22 }}
                />
              </Tooltip>
            ))}
            {hiddenSimilarCount > 0 ? (
              <Tooltip title={similarMatches.map((match) => `编号 ${match.seqNo}：${match.similarity}%`).join('；')}>
                <Chip
                  size="small"
                  color="warning"
                  label={`另有 ${hiddenSimilarCount} 组`}
                  sx={{ height: 22 }}
                />
              </Tooltip>
            ) : null}
          </Stack>
        ) : null}

        {failed ? (
          <Alert severity="error" sx={{ mt: 1, py: 0.25 }} icon={false}>
            <Typography variant="caption" component="span">
              失败原因：{draft.error && draft.error.message ? draft.error.message : '生成失败'}
            </Typography>
            {draft.error && draft.error.code ? (
              <Typography variant="caption" color="text.secondary" component="span" sx={{ ml: 1 }}>
                （code {draft.error.code}）
              </Typography>
            ) : null}
          </Alert>
        ) : (
          <TextField
            value={draft.content}
            onChange={(e) => onChangeContent(e.target.value)}
            placeholder="病历正文"
            multiline
            fullWidth
            minRows={5}
            maxRows={14}
            sx={{ mt: 1, flexGrow: 1 }}
            InputProps={{
              sx: {
                alignItems: 'flex-start',
                '& textarea': { lineHeight: 1.8, fontSize: 14 },
              },
            }}
            inputProps={{ 'aria-label': `编号 ${draft.seqNo} 的病历正文` }}
            disabled={disabled || draft.saved}
          />
        )}

        <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mt: 0.75 }}>
          <Typography variant="caption" color="text.secondary">
            {failed ? '该项未生成，可在下方重新批量生成' : `字数：${draft.content.length}`}
          </Typography>
          {draft.modelName ? (
            <Typography variant="caption" color="text.secondary">
              {draft.modelName}
            </Typography>
          ) : null}
        </Stack>
      </CardContent>
    </Card>
  );
}
