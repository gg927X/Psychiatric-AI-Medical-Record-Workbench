/**
 * 检验分析页：报告列表 + 拉取/手工录入 + 指标表格（异常高亮）+ 图例 + AI 解读卡片。
 */
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Checkbox from '@mui/material/Checkbox';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import Grid from '@mui/material/Grid';
import ListItemButton from '@mui/material/ListItemButton';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import CloudDownloadIcon from '@mui/icons-material/CloudDownload';
import EditNoteIcon from '@mui/icons-material/EditNote';
import PsychologyIcon from '@mui/icons-material/Psychology';
import TrendingUpIcon from '@mui/icons-material/TrendingUp';
import { labsApi } from '../api/labs';
import { analysesApi } from '../api/analyses';
import { patientsApi } from '../api/patients';
import { useApi } from '../hooks/useApi';
import { useDialogCloseGuard } from '../hooks/useDialogCloseGuard';
import { notify } from '../api/notify';
import LoadingState from '../components/LoadingState';
import AnalysisTabs from '../components/AnalysisTabs';
import VisitSelect from '../components/VisitSelect';
import { usePatientVisits } from '../hooks/usePatientVisits';
import LabReportTable from '../components/LabReportTable';
import AbnormalFlagLegend, { FLAG_HIGH_COLOR } from '../components/AbnormalFlagLegend';
import { ClinicalCitationChips } from '../components/PatientClinicalFields';
import type { LabReportBrief, LabReportDetail, PatientDetail } from '../types';

/** 手工录入示例（虚构值，可直接用于联调） */
const MANUAL_SAMPLE = JSON.stringify(
  {
    items: [
      { itemName: '白细胞计数', resultValue: '12.5', unit: '10^9/L', refRange: '3.5-9.5', abnormalFlag: 'H' },
      { itemName: '血红蛋白', resultValue: '108', unit: 'g/L', refRange: '115-150', abnormalFlag: 'L' },
      { itemName: '丙氨酸氨基转移酶', resultValue: '34', unit: 'U/L', refRange: '9-50' },
      { itemName: '葡萄糖', resultValue: '5.4', unit: 'mmol/L', refRange: '3.9-6.1' },
    ],
  },
  null,
  2,
);

/** 手工录入的默认值（同时用于「有没有改过」的判定） */
const MANUAL_DEFAULTS = {
  reportTime: '2026-10-02 08:30:00',
  reportType: '血常规',
};

export default function LabAnalysisPage() {
  const { id } = useParams();
  const patientId = Number(id);
  const navigate = useNavigate();

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [selectedReportIds, setSelectedReportIds] = useState<number[]>([]);
  const [fetching, setFetching] = useState<string | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [summaryAnalyzing, setSummaryAnalyzing] = useState(false);
  const [analysisText, setAnalysisText] = useState<string | null>(null);
  const [analysisScope, setAnalysisScope] = useState<'single' | 'summary' | null>(null);

  /** 单次最多选择的报告数（与后端 lab-summary 限制一致） */
  const MAX_SELECTED_REPORTS = 20;

  const patientState = useApi(() => patientsApi.detail(patientId), [patientId]);
  const patient = patientState.data as PatientDetail | null;
  const visitsState = usePatientVisits(patientId);
  const selectedVisit = visitsState.selected;
  const selectedVisitId = selectedVisit?.id;
  const reportsState = useApi(() => labsApi.reports(patientId, selectedVisitId), [patientId, selectedVisitId]);
  const reports: LabReportBrief[] = reportsState.data ?? [];

  const detailState = useApi(
    () => (selectedId ? labsApi.report(selectedId) : Promise.resolve(null)),
    [selectedId],
  );
  const report = detailState.data as LabReportDetail | null;

  useEffect(() => {
    setAnalysisText(null);
    setAnalysisScope(null);
  }, [selectedId, selectedReportIds]);

  /** 报告列表刷新后，清掉已不存在的勾选项 */
  useEffect(() => {
    const validIds = new Set(reports.map((item) => item.id));
    setSelectedReportIds((prev) => {
      const next = prev.filter((id) => validIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [reports]);

  async function handleFetch() {
    setFetching('http');
    try {
      const res = await labsApi.fetch({ patientId, visitId: selectedVisitId, mode: 'http', force: true });
      notify(`拉取完成，共 ${res.reports.length} 份报告`, 'success');
      reportsState.reload();
    } catch (err) {
      const e = err as { code?: number; message?: string };
      // 5003/5004 等由拦截器已 toast；此处不打断页面
      if (e?.code === 5003) {
        notify('查询区间内未查询到检验数据，可使用「手工录入」', 'info');
      }
    } finally {
      setFetching(null);
    }
  }

  async function handleAnalyze() {
    if (!report) return;
    setAnalyzing(true);
    try {
      const res = await analysesApi.interpret(patientId, report.id);
      setAnalysisText(res.result);
      setAnalysisScope('single');
      notify(res.mock ? 'AI 分析完成（Mock 模式）' : 'AI 分析完成', 'success');
    } catch {
      /* 3001~3004 由拦截器 toast；6001（未配置 Key）由全局对话框提示，此处均无需重复处理 */
    } finally {
      setAnalyzing(false);
    }
  }

  /** 勾选 / 取消勾选一份检验报告 */
  function toggleReport(id: number, checked: boolean) {
    if (checked && selectedReportIds.length >= MAX_SELECTED_REPORTS) {
      notify(`单次最多选择 ${MAX_SELECTED_REPORTS} 份检验报告`, 'warning');
      return;
    }
    setSelectedReportIds((prev) => {
      if (checked) return prev.includes(id) ? prev : [...prev, id];
      return prev.filter((item) => item !== id);
    });
    if (checked) setSelectedId(id);
  }

  /** 全选 / 取消全选 */
  function toggleAllReports(checked: boolean) {
    if (!checked) {
      setSelectedReportIds([]);
      return;
    }
    const ids = reports.slice(0, MAX_SELECTED_REPORTS).map((item) => item.id);
    setSelectedReportIds(ids);
    if (ids.length > 0) setSelectedId(ids[0]);
    if (reports.length > MAX_SELECTED_REPORTS) {
      notify(`单次最多选择 ${MAX_SELECTED_REPORTS} 份，已选择最近的 ${MAX_SELECTED_REPORTS} 份`, 'info');
    }
  }

  /** 对勾选的多份报告做聚合分析 */
  async function handleAnalyzeSelected() {
    if (!selectedReportIds.length) {
      notify('请先勾选至少一份检验报告', 'warning');
      return;
    }
    setSummaryAnalyzing(true);
    try {
      const res = await analysesApi.interpretLabSummary(patientId, selectedReportIds);
      setAnalysisText(res.result);
      setAnalysisScope('summary');
      notify(res.mock ? '多项分析完成（Mock 模式）' : '多项分析完成', 'success');
    } catch {
      /* 已由拦截器 / 全局对话框提示 */
    } finally {
      setSummaryAnalyzing(false);
    }
  }

  const allSelectedReports =
    reports.length > 0 &&
    reports.length <= MAX_SELECTED_REPORTS &&
    selectedReportIds.length === reports.length;

  return (
    <Box>
      <Button startIcon={<ArrowBackIcon />} onClick={() => navigate('/patients')} sx={{ mb: 1 }}>
        返回患者管理
      </Button>

      <AnalysisTabs patientId={patientId} current="labs" />

      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        justifyContent="space-between"
        alignItems={{ xs: 'stretch', sm: 'center' }}
        spacing={1.5}
        sx={{ mb: 2 }}
      >
        <Box>
          <Typography variant="h5">检验分析</Typography>
          {patient ? (
            <Typography variant="body2" color="text.secondary">
              {patient.name} · 病历号 {patient.medicalRecordNo} · 入院 {patient.admissionTime}
            </Typography>
          ) : null}
          {patient ? (
            <ClinicalCitationChips patient={patient} onEdit={() => navigate(`/patients/${patientId}`)} />
          ) : null}
        </Box>
        <Stack direction="row" spacing={1} flexWrap="wrap">
          <Button
            variant="contained"
            startIcon={<CloudDownloadIcon />}
            disabled={fetching !== null}
            onClick={handleFetch}
          >
            {fetching ? '拉取中…' : '拉取检验结果'}
          </Button>
          <Button
            variant="outlined"
            startIcon={<PsychologyIcon />}
            disabled={!selectedReportIds.length || summaryAnalyzing || analyzing || fetching !== null}
            onClick={() => void handleAnalyzeSelected()}
          >
            {summaryAnalyzing
              ? '多项分析中…'
              : selectedReportIds.length
                ? `多项分析（${selectedReportIds.length}）`
                : '多项分析'}
          </Button>
          <Button variant="outlined" startIcon={<EditNoteIcon />} onClick={() => setManualOpen(true)}>
            手工录入
          </Button>
          <Button
            variant="outlined"
            startIcon={<TrendingUpIcon />}
            onClick={() => navigate(`/patients/${patientId}/trend`)}
          >
            趋势对比
          </Button>
        </Stack>
      </Stack>

      <Box sx={{ mb: 1.5 }}>
        <VisitSelect
          visits={visitsState.visits}
          value={selectedVisitId}
          onChange={visitsState.setVisitId}
          disabled={fetching !== null || analyzing || summaryAnalyzing}
        />
        {selectedVisit ? (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
            默认查询区间：{selectedVisit.admissionTime.slice(0, 16)} ~{' '}
            {selectedVisit.dischargeTime ? selectedVisit.dischargeTime.slice(0, 16) : '今天'}
          </Typography>
        ) : null}
      </Box>

      {/* 趋势对比是本栏目下的另一个子视图，就地切换即可 */}
      <Grid container spacing={2}>
        {/* 报告列表 */}
        <Grid item xs={12} md={4}>
          <Card variant="outlined" sx={{ height: '100%' }}>
            <CardContent>
              <Typography variant="h6" sx={{ mb: 1 }}>
                检验报告（{reports.length}）
              </Typography>
              <Stack direction="row" alignItems="center" spacing={0.5} sx={{ mb: 0.5 }}>
                <Checkbox
                  size="small"
                  checked={allSelectedReports}
                  indeterminate={selectedReportIds.length > 0 && !allSelectedReports}
                  onChange={(e) => toggleAllReports(e.target.checked)}
                />
                <Typography variant="caption" color="text.secondary">
                  全选
                </Typography>
                <Box sx={{ flexGrow: 1 }} />
                <Typography variant="caption" color="text.secondary">
                  已选 {selectedReportIds.length} / {MAX_SELECTED_REPORTS}
                </Typography>
                <Button
                  size="small"
                  onClick={() => setSelectedReportIds([])}
                  disabled={!selectedReportIds.length}
                  sx={{ minWidth: 0, px: 0.5 }}
                >
                  清空
                </Button>
              </Stack>
              <LoadingState
                loading={reportsState.loading}
                error={reportsState.error}
                onRetry={reportsState.reload}
                empty={reports.length === 0}
                emptyText="暂无检验报告，请先拉取或手工录入"
                minHeight={160}
              >
                {/* 报告可能很多（一次拉取十几份是常态），列表自身滚动，避免整页被拉长 */}
                <Box sx={{ maxHeight: { xs: 340, md: 'calc(100vh - 330px)' }, overflowY: 'auto', pr: 0.5 }}>
                  <Stack spacing={0.5}>
                    {reports.map((r) => (
                      <Stack key={r.id} direction="row" alignItems="flex-start" spacing={0.25}>
                        <Checkbox
                          size="small"
                          checked={selectedReportIds.includes(r.id)}
                          onChange={(e) => toggleReport(r.id, e.target.checked)}
                          inputProps={{ 'aria-label': `选择报告 ${r.reportTime}` }}
                          sx={{ mt: 0.4, flexShrink: 0 }}
                        />
                        <ListItemButton
                          selected={selectedId === r.id}
                          onClick={() => setSelectedId(r.id)}
                          sx={{ alignItems: 'flex-start', flex: 1, minWidth: 0, borderRadius: '8px' }}
                        >
                          <Box sx={{ width: '100%', minWidth: 0 }}>
                            <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1}>
                              <Typography variant="body2" sx={{ fontWeight: 600, whiteSpace: 'nowrap' }}>
                                {r.reportTime.slice(0, 16)}
                              </Typography>
                              {r.abnormalCount > 0 ? (
                                <Chip
                                  size="small"
                                  variant="outlined"
                                  label={`异常 ${r.abnormalCount}`}
                                  sx={{
                                    color: FLAG_HIGH_COLOR,
                                    borderColor: 'rgba(255,107,107,0.55)',
                                    bgcolor: 'rgba(255,107,107,0.14)',
                                    flexShrink: 0,
                                  }}
                                />
                              ) : (
                                <Chip size="small" variant="outlined" label="无异常" sx={{ flexShrink: 0 }} />
                              )}
                            </Stack>
                            <Typography
                              variant="caption"
                              color="text.secondary"
                              sx={{ display: 'block', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                            >
                              {r.reportType || '未分类'} · 指标 {r.itemCount} 项 · 报告号 {r.reportNo ?? '—'}
                            </Typography>
                          </Box>
                        </ListItemButton>
                      </Stack>
                    ))}
                  </Stack>
                </Box>
              </LoadingState>
            </CardContent>
          </Card>
        </Grid>

        {/* 指标明细 + AI */}
        <Grid item xs={12} md={8}>
          <Card variant="outlined" sx={{ height: '100%' }}>
            <CardContent>
              {!selectedId ? (
                <LoadingState empty emptyText="请选择左侧一份检验报告查看指标明细" minHeight={200} />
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
                      <Stack direction="row" justifyContent="space-between" alignItems="center" flexWrap="wrap">
                        <Box>
                          <Typography variant="h6">
                            {report.reportTime} {report.reportType ? `· ${report.reportType}` : ''}
                          </Typography>
                          <Typography variant="caption" color="text.secondary">
                            报告号 {report.reportNo ?? '—'} · 数据来源 {report.sourceUrl || '手工录入'}
                          </Typography>
                        </Box>
                        <Button
                          variant="outlined"
                          startIcon={<PsychologyIcon />}
                          onClick={handleAnalyze}
                          disabled={analyzing || summaryAnalyzing}
                        >
                          {analyzing ? 'AI 分析中…' : 'AI 分析本报告'}
                        </Button>
                      </Stack>

                      <AbnormalFlagLegend />
                      <LabReportTable items={report.items} />

                      {analysisText ? (
                        <>
                          <Divider />
                          <Alert severity="info" icon={false}>
                            <Typography variant="subtitle2" sx={{ mb: 1 }}>
                              {analysisScope === 'summary'
                                ? `多项分析结论（${selectedReportIds.length} 份报告）`
                                : 'AI 分析结论'}
                            </Typography>
                            <Typography component="div" sx={{ whiteSpace: 'pre-wrap', lineHeight: 1.9 }}>
                              {analysisText}
                            </Typography>
                            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
                              以上为 AI 生成的分析参考，须由医师结合临床综合判断。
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

      <ManualLabDialog
        open={manualOpen}
        onClose={() => setManualOpen(false)}
        patientId={patientId}
        visitId={selectedVisitId}
        onDone={(saved) => {
          reportsState.reload();
          if (saved?.id) setSelectedId(saved.id);
        }}
      />
    </Box>
  );
}

/** 手工录入弹窗 */
function ManualLabDialog({
  open,
  onClose,
  patientId,
  visitId,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  patientId: number;
  visitId?: number;
  onDone: (saved: LabReportDetail | null) => void;
}) {
  const [reportTime, setReportTime] = useState(MANUAL_DEFAULTS.reportTime);
  const [reportType, setReportType] = useState(MANUAL_DEFAULTS.reportType);
  const [rawText, setRawText] = useState(MANUAL_SAMPLE);
  const [submitting, setSubmitting] = useState(false);

  /** 三项都还是默认值 → 视为没改过，误点遮罩或按 Esc 直接关掉不打扰 */
  const dirty =
    reportTime !== MANUAL_DEFAULTS.reportTime ||
    reportType !== MANUAL_DEFAULTS.reportType ||
    rawText !== MANUAL_SAMPLE;

  const requestClose = useDialogCloseGuard({
    dirty,
    busy: submitting,
    onClose,
    message: '录入内容尚未保存，确定关闭并放弃吗？',
  });

  async function handleSubmit() {
    if (!reportTime.trim() || !rawText.trim()) {
      notify('请填写报告时间与检验内容', 'warning');
      return;
    }
    setSubmitting(true);
    try {
      const saved = await labsApi.manual({
        patientId,
        visitId,
        rawText,
        reportTime: reportTime.trim(),
        reportType: reportType.trim() || undefined,
      });
      notify('手工录入成功', 'success');
      onDone(saved);
      onClose();
    } catch {
      /* 已 toast（5002 解析失败） */
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onClose={requestClose} maxWidth="sm" fullWidth>
      <DialogTitle>手工录入检验结果</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2} sx={{ mt: 1 }}>
          <Stack direction="row" spacing={2}>
            <TextField
              label="报告时间"
              value={reportTime}
              onChange={(e) => setReportTime(e.target.value)}
              size="small"
              fullWidth
            />
            <TextField
              label="报告类型"
              value={reportType}
              onChange={(e) => setReportType(e.target.value)}
              size="small"
              fullWidth
            />
          </Stack>
          <TextField
            label="检验内容（JSON 或纯文本）"
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            multiline
            minRows={10}
            fullWidth
            helperText="纯文本格式：项目 | 结果 | 单位 | 参考区间 | 标记"
            InputProps={{ sx: { fontFamily: 'monospace', fontSize: 13 } }}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={() => requestClose()} disabled={submitting}>
          取消
        </Button>
        <Button variant="contained" onClick={handleSubmit} disabled={submitting}>
          {submitting ? '录入中…' : '保存'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
