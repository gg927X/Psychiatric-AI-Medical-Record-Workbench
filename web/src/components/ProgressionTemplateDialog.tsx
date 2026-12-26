/**
 * 6011（未匹配病种进展模板）模板选择弹窗。
 * 用户从后端返回的内置病种（或兜底「通用模板」）中选一个，确认后带 templateKey 重试批量生成；
 * 取消则不发任何请求。
 */
import { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import type { ProgressionTemplate } from '../types';

export interface ProgressionTemplateDialogProps {
  open: boolean;
  /** 触发 6011 的诊断原文（后端返回优先，否则用当前输入） */
  diagnosis: string;
  /** 可选模板；页面保证至少包含 generic（通用模板） */
  options: ProgressionTemplate[];
  onCancel: () => void;
  /** 确认：带该 templateKey 重新发起批量生成 */
  onConfirm: (templateKey: string) => void;
}

export default function ProgressionTemplateDialog({
  open,
  diagnosis,
  options,
  onCancel,
  onConfirm,
}: ProgressionTemplateDialogProps) {
  const [selectedKey, setSelectedKey] = useState('');

  // 每次打开时默认选第一个模板（通常是后端匹配列表里的首选），避免空选卡住确认按钮
  useEffect(() => {
    if (!open) return;
    const first = options.length > 0 ? options[0].key : '';
    setSelectedKey((prev) => (prev && options.some((o) => o.key === prev) ? prev : first));
  }, [open, options]);

  return (
    <Dialog open={open} onClose={onCancel} maxWidth="xs" fullWidth aria-labelledby="progression-template-title">
      <DialogTitle id="progression-template-title">未匹配到病种模板</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={1.5}>
          <Alert severity="warning" icon={false}>
            诊断「{diagnosis || '（未填写）'}」未匹配到内置病种进展模板。请选择一个模板后重新生成：
          </Alert>
          <RadioGroup
            value={selectedKey}
            onChange={(e) => setSelectedKey(e.target.value)}
            aria-label="病种进展模板"
          >
            {options.map((option) => (
              <FormControlLabel
                key={option.key}
                value={option.key}
                control={<Radio size="small" />}
                label={
                  <Stack direction="row" spacing={1} alignItems="baseline">
                    <Typography variant="body2">{option.label}</Typography>
                    <Typography variant="caption" color="text.secondary">
                      {option.key}
                    </Typography>
                  </Stack>
                }
              />
            ))}
          </RadioGroup>
          {options.length === 0 ? (
            <Typography variant="caption" color="text.secondary">
              模板列表加载失败，请关闭后重试或联系管理员。
            </Typography>
          ) : null}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel}>取消</Button>
        <Button
          variant="contained"
          onClick={() => onConfirm(selectedKey)}
          disabled={!selectedKey}
        >
          确认并重新生成
        </Button>
      </DialogActions>
    </Dialog>
  );
}
