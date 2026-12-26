/**
 * 病历「批量生成」面板（同患者多份）。
 *
 * 职责（状态自包含，页面只负责传入当前诊断/病情与刷新历史）：
 *  - 数量输入 2-30（默认 3，数字校验）+「批量生成」按钮；生成中禁用并显示「AI 正在生成 N 份…」；
 *  - 结果以独立卡片列表展示在下方，不覆盖单份编辑器；每份可编辑/复制/勾选保存；
 *  - 全选 / 取消全选 / 保存选中 / 全部保存（POST /records/batch），成功后 toast + 刷新历史；
 *  - 未匹配病种（code 6011）弹模板选择框，确认后带 templateKey 重试，取消不发请求。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Checkbox from '@mui/material/Checkbox';
import Chip from '@mui/material/Chip';
import Drawer from '@mui/material/Drawer';
import FormControlLabel from '@mui/material/FormControlLabel';
import Grid from '@mui/material/Grid';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import CloseIcon from '@mui/icons-material/Close';
import SaveIcon from '@mui/icons-material/Save';
import { recordsApi } from '../api/records';
import { notify } from '../api/notify';
import { copyText } from '../utils/clipboard';
import { similarityPercent } from '../utils/textSimilarity';
import RecordBatchCard, { draftFromBatchItem } from './RecordBatchCard';
import type { BatchRecordDraft } from './RecordBatchCard';
import ProgressionTemplateDialog from './ProgressionTemplateDialog';
import type {
  AppError,
  GenerateBatchResult,
  ProgressionTemplate,
  ProgressionTemplateRequiredData,
} from '../types';

/** 数量默认值与合法区间（与后端 zod 校验保持一致） */
const DEFAULT_COUNT = 3;
const MIN_COUNT = 2;
const MAX_COUNT = 30;
/** 勾选病历后，两两相似度达到该值即高亮提示 */
const SIMILARITY_HIGHLIGHT_THRESHOLD = 80;
const SIMILARITY_DEBOUNCE_MS = 250;

interface SimilarityPair {
  a: number;
  b: number;
  similarity: number;
}

export interface RecordBatchPanelProps {
  open: boolean;
  onClose: () => void;
  patientId: number;
  visitId?: number;
  /** 当前左栏诊断（可临时改），批量生成同样引用 */
  diagnosis: string;
  history: string;
  currentMedication: string;
  /** 单份生成中：批量区禁用，避免并发 AI 请求 */
  disabled?: boolean;
  /** 批量生成/保存忙碌状态（页面用来禁用单份「生成」按钮） */
  onBusyChange?: (busy: boolean) => void;
  /** 批量保存成功（页面刷新历史列表） */
  onSaved?: () => void;
}

interface TemplateDialogState {
  options: ProgressionTemplate[];
  diagnosis: string;
}

/** 批号太长，Chip 里只展示尾部（完整值放到 Tooltip） */
function shortBatchId(batchId: string): string {
  return batchId.length > 14 ? `…${batchId.slice(-10)}` : batchId;
}

export default function RecordBatchPanel({
  open,
  onClose,
  patientId,
  visitId,
  diagnosis,
  history,
  currentMedication,
  disabled = false,
  onBusyChange,
  onSaved,
}: RecordBatchPanelProps) {
  const [countInput, setCountInput] = useState(String(DEFAULT_COUNT));
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pendingCount, setPendingCount] = useState(DEFAULT_COUNT);
  const [batch, setBatch] = useState<GenerateBatchResult | null>(null);
  const [drafts, setDrafts] = useState<BatchRecordDraft[]>([]);
  /** 勾选的 seqNo 列表（只有成功且未保存的项可进入） */
  const [selectedSeqs, setSelectedSeqs] = useState<number[]>([]);
  const [similarityPairs, setSimilarityPairs] = useState<SimilarityPair[]>([]);
  const [similarityChecking, setSimilarityChecking] = useState(false);
  const [templateDialog, setTemplateDialog] = useState<TemplateDialogState | null>(null);
  /** 生成成功后关闭 Drawer 并滚动到页面下方的批量结果 */
  const resultRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollRef = useRef(false);

  const busy = generating || saving;

  // 换患者时清空上一患者的批量结果，避免串患者（同一路由参数变化不会卸载页面）
  useEffect(() => {
    setBatch(null);
    setDrafts([]);
    setSelectedSeqs([]);
    setSimilarityPairs([]);
    setSimilarityChecking(false);
    setTemplateDialog(null);
    setGenerating(false);
    setSaving(false);
    pendingScrollRef.current = false;
  }, [patientId, visitId]);

  useEffect(() => {
    if (!batch || !pendingScrollRef.current) return undefined;
    pendingScrollRef.current = false;
    const timer = window.setTimeout(() => {
      resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [batch]);

  useEffect(() => {
    if (onBusyChange) onBusyChange(busy);
  }, [busy, onBusyChange]);

  const count = Number(countInput);
  const countValid = Number.isInteger(count) && count >= MIN_COUNT && count <= MAX_COUNT;

  /** 可勾选（成功且未保存）的编号 */
  const selectableSeqs = useMemo(
    () => drafts.filter((d) => d.status === 'ok' && !d.saved).map((d) => d.seqNo),
    [drafts],
  );
  const selectedCount = selectedSeqs.length;
  const allSelected =
    selectableSeqs.length > 0 && selectableSeqs.every((seq) => selectedSeqs.indexOf(seq) >= 0);
  const someSelected = selectedCount > 0 && !allSelected;

  function toggleOne(seqNo: number, checked: boolean) {
    setSelectedSeqs((prev) => {
      if (checked) return prev.indexOf(seqNo) >= 0 ? prev : prev.concat(seqNo);
      return prev.filter((n) => n !== seqNo);
    });
  }

  function selectAll() {
    setSelectedSeqs(selectableSeqs.slice());
  }

  function clearSelection() {
    setSelectedSeqs([]);
  }

  function changeDraftContent(seqNo: number, content: string) {
    setDrafts((prev) => prev.map((d) => (d.seqNo === seqNo ? { ...d, content } : d)));
  }

  /**
   * 用户主动勾选后，计算选中病历的两两相似度。
   * 未勾选（含批量生成后的默认状态）不执行任何计算。
   */
  useEffect(() => {
    if (selectedSeqs.length < 2) {
      setSimilarityPairs([]);
      setSimilarityChecking(false);
      return undefined;
    }

    setSimilarityChecking(true);
    const timer = window.setTimeout(() => {
      const draftBySeq = new Map(drafts.map((draft) => [draft.seqNo, draft]));
      const selected = selectedSeqs
        .map((seq) => draftBySeq.get(seq))
        .filter(
          (draft): draft is BatchRecordDraft =>
            Boolean(draft && draft.status === 'ok' && !draft.saved && draft.content.trim()),
        );
      const pairs: SimilarityPair[] = [];
      for (let i = 0; i < selected.length; i += 1) {
        for (let j = i + 1; j < selected.length; j += 1) {
          const similarity = similarityPercent(selected[i].content, selected[j].content);
          if (similarity >= SIMILARITY_HIGHLIGHT_THRESHOLD) {
            pairs.push({ a: selected[i].seqNo, b: selected[j].seqNo, similarity });
          }
        }
      }
      setSimilarityPairs(pairs);
      setSimilarityChecking(false);
    }, SIMILARITY_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [selectedSeqs, drafts]);

  const similarBySeq = useMemo(() => {
    const map = new Map<number, Array<{ seqNo: number; similarity: number }>>();
    for (const pair of similarityPairs) {
      if (!map.has(pair.a)) map.set(pair.a, []);
      if (!map.has(pair.b)) map.set(pair.b, []);
      map.get(pair.a)!.push({ seqNo: pair.b, similarity: pair.similarity });
      map.get(pair.b)!.push({ seqNo: pair.a, similarity: pair.similarity });
    }
    for (const matches of map.values()) {
      matches.sort((x, y) => y.similarity - x.similarity);
    }
    return map;
  }, [similarityPairs]);

  const similarRecordCount = useMemo(() => {
    const seqs = new Set<number>();
    for (const pair of similarityPairs) {
      seqs.add(pair.a);
      seqs.add(pair.b);
    }
    return seqs.size;
  }, [similarityPairs]);

  /** 6011 兜底：后端 data.options 为空时再拉一次模板列表，并保证有 generic 可选 */
  async function resolveTemplateOptions(err: AppError): Promise<TemplateDialogState> {
    const data = (err.data as ProgressionTemplateRequiredData | null) || null;
    let options: ProgressionTemplate[] = data && Array.isArray(data.options) ? data.options.slice() : [];
    if (options.length === 0) {
      try {
        options = await recordsApi.progressionTemplates();
      } catch {
        options = [];
      }
    }
    if (!options.some((item) => item.key === 'generic')) {
      options = options.concat({ key: 'generic', label: '通用模板' });
    }
    return { options, diagnosis: (data && data.diagnosis) || diagnosis || '（未填写）' };
  }

  async function runGenerate(templateKey?: string) {
    if (!Number.isInteger(count) || count < MIN_COUNT || count > MAX_COUNT) {
      notify(`批量数量需为 ${MIN_COUNT}-${MAX_COUNT} 的整数`, 'warning');
      return;
    }
    if (!patientId) {
      notify('请先选择患者', 'warning');
      return;
    }
    setGenerating(true);
    setPendingCount(count);
    try {
      const res = await recordsApi.generateBatch({
        patientId,
        visitId,
        count,
        diagnosis: diagnosis.trim() || undefined,
        history: history.trim() || undefined,
        currentMedication: currentMedication.trim() || undefined,
        templateKey,
      });
      const nextDrafts = res.items.map(draftFromBatchItem);
      setBatch(res);
      setDrafts(nextDrafts);
      // 批量生成后默认不勾选；只有用户主动勾选才触发相似度检查
      setSelectedSeqs([]);
      setSimilarityPairs([]);
      setSimilarityChecking(false);
      if (res.summary.succeeded > 0) {
        pendingScrollRef.current = true;
        // 生成成功后直接收起批量面板，并滚动到页面下方的「批量生成结果」
        onClose();
      }
      notify(
        `批量生成完成：成功 ${res.summary.succeeded} 份` +
          (res.summary.failed ? `，失败 ${res.summary.failed} 份` : ''),
        res.summary.failed ? 'warning' : 'success',
      );
    } catch (err) {
      const appErr = err as AppError;
      if (appErr && appErr.code === 6011) {
        // 未匹配病种：弹内置病种/通用模板选择框（拦截器已 toast 一次，这里不再重复提示）
        setTemplateDialog(await resolveTemplateOptions(appErr));
      }
      // 其它错误：统一由 axios 拦截器 toast
    } finally {
      setGenerating(false);
    }
  }

  async function handleSave(scope: 'selected' | 'all') {
    if (!batch) return;
    const saveable = drafts.filter((d) => d.status === 'ok' && !d.saved);
    const targets =
      scope === 'all'
        ? saveable
        : saveable.filter((d) => selectedSeqs.indexOf(d.seqNo) >= 0);
    if (targets.length === 0) {
      notify(scope === 'all' ? '没有可保存的病历' : '请先勾选要保存的病历', 'warning');
      return;
    }
    const nonEmpty = targets.filter((d) => d.content.trim() !== '');
    const emptyCount = targets.length - nonEmpty.length;
    if (nonEmpty.length === 0) {
      notify('勾选的病历正文为空，无法保存', 'warning');
      return;
    }

    setSaving(true);
    try {
      await recordsApi.saveBatch({
        patientId,
        visitId,
        batchId: batch.batchId,
        records: nonEmpty.map((d) => ({
          seqNo: d.seqNo,
          recordDate: d.recordDate,
          diagnosis: diagnosis.trim() || undefined,
          history: history.trim() || undefined,
          currentMedication: currentMedication.trim() || undefined,
          content: d.content,
          contentRaw: d.raw || undefined,
          templateVersion: d.templateVersion || undefined,
        })),
      });
      const savedSeqs = nonEmpty.map((d) => d.seqNo);
      setDrafts((prev) =>
        prev.map((d) => (savedSeqs.indexOf(d.seqNo) >= 0 ? { ...d, saved: true } : d)),
      );
      setSelectedSeqs((prev) => prev.filter((seq) => savedSeqs.indexOf(seq) < 0));
      notify(
        `已保存 ${nonEmpty.length} 份病历到历史` + (emptyCount > 0 ? `，${emptyCount} 份正文为空已跳过` : ''),
        'success',
      );
      if (onSaved) onSaved();
    } catch {
      // 保存失败：拦截器已 toast，保留编辑内容，用户可修改后重试
    } finally {
      setSaving(false);
    }
  }

  const disabledAll = disabled || busy;

  return (
    <>
      <Drawer
        anchor="right"
        open={open}
        onClose={onClose}
        PaperProps={{ sx: { width: { xs: '100%', sm: 420 } } }}
      >
        <Box sx={{ p: 2.5 }}>
          <Stack direction="row" alignItems="flex-start" justifyContent="space-between" spacing={1}>
            <Box>
              <Typography variant="h6">批量生成（同患者多份）</Typography>
              <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 0.5 }}>
                按固定间隔（默认 3 天）连续生成，自动标注编号与日期；结果独立展示在页面下方，不覆盖上方单份编辑器。
              </Typography>
            </Box>
            <IconButton size="small" aria-label="关闭批量生成" onClick={onClose}>
              <CloseIcon fontSize="small" />
            </IconButton>
          </Stack>

          <Stack direction="row" spacing={1} alignItems="flex-start" sx={{ mt: 2 }}>
            <TextField
              label="生成份数"
              size="small"
              type="number"
              value={countInput}
              onChange={(e) => setCountInput(e.target.value)}
              error={!countValid}
              helperText={countValid ? `${MIN_COUNT}-${MAX_COUNT} 份` : `请输入 ${MIN_COUNT}-${MAX_COUNT} 的整数`}
              inputProps={{ min: MIN_COUNT, max: MAX_COUNT, step: 1, 'aria-label': '批量生成数量' }}
              sx={{ width: 132 }}
              disabled={disabledAll}
            />
            <Button
              variant="contained"
              startIcon={<AutoAwesomeIcon />}
              onClick={() => void runGenerate()}
              disabled={disabledAll || !countValid}
              sx={{ mt: 0.25 }}
            >
              {generating ? '生成中…' : '批量生成'}
            </Button>
          </Stack>

          {disabled && !busy ? (
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
              单份病历生成中，批量功能暂不可用。
            </Typography>
          ) : null}

          {generating ? (
            <Alert severity="info" icon={false} sx={{ mt: 1.5, py: 0.5 }}>
              <Typography variant="body2">AI 正在生成 {pendingCount} 份…（失败项不影响其它份）</Typography>
            </Alert>
          ) : null}

          <Alert severity="warning" icon={false} sx={{ mt: 2, py: 0.25 }}>
            <Typography variant="caption">
              批量生成内容为模拟病历，须由医师审核后使用；失败项不可保存。
            </Typography>
          </Alert>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
            生成完成后，结果会展示在当前页面下方，可在页面中逐份编辑、复制和保存。
          </Typography>
        </Box>
      </Drawer>

      {batch ? (
        <Card ref={resultRef} variant="outlined" sx={{ mt: 2, scrollMarginTop: '120px' }}>
          <CardContent>
            <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1.5 }}>
              <Typography variant="h6">批量生成结果</Typography>
              <Typography variant="caption" color="text.secondary">
                共 {batch.summary.succeeded + batch.summary.failed} 份
              </Typography>
            </Stack>
            <Stack spacing={1.5}>
              <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" alignItems="center">
                <Chip size="small" color="primary" variant="outlined" label={`模板：${batch.template.label}`} />
                <Chip
                  size="small"
                  variant="outlined"
                  label={`首份 ${batch.baseDate} · 间隔 ${batch.intervalDays} 天`}
                />
                <Chip size="small" color="success" variant="outlined" label={`成功 ${batch.summary.succeeded}`} />
                {batch.summary.failed > 0 ? (
                  <Chip size="small" color="error" variant="outlined" label={`失败 ${batch.summary.failed}`} />
                ) : null}
                <Tooltip title={batch.batchId}>
                  <Chip size="small" variant="outlined" label={`批次 ${shortBatchId(batch.batchId)}`} />
                </Tooltip>
              </Stack>

              <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" alignItems="center">
                <FormControlLabel
                  sx={{ mr: 0 }}
                  control={
                    <Checkbox
                      size="small"
                      checked={allSelected}
                      indeterminate={someSelected}
                      disabled={disabledAll || selectableSeqs.length === 0}
                      onChange={(e) => {
                        if (e.target.checked) selectAll();
                        else clearSelection();
                      }}
                      inputProps={{ 'aria-label': '全选可保存的病历' }}
                    />
                  }
                  label={
                    <Typography variant="body2">
                      全选（已选 {selectedCount}/{selectableSeqs.length}）
                    </Typography>
                  }
                />
                <Button
                  size="small"
                  variant="text"
                  onClick={clearSelection}
                  disabled={disabledAll || selectedCount === 0}
                >
                  取消全选
                </Button>
                <Box sx={{ flexGrow: 1 }} />
                <Button
                  size="small"
                  variant="contained"
                  startIcon={<SaveIcon />}
                  onClick={() => void handleSave('selected')}
                  disabled={disabledAll || selectedCount === 0}
                >
                  {saving ? '保存中…' : `保存选中${selectedCount > 0 ? `（${selectedCount}）` : ''}`}
                </Button>
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={<SaveIcon />}
                  onClick={() => void handleSave('all')}
                  disabled={disabledAll || selectableSeqs.length === 0}
                >
                  {saving ? '保存中…' : '全部保存'}
                </Button>
              </Stack>

              <Alert severity="warning" icon={false} sx={{ py: 0.25 }}>
                <Typography variant="caption">
                  批量生成内容为模拟病历，须由医师审核后使用；失败项不可保存。
                </Typography>
              </Alert>

              {similarityChecking ? (
                <Typography variant="caption" color="text.secondary">
                  正在检查已勾选病历的相似度…
                </Typography>
              ) : null}
              {similarityPairs.length > 0 ? (
                <Alert severity="warning" icon={false} sx={{ py: 0.5 }}>
                  <Typography variant="body2">
                    发现 {similarityPairs.length} 组疑似相似病历，涉及 {similarRecordCount} 份，请人工核对后再保存。
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    相似度仅作提示，不会阻止保存。
                  </Typography>
                </Alert>
              ) : null}

              <Grid container spacing={2}>
                {drafts.map((draft) => (
                  <Grid item xs={12} lg={6} key={draft.seqNo}>
                    <RecordBatchCard
                      draft={draft}
                      checked={selectedSeqs.indexOf(draft.seqNo) >= 0}
                      similarMatches={similarBySeq.get(draft.seqNo)}
                      disabled={disabledAll}
                      onCheck={(checked) => toggleOne(draft.seqNo, checked)}
                      onChangeContent={(content) => changeDraftContent(draft.seqNo, content)}
                      onCopy={() => void copyText(draft.content)}
                    />
                  </Grid>
                ))}
              </Grid>
            </Stack>
          </CardContent>
        </Card>
      ) : null}

      <ProgressionTemplateDialog
        open={templateDialog !== null}
        diagnosis={templateDialog ? templateDialog.diagnosis : ''}
        options={templateDialog ? templateDialog.options : []}
        onCancel={() => setTemplateDialog(null)}
        onConfirm={(templateKey) => {
          setTemplateDialog(null);
          void runGenerate(templateKey);
        }}
      />
    </>
  );
}
