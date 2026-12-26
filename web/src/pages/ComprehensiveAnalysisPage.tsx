/**
 * 综合分析：同时勾选检验报告与检查报告，调用 AI 生成一份统一纯文本综合结论。
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Checkbox from '@mui/material/Checkbox';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import Divider from '@mui/material/Divider';
import Grid from '@mui/material/Grid';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import CloudDownloadIcon from '@mui/icons-material/CloudDownload';
import PsychologyIcon from '@mui/icons-material/Psychology';
import { analysesApi } from '../api/analyses';
import { imagingApi } from '../api/imaging';
import { labsApi } from '../api/labs';
import { notify } from '../api/notify';
import { patientsApi } from '../api/patients';
import AnalysisTabs from '../components/AnalysisTabs';
import VisitSelect from '../components/VisitSelect';
import LoadingState from '../components/LoadingState';
import MarkdownText from '../components/MarkdownText';
import { ClinicalCitationChips } from '../components/PatientClinicalFields';
import { useApi } from '../hooks/useApi';
import { usePatientVisits } from '../hooks/usePatientVisits';
import type { ImagingReportBrief, LabReportBrief, PatientDetail } from '../types';

const MAX_PER_KIND = 20;

function toggleId(list: number[], id: number, checked: boolean): number[] {
  if (!checked) return list.filter((item) => item !== id);
  return list.includes(id) ? list : [...list, id];
}

export default function ComprehensiveAnalysisPage() {
  const { id } = useParams();
  const patientId = Number(id);
  const navigate = useNavigate();

  const [labIds, setLabIds] = useState<number[]>([]);
  const [imagingIds, setImagingIds] = useState<number[]>([]);
  const [analyzing, setAnalyzing] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  const patientState = useApi(() => patientsApi.detail(patientId), [patientId]);
  const patient = patientState.data as PatientDetail | null;
  const visitsState = usePatientVisits(patientId);
  const selectedVisitId = visitsState.selected?.id;
  const labsState = useApi(() => labsApi.reports(patientId, selectedVisitId), [patientId, selectedVisitId]);
  const imagingState = useApi(() => imagingApi.reports(patientId, selectedVisitId), [patientId, selectedVisitId]);
  const labReports = useMemo(() => labsState.data ?? [], [labsState.data]);
  const imagingReports = useMemo(() => imagingState.data ?? [], [imagingState.data]);

  useEffect(() => {
    const validLabs = new Set(labReports.map((r) => r.id));
    const validImaging = new Set(imagingReports.map((r) => r.id));
    setLabIds((prev) => {
      const next = prev.filter((item) => validLabs.has(item));
      return next.length === prev.length ? prev : next;
    });
    setImagingIds((prev) => {
      const next = prev.filter((item) => validImaging.has(item));
      return next.length === prev.length ? prev : next;
    });
  }, [labReports, imagingReports]);

  /** 选择变化后清空上一次结论，避免把旧结果误认为新选择的分析 */
  useEffect(() => {
    setResult(null);
  }, [labIds, imagingIds]);

  function setLabChecked(id: number, checked: boolean) {
    if (checked && labIds.length >= MAX_PER_KIND) {
      notify(`单次最多选择 ${MAX_PER_KIND} 份检验报告`, 'warning');
      return;
    }
    setLabIds((prev) => toggleId(prev, id, checked));
  }

  function setImagingChecked(id: number, checked: boolean) {
    if (checked && imagingIds.length >= MAX_PER_KIND) {
      notify(`单次最多选择 ${MAX_PER_KIND} 份检查报告`, 'warning');
      return;
    }
    setImagingIds((prev) => toggleId(prev, id, checked));
  }

  async function handleAnalyze() {
    if (!labIds.length && !imagingIds.length) {
      notify('请至少选择一份检验或检查报告', 'warning');
      return;
    }
    setAnalyzing(true);
    try {
      const res = await analysesApi.interpretComprehensive(patientId, labIds, imagingIds);
      setResult(res.result);
      notify(res.mock ? '综合分析完成（Mock 模式）' : '综合分析完成', 'success');
    } catch {
      /* 已由拦截器 / 全局对话框提示 */
    } finally {
      setAnalyzing(false);
    }
  }

  /**
   * 一键拉取本次住院周期内的检验与检查结果。
   * 只传 visitId，不传日期区间：后端按该次住院的「入院日 ~ 出院日/今天」作为默认查询范围。
   * 两个通道互不阻塞；一个失败时仍展示另一个成功的结果。
   */
  async function handlePullVisitReports() {
    if (!selectedVisitId) {
      notify('请先选择当前住院记录', 'warning');
      return;
    }
    setPulling(true);
    try {
      const [labOutcome, imagingOutcome] = await Promise.allSettled([
        labsApi.fetch(
          { patientId, visitId: selectedVisitId, mode: 'http', force: true },
          { silentError: true },
        ),
        imagingApi.fetch(
          { patientId, visitId: selectedVisitId, force: true },
          { silentError: true },
        ),
      ]);

      const errorOf = (reason: unknown): { code?: number; message: string } => {
        if (reason && typeof reason === 'object') {
          const r = reason as { code?: unknown; message?: unknown };
          return {
            code: typeof r.code === 'number' ? r.code : undefined,
            message: typeof r.message === 'string' ? r.message : '',
          };
        }
        return { message: String(reason ?? '') };
      };

      const labOk = labOutcome.status === 'fulfilled';
      const imagingOk = imagingOutcome.status === 'fulfilled';
      const labCount = labOk ? labOutcome.value.reports?.length ?? 0 : 0;
      const imagingCount = imagingOk
        ? imagingOutcome.value.parsedCount ?? imagingOutcome.value.reports?.length ?? 0
        : 0;
      const labError = labOk ? null : errorOf(labOutcome.reason);
      const imagingError = imagingOk ? null : errorOf(imagingOutcome.reason);
      // 5003 / 5103 是院内查询为空的业务码，不是系统故障，文案上单独区分
      const labNoData =
        !!labError && (labError.code === 5003 || labError.message.includes('未查询到'));
      const imagingNoData =
        !!imagingError &&
        (imagingError.code === 5103 ||
          imagingError.message.includes('暂无影像') ||
          imagingError.message.includes('未查询到'));

      labsState.reload();
      imagingState.reload();

      const parts: string[] = [];
      let failed = false;
      if (labOk) parts.push(`检验 ${labCount} 份`);
      else if (labNoData) parts.push('检验未查询到');
      else {
        parts.push('检验拉取失败');
        failed = true;
      }
      if (imagingOk) parts.push(`检查 ${imagingCount} 条`);
      else if (imagingNoData) parts.push('检查未查询到');
      else {
        parts.push('检查拉取失败');
        failed = true;
      }

      const noResults =
        (labOk ? labCount === 0 : labNoData) && (imagingOk ? imagingCount === 0 : imagingNoData);
      const warnings = imagingOk ? imagingOutcome.value.warnings ?? [] : [];
      const warningText = warnings.length ? `（${warnings.join('；')}）` : '';

      if (noResults) {
        notify(`本次住院未查询到检验或检查结果${warningText}`, 'info');
      } else if (failed) {
        const anySuccess = labOk || imagingOk;
        notify(
          `${anySuccess ? '部分完成' : '拉取失败'}：${parts.join('，')}${warningText}`,
          anySuccess ? 'warning' : 'error',
        );
      } else {
        notify(`拉取完成：${parts.join('，')}${warningText}`, 'success');
      }
    } finally {
      setPulling(false);
    }
  }

  const totalSelected = labIds.length + imagingIds.length;

  return (
    <Box>
      <Button startIcon={<ArrowBackIcon />} onClick={() => navigate('/patients')} sx={{ mb: 1 }}>
        返回患者管理
      </Button>
      <AnalysisTabs patientId={patientId} current="comprehensive" />

      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        justifyContent="space-between"
        alignItems={{ xs: 'stretch', sm: 'center' }}
        spacing={1.5}
        sx={{ mb: 2 }}
      >
        <Box>
          <Typography variant="h5">综合分析</Typography>
          {patient ? (
            <Typography variant="body2" color="text.secondary">
              {patient.name} · 病历号 {patient.medicalRecordNo} · 入院 {patient.admissionTime}
            </Typography>
          ) : null}
          {patient ? (
            <ClinicalCitationChips patient={patient} onEdit={() => navigate(`/patients/${patientId}`)} />
          ) : null}
        </Box>
        <Stack
          direction="row"
          spacing={1}
          flexWrap="wrap"
          useFlexGap
          sx={{ alignSelf: { xs: 'stretch', sm: 'center' }, justifyContent: { xs: 'flex-end', sm: 'flex-end' } }}
        >
          <Button
            variant="outlined"
            startIcon={
              pulling ? <CircularProgress size={16} color="inherit" /> : <CloudDownloadIcon />
            }
            disabled={pulling || analyzing || !selectedVisitId}
            onClick={() => void handlePullVisitReports()}
            title="拉取当前住院入院日 ~ 出院日/今天内的检验和检查报告"
            sx={{ flex: { xs: '1 1 auto', sm: 'none' } }}
          >
            {pulling ? '拉取中…' : '一键拉取本次住院检验检查'}
          </Button>
          <Button
            variant="contained"
            startIcon={analyzing ? <CircularProgress size={16} color="inherit" /> : <PsychologyIcon />}
            disabled={analyzing || pulling || totalSelected === 0}
            onClick={() => void handleAnalyze()}
            sx={{ flex: { xs: '1 1 auto', sm: 'none' } }}
          >
            {analyzing ? '综合分析中…' : `AI 综合分析（${totalSelected}）`}
          </Button>
        </Stack>
      </Stack>

      <Box sx={{ mb: 1.5 }}>
        <VisitSelect
          visits={visitsState.visits}
          value={selectedVisitId}
          onChange={visitsState.setVisitId}
          disabled={analyzing || pulling}
        />
      </Box>

      <Alert severity="info" sx={{ mb: 2 }}>
        勾选需要一起分析的检验报告和检查报告。检查报告正文未获取时，分析前会自动补拉。
      </Alert>

      <Grid container spacing={2} alignItems="stretch">
        <Grid item xs={12} md={5}>
          <Stack spacing={2}>
            <Card variant="outlined">
            <CardContent>
              <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 0.5 }}>
                <Typography variant="h6">检验报告（{labReports.length}）</Typography>
                <Typography variant="caption" color="text.secondary">
                  已选 {labIds.length}/{MAX_PER_KIND}
                </Typography>
              </Stack>
              <Stack direction="row" alignItems="center" spacing={0.5} sx={{ mb: 0.5 }}>
                <Checkbox
                  size="small"
                  checked={labReports.length > 0 && labReports.length <= MAX_PER_KIND && labIds.length === labReports.length}
                  indeterminate={labIds.length > 0 && labIds.length < labReports.length}
                  onChange={(e) =>
                    setLabIds(e.target.checked ? labReports.slice(0, MAX_PER_KIND).map((r) => r.id) : [])
                  }
                />
                <Typography variant="caption" color="text.secondary">全选</Typography>
                <Box sx={{ flexGrow: 1 }} />
                <Button size="small" disabled={!labIds.length} onClick={() => setLabIds([])} sx={{ minWidth: 0 }}>
                  清空
                </Button>
              </Stack>
              <LoadingState
                loading={labsState.loading}
                error={labsState.error}
                onRetry={labsState.reload}
                empty={labReports.length === 0}
                emptyText="暂无检验报告"
                minHeight={140}
              >
                <Box sx={{ maxHeight: { xs: 260, md: 300 }, overflowY: 'auto', pr: 0.5 }}>
                  <Stack spacing={0.5}>
                    {labReports.map((r: LabReportBrief) => (
                      <Stack key={r.id} direction="row" alignItems="center" spacing={0.25}>
                        <Checkbox
                          size="small"
                          checked={labIds.includes(r.id)}
                          onChange={(e) => setLabChecked(r.id, e.target.checked)}
                          inputProps={{ 'aria-label': `选择检验报告 ${r.reportTime}` }}
                        />
                        <Box sx={{ minWidth: 0, flex: 1 }}>
                          <Stack direction="row" justifyContent="space-between" gap={1}>
                            <Typography variant="body2" sx={{ fontWeight: 600 }}>{r.reportTime.slice(0, 16)}</Typography>
                            <Chip size="small" variant="outlined" label={r.abnormalCount > 0 ? `异常 ${r.abnormalCount}` : '无异常'} />
                          </Stack>
                          <Typography variant="caption" color="text.secondary" noWrap display="block">
                            {r.reportType || '未分类'} · 指标 {r.itemCount} 项
                          </Typography>
                        </Box>
                      </Stack>
                    ))}
                  </Stack>
                </Box>
              </LoadingState>
            </CardContent>
          </Card>
            <Card variant="outlined">
            <CardContent>
              <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 0.5 }}>
                <Typography variant="h6">检查报告（{imagingReports.length}）</Typography>
                <Typography variant="caption" color="text.secondary">
                  已选 {imagingIds.length}/{MAX_PER_KIND}
                </Typography>
              </Stack>
              <Stack direction="row" alignItems="center" spacing={0.5} sx={{ mb: 0.5 }}>
                <Checkbox
                  size="small"
                  checked={imagingReports.length > 0 && imagingReports.length <= MAX_PER_KIND && imagingIds.length === imagingReports.length}
                  indeterminate={imagingIds.length > 0 && imagingIds.length < imagingReports.length}
                  onChange={(e) =>
                    setImagingIds(e.target.checked ? imagingReports.slice(0, MAX_PER_KIND).map((r) => r.id) : [])
                  }
                />
                <Typography variant="caption" color="text.secondary">全选</Typography>
                <Box sx={{ flexGrow: 1 }} />
                <Button size="small" disabled={!imagingIds.length} onClick={() => setImagingIds([])} sx={{ minWidth: 0 }}>
                  清空
                </Button>
              </Stack>
              <LoadingState
                loading={imagingState.loading}
                error={imagingState.error}
                onRetry={imagingState.reload}
                empty={imagingReports.length === 0}
                emptyText="暂无检查报告"
                minHeight={140}
              >
                <Box sx={{ maxHeight: { xs: 260, md: 300 }, overflowY: 'auto', pr: 0.5 }}>
                  <Stack spacing={0.5}>
                    {imagingReports.map((r: ImagingReportBrief) => (
                      <Stack key={r.id} direction="row" alignItems="center" spacing={0.25}>
                        <Checkbox
                          size="small"
                          checked={imagingIds.includes(r.id)}
                          onChange={(e) => setImagingChecked(r.id, e.target.checked)}
                          inputProps={{ 'aria-label': `选择检查报告 ${r.examDate}` }}
                        />
                        <Box sx={{ minWidth: 0, flex: 1 }}>
                          <Stack direction="row" justifyContent="space-between" gap={1}>
                            <Typography variant="body2" sx={{ fontWeight: 600 }}>{r.examDate}</Typography>
                            <Chip
                              size="small"
                              variant="outlined"
                              label={r.detailStatus === 'ok' ? '正文已获取' : r.detailStatus === 'failed' ? '正文获取失败' : '待补正文'}
                            />
                          </Stack>
                          <Typography variant="caption" color="text.secondary" noWrap display="block">
                            {[r.examType, r.bodyPart, r.examMethod].filter(Boolean).join(' · ') || '未分类'}
                          </Typography>
                        </Box>
                      </Stack>
                    ))}
                  </Stack>
                </Box>
              </LoadingState>
            </CardContent>
          </Card>
          </Stack>
        </Grid>

        <Grid item xs={12} md={7}>
          <Card variant="outlined" sx={{ height: '100%', minHeight: 420 }}>
            <CardContent sx={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
              <Typography variant="h6" sx={{ mb: 1 }}>AI 综合分析结论</Typography>
              <Divider sx={{ mb: 1.5 }} />
              {result ? (
                <Box sx={{ overflowY: 'auto', flexGrow: 1, pr: 0.5 }}>
                  <MarkdownText text={result} />
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1.5 }}>
                    以上为 AI 生成的分析参考，须由医师结合临床综合判断。
                  </Typography>
                </Box>
              ) : (
                <Box
                  sx={{
                    flexGrow: 1,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    py: 8,
                    color: 'text.secondary',
                  }}
                >
                  <Typography variant="body2">勾选左侧报告并点击「AI 综合分析」后，结论显示在这里。</Typography>
                </Box>
              )}
            </CardContent>
          </Card>
        </Grid>
      </Grid>
    </Box>
  );
}
