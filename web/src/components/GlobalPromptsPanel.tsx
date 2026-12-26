/**
 * 「病种管理 · 全局提示词」面板（从 SettingsPage 的 GlobalPromptsCard 迁移而来）。
 *
 * 数据：GET /system/prompts（管理员），按项目分组（病历生成 / 检验分析 / 检查分析）展示全部模板。
 *
 * 关键约定（本次迁移的明确要求）：
 *  - textarea 默认显示**当前生效的完整内容**：有全局覆盖显示覆盖，无覆盖显示内置默认
 *    builtinSystem / builtinUser（不再只放 placeholder，避免管理员误以为模板为空）；
 *  - 可直接修改保存（保存即写入全局覆盖）；「恢复默认」删除覆盖、回退内置默认；
 *  - 每段标注内容来源（自定义覆盖 / 内置默认），避免保存内置文案后看不出差异。
 */
import { useEffect, useMemo, useState } from 'react';
import Accordion from '@mui/material/Accordion';
import AccordionDetails from '@mui/material/AccordionDetails';
import AccordionSummary from '@mui/material/AccordionSummary';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { systemApi } from '../api/system';
import { useApi } from '../hooks/useApi';
import { notify } from '../api/notify';
import LoadingState from './LoadingState';
import type { SystemPromptOverride } from '../types';

/** 全局提示词项目分组展示顺序 */
const PROMPT_PROJECT_ORDER = ['病历生成', '检验分析', '检查分析', '综合分析'];

/** 取当前生效内容：覆盖优先，否则回落内置默认（空串也视为未覆盖） */
function effectiveText(override: string | null | undefined, builtin: string): string {
  if (override !== null && override !== undefined && override.trim() !== '') return override;
  return builtin;
}

/** 单个模板的编辑卡片（system/user 两个多行框 + 恢复默认） */
function PromptTemplateEditor({ prompt, onSaved }: { prompt: SystemPromptOverride; onSaved: () => void }) {
  const [system, setSystem] = useState(() => effectiveText(prompt.system, prompt.builtinSystem));
  const [user, setUser] = useState(() => effectiveText(prompt.user, prompt.builtinUser));
  const [saving, setSaving] = useState(false);
  const [restoring, setRestoring] = useState(false);

  // 保存/恢复默认后父级 reload，prompt 变化时同步回表单（回退到新的生效内容）
  useEffect(() => {
    setSystem(effectiveText(prompt.system, prompt.builtinSystem));
    setUser(effectiveText(prompt.user, prompt.builtinUser));
  }, [prompt.system, prompt.user, prompt.builtinSystem, prompt.builtinUser]);

  async function handleSave() {
    if (!system.trim() && !user.trim()) {
      notify('system 与 user 至少填写一项（留空表示该段回落内置默认）', 'warning');
      return;
    }
    setSaving(true);
    try {
      await systemApi.savePrompt(prompt.key, { system, user });
      notify('全局提示词已保存', 'success');
      onSaved();
    } catch {
      /* 已 toast */
    } finally {
      setSaving(false);
    }
  }

  async function handleRestore() {
    setRestoring(true);
    try {
      await systemApi.deletePrompt(prompt.key);
      notify('已恢复内置默认', 'success');
      onSaved();
    } catch {
      /* 已 toast */
    } finally {
      setRestoring(false);
    }
  }

  const systemOverridden = prompt.system !== null && prompt.system !== undefined && prompt.system.trim() !== '';
  const userOverridden = prompt.user !== null && prompt.user !== undefined && prompt.user.trim() !== '';

  return (
    <Box sx={{ mb: 2.5 }}>
      <Stack direction="row" justifyContent="space-between" alignItems="center" useFlexGap flexWrap="wrap" sx={{ mb: 1 }}>
        <Stack direction="row" spacing={1} alignItems="center" useFlexGap flexWrap="wrap">
          <Typography variant="subtitle2">{prompt.label}</Typography>
          <Chip
            size="small"
            color={prompt.overridden ? 'success' : 'default'}
            label={prompt.overridden ? '已自定义' : '内置默认'}
          />
        </Stack>
        <Button
          size="small"
          variant="text"
          onClick={handleRestore}
          disabled={restoring || !prompt.overridden}
        >
          {restoring ? '恢复中…' : '恢复默认'}
        </Button>
      </Stack>

      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
        文本框已预填当前生效内容（无覆盖时即为内置默认全文），可直接修改后保存；保存会把当前内容写为全局覆盖。
      </Typography>

      <TextField
        label="system 段"
        value={system}
        onChange={(e) => setSystem(e.target.value)}
        helperText={`来源：${systemOverridden ? '自定义覆盖' : '内置默认（未覆盖）'}`}
        multiline
        minRows={5}
        maxRows={18}
        fullWidth
        size="small"
        sx={{ mb: 1.5 }}
      />
      <TextField
        label="user 段"
        value={user}
        onChange={(e) => setUser(e.target.value)}
        helperText={`来源：${userOverridden ? '自定义覆盖' : '内置默认（未覆盖）'}`}
        multiline
        minRows={8}
        maxRows={26}
        fullWidth
        size="small"
        sx={{ mb: 1 }}
      />
      <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button size="small" variant="contained" onClick={handleSave} disabled={saving}>
          {saving ? '保存中…' : '保存'}
        </Button>
      </Box>
    </Box>
  );
}

export default function GlobalPromptsPanel() {
  const { data, loading, error, reload } = useApi(() => systemApi.listPrompts(), []);
  const prompts = data ?? [];

  /** 按项目分组（只展示 PROMPT_PROJECT_ORDER 中的项目，保持固定顺序） */
  const groups = useMemo(() => {
    const byProject = new Map<string, SystemPromptOverride[]>();
    for (const p of prompts) {
      const list = byProject.get(p.project) ?? [];
      list.push(p);
      byProject.set(p.project, list);
    }
    return PROMPT_PROJECT_ORDER.map((name) => ({ name, items: byProject.get(name) ?? [] })).filter(
      (g) => g.items.length > 0,
    );
  }, [prompts]);

  return (
    <Box>
      <Stack direction="row" justifyContent="space-between" alignItems="flex-start" sx={{ mb: 1 }}>
        <Box>
          <Typography variant="subtitle1">全局提示词</Typography>
          <Typography variant="caption" color="text.secondary">
            修改后全站所有用户下一次生成/分析即生效；「恢复默认」删除覆盖、回退代码内置提示词。
          </Typography>
        </Box>
        <Button size="small" onClick={() => reload()}>
          刷新
        </Button>
      </Stack>

      <Alert severity="info" icon={false} sx={{ mb: 1.5, py: 0.5 }}>
        <Typography variant="caption">
          支持 {'{{变量}}'} 占位符（如 {'{{currentDiagnosis}}'}、{'{{currentMedication}}'}、
          {'{{pastHistory}}'}、{'{{reportTime}}'}），缺失变量渲染为空串。留空某段表示该段回落内置默认。
        </Typography>
      </Alert>

      <LoadingState
        loading={loading}
        error={error}
        onRetry={reload}
        empty={prompts.length === 0}
        emptyText="暂无可编辑的提示词"
        minHeight={160}
      >
        {groups.map((group) => (
          <Accordion key={group.name} defaultExpanded disableGutters variant="outlined" sx={{ mb: 1, '&:before': { display: 'none' } }}>
            <AccordionSummary expandIcon={<ExpandMoreIcon />}>
              <Stack direction="row" spacing={1} alignItems="center">
                <Typography variant="subtitle1">{group.name}</Typography>
                <Chip size="small" variant="outlined" label={`${group.items.length} 个模板`} />
              </Stack>
            </AccordionSummary>
            <AccordionDetails>
              {group.items.map((prompt) => (
                <PromptTemplateEditor key={prompt.key} prompt={prompt} onSaved={() => reload()} />
              ))}
            </AccordionDetails>
          </Accordion>
        ))}
      </LoadingState>
    </Box>
  );
}
