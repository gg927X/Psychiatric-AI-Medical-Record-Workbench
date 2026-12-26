/**
 * 现病史改写差异对照：
 * 左侧原文（被改写/替换的片段标红），右侧改写结果（新增/调整的片段标金）。
 * 只读展示，不修改内容；编辑改写结果在「编辑结果」页签中进行。
 */
import { useMemo } from 'react';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { diffText } from '../utils/textDiff';

const ORIGINAL_MARK = {
  bgcolor: 'rgba(255,107,107,0.22)',
  color: '#ffb7b7',
  borderBottom: '1px dashed rgba(255,140,140,0.75)',
};
const RESULT_MARK = {
  bgcolor: 'rgba(216,180,106,0.30)',
  color: '#ffe8b8',
  borderBottom: '1px dashed rgba(240,210,140,0.8)',
};

export default function TextDiffView({
  original,
  rewritten,
}: {
  original: string;
  rewritten: string;
}) {
  const segments = useMemo(() => diffText(original, rewritten), [original, rewritten]);
  const changed = segments.some((s) => s.type !== 'equal');
  const originalSegs = segments.filter((s) => s.type !== 'added');
  const resultSegs = segments.filter((s) => s.type !== 'removed');

  const sideBox = {
    border: '1px solid',
    borderColor: 'divider',
    borderRadius: 1.5,
    p: 1.5,
    bgcolor: 'rgba(255,255,255,0.015)',
    fontFamily: 'inherit',
    fontSize: 13,
    lineHeight: 1.9,
    color: 'text.primary',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  } as const;

  return (
    <Stack spacing={1.25}>
      <Stack direction="row" spacing={1.5} alignItems="center" useFlexGap flexWrap="wrap">
        <Typography variant="caption" color="text.secondary">
          差异高亮：
        </Typography>
        <Typography variant="caption" sx={{ px: 0.75, borderRadius: 0.75, ...ORIGINAL_MARK }}>
          原文中被改写 / 替换
        </Typography>
        <Typography variant="caption" sx={{ px: 0.75, borderRadius: 0.75, ...RESULT_MARK }}>
          改写结果中新增 / 调整
        </Typography>
        {!changed ? (
          <Typography variant="caption" color="text.secondary">
            · 本文与原文一致（原文可能已经较规范）
          </Typography>
        ) : null}
      </Stack>

      <Box>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5, fontWeight: 600 }}>
          原文
        </Typography>
        <Box component="div" sx={sideBox} data-testid="diff-original">
          {originalSegs.map((seg, index) => (
            <Box
              component="mark"
              key={`o-${index}`}
              sx={seg.type === 'removed' ? { ...ORIGINAL_MARK, px: '1px', borderRadius: '3px', bgcolor: ORIGINAL_MARK.bgcolor } : { bgcolor: 'transparent', color: 'inherit' }}
            >
              {seg.text}
            </Box>
          ))}
        </Box>
      </Box>

      <Box>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5, fontWeight: 600 }}>
          改写结果
        </Typography>
        <Box component="div" sx={sideBox} data-testid="diff-rewritten">
          {resultSegs.map((seg, index) => (
            <Box
              component="mark"
              key={`r-${index}`}
              sx={seg.type === 'added' ? { ...RESULT_MARK, px: '1px', borderRadius: '3px', bgcolor: RESULT_MARK.bgcolor } : { bgcolor: 'transparent', color: 'inherit' }}
            >
              {seg.text}
            </Box>
          ))}
        </Box>
      </Box>
    </Stack>
  );
}
