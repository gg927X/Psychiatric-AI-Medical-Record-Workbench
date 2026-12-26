/**
 * 影像报告页：拉取 RIS 影像列表 → 看正文 → AI 单份解读 / 综合评估 → 复制。
 *
 * 栏目归属：本页是侧栏一级栏目「检查分析」的落地页（与「检验分析」并列），
 * 不再作为检验栏目里的第三个子 Tab（用户决策，见 `components/AppLayout.tsx` 的 NAV_ITEMS 注释）。
 * 动线与检验页同源（进入某患者 → 选检查 → 看结论 → AI 收口），但两栏目互不从属，
 * 各自经 `/labs`、`/imaging` 的「选择患者」中转页进入。
 * 页面顶部保留「返回患者详情」按钮，保证从深链直接进来也能回到患者上下文。
 *
 * 几个关键取舍：
 *  - `AI 综合评估` 用 contained（核心价值、反复使用），`拉取影像报告` 用 outlined
 *    （一次性前置动作）——与检验页刻意相反，理由写在 PRD §6.2；
 *  - 手输病历号（≠ 当前患者）只做**临时预览**：不入库、不可勾选、不可 AI 分析，
 *    否则就是把他人影像报告写进当前患者档案（数据串档，风险远大于便利性）；
 *  - 报告正文一律纯文本渲染（`whiteSpace: 'pre-wrap'`），**绝不** dangerouslySetInnerHTML
 *    ——院内页面可能夹带脚本。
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
import Divider from '@mui/material/Divider';
import FormControlLabel from '@mui/material/FormControlLabel';
import Grid from '@mui/material/Grid';
import ListItemButton from '@mui/material/ListItemButton';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import CloudDownloadIcon from '@mui/icons-material/CloudDownload';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import PsychologyIcon from '@mui/icons-material/Psychology';
import RefreshIcon from '@mui/icons-material/Refresh';
import { imagingApi } from '../api/imaging';
import { analysesApi } from '../api/analyses';
import { patientsApi } from '../api/patients';
import { notify } from '../api/notify';
import { useApi } from '../hooks/useApi';
import LoadingState from '../components/LoadingState';
import AnalysisTabs from '../components/AnalysisTabs';
import VisitSelect from '../components/VisitSelect';
import { usePatientVisits } from '../hooks/usePatientVisits';
import ImagingAnalysisSections from '../components/ImagingAnalysisSections';
import ImagingAssessmentDialog from '../components/ImagingAssessmentDialog';
import { ClinicalCitationChips } from '../components/PatientClinicalFields';
import {
  IMAGING_DISCLAIMER,
  buildImagingFallbackText,
  buildImagingPlainText,
  examTypeHint,
} from '../utils/imagingText';
import type {
  ImagingAnalysisResult,
  ImagingDetailStatus,
  ImagingPreviewResult,
  ImagingReportBrief,
  ImagingReportDetail,
  PatientDetail,
} from '../types';

/** 综合评估默认勾选的份数（PRD 假设 A2：默认最近 10 份） */
const DEFAULT_CHECK_COUNT = 10;

/** 状态点颜色（暗色主题下的高对比取值） */
const STATUS_COLOR: Record<ImagingDetailStatus, string> = {
  ok: '#4ade80',
  pending: '#ffb74d',
  failed: '#ff6b6b',
};

/** 状态点符号 */
const STATUS_DOT: Record<ImagingDetailStatus, string> = {
  ok: '●',
  pending: '○',
  failed: '✕',
};

/** 状态文案 */
const STATUS_TEXT: Record<ImagingDetailStatus, string> = {
  ok: '已获取',
  pending: '待获取',
  failed: '失败',
};

/** 今天的本地日期串（YYYY-MM-DD） */
function todayStr(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export default function ImagingReportPage() {
  const { id } = useParams();
  const patientId = Number(id);
  const navigate = useNavigate();

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [checkedIds, setCheckedIds] = useState<number[]>([]);
  const [preview, setPreview] = useState<ImagingPreviewResult | null>(null);
  const [otherMode, setOtherMode] = useState(false);
  const [otherMrn, setOtherMrn] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [fetching, setFetching] = useState(false);
  const [detailFetchingId, setDetailFetchingId] = useState<number | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [singleResult, setSingleResult] = useState<ImagingAnalysisResult | null>(null);
  const [summaryOpen, setSummaryOpen] = useState(false);

  const patientState = useApi(() => patientsApi.detail(patientId), [patientId]);
  const patient = patientState.data as PatientDetail | null;

  const visitsState = usePatientVisits(patientId);
  const selectedVisit = visitsState.selected;
  const selectedVisitId = selectedVisit?.id;
  const reportsState = useApi(() => imagingApi.reports(patientId, selectedVisitId), [patientId, selectedVisitId]);
  const reports: ImagingReportBrief[] = useMemo(
    () => reportsState.data ?? [],
    [reportsState.data],
  );

  const detailState = useApi(
    () => (selectedId && !preview ? imagingApi.report(selectedId) : Promise.resolve(null)),
    [selectedId, preview],
  );
  const report = detailState.data as ImagingReportDetail | null;

  /** 报告集合变化（首次拉取 / 重新拉取）时，默认勾选最近 10 份 */
  const reportsKey = reports.map((r) => r.id).join(',');
  useEffect(() => {
    setCheckedIds(reports.slice(0, DEFAULT_CHECK_COUNT).map((r) => r.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportsKey]);

  /** 切换选中报告时清空上一次的单份解读结果，避免把 A 报告的结论看成 B 报告的 */
  useEffect(() => {
    setSingleResult(null);
  }, [selectedId]);

  const admissionDate = selectedVisit?.admissionTime
    ? selectedVisit.admissionTime.slice(0, 10)
    : patient?.admissionTime
      ? patient.admissionTime.slice(0, 10)
      : '';
  const visitEndDate = selectedVisit?.dischargeTime
    ? selectedVisit.dischargeTime.slice(0, 10)
    : todayStr();

  /** 切换住院时，查询日期默认回到该次住院的入院日 ~ 出院日/今天 */
  useEffect(() => {
    if (!selectedVisitId || !selectedVisit) return;
    setStartDate(selectedVisit.admissionTime.slice(0, 10));
    setEndDate(selectedVisit.dischargeTime ? selectedVisit.dischargeTime.slice(0, 10) : todayStr());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedVisitId]);

  const checkedReports = useMemo(
    () => reports.filter((r) => checkedIds.includes(r.id)),
    [reports, checkedIds],
  );

  const rangeText = useMemo(() => {
    if (!checkedReports.length) return '尚未勾选报告';
    const dates = checkedReports.map((r) => r.examDate).sort();
    const from = dates[0];
    const to = dates[dates.length - 1];
    return from && to ? `基于 ${checkedReports.length} 份报告（${from} ~ ${to}）` : `基于 ${checkedReports.length} 份报告`;
  }, [checkedReports]);

  /** 拉取影像列表 */
  async function handleFetch() {
    setFetching(true);
    try {
      const result = await imagingApi.fetch({
        patientId,
        visitId: selectedVisitId,
        force: true,
        ...(startDate ? { startDate } : {}),
        ...(endDate ? { endDate } : {}),
      });
      setPreview(null);
      setSelectedId(null);
      const suffix = result.warnings?.length ? `；${result.warnings.join('；')}` : '';
      notify(`拉取完成，共 ${result.parsedCount} 条影像报告${suffix}`, 'success');
      reportsState.reload();
    } catch {
      // 5101/5102/5103 已由拦截器 toast；这里不打断页面，用户可点「拉取影像报告」重试
    } finally {
      setFetching(false);
    }
  }

  /** 手输病历号临时预览（不入库） */
  async function handlePreview() {
    const mrn = otherMrn.trim();
    if (!mrn) {
      notify('请输入要查询的病历号', 'warning');
      return;
    }
    setFetching(true);
    try {
      const result = await imagingApi.preview({
        medicalRecordNo: mrn,
        ...(startDate ? { startDate } : {}),
        ...(endDate ? { endDate } : {}),
      });
      setPreview(result);
      setSelectedId(null);
      notify(`预览完成，共 ${result.parsedCount} 条（结果未保存到本患者档案）`, 'info');
    } catch {
      /* 已 toast */
    } finally {
      setFetching(false);
    }
  }

  /** 退出预览模式 */
  function exitPreview() {
    setPreview(null);
    setOtherMode(false);
    setOtherMrn('');
    reportsState.reload();
  }

  /**
   * 取单份正文。成功后**只替换该行**，不改变当前选中项、不影响其他报告。
   * @param reportId
   * @param silent 静默模式（选中时自动补拉用，失败不额外提示）
   */
  async function handleFetchDetail(reportId: number, silent = false) {
    setDetailFetchingId(reportId);
    try {
      const detail = await imagingApi.fetchDetail(reportId);
      reportsState.setData(
        reports.map((r) =>
          r.id === reportId
            ? { ...r, detailStatus: detail.detailStatus, reportTitle: detail.reportTitle }
            : r,
        ),
      );
      if (selectedId === reportId) detailState.reload();
      if (!silent) notify('正文获取完成', 'success');
    } catch (err) {
      const e = err as { code?: number };
      if (e?.code === 5104) {
        reportsState.setData(
          reports.map((r) => (r.id === reportId ? { ...r, detailStatus: 'failed' } : r)),
        );
        if (selectedId === reportId) detailState.reload();
      }
    } finally {
      setDetailFetchingId(null);
    }
  }

  /** 选中一份报告（未取正文时顺手补拉，减少一次点击） */
  function handleSelect(row: ImagingReportBrief) {
    setSelectedId(row.id);
    if (!preview && row.detailStatus === 'pending') {
      void handleFetchDetail(row.id, true);
    }
  }

  function toggleCheck(reportId: number, checked: boolean) {
    setCheckedIds((prev) =>
      checked ? [...prev.filter((x) => x !== reportId), reportId] : prev.filter((x) => x !== reportId),
    );
  }

  /** 单份 AI 解读 */
  async function handleInterpret() {
    if (!report) return;
    setAnalyzing(true);
    try {
      const result = await analysesApi.interpretImaging(patientId, report.id);
      setSingleResult(result);
      notify(result.mock ? 'AI 解读完成（Mock 模式）' : 'AI 解读完成', 'success');
      reportsState.reload(); // hasAnalysis 标记会变化
    } catch {
      /* 5120 / 3001~3006 / 6001 已 toast */
    } finally {
      setAnalyzing(false);
    }
  }

  /** 复制单份解读为纯文本 */
  async function handleCopySingle() {
    if (!singleResult) return;
    // 结构可解析就导出结构化全文；不可解析则导出原文——降级时也要能带走（QA 缺陷 D7）
    const text = singleResult.result
      ? buildImagingPlainText(singleResult.result, {
          modelName: singleResult.modelName,
          createdAt: singleResult.createdAt,
        })
      : buildImagingFallbackText(singleResult.resultText, {
          modelName: singleResult.modelName,
          createdAt: singleResult.createdAt,
          parseWarning: singleResult.parseWarning,
        });
    try {
      await navigator.clipboard.writeText(text);
      notify('已复制全文（纯文本，可直接粘贴进病程记录）', 'success');
    } catch {
      notify('复制失败，请手动选择文本复制', 'error');
    }
  }

  function openSummary() {
    if (!checkedIds.length) {
      notify('请先勾选至少 1 份影像报告', 'warning');
      return;
    }
    setSummaryOpen(true);
  }

  const hasReportBody = Boolean(
    (report?.finding ?? '').trim() || (report?.impression ?? '').trim(),
  );

  return (
    <Box>
      <Button startIcon={<ArrowBackIcon />} onClick={() => navigate('/patients')} sx={{ mb: 1 }}>
        返回患者管理
      </Button>

      <AnalysisTabs patientId={patientId} current="imaging" />

      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        justifyContent="space-between"
        alignItems={{ xs: 'stretch', sm: 'center' }}
        spacing={1.5}
        sx={{ mb: 2 }}
      >
        <Box>
          <Typography variant="h5">检查分析</Typography>
          {patient ? (
            <Typography variant="body2" color="text.secondary">
              {patient.name} · 病历号 {patient.medicalRecordNo} · 入院 {patient.admissionTime}
            </Typography>
          ) : null}
          {patient ? (
            <ClinicalCitationChips
              patient={patient}
              keys={['currentDiagnosis', 'currentMedication', 'pastHistory']}
              onEdit={() => navigate(`/patients/${patientId}`)}
            />
          ) : null}
        </Box>
        <Stack direction="row" spacing={1} flexWrap="wrap">
          {/* 影像页刻意「综合评估为主动作、拉取为前置动作」，与检验页相反（PRD §6.2） */}
          <Button variant="outlined" startIcon={<CloudDownloadIcon />} disabled={fetching} onClick={handleFetch}>
            {fetching ? '拉取中…' : '拉取影像报告'}
          </Button>
          <Button
            variant="contained"
            startIcon={<PsychologyIcon />}
            disabled={!!preview || checkedIds.length === 0 || fetching}
            onClick={openSummary}
          >
            AI 综合评估
          </Button>
        </Stack>
      </Stack>

      <Box sx={{ mb: 1.5 }}>
        <VisitSelect visits={visitsState.visits} value={selectedVisitId} onChange={visitsState.setVisitId} disabled={fetching} />
      </Box>

      {/* 预览模式常驻警示：这是他人病历号，未保存、不可分析 */}
      {preview ? (
        <Alert
          severity="warning"
          sx={{ mb: 2 }}
          action={
            <Button color="inherit" size="small" onClick={exitPreview}>
              退出预览
            </Button>
          }
        >
          当前为其他病历号（{preview.medicalRecordNo}）的临时查询结果，未保存到本患者档案；该结果不可勾选、不可进行
          AI 分析。
        </Alert>
      ) : null}

      <Grid container spacing={2}>
        {/* ---------------- 左栏：筛选 + 报告列表 ---------------- */}
        <Grid item xs={12} md={4}>
          <Card variant="outlined" sx={{ height: '100%' }}>
            <CardContent>
              <Typography variant="h6" sx={{ mb: 1 }}>
                影像检查（{preview ? preview.rows.length : reports.length}）
              </Typography>

              {/* 查询条件：仅本次住院 / 自定义日期 / 手输病历号 */}
              <Box
                sx={{
                  mb: 1.5,
                  p: 1.25,
                  borderRadius: 1.5,
                  background: 'rgba(255,255,255,0.03)',
                  border: '1px solid',
                  borderColor: 'divider',
                }}
              >
                <FormControlLabel
                  control={
                    <Checkbox
                      size="small"
                      checked={Boolean(startDate || endDate)}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setStartDate(admissionDate || '');
                          setEndDate(visitEndDate);
                        } else {
                          setStartDate('');
                          setEndDate('');
                        }
                      }}
                    />
                  }
                      label={
                        <Typography variant="caption">
                          仅本次住院（入院日 ~ {selectedVisit?.dischargeTime ? '出院日' : '今天'}）
                        </Typography>
                      }
                />
                <Stack direction="row" spacing={1} sx={{ mt: 0.5 }}>
                  <TextField
                    label="起始日期"
                    type="date"
                    size="small"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    InputLabelProps={{ shrink: true }}
                    inputProps={{ max: endDate || undefined }}
                    fullWidth
                  />
                  <TextField
                    label="结束日期"
                    type="date"
                    size="small"
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    InputLabelProps={{ shrink: true }}
                    inputProps={{ min: startDate || undefined }}
                    fullWidth
                  />
                </Stack>

                <FormControlLabel
                  sx={{ mt: 0.5 }}
                  control={
                    <Checkbox
                      size="small"
                      checked={otherMode}
                      onChange={(e) => {
                        setOtherMode(e.target.checked);
                        if (!e.target.checked) setPreview(null);
                      }}
                    />
                  }
                  label={<Typography variant="caption">查询其他病历号（只看不存）</Typography>}
                />
                {otherMode ? (
                  <Stack direction="row" spacing={1} sx={{ mt: 0.5 }}>
                    <TextField
                      label="病历号"
                      size="small"
                      value={otherMrn}
                      onChange={(e) => setOtherMrn(e.target.value)}
                      placeholder={patient?.medicalRecordNo || '请输入病历号'}
                      fullWidth
                    />
                    <Button variant="outlined" onClick={handlePreview} disabled={fetching}>
                      查询
                    </Button>
                  </Stack>
                ) : null}
              </Box>

              {preview ? (
                // 预览模式：仅展示，无勾选框（从根上避免把他人报告送进 AI）
                <Box sx={{ maxHeight: { xs: 340, md: 'calc(100vh - 430px)' }, overflowY: 'auto', pr: 0.5 }}>
                  <Stack spacing={0.5}>
                    {preview.rows.map((row, index) => (
                      <Box
                        // eslint-disable-next-line react/no-array-index-key
                        key={`${row.examDate}-${index}`}
                        sx={{
                          px: 1.25,
                          py: 0.75,
                          borderRadius: 1,
                          background: 'rgba(255,255,255,0.03)',
                          border: '1px solid',
                          borderColor: 'divider',
                        }}
                      >
                        <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1}>
                          <Typography variant="body2" sx={{ fontWeight: 600 }}>
                            {row.examDate}
                          </Typography>
                          <Chip size="small" variant="outlined" label={row.examType || '未知'} />
                        </Stack>
                        <Typography variant="caption" color="text.secondary">
                          {row.bodyPart || '部位未提供'} · {row.examDept || '科室未提供'} ·{' '}
                          {row.examMethod || '方法未提供'}
                        </Typography>
                      </Box>
                    ))}
                  </Stack>
                </Box>
              ) : (
                <>
                  <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 0.5 }}>
                    <FormControlLabel
                      control={
                        <Checkbox
                          size="small"
                          checked={reports.length > 0 && checkedIds.length === reports.length}
                          indeterminate={checkedIds.length > 0 && checkedIds.length < reports.length}
                          onChange={(e) =>
                            setCheckedIds(e.target.checked ? reports.map((r) => r.id) : [])
                          }
                        />
                      }
                      label={
                        <Typography variant="caption">
                          全选（已选 {checkedIds.length}/{reports.length}）
                        </Typography>
                      }
                    />
                  </Stack>

                  <LoadingState
                    loading={reportsState.loading}
                    error={reportsState.error}
                    onRetry={reportsState.reload}
                    empty={reports.length === 0}
                    emptyText="尚未拉取该患者的影像报告"
                    emptyAction={
                      <Button variant="outlined" size="small" onClick={handleFetch} disabled={fetching}>
                        拉取影像报告
                      </Button>
                    }
                    minHeight={160}
                  >
                    {/* 报告可能一次 20 份，列表自身滚动，避免整页被拉长 */}
                    <Box sx={{ maxHeight: { xs: 340, md: 'calc(100vh - 430px)' }, overflowY: 'auto', pr: 0.5 }}>
                      <Stack spacing={0.5}>
                        {reports.map((row) => (
                          <ListItemButton
                            key={row.id}
                            selected={selectedId === row.id}
                            onClick={() => handleSelect(row)}
                            sx={{ alignItems: 'flex-start', gap: 0.5 }}
                          >
                            {/* 复选框只影响「综合评估」范围，不触发选中（必须 stopPropagation） */}
                            <Checkbox
                              size="small"
                              edge="start"
                              sx={{ mt: -0.5, ml: -0.5 }}
                              checked={checkedIds.includes(row.id)}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => toggleCheck(row.id, e.target.checked)}
                            />
                            <Box sx={{ width: '100%', minWidth: 0 }}>
                              <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1}>
                                <Typography variant="body2" sx={{ fontWeight: 600, whiteSpace: 'nowrap' }}>
                                  {row.examDate}
                                </Typography>
                                <Tooltip title={examTypeHint(row.examType)}>
                                  <Chip size="small" variant="outlined" label={row.examType || '未知'} />
                                </Tooltip>
                              </Stack>
                              <Stack direction="row" spacing={0.75} alignItems="center" sx={{ mt: 0.25 }}>
                                <Typography
                                  variant="caption"
                                  color="text.secondary"
                                  sx={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                                >
                                  {row.bodyPart || '部位未提供'} · {row.examDept || '科室未提供'} ·{' '}
                                  {row.examMethod || '方法未提供'}
                                </Typography>
                                <Tooltip title={STATUS_TEXT[row.detailStatus]}>
                                  <Box
                                    component="span"
                                    sx={{ color: STATUS_COLOR[row.detailStatus], fontSize: 12, flexShrink: 0 }}
                                  >
                                    {STATUS_DOT[row.detailStatus]}
                                  </Box>
                                </Tooltip>
                                {row.detailStatus === 'failed' ? (
                                  <Button
                                    size="small"
                                    sx={{ minHeight: 20, py: 0, px: 0.75, fontSize: 11 }}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleFetchDetail(row.id);
                                    }}
                                    disabled={detailFetchingId === row.id}
                                  >
                                    {detailFetchingId === row.id ? '获取中…' : '重试'}
                                  </Button>
                                ) : null}
                              </Stack>
                            </Box>
                          </ListItemButton>
                        ))}
                      </Stack>
                    </Box>
                  </LoadingState>

                  <Stack direction="row" spacing={1.5} sx={{ mt: 1 }}>
                    {(['ok', 'pending', 'failed'] as ImagingDetailStatus[]).map((status) => (
                      <Stack key={status} direction="row" spacing={0.5} alignItems="center">
                        <Box component="span" sx={{ color: STATUS_COLOR[status], fontSize: 12 }}>
                          {STATUS_DOT[status]}
                        </Box>
                        <Typography variant="caption" color="text.secondary">
                          {STATUS_TEXT[status]}
                        </Typography>
                      </Stack>
                    ))}
                  </Stack>
                </>
              )}
            </CardContent>
          </Card>
        </Grid>

        {/* ---------------- 右栏：详情 + 单份 AI 解读 ---------------- */}
        <Grid item xs={12} md={8}>
          <Card variant="outlined" sx={{ height: '100%' }}>
            <CardContent>
              {preview ? (
                <LoadingState empty emptyText="临时预览不展示报告正文（请退出预览后查看本患者报告）" minHeight={200} />
              ) : !selectedId ? (
                <LoadingState empty emptyText="请选择左侧一份影像报告查看正文" minHeight={200} />
              ) : (
                <LoadingState
                  loading={detailState.loading}
                  error={detailState.error}
                  onRetry={detailState.reload}
                  empty={!report}
                  minHeight={200}
                >
                  {report ? (
                    <Stack spacing={2}>
                      <Stack direction="row" justifyContent="space-between" alignItems="flex-start" flexWrap="wrap" gap={1}>
                        <Box>
                          <Typography variant="h6">
                            {report.examDate} · {report.examType || '类型未知'} ·{' '}
                            {report.bodyPart || '部位未提供'}
                          </Typography>
                          <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                            检查科室 {report.examDept || '—'} · 方法 {report.examMethod || '—'} · 申请单号{' '}
                            {report.requisitionId || '—'}
                          </Typography>
                          <Typography variant="caption" color="text.secondary">
                            {report.reportTitle ? `${report.reportTitle} · ` : ''}
                            正文状态 {STATUS_TEXT[report.detailStatus]}
                            {report.detailFetchedAt ? `（${report.detailFetchedAt}）` : ''}
                          </Typography>
                        </Box>
                        <Stack direction="row" spacing={1}>
                          {report.detailStatus !== 'ok' || !hasReportBody ? (
                            <Button
                              variant="outlined"
                              startIcon={<RefreshIcon />}
                              disabled={detailFetchingId === report.id}
                              onClick={() => handleFetchDetail(report.id)}
                            >
                              {detailFetchingId === report.id ? '获取中…' : '取正文'}
                            </Button>
                          ) : null}
                          <Button
                            variant="contained"
                            startIcon={<PsychologyIcon />}
                            disabled={analyzing || !hasReportBody}
                            onClick={handleInterpret}
                          >
                            {analyzing ? 'AI 解读中…' : 'AI 解读本份'}
                          </Button>
                        </Stack>
                      </Stack>

                      {report.detailStatus === 'failed' ? (
                        <Alert severity="error" icon={false}>
                          正文获取失败：{report.detailError || '未知原因'}。可点击「取正文」重试，不影响其他报告。
                        </Alert>
                      ) : null}

                      <Divider />

                      {/* 影像描述：纯文本渲染，保留院内换行 */}
                      <Box>
                        <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                          影像描述
                        </Typography>
                        <Box
                          sx={{
                            background: 'rgba(255,255,255,0.03)',
                            borderRadius: 1.25,
                            p: 1.5,
                            minHeight: 64,
                          }}
                        >
                          <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', lineHeight: 1.9 }}>
                            {report.finding?.trim() || '（待获取）'}
                          </Typography>
                        </Box>
                      </Box>

                      <Box>
                        <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                          影像结论
                        </Typography>
                        <Box
                          sx={{
                            background: 'rgba(255,255,255,0.03)',
                            borderRadius: 1.25,
                            p: 1.5,
                            minHeight: 64,
                          }}
                        >
                          <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', lineHeight: 1.9 }}>
                            {report.impression?.trim() || '（待获取）'}
                          </Typography>
                        </Box>
                      </Box>

                      {report.detailStatus === 'ok' && !hasReportBody ? (
                        <Alert severity="info" icon={false}>
                          院内报告正文为空，请回 RIS 查看原文。
                        </Alert>
                      ) : null}

                      {/* 单份 AI 解读结果 */}
                      {singleResult ? (
                        <>
                          <Divider />
                          <Alert
                            severity="info"
                            icon={false}
                            action={
                              <Button color="inherit" size="small" startIcon={<ContentCopyIcon />} onClick={handleCopySingle}>
                                复制
                              </Button>
                            }
                          >
                            <Typography variant="subtitle2" sx={{ mb: 1 }}>
                              AI 影像解读
                            </Typography>
                            {singleResult.parseWarning ? (
                              <Typography variant="caption" sx={{ display: 'block', mb: 1 }}>
                                {singleResult.parseWarning}
                              </Typography>
                            ) : null}
                            {singleResult.result ? (
                              <ImagingAnalysisSections result={singleResult.result} />
                            ) : (
                              <Typography
                                component="div"
                                variant="body2"
                                sx={{ whiteSpace: 'pre-wrap', lineHeight: 1.9 }}
                              >
                                {singleResult.resultText}
                              </Typography>
                            )}
                            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1.5 }}>
                              ⚠ {IMAGING_DISCLAIMER}
                            </Typography>
                          </Alert>
                        </>
                      ) : null}
                    </Stack>
                  ) : null}
                </LoadingState>
              )}
            </CardContent>
          </Card>
        </Grid>
      </Grid>

      <ImagingAssessmentDialog
        open={summaryOpen}
        onClose={() => setSummaryOpen(false)}
        patientId={patientId}
        reportIds={checkedIds}
        rangeText={rangeText}
        onJumpReport={(reportId) => {
          setSummaryOpen(false);
          setSelectedId(reportId);
        }}
      />
    </Box>
  );
}
