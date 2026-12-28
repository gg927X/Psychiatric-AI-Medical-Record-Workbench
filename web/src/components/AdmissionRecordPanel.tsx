/**
 * 入院记录生成（现病史改写）面板。
 *
 * - 默认读取患者档案「现病史」作为原文；可临时调整本次输入；
 * - 生成只返回改写建议，不覆盖患者档案 presentIllness；
 * - 差异对照高亮原文被改写处 / 结果新增调整处，可切换到编辑结果；
 * - 保存时使用现有病历历史接口 recordsApi.save（不执行相似度检查），
 *   以「现病史改写」模板版本标记，后续可在历史病历中查看；
 * - 「日常病历生成」与「入院记录生成」共用住院选择与历史抽屉，互不覆盖。
 */
import { useEffect, useMemo, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import Divider from '@mui/material/Divider';
import Grid from '@mui/material/Grid';
import Stack from '@mui/material/Stack';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import HistoryIcon from '@mui/icons-material/History';
import RefreshIcon from '@mui/icons-material/Refresh';
import RestoreIcon from '@mui/icons-material/Restore';
import SaveIcon from '@mui/icons-material/Save';
import { recordsApi } from '../api/records';
import { notify } from '../api/notify';
import TextDiffView from './TextDiffView';
import VisitSelect from './VisitSelect';
import { copyText } from '../utils/clipboard';
import { PRESENT_ILLNESS_REWRITE_PREFIX } from '../utils/recordHistory';
import type {
  PatientDetail,
  PatientVisit,
  PresentIllnessRewriteResult,
} from '../types';

export interface AdmissionRecordPanelProps {
  patient: PatientDetail;
  patientId: number;
  visits: PatientVisit[];
  selectedVisitId?: number;
  selectedVisit?: PatientVisit | null;
  onVisitChange: (visitId: number) => void;
  onSaved: () => void;
  onOpenHistory: () => void;
  onBusyChange?: (busy: boolean) => void;
}

const MAX_SOURCE = 4000;

export default function AdmissionRecordPanel({
  patient,
  patientId,
  visits,
  selectedVisitId,
  selectedVisit,
  onVisitChange,
  onSaved,
  onOpenHistory,
  onBusyChange,
}: AdmissionRecordPanelProps) {
  const archivePresentIllness = patient.presentIllness ?? '';
  const [source, setSource] = useState(archivePresentIllness);
  const [result, setResult] = useState<PresentIllnessRewriteResult | null>(null);
  const [content, setContent] = useState('');
  const [view, setView] = useState<'diff' | 'edit'>('diff');
  const [rewriting, setRewriting] = useState(false);
  const [saving, setSaving] = useState(false);

  const busy = rewriting || saving;

  // 换患者/换住院时重置本次改写状态；档案现病史作为新的原文
  useEffect(() => {
    setSource(archivePresentIllness);
    setResult(null);
    setContent('');
    setView('diff');
    setRewriting(false);
    setSaving(false);
  }, [patientId, selectedVisitId, archivePresentIllness]);

  useEffect(() => {
    onBusyChange?.(busy);
    return () => onBusyChange?.(false);
  }, [busy, onBusyChange]);

  const sourceChanged = source.trim() !== archivePresentIllness.trim();
  const resultStale = Boolean(result) && source.trim() !== result!.original.trim();
  const hasResult = Boolean(result && content.trim());
  const archiveEmpty = !archivePresentIllness.trim();

  const savedTemplateVersion = useMemo(
    () => (result ? `${PRESENT_ILLNESS_REWRITE_PREFIX} ${result.templateVersion}`.trim() : ''),
    [result],
  );

  async function handleRewrite() {
    const text = source.trim();
    if (!text) {
      notify('请先填写需要改写的现病史原文', 'warning');
      return;
    }
    if (text.length > MAX_SOURCE) {
      notify(`现病史不能超过 ${MAX_SOURCE} 字`, 'warning');
      return;
    }
    setRewriting(true);
    try {
      const res = await recordsApi.rewritePresentIllness({ patientId, text });
      setResult(res);
      setContent(res.content);
      setView('diff');
      notify(res.mock ? '现病史改写完成（Mock 模式）' : '现病史改写完成', 'success');
    } catch {
      /* 已由统一拦截器 toast；保留输入与上次结果 */
    } finally {
      setRewriting(false);
    }
  }

  async function handleSave() {
    if (!result || !content.trim()) {
      notify('改写结果为空，无法保存', 'warning');
      return;
    }
    setSaving(true);
    try {
      await recordsApi.save({
        patientId,
        visitId: selectedVisitId,
        diagnosis: selectedVisit?.primaryDiagnosis || patient.currentDiagnosis || '',
        history: result.original,
        currentMedication: patient.currentMedication || '',
        content: content.trim(),
        contentRaw: result.raw || undefined,
        templateVersion: savedTemplateVersion,
      });
      notify('已保存到历史病历（患者档案原现病史未被修改）', 'success');
      onSaved();
    } catch {
      /* 已 toast */
    } finally {
      setSaving(false);
    }
  }

  /** 一键复制当前改写结果（包含用户手工编辑后的最新内容） */
  async function handleCopy() {
    if (!content.trim()) {
      notify('改写结果为空，无法复制', 'warning');
      return;
    }
    await copyText(content, '已复制改写后的现病史');
  }

  return (
    <Grid container spacing={2}>
      {/* 左：原文输入 */}
      <Grid item xs={12} md={5}>
        <Card variant="outlined" sx={{ height: '100%' }}>
          <CardContent>
            <Stack
              direction="row"
              spacing={1}
              alignItems="center"
              justifyContent="space-between"
              flexWrap="wrap"
              useFlexGap
              sx={{ mb: 1 }}
            >
              <Typography variant="h6">{patient.name || '生成输入'}</Typography>
              <VisitSelect
                visits={visits}
                value={selectedVisitId}
                onChange={onVisitChange}
                disabled={busy}
              />
            </Stack>

            <Stack direction="row" spacing={1} useFlexGap sx={{ mb: 1, flexWrap: 'wrap' }}>
              <Chip size="small" label={`姓名：${patient.name}`} />
              <Chip size="small" label={`病历号：${patient.medicalRecordNo || '未配置'}`} />
              <Chip size="small" label={`入院：${patient.admissionTime || '—'}`} />
            </Stack>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1.5 }}>
              以上身份信息仅用于页面辨识，不发送给模型。
            </Typography>

            <Alert severity="info" icon={false} sx={{ mb: 1.5, py: 0.5 }}>
              <Typography variant="caption" component="div" sx={{ lineHeight: 1.7 }}>
                本页为「入院记录生成」：仅对现病史进行书面医学语言改写，不生成完整病历。
                <strong>新结果不会覆盖患者档案的现病史</strong>，保存后仅作为一份历史病历供审阅。
                <br />
                在时间和原意不变的前提下，允许调整语序、优化表述并适度扩写（仅教学用途）；结尾重点说明症状持续存在及长期住院治疗的必要性。
              </Typography>
            </Alert>

            <TextField
              label="现病史（原文）"
              placeholder="请填写或粘贴需要改写的现病史原文，如起病时间、诱因、主要症状及演变、既往治疗与疗效等"
              value={source}
              onChange={(e) => setSource(e.target.value)}
              disabled={busy}
              fullWidth
              multiline
              minRows={13}
              inputProps={{ maxLength: MAX_SOURCE }}
              helperText={
                archiveEmpty
                  ? '患者档案暂无现病史，可直接在此输入本次要改写的原文。'
                  : '默认取患者档案「现病史」，可临时调整本次输入；不会修改档案原文。'
              }
            />
            <Stack direction="row" spacing={1} useFlexGap alignItems="center" sx={{ mt: 1, flexWrap: 'wrap' }}>
              <Typography variant="caption" color="text.secondary">
                {source.length}/{MAX_SOURCE} 字
              </Typography>
              {sourceChanged ? (
                <Button
                  size="small"
                  startIcon={<RestoreIcon />}
                  onClick={() => setSource(archivePresentIllness)}
                  disabled={busy}
                >
                  恢复档案原文
                </Button>
              ) : null}
              <Box sx={{ flexGrow: 1 }} />
              <Typography variant="caption" color="text.secondary">
                当前诊断：{selectedVisit?.primaryDiagnosis?.split(/[；;\r\n]+/)[0] || patient.currentDiagnosis || '—'}
              </Typography>
            </Stack>
          </CardContent>
        </Card>
      </Grid>

      {/* 右：改写结果 + 差异高亮 */}
      <Grid item xs={12} md={7}>
        <Card variant="outlined" sx={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
          <CardContent sx={{ display: 'flex', flexDirection: 'column', flexGrow: 1, minHeight: 520 }}>
            <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
              <Typography variant="h6">入院记录 · 现病史改写</Typography>
              <Stack direction="row" spacing={1} alignItems="center">
                {result ? <Chip size="small" variant="outlined" label={result.modelName} /> : null}
                {result ? (
                  <Chip size="small" variant="outlined" label={`模板 ${result.templateVersion}`} />
                ) : null}
              </Stack>
            </Stack>

            <Alert severity="warning" icon={false} sx={{ mb: 1, py: 0.25 }}>
              <Typography variant="caption" sx={{ fontWeight: 600 }}>
                AI 改写结果须由医师核对事实后使用；仅保存为历史病历，不覆盖患者档案原文。
              </Typography>
            </Alert>

            {!hasResult ? (
              <Box
                sx={{
                  flexGrow: 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  border: '1px dashed',
                  borderColor: 'divider',
                  borderRadius: 2,
                  px: 3,
                  py: 8,
                  textAlign: 'center',
                }}
              >
                <Typography variant="body2" color="text.secondary" sx={{ lineHeight: 1.9 }}>
                  {rewriting
                    ? 'AI 正在改写现病史，请稍候…'
                    : '点击下方「生成改写」后，将在此显示改写结果与差异高亮。\n原文不会被覆盖，保存后可在历史病历中查看。'}
                </Typography>
              </Box>
            ) : (
              <>
                <Tabs
                  value={view}
                  onChange={(_, next: 'diff' | 'edit') => setView(next)}
                  sx={{ minHeight: 34, mb: 1, borderBottom: '1px solid', borderColor: 'divider' }}
                >
                  <Tab value="diff" label="差异对照（高亮）" sx={{ minHeight: 34, py: 0.25, fontSize: 13 }} />
                  <Tab value="edit" label="编辑改写结果" sx={{ minHeight: 34, py: 0.25, fontSize: 13 }} />
                </Tabs>
                {resultStale ? (
                  <Alert severity="info" icon={false} sx={{ mb: 1, py: 0.25 }}>
                    <Typography variant="caption">
                      原文已调整；差异对照与保存仍基于生成时的原文，如需按新原文改写请点击「重新生成」。
                    </Typography>
                  </Alert>
                ) : null}
                {view === 'diff' ? (
                  <Box sx={{ maxHeight: 430, overflow: 'auto', pr: 0.5 }}>
                    <TextDiffView original={result!.original} rewritten={content} />
                  </Box>
                ) : (
                  <TextField
                    value={content}
                    onChange={(e) => setContent(e.target.value)}
                    disabled={busy}
                    placeholder="改写结果"
                    multiline
                    fullWidth
                    minRows={14}
                    helperText="可直接编辑改写结果；切换回「差异对照」可查看最新改动位置。"
                  />
                )}
              </>
            )}

            <Box sx={{ flexGrow: 1 }} />
            <Divider sx={{ my: 1.5 }} />
            <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap alignItems="center">
              <Button
                variant="contained"
                startIcon={
                  rewriting ? <CircularProgress size={16} color="inherit" /> : <AutoAwesomeIcon />
                }
                onClick={() => void handleRewrite()}
                disabled={busy || !source.trim()}
              >
                {rewriting ? 'AI 正在改写…' : '生成改写'}
              </Button>
              {hasResult ? (
                <Button
                  variant="text"
                  startIcon={<RefreshIcon />}
                  onClick={() => void handleRewrite()}
                  disabled={busy || !source.trim()}
                >
                  重新生成
                </Button>
              ) : null}
              {hasResult ? (
                <Button
                  variant="outlined"
                  startIcon={<ContentCopyIcon />}
                  onClick={() => void handleCopy()}
                  disabled={busy || !content.trim()}
                >
                  一键复制
                </Button>
              ) : null}
              <Box sx={{ flexGrow: 1 }} />
              <Stack direction="row" spacing={1} sx={{ flexShrink: 0 }}>
                <Button
                  variant="outlined"
                  startIcon={saving ? <CircularProgress size={14} /> : <SaveIcon />}
                  onClick={() => void handleSave()}
                  disabled={busy || !hasResult}
                >
                  {saving ? '保存中…' : '保存到历史'}
                </Button>
                <Button
                  variant="outlined"
                  startIcon={<HistoryIcon />}
                  onClick={onOpenHistory}
                >
                  历史病历
                </Button>
              </Stack>
            </Stack>
            <Typography variant="caption" color="text.secondary" sx={{ mt: 1 }}>
              保存到历史不执行相似度检查，由医师审阅确认；原始现病史保留在患者档案中。
            </Typography>
          </CardContent>
        </Card>
      </Grid>
    </Grid>
  );
}
