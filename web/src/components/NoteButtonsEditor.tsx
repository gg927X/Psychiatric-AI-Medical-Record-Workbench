/**
 * 提示管理 · 结构化按钮编辑器。
 *
 * 按钮发布到 notes.json 的 buttons 字段，由主站 app.js 渲染；
 * 不把按钮塞进正文 HTML，避免后台只能改一大段 HTML。
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AddIcon from '@mui/icons-material/Add';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import type { SiteNoteButton } from '../types';

export const NOTE_BUTTON_COLORS = [
  { value: 'blue', label: '蓝色' },
  { value: 'red', label: '红色' },
  { value: 'orange', label: '橙色' },
  { value: 'yellow', label: '黄色' },
  { value: 'green', label: '绿色' },
  { value: 'cyan', label: '青色' },
];

export const MAX_NOTE_BUTTONS = 30;

/** 前端预校验（后端还会再按 URL 白名单校验一次） */
export function validateNoteButtons(buttons: SiteNoteButton[]): string | null {
  if (buttons.length > MAX_NOTE_BUTTONS) return `按钮最多 ${MAX_NOTE_BUTTONS} 个`;
  for (let i = 0; i < buttons.length; i += 1) {
    const b = buttons[i];
    if (!String(b.label || '').trim()) return `第 ${i + 1} 个按钮缺少文字`;
    const url = String(b.url || '').trim();
    if (!url) return `第 ${i + 1} 个按钮缺少链接`;
    if (/^\s*(javascript|vbscript|data)\s*:/i.test(url) || url.includes('..')) {
      return `第 ${i + 1} 个按钮链接不合法`;
    }
  }
  return null;
}

interface Props {
  buttons: SiteNoteButton[];
  onChange: (next: SiteNoteButton[]) => void;
  disabled?: boolean;
}

export default function NoteButtonsEditor({ buttons, onChange, disabled = false }: Props) {
  function update(index: number, patch: Partial<SiteNoteButton>) {
    onChange(buttons.map((b, i) => (i === index ? { ...b, ...patch } : b)));
  }

  function move(index: number, delta: number) {
    const target = index + delta;
    if (target < 0 || target >= buttons.length) return;
    const next = buttons.slice();
    const tmp = next[index];
    next[index] = next[target];
    next[target] = tmp;
    onChange(next);
  }

  function add() {
    if (buttons.length >= MAX_NOTE_BUTTONS) return;
    onChange([...buttons, { label: '', url: '', color: 'blue' }]);
  }

  function remove(index: number) {
    onChange(buttons.filter((_, i) => i !== index));
  }

  return (
    <Box>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.75 }}>
        按钮（可选，显示在正文上方；支持蓝/红/橙/黄/绿/青六种颜色）
      </Typography>
      <Stack spacing={1}>
        {buttons.length === 0 ? (
          <Typography variant="caption" color="text.secondary">
            暂无按钮，点击下方「新增按钮」添加。
          </Typography>
        ) : null}
        {buttons.map((button, index) => (
          <Stack
            key={index}
            direction={{ xs: 'column', md: 'row' }}
            spacing={0.75}
            alignItems={{ md: 'center' }}
            sx={{ p: 1, borderRadius: 1.5, border: '1px solid', borderColor: 'divider' }}
          >
            <TextField
              size="small"
              label="按钮文字"
              value={button.label}
              disabled={disabled}
              onChange={(e) => update(index, { label: e.target.value.slice(0, 60) })}
              sx={{ flex: '1 1 160px', minWidth: 120 }}
            />
            <TextField
              size="small"
              label="链接"
              value={button.url}
              disabled={disabled}
              onChange={(e) => update(index, { url: e.target.value.slice(0, 1000) })}
              placeholder="/MECTprocedure.html"
              sx={{ flex: '1.3 1 200px', minWidth: 160 }}
            />
            <TextField
              size="small"
              label="副标题"
              value={button.sub || ''}
              disabled={disabled}
              onChange={(e) => update(index, { sub: e.target.value.slice(0, 60) })}
              sx={{ flex: '0.8 1 120px', minWidth: 100 }}
            />
            <TextField
              select
              size="small"
              label="颜色"
              value={button.color || 'blue'}
              disabled={disabled}
              onChange={(e) => update(index, { color: e.target.value })}
              sx={{ width: 92, flexShrink: 0 }}
            >
              {NOTE_BUTTON_COLORS.map((c) => (
                <MenuItem key={c.value} value={c.value}>
                  {c.label}
                </MenuItem>
              ))}
            </TextField>
            <Stack direction="row" spacing={0.25} sx={{ flexShrink: 0 }}>
              <Tooltip title="上移">
                <span>
                  <IconButton size="small" disabled={disabled || index === 0} onClick={() => move(index, -1)}>
                    <ArrowUpwardIcon fontSize="small" />
                  </IconButton>
                </span>
              </Tooltip>
              <Tooltip title="下移">
                <span>
                  <IconButton
                    size="small"
                    disabled={disabled || index === buttons.length - 1}
                    onClick={() => move(index, 1)}
                  >
                    <ArrowDownwardIcon fontSize="small" />
                  </IconButton>
                </span>
              </Tooltip>
              <Tooltip title="删除">
                <span>
                  <IconButton size="small" color="error" disabled={disabled} onClick={() => remove(index)}>
                    <DeleteOutlineIcon fontSize="small" />
                  </IconButton>
                </span>
              </Tooltip>
            </Stack>
          </Stack>
        ))}
        <Box>
          <Button
            size="small"
            startIcon={<AddIcon />}
            onClick={add}
            disabled={disabled || buttons.length >= MAX_NOTE_BUTTONS}
          >
            新增按钮
          </Button>
        </Box>
      </Stack>
    </Box>
  );
}
