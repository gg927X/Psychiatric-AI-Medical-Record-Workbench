/**
 * 「新增病种」弹窗：名称、识别关键词（逗号分隔）、提示词模板（必填）。
 * 保存后由父组件刷新列表并选中新建项。
 */
import { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { systemApi } from '../api/system';
import { notify } from '../api/notify';
import { useDialogCloseGuard } from '../hooks/useDialogCloseGuard';
import { parseKeywordText } from '../utils/keywords';
import type { ProgressionTemplateAdmin } from '../types';

export interface ProgressionTemplateCreateDialogProps {
  open: boolean;
  onClose: () => void;
  /** 创建成功（父组件负责刷新列表并选中该 key） */
  onCreated: (item: ProgressionTemplateAdmin) => void;
}

export default function ProgressionTemplateCreateDialog({
  open,
  onClose,
  onCreated,
}: ProgressionTemplateCreateDialogProps) {
  const [label, setLabel] = useState('');
  const [keywords, setKeywords] = useState('');
  const [prompt, setPrompt] = useState('');
  const [saving, setSaving] = useState(false);

  // 每次打开重置表单
  useEffect(() => {
    if (!open) return;
    setLabel('');
    setKeywords('');
    setPrompt('');
    setSaving(false);
  }, [open]);

  function resetAndClose() {
    setLabel('');
    setKeywords('');
    setPrompt('');
    setSaving(false);
    onClose();
  }

  const dirty = !saving && (label.trim() !== '' || keywords.trim() !== '' || prompt.trim() !== '');
  const requestClose = useDialogCloseGuard({ dirty, busy: saving, onClose: resetAndClose });

  async function handleCreate() {
    if (!label.trim()) {
      notify('请填写病种名称', 'warning');
      return;
    }
    if (!prompt.trim()) {
      notify('请填写提示词模板', 'warning');
      return;
    }
    setSaving(true);
    try {
      const item = await systemApi.createProgressionTemplate({
        label: label.trim(),
        keywords: parseKeywordText(keywords),
        prompt,
        enabled: true,
      });
      notify(`已新增病种「${item.label || label.trim()}」`, 'success');
      resetAndClose();
      onCreated(item);
    } catch {
      /* 已由拦截器 toast；保留输入便于修改重试 */
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onClose={requestClose} maxWidth="md" fullWidth aria-labelledby="progression-create-title">
      <DialogTitle id="progression-create-title">新增病种模板</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          <Alert severity="info" icon={false} sx={{ py: 0.5 }}>
            <Typography variant="caption">
              新增后可在「病种模板」列表直接编辑；识别关键词用于按「目前诊断」自动匹配，可留空（留空则不参与自动匹配）。
            </Typography>
          </Alert>
          <TextField
            label="病种名称"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="如：创伤后应激障碍"
            fullWidth
            autoFocus
            inputProps={{ maxLength: 40 }}
          />
          <TextField
            label="识别关键词"
            value={keywords}
            onChange={(e) => setKeywords(e.target.value)}
            placeholder="如：创伤后应激障碍，PTSD，应激障碍"
            helperText="中文/英文逗号、分号或空格分隔；诊断文本命中任一关键词即自动匹配"
            fullWidth
            multiline
            minRows={2}
          />
          <TextField
            label="提示词模板（必填）"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="该病种病程进展参考全文，用于批量生成时逐份注入"
            fullWidth
            multiline
            minRows={10}
            maxRows={22}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={() => requestClose()} disabled={saving}>
          取消
        </Button>
        <Button variant="contained" onClick={handleCreate} disabled={saving}>
          {saving ? '保存中…' : '确认新增'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
