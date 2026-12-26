/**
 * 「病种管理 · 病种模板」面板。
 *
 * 能力：
 *  - 默认列出后端返回的全部病种模板（内置 7 个 + 自定义，含已停用）；
 *  - 左侧选择、右侧直接编辑：名称 / 识别关键词（逗号分隔，用于自动匹配）/ 提示词模板全文 /
 *    启用开关；保存、恢复默认（仅内置）、删除（仅自定义，二次确认）、新增病种（弹窗）；
 *  - 提示词模板 textarea 直接填入该模板当前生效的完整内容，不是只显示 placeholder。
 *
 * 安全约束（Lead 补充）：`generic` 通用模板必须始终可用——启用开关禁用、不可删除；
 * 即使后端返回 generic 且 enabled=false，保存时也会强制按启用提交并提示。
 */
import { useEffect, useMemo, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import FormControlLabel from '@mui/material/FormControlLabel';
import Grid from '@mui/material/Grid';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import AddIcon from '@mui/icons-material/Add';
import { systemApi } from '../api/system';
import { notify } from '../api/notify';
import { useApi } from '../hooks/useApi';
import LoadingState from './LoadingState';
import ProgressionTemplateCreateDialog from './ProgressionTemplateCreateDialog';
import { formatKeywordText, parseKeywordText } from '../utils/keywords';
import type { ProgressionTemplateAdmin } from '../types';

/** 通用兜底模板的固定 key（不可停用/删除） */
const GENERIC_KEY = 'generic';

interface TemplateDraft {
  label: string;
  keywordsText: string;
  prompt: string;
  enabled: boolean;
}

const EMPTY_DRAFT: TemplateDraft = { label: '', keywordsText: '', prompt: '', enabled: true };

export default function ProgressionTemplatesPanel() {
  const { data, loading, error, reload } = useApi(() => systemApi.listProgressionTemplates(), []);
  const templates = data ?? [];

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [draft, setDraft] = useState<TemplateDraft>({ ...EMPTY_DRAFT });
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ProgressionTemplateAdmin | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

  const selected = useMemo(() => {
    if (!selectedKey) return null;
    for (const item of templates) {
      if (item.key === selectedKey) return item;
    }
    return null;
  }, [templates, selectedKey]);

  // 列表变化（首次加载/刷新/删除）时保证有选中项
  useEffect(() => {
    if (templates.length === 0) {
      if (selectedKey !== null) setSelectedKey(null);
      return;
    }
    let exists = false;
    for (const item of templates) {
      if (item.key === selectedKey) {
        exists = true;
        break;
      }
    }
    if (!exists) setSelectedKey(templates[0].key);
  }, [templates, selectedKey]);

  // 选中项变化（含保存后 reload）时把完整内容回填到表单（默认显示已有内容，不是 placeholder）
  useEffect(() => {
    if (!selected) {
      setDraft({ ...EMPTY_DRAFT });
      return;
    }
    setDraft({
      label: selected.label,
      keywordsText: formatKeywordText(selected.keywords),
      prompt: selected.prompt,
      enabled: selected.enabled,
    });
  }, [selected]);

  const isGeneric = selected ? selected.key === GENERIC_KEY : false;
  const canDelete = Boolean(selected && !selected.builtin && !isGeneric);

  const dirty = useMemo(() => {
    if (!selected) return false;
    return (
      draft.label.trim() !== selected.label ||
      draft.prompt !== selected.prompt ||
      draft.enabled !== selected.enabled ||
      parseKeywordText(draft.keywordsText).join('\u0001') !== (selected.keywords || []).join('\u0001')
    );
  }, [draft, selected]);

  async function handleSave() {
    if (!selected) return;
    const label = draft.label.trim();
    if (!label) {
      notify('请填写病种名称', 'warning');
      return;
    }
    if (!draft.prompt.trim()) {
      notify('请填写提示词模板', 'warning');
      return;
    }
    const keywords = parseKeywordText(draft.keywordsText);
    if (!isGeneric && keywords.length === 0) {
      notify('请至少填写一个识别关键词（通用模板除外）', 'warning');
      return;
    }
    // 通用模板始终可用：后端即使返回 enabled=false，也强制按启用保存
    let enabled = draft.enabled;
    if (isGeneric && !enabled) {
      enabled = true;
      notify('通用模板必须保持启用，已自动按启用状态保存', 'warning');
    }
    setSaving(true);
    try {
      await systemApi.updateProgressionTemplate(selected.key, {
        label,
        keywords,
        prompt: draft.prompt,
        enabled,
      });
      notify(`病种「${label}」已保存`, 'success');
      await reload();
    } catch {
      /* 已由拦截器 toast；保留当前编辑内容 */
    } finally {
      setSaving(false);
    }
  }

  async function handleReset() {
    if (!selected || !selected.builtin) return;
    setResetting(true);
    try {
      await systemApi.resetProgressionTemplate(selected.key);
      notify(`病种「${selected.label}」已恢复内置默认`, 'success');
      await reload();
    } catch {
      /* 已 toast */
    } finally {
      setResetting(false);
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await systemApi.deleteProgressionTemplate(deleteTarget.key);
      notify(`已删除病种「${deleteTarget.label}」`, 'success');
      setDeleteTarget(null);
      await reload();
    } catch {
      /* 已 toast */
    } finally {
      setDeleting(false);
    }
  }

  async function handleCreated(item: ProgressionTemplateAdmin) {
    setCreateOpen(false);
    await reload();
    setSelectedKey(item.key);
  }

  return (
    <Box>
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        spacing={1}
        alignItems={{ xs: 'flex-start', sm: 'center' }}
        justifyContent="space-between"
        sx={{ mb: 1.5 }}
      >
        <Box>
          <Typography variant="subtitle1">病种模板</Typography>
          <Typography variant="caption" color="text.secondary">
            内置病种模板默认全部展示；修改后立即用于批量生成的病种进展参考与诊断自动匹配。
          </Typography>
        </Box>
        <Button variant="contained" startIcon={<AddIcon />} onClick={() => setCreateOpen(true)}>
          新增病种
        </Button>
      </Stack>

      <LoadingState
        loading={loading}
        error={error}
        onRetry={reload}
        empty={templates.length === 0}
        emptyText="暂无病种模板"
        minHeight={200}
      >
        <Grid container spacing={2}>
          {/* 左：病种列表 */}
          <Grid item xs={12} md={4}>
            <Card variant="outlined" sx={{ height: '100%' }}>
              <CardContent sx={{ p: 0, '&:last-child': { pb: 0 } }}>
                <Stack
                  direction="row"
                  justifyContent="space-between"
                  alignItems="center"
                  sx={{ px: 1.5, py: 1, borderBottom: '1px solid', borderColor: 'divider' }}
                >
                  <Typography variant="subtitle2">全部病种（{templates.length}）</Typography>
                  <Button size="small" variant="text" onClick={() => reload()} disabled={loading || saving}>
                    刷新
                  </Button>
                </Stack>
                <List dense sx={{ maxHeight: '62vh', overflow: 'auto', py: 0.5 }}>
                  {templates.map((item) => (
                    <ListItemButton
                      key={item.key}
                      selected={item.key === selectedKey}
                      onClick={() => setSelectedKey(item.key)}
                      sx={{ borderRadius: 2, mx: 1, mb: 0.5 }}
                    >
                      <ListItemText
                        primary={
                          <Stack direction="row" spacing={0.75} alignItems="center" useFlexGap flexWrap="wrap">
                            <Typography variant="body2" sx={{ fontWeight: 600 }}>
                              {item.label}
                            </Typography>
                            <Chip
                              size="small"
                              variant="outlined"
                              label={item.builtin ? '内置' : '自定义'}
                            />
                            {item.key === GENERIC_KEY ? (
                              <Chip size="small" color="success" label="通用" />
                            ) : null}
                            {!item.enabled ? <Chip size="small" color="warning" label="已停用" /> : null}
                          </Stack>
                        }
                        secondary={item.keywords.length > 0 ? item.keywords.join(' / ') : '（无关键词）'}
                        secondaryTypographyProps={{ noWrap: true }}
                      />
                    </ListItemButton>
                  ))}
                </List>
              </CardContent>
            </Card>
          </Grid>

          {/* 右：编辑表单 */}
          <Grid item xs={12} md={8}>
            {selected ? (
              <Card variant="outlined">
                <CardContent>
                  <Stack
                    direction={{ xs: 'column', sm: 'row' }}
                    spacing={1}
                    alignItems={{ xs: 'flex-start', sm: 'center' }}
                    justifyContent="space-between"
                  >
                    <Box>
                      <Stack direction="row" spacing={1} alignItems="center" useFlexGap flexWrap="wrap">
                        <Typography variant="subtitle1">{selected.label}</Typography>
                        <Chip size="small" variant="outlined" label={selected.builtin ? '内置' : '自定义'} />
                        {isGeneric ? <Chip size="small" color="success" label="通用" /> : null}
                        {!selected.enabled ? <Chip size="small" color="warning" label="已停用" /> : null}
                        {dirty ? <Chip size="small" color="info" label="未保存" /> : null}
                      </Stack>
                      <Typography variant="caption" color="text.secondary">
                        key：{selected.key}
                        {selected.updatedAt ? ` · 更新时间 ${selected.updatedAt}` : ''}
                      </Typography>
                    </Box>
                    <Stack direction="row" spacing={1} alignItems="center">
                      {dirty ? (
                        <Button
                          size="small"
                          variant="text"
                          onClick={() =>
                            setDraft({
                              label: selected.label,
                              keywordsText: formatKeywordText(selected.keywords),
                              prompt: selected.prompt,
                              enabled: selected.enabled,
                            })
                          }
                          disabled={saving}
                        >
                          撤销修改
                        </Button>
                      ) : null}
                      {selected.builtin ? (
                        <Button
                          size="small"
                          variant="outlined"
                          onClick={handleReset}
                          disabled={resetting || saving}
                        >
                          {resetting ? '恢复中…' : '恢复默认'}
                        </Button>
                      ) : null}
                      {canDelete ? (
                        <Button
                          size="small"
                          variant="outlined"
                          color="error"
                          onClick={() => setDeleteTarget(selected)}
                          disabled={saving}
                        >
                          删除
                        </Button>
                      ) : null}
                    </Stack>
                  </Stack>

                  <Divider sx={{ my: 2 }} />

                  <Stack spacing={2}>
                    <TextField
                      label="病种名称"
                      value={draft.label}
                      onChange={(e) => setDraft({ ...draft, label: e.target.value })}
                      helperText="用于左侧列表与 6011「选择病种模板」弹窗的展示名称"
                      size="small"
                      fullWidth
                      inputProps={{ maxLength: 40 }}
                    />
                    <TextField
                      label="识别关键词"
                      value={draft.keywordsText}
                      onChange={(e) => setDraft({ ...draft, keywordsText: e.target.value })}
                      helperText={
                        isGeneric
                          ? '通用模板作为兜底，不参与自动匹配，关键词可留空'
                          : '中文/英文逗号、分号、顿号或空格分隔；诊断文本命中任一关键词即自动匹配到该病种'
                      }
                      placeholder="如：精神分裂症，精神分裂，分裂症"
                      size="small"
                      fullWidth
                      multiline
                      minRows={2}
                    />
                    <TextField
                      label="提示词模板"
                      value={draft.prompt}
                      onChange={(e) => setDraft({ ...draft, prompt: e.target.value })}
                      helperText="默认显示该病种当前生效的完整提示词；保存后立即用于批量生成（病程进展参考）"
                      size="small"
                      fullWidth
                      multiline
                      minRows={12}
                      maxRows={24}
                    />
                    <Box>
                      <FormControlLabel
                        control={
                          <Switch
                            checked={draft.enabled}
                            onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
                            disabled={saving || isGeneric}
                            inputProps={{ 'aria-label': '启用该病种模板' }}
                          />
                        }
                        label="启用"
                      />
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                        停用后不参与诊断自动匹配，也不出现在 6011 可选模板中；已保存的历史病历不受影响。
                      </Typography>
                    </Box>
                    {isGeneric ? (
                      <Alert severity="warning" icon={false} sx={{ py: 0.5 }}>
                        <Typography variant="caption">
                          通用模板是未匹配病种时的兜底选项，必须始终保持启用，且不可删除或停用。
                        </Typography>
                      </Alert>
                    ) : null}
                    <Stack direction="row" justifyContent="flex-end">
                      <Button
                        variant="contained"
                        onClick={handleSave}
                        disabled={saving || resetting}
                      >
                        {saving ? '保存中…' : '保存修改'}
                      </Button>
                    </Stack>
                  </Stack>
                </CardContent>
              </Card>
            ) : (
              <Card variant="outlined">
                <CardContent>
                  <Typography color="text.secondary">
                    从左侧选择一个病种模板，或点击「新增病种」创建自定义病种。
                  </Typography>
                </CardContent>
              </Card>
            )}
          </Grid>
        </Grid>
      </LoadingState>

      <ProgressionTemplateCreateDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={handleCreated}
      />

      {/* 删除自定义病种：二次确认（内置模板与 generic 不展示删除入口） */}
      <Dialog
        open={deleteTarget !== null}
        onClose={() => {
          if (!deleting) setDeleteTarget(null);
        }}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>删除病种模板</DialogTitle>
        <DialogContent dividers>
          <Typography variant="body2">
            确定删除自定义病种「{deleteTarget ? deleteTarget.label : ''}」？
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            删除后该病种的提示词与关键词不可恢复；已保存的历史病历不受影响。
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteTarget(null)} disabled={deleting}>
            取消
          </Button>
          <Button variant="contained" color="error" onClick={handleDelete} disabled={deleting}>
            {deleting ? '删除中…' : '确认删除'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
