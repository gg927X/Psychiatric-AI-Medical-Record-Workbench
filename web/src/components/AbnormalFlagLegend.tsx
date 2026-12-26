/**
 * 异常标记图例 + 标记工具函数（H/L/N → 红↑/蓝↓/常规）。
 * 常驻说明，保证「H→红↑、L→蓝↓」的配色约定一目了然。
 *
 * 配色说明：深色玻璃底上不能再用 #dc2626 / #2563eb（对比度不足），
 * 统一提亮一档，同时保证与「红=偏高、蓝=偏低」的临床习惯一致。
 */
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

export const FLAG_HIGH_COLOR = '#ff7b7b';
export const FLAG_LOW_COLOR = '#6cb6ff';
/** 阈值：H/L 填充底（玻璃质感，透出背景） */
export const FLAG_HIGH_BG = 'rgba(255,107,107,0.22)';
export const FLAG_LOW_BG = 'rgba(108,182,255,0.22)';

/** 标记 → 颜色 */
export function flagColor(flag?: string | null): string {
  if (flag === 'H') return FLAG_HIGH_COLOR;
  if (flag === 'L') return FLAG_LOW_COLOR;
  return 'inherit';
}

/** 标记 → 符号 */
export function flagSymbol(flag?: string | null): string {
  if (flag === 'H') return '↑';
  if (flag === 'L') return '↓';
  return '';
}

/** 标记 → 中文说明 */
export function flagLabel(flag?: string | null): string {
  if (flag === 'H') return '偏高';
  if (flag === 'L') return '偏低';
  return '正常';
}

export default function AbnormalFlagLegend() {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap' }}>
      <Typography variant="body2" color="text.secondary">
        异常标记图例：
      </Typography>
      <Stack direction="row" spacing={1} alignItems="center">
        <Chip
          size="small"
          label="↑ 偏高"
          sx={{
            color: FLAG_HIGH_COLOR,
            bgcolor: FLAG_HIGH_BG,
            borderColor: 'rgba(255,107,107,0.55)',
            fontWeight: 600,
          }}
        />
        <Chip
          size="small"
          label="↓ 偏低"
          sx={{
            color: FLAG_LOW_COLOR,
            bgcolor: FLAG_LOW_BG,
            borderColor: 'rgba(108,182,255,0.55)',
            fontWeight: 600,
          }}
        />
        <Chip size="small" variant="outlined" label="正常（无标记）" />
        <Typography variant="caption" color="text.secondary">
          未标注时按参考区间自动判定
        </Typography>
      </Stack>
    </Box>
  );
}
