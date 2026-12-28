/**
 * 病历生成页：左输入右输出；生成中显示「AI 正在生成…」；输出可编辑；
 * 一键复制、保存到历史、重新生成（成功后可对比上一次与本次）；生成失败不丢输入；输出区顶部固定免责提示。
 * 诊断 / 病情默认取患者档案的「目前诊断」「现病史」，可临时改；档案六项资料自动引用。
 *
 * 批量能力：页面下方「批量生成」面板（RecordBatchPanel）独立维护 2-30 份的生成/勾选保存状态，
 * 不覆盖这里的单份编辑器；历史列表展示编号/日期并按 batchId 简单分组。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import Accordion from '@mui/material/Accordion';
import AccordionDetails from '@mui/material/AccordionDetails';
import AccordionSummary from '@mui/material/AccordionSummary';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Divider from '@mui/material/Divider';
import Grid from '@mui/material/Grid';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import AssessmentOutlinedIcon from '@mui/icons-material/AssessmentOutlined';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import HistoryIcon from '@mui/icons-material/History';
import LayersIcon from '@mui/icons-material/Layers';
import SaveIcon from '@mui/icons-material/Save';
import RefreshIcon from '@mui/icons-material/Refresh';
import { patientsApi } from '../api/patients';
import { recordsApi } from '../api/records';
import { useApi } from '../hooks/useApi';
import { notify } from '../api/notify';
import { usePatientStore } from '../store/patientStore';
import LoadingState from '../components/LoadingState';
import RecordBatchPanel from '../components/RecordBatchPanel';
import AdmissionRecordPanel from '../components/AdmissionRecordPanel';
import VisitSelect from '../components/VisitSelect';
import { usePatientVisits } from '../hooks/usePatientVisits';
import PatientQuickSwitch from '../components/PatientQuickSwitch';
import RecordHistoryDrawer from '../components/RecordHistoryDrawer';
import RecordCompareDialog from '../components/RecordCompareDialog';
import RecordSimilarityDialog from '../components/RecordSimilarityDialog';
import { CLINICAL_KEYS, ClinicalSummary, clinicalFromPatient } from '../components/PatientClinicalFields';
import { copyText } from '../utils/clipboard';
import type { MedicalRecordBrief, PatientDetail, RecordSimilarityMatch } from '../types';

const GENERATE_DISCLAIMER = 'AI 生成内容为模拟病历，须由医师审核后使用。';
const RECORD_MODES = [
  { key: 'daily', label: '日常病历生成' },
  { key: 'admission', label: '入院记录生成' },
] as const;

export default function RecordGeneratePage() {
  const { id } = useParams();
  const patientId = Number(id);
  const [searchParams, setSearchParams] = useSearchParams();
  const recordId = searchParams.get('recordId');
  const mode = searchParams.get('mode') === 'admission' ? 'admission' : 'daily';
  const navigate = useNavigate();
  const setCurrent = usePatientStore((s) => s.setCurrent);

  const [diagnosis, setDiagnosis] = useState('');
  const [history, setHistory] = useState('');
  const [currentMedication, setCurrentMedication] = useState('');
  const [content, setContent] = useState('');
  const [contentRaw, setContentRaw] = useState('');
  const [templateVersion, setTemplateVersion] = useState<string | null>(null);
  const [modelName, setModelName] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  /** 批量生成/保存中：禁用单份生成，避免并发 AI 请求与状态串扰 */
  const [batchBusy, setBatchBusy] = useState(false);
  const [admissionBusy, setAdmissionBusy] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  /** 重新生成对比：previous=点击前的正文，current=本次返回正文 */
  const [compare, setCompare] = useState<{ previous: string; current: string } | null>(null);
  /** 复制的保存/重复检测进行中 */
  const [copyChecking, setCopyChecking] = useState(false);
  /** 需要用户确认的高相似度病历 */
  const [similarityRisk, setSimilarityRisk] = useState<{ text: string; matches: RecordSimilarityMatch[] } | null>(null);

  const detailState = useApi(() => patientsApi.detail(patientId), [patientId]);
  const patient = detailState.data as PatientDetail | null;
  const visitsState = usePatientVisits(patientId);
  const selectedVisit = visitsState.selected;
  const selectedVisitId = selectedVisit?.id;
  const historyState = useApi(() => recordsApi.list(patientId, selectedVisitId), [patientId, selectedVisitId]);

  useEffect(() => {
    if (patient) setCurrent(patient);
  }, [patient, setCurrent]);

  // 诊断 / 病情默认预填档案内容：只在首次拿到档案时填一次，不覆盖用户已输入；
  // 从历史病历载入（带 recordId）时以病历内容为准，不预填。
  const prefilledRef = useRef(false);
  // 通过顶部 mini 下拉切换患者时，重置上一患者的编辑与生成状态
  useEffect(() => {
    prefilledRef.current = false;
    setDiagnosis('');
    setHistory('');
    setCurrentMedication('');
    setContent('');
    setContentRaw('');
    setTemplateVersion(null);
    setModelName(null);
    setCompare(null);
    setSimilarityRisk(null);
  }, [patientId, selectedVisitId]);

  useEffect(() => {
    if (!patient || recordId || prefilledRef.current) return;
    prefilledRef.current = true;
    setDiagnosis(selectedVisit?.primaryDiagnosis || patient.currentDiagnosis || '');
    setHistory(patient.presentIllness ?? '');
    setCurrentMedication(patient.currentMedication ?? '');
  }, [patient, recordId, selectedVisit, selectedVisitId]);

  /** 档案里六个病情字段已填写几项（提示用户去补充缺失项） */
  const filledClinical = useMemo(() => {
    const values = clinicalFromPatient(patient);
    return CLINICAL_KEYS.filter((key) => values[key].trim() !== '').length;
  }, [patient]);

  // 从详情页带 recordId 进入：载入既有病历
  useEffect(() => {
    if (!recordId) return;
    recordsApi
      .detail(Number(recordId))
      .then((rec) => {
        setDiagnosis(rec.diagnosis ?? '');
        setHistory(rec.history ?? '');
        setCurrentMedication(rec.currentMedication ?? '');
        setContent(rec.content);
        setContentRaw(rec.contentRaw ?? '');
        setTemplateVersion(rec.templateVersion);
      })
      .catch(() => {
        /* 已 toast */
      });
  }, [recordId]);

  const canGenerate = useMemo(
    () => Boolean(patientId) && !generating && !batchBusy,
    [patientId, generating, batchBusy],
  );

  const modeSwitchDisabled = generating || batchBusy || admissionBusy || saving || copyChecking;

  /** 切换「日常病历生成 / 入院记录生成」卡片；保留当前住院参数，无需刷新页面 */
  function switchMode(next: 'daily' | 'admission') {
    if (modeSwitchDisabled || next === mode) return;
    const nextParams = new URLSearchParams(searchParams);
    if (next === 'admission') nextParams.set('mode', 'admission');
    else nextParams.delete('mode');
    setSearchParams(nextParams, { replace: true });
  }

  /**
   * @param compareWithPrevious true=「重新生成」：先记下点击前编辑区正文，成功后弹左右对比；
   *                            false=首次「生成模拟病历」，不弹对比。
   */
  async function handleGenerate(compareWithPrevious = false) {
    if (!patientId) return;
    const previous = compareWithPrevious ? content : '';
    setGenerating(true);
    try {
      const res = await recordsApi.generate({ patientId, visitId: selectedVisitId, diagnosis, history, currentMedication });
      setContent(res.content);
      setContentRaw(res.raw);
      setTemplateVersion(res.templateVersion);
      setModelName(res.modelName);
      notify(res.mock ? '生成完成（Mock 模式，示例文本）' : '生成完成', 'success');
      // 只有「重新生成」且上一次确实有内容时才弹对比，首次生成/空编辑器不打扰
      if (compareWithPrevious && previous.trim() !== '' && res.content.trim() !== '') {
        setCompare({ previous, current: res.content });
      }
    } catch {
      // 生成失败：保留输入，仅提示（不丢输入）
    } finally {
      setGenerating(false);
    }
  }

  async function handleCopy(textArg?: string) {
    const text = textArg ?? content;
    if (!text.trim()) {
      notify('病历正文为空，无法复制', 'warning');
      return;
    }
    if (copyChecking) return;

    setCopyChecking(true);
    try {
      // 复制前自动保存到历史；后端同时返回同患者历史中的高相似度病历。
      const result = await recordsApi.copyCheck({
        patientId,
        visitId: selectedVisitId,
        diagnosis,
        history,
        currentMedication,
        content: text,
        contentRaw: contentRaw || undefined,
        templateVersion: templateVersion || undefined,
      });
      historyState.reload();

      if (result.matches.length > 0) {
        setSimilarityRisk({ text, matches: result.matches });
        return;
      }

      await copyText(text);
      notify(result.created ? '已保存到历史并复制' : '内容已复制', 'success');
    } catch {
      // 保存或检测失败：不静默复制，错误由 axios 拦截器提示
    } finally {
      setCopyChecking(false);
    }
  }

  async function handleRiskCopy() {
    if (!similarityRisk) return;
    await copyText(similarityRisk.text);
    setSimilarityRisk(null);
    notify('已复制', 'success');
  }

  async function handleSave() {
    if (!content.trim()) {
      notify('病历正文为空，无法保存', 'warning');
      return;
    }
    setSaving(true);
    try {
      await recordsApi.save({
        patientId,
        visitId: selectedVisitId,
        diagnosis,
        history,
        currentMedication,
        content,
        contentRaw: contentRaw || undefined,
        templateVersion: templateVersion || undefined,
      });
      notify('已保存到历史', 'success');
      historyState.reload();
    } catch {
      /* 已 toast */
    } finally {
      setSaving(false);
    }
  }

  const historyRecords = (historyState.data as MedicalRecordBrief[] | null) ?? [];

  return (
    <Box>
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        spacing={1}
        alignItems={{ xs: 'stretch', sm: 'flex-start' }}
        justifyContent="space-between"
        sx={{ mb: 1 }}
      >
        <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
          <Button
            startIcon={<ArrowBackIcon />}
            onClick={() => navigate('/patients')}
            sx={{ flexShrink: 0 }}
          >
            返回患者管理
          </Button>
          <PatientQuickSwitch
            currentPatientId={patientId}
            currentPatientName={patient?.name}
            currentPatientLabel={
              patient
                ? `${patient.bedNo?.trim() || '—'}-${patient.name}-${patient.gender?.trim() || '—'}`
                : undefined
            }
            disabled={generating || batchBusy || admissionBusy}
            onSelect={(nextPatient) =>
              navigate(
                `/patients/${nextPatient.id}/record${mode === 'admission' ? '?mode=admission' : ''}`,
              )
            }
          />
          <Box
            role="tablist"
            aria-label="病历生成模式"
            sx={{ display: 'flex', alignItems: 'center', gap: 1, flexShrink: 0 }}
          >
            {RECORD_MODES.map((item) => {
              const active = mode === item.key;
              return (
                <Button
                  key={item.key}
                  role="tab"
                  aria-selected={active}
                  variant={active ? 'contained' : 'outlined'}
                  size="small"
                  disabled={modeSwitchDisabled}
                  onClick={() => switchMode(item.key)}
                  sx={{
                    minWidth: 0,
                    px: 1.5,
                    py: 0.8,
                    borderRadius: 1.5,
                    fontWeight: active ? 800 : 600,
                    fontSize: 13,
                    whiteSpace: 'nowrap',
                    ...(active
                      ? { boxShadow: '0 6px 18px -12px rgba(216,180,106,0.9)' }
                      : {
                          bgcolor: 'rgba(255,255,255,0.02)',
                          borderColor: 'rgba(255,224,150,0.28)',
                          color: 'text.primary',
                        }),
                  }}
                >
                  {item.label}
                </Button>
              );
            })}
          </Box>
        </Stack>
        <Button
          variant="outlined"
          startIcon={<AssessmentOutlinedIcon />}
          onClick={() =>
            navigate(
              `/patients/${patientId}/comprehensive${selectedVisitId ? `?visitId=${selectedVisitId}` : ''}`,
            )
          }
          disabled={
            !Number.isInteger(patientId) ||
            patientId <= 0 ||
            generating ||
            batchBusy ||
            admissionBusy
          }
          sx={{ flexShrink: 0, alignSelf: { xs: 'stretch', sm: 'center' } }}
        >
          检验检查分析
        </Button>
      </Stack>

      <LoadingState loading={detailState.loading} error={detailState.error} onRetry={detailState.reload}>
        {/* 日常病历生成：保留原有单份生成 + 批量生成流程 */}
        <Box sx={{ display: mode === 'daily' ? 'block' : 'none' }}>
        <Grid container spacing={2}>
          {/* 左：输入 */}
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
                  <Typography variant="h6">{patient?.name || '生成输入'}</Typography>
                  <VisitSelect
                    visits={visitsState.visits}
                    value={selectedVisitId}
                    onChange={visitsState.setVisitId}
                    disabled={generating || batchBusy}
                  />
                </Stack>
                {patient ? (
                  <Stack direction="row" spacing={1} useFlexGap sx={{ mb: 1, flexWrap: 'wrap' }}>
                    <Chip size="small" label={`姓名：${patient.name}`} />
                    <Chip size="small" label={`病历号：${patient.medicalRecordNo}`} />
                    <Chip size="small" label={`入院：${patient.admissionTime}`} />
                  </Stack>
                ) : null}
                <Typography variant="caption" color="text.secondary">
                  以上身份信息仅用于页面辨识，不发送给模型。
                </Typography>

                <Accordion
                  disableGutters
                  variant="outlined"
                  sx={{ mt: 1.5, mb: 2, '&:before': { display: 'none' } }}
                >
                  <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ minHeight: 44 }}>
                    <Stack direction="row" spacing={1} alignItems="center">
                      <Typography variant="body2">本次引用的患者档案资料</Typography>
                      <Chip
                        size="small"
                        variant="outlined"
                        color={filledClinical === CLINICAL_KEYS.length ? 'success' : 'warning'}
                        label={`已填 ${filledClinical}/${CLINICAL_KEYS.length}`}
                      />
                    </Stack>
                  </AccordionSummary>
                  <AccordionDetails>
                    <ClinicalSummary patient={patient} />
                    <Button
                      size="small"
                      sx={{ mt: 1 }}
                      onClick={() => navigate(`/patients/${patientId}`)}
                    >
                      去患者详情补充
                    </Button>
                  </AccordionDetails>
                </Accordion>

                <Stack spacing={2}>
                  <TextField
                    label="诊断"
                    placeholder="如：精神分裂症（偏执型）、双相情感障碍等"
                    helperText="默认取档案「目前诊断」，可临时修改（仅影响本次生成）"
                    value={diagnosis}
                    onChange={(e) => setDiagnosis(e.target.value)}
                    fullWidth
                    multiline
                    minRows={2}
                  />
                  <TextField
                    label="目前用药"
                    placeholder="如：奥氮平 10mg/日、碳酸锂 500mg 每日两次等"
                    helperText="默认取档案「目前用药」，可临时修改（仅影响本次生成）"
                    value={currentMedication}
                    onChange={(e) => setCurrentMedication(e.target.value)}
                    fullWidth
                    multiline
                    minRows={2}
                  />
                  <TextField
                    label="病情 / 病史要点"
                    placeholder="病程、主要症状、既往用药与本次住院背景等"
                    helperText="默认取档案「现病史」，可临时修改（仅影响本次生成）"
                    value={history}
                    onChange={(e) => setHistory(e.target.value)}
                    fullWidth
                    multiline
                    minRows={6}
                  />
                  <Typography variant="caption" color="text.secondary">
                    提示：生成失败不会清空你已填写的输入内容。
                  </Typography>
                </Stack>
              </CardContent>
            </Card>
          </Grid>

          {/* 右：输出 */}
          <Grid item xs={12} md={7}>
            <Card variant="outlined" sx={{ height: '100%', maxHeight: 'calc(100vh - 220px)' }}>
              <CardContent sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
                <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
                  <Typography variant="h6">生成结果（可编辑）</Typography>
                  <Stack direction="row" spacing={1} alignItems="center">
                    {modelName ? <Chip size="small" variant="outlined" label={modelName} /> : null}
                    {templateVersion ? (
                      <Chip size="small" variant="outlined" label={`模板 ${templateVersion}`} />
                    ) : null}
                  </Stack>
                </Stack>

                <Alert severity="warning" icon={false} sx={{ mb: 1, py: 0.25 }}>
                  <Typography variant="caption" sx={{ fontWeight: 600 }}>
                    {GENERATE_DISCLAIMER}
                  </Typography>
                </Alert>

                <Box sx={{ position: 'relative', flexGrow: 1 }}>
                  {generating ? (
                    <Box
                      sx={{
                        position: 'absolute',
                        inset: 0,
                        zIndex: 2,
                        bgcolor: 'rgba(10,42,54,0.62)',
                        backdropFilter: 'blur(6px)',
                        borderRadius: '10px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Typography color="primary" sx={{ fontWeight: 600 }}>
                        AI 正在生成…
                      </Typography>
                    </Box>
                  ) : null}
                  <TextField
                    value={content}
                    onChange={(e) => setContent(e.target.value)}
                    placeholder="点击「生成模拟病历」后，结果将显示在此；也可直接编辑。"
                    multiline
                    fullWidth
                    minRows={8}
                    InputProps={{ className: 'record-output' }}
                    sx={{
                      height: '100%',
                      '& .MuiInputBase-root': {
                        height: '100%',
                        minHeight: 'auto',
                        alignItems: 'flex-start',
                        overflow: 'auto',
                      },
                      '& .MuiInputBase-input': {
                        height: '100% !important',
                        overflow: 'auto !important',
                      },
                    }}
                  />
                </Box>

                <Divider sx={{ my: 1.5 }} />
                <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" alignItems="center">
                  <Button
                    variant="contained"
                    startIcon={<AutoAwesomeIcon />}
                    disabled={!canGenerate}
                    onClick={() => void handleGenerate(false)}
                  >
                    {generating ? 'AI 正在生成…' : '生成模拟病历'}
                  </Button>
                  <Button
                    variant="contained"
                    startIcon={<LayersIcon />}
                    onClick={() => setBatchOpen(true)}
                    disabled={generating || batchBusy}
                  >
                    批量生成
                  </Button>
                  <Button
                    variant="outlined"
                    startIcon={<ContentCopyIcon />}
                    onClick={() => void handleCopy()}
                    disabled={copyChecking}
                  >
                    {copyChecking ? '保存并检查…' : '一键复制'}
                  </Button>
                  <Button
                    variant="text"
                    startIcon={<RefreshIcon />}
                    onClick={() => void handleGenerate(true)}
                    disabled={!canGenerate}
                  >
                    重新生成
                  </Button>
                  <Box sx={{ flexGrow: 1 }} />
                  <Stack direction="row" spacing={1} sx={{ flexShrink: 0 }}>
                    <Button
                      variant="outlined"
                      startIcon={<SaveIcon />}
                      onClick={() => void handleSave()}
                      disabled={saving}
                    >
                      {saving ? '保存中…' : '保存到历史'}
                    </Button>
                    <Button
                      variant="outlined"
                      startIcon={<HistoryIcon />}
                      onClick={() => setHistoryOpen(true)}
                    >
                      历史病历
                    </Button>
                  </Stack>
                </Stack>
                <Typography variant="caption" color="text.secondary" sx={{ mt: 1 }}>
                  重新生成会保留本次结果，并在完成后弹出「上一次 / 本次」横向对比。
                </Typography>
              </CardContent>
            </Card>
          </Grid>
        </Grid>
        </Box>

        {/* 入院记录生成：现病史改写（不覆盖患者档案，保存进历史病历） */}
        {patient ? (
          <Box sx={{ display: mode === 'admission' ? 'block' : 'none' }}>
            <AdmissionRecordPanel
              patient={patient}
              patientId={patientId}
              visits={visitsState.visits}
              selectedVisitId={selectedVisitId}
              selectedVisit={selectedVisit}
              onVisitChange={visitsState.setVisitId}
              onSaved={() => historyState.reload()}
              onOpenHistory={() => setHistoryOpen(true)}
              onBusyChange={setAdmissionBusy}
            />
          </Box>
        ) : null}
      </LoadingState>

      {/* 批量生成（同患者多份）：控制项在 Drawer，结果仍展示在页面下方 */}
      {Number.isInteger(patientId) && patientId > 0 ? (
        <Box sx={{ display: mode === 'daily' ? 'block' : 'none' }}>
          <RecordBatchPanel
            open={batchOpen}
            onClose={() => setBatchOpen(false)}
            patientId={patientId}
            visitId={selectedVisitId}
            diagnosis={diagnosis}
            history={history}
            currentMedication={currentMedication}
            disabled={generating}
            onBusyChange={setBatchBusy}
            onSaved={() => void historyState.reload()}
          />
        </Box>
      ) : null}

      <RecordHistoryDrawer
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        records={historyRecords}
        onChanged={() => void historyState.reload()}
      />

      <RecordCompareDialog
        open={compare !== null}
        previous={compare ? compare.previous : ''}
        current={compare ? compare.current : ''}
        onClose={() => setCompare(null)}
        onCopy={(text) => void handleCopy(text)}
      />

      <RecordSimilarityDialog
        open={similarityRisk !== null}
        matches={similarityRisk?.matches ?? []}
        onCancel={() => setSimilarityRisk(null)}
        onCopy={() => void handleRiskCopy()}
      />
    </Box>
  );
}
