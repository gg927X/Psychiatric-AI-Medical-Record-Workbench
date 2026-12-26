/**
 * 患者详情页：基本信息卡 + 病情资料 + 统计 + 「病历记录」「检验结果」双 Tab。
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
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
import Grid from '@mui/material/Grid';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemText from '@mui/material/ListItemText';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Stack from '@mui/material/Stack';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import { patientsApi } from '../api/patients';
import { recordsApi } from '../api/records';
import { labsApi } from '../api/labs';
import { imagingApi } from '../api/imaging';
import { visitsApi } from '../api/visits';
import { notify } from '../api/notify';
import { useApi } from '../hooks/useApi';
import { useDialogCloseGuard } from '../hooks/useDialogCloseGuard';
import { usePatientStore } from '../store/patientStore';
import LoadingState from '../components/LoadingState';
import PatientBasicInfoDialog from '../components/PatientBasicInfoDialog';
import {
  ClinicalFieldsForm,
  ClinicalSummary,
  clinicalChanged,
  clinicalFromPatient,
  clinicalPayload,
} from '../components/PatientClinicalFields';
import type { ClinicalValues } from '../components/PatientClinicalFields';
import { isPresentIllnessRewriteRecord, recordSequenceLabel } from '../utils/recordHistory';
import { firstDiagnosis } from '../utils/diagnosis';
import { formatDateTime } from '../utils/admissionTime';
import type {
  ImagingReportBrief,
  LabReportBrief,
  MedicalRecordBrief,
  Patient,
  PatientDetail,
  PatientVisit,
} from '../types';

function StatItem({ label, value }: { label: string; value: string | number }) {
  return (
    <Box>
      <Typography variant="caption" color="text.secondary">
        {label}
      </Typography>
      <Typography variant="h6" sx={{ fontSize: 18 }}>
        {value}
      </Typography>
    </Box>
  );
}

export default function PatientDetailPage() {
  const { id } = useParams();
  const patientId = Number(id);
  const navigate = useNavigate();
  const setCurrent = usePatientStore((s) => s.setCurrent);
  /** 顶栏「当前患者」——用于判断本次修改是否需要同步徽标 */
  const current = usePatientStore((s) => s.current);
  const [tab, setTab] = useState(0);
  const [editOpen, setEditOpen] = useState(false);
  const [basicInfoOpen, setBasicInfoOpen] = useState(false);
  const [visitDialogOpen, setVisitDialogOpen] = useState(false);
  const [editingVisit, setEditingVisit] = useState<PatientVisit | null>(null);
  const [dischargeTarget, setDischargeTarget] = useState<PatientVisit | null>(null);
  const [discharging, setDischarging] = useState(false);
  const [recallTarget, setRecallTarget] = useState<PatientVisit | null>(null);
  const [recalling, setRecalling] = useState(false);

  const detailState = useApi(() => patientsApi.detail(patientId), [patientId]);
  const patient = detailState.data as PatientDetail | null;

  useEffect(() => {
    if (patient) setCurrent(patient);
  }, [patient, setCurrent]);

  /**
   * 基本信息保存成功：重拉详情（姓名/病历号/入院时间/住院天数同步刷新），
   * 并立即同步顶栏「当前患者」，避免等接口回来前短暂显示旧值。
   */
  function handleBasicInfoSaved(next: Patient) {
    detailState.reload();
    if (current && current.id === patientId) {
      setCurrent({ ...current, ...next });
    }
  }

  async function handleConfirmDischarge() {
    if (!dischargeTarget) return;
    setDischarging(true);
    try {
      await visitsApi.discharge(dischargeTarget.id, formatDateTime(new Date()));
      notify('已办理出院', 'success');
      setDischargeTarget(null);
      detailState.reload();
    } catch {
      /* 已由统一拦截器 toast */
    } finally {
      setDischarging(false);
    }
  }

  async function handleConfirmRecall() {
    if (!recallTarget) return;
    setRecalling(true);
    try {
      await visitsApi.recall(recallTarget.id);
      notify('已召回出院，该记录恢复为在院', 'success');
      setRecallTarget(null);
      detailState.reload();
    } catch {
      /* 已由统一拦截器 toast */
    } finally {
      setRecalling(false);
    }
  }

  return (
    <Box>
      <Button startIcon={<ArrowBackIcon />} onClick={() => navigate('/patients')} sx={{ mb: 1 }}>
        返回患者列表
      </Button>

      <LoadingState loading={detailState.loading} error={detailState.error} onRetry={detailState.reload} empty={!patient}>
        {patient ? (
          <Stack spacing={2}>
            <Card variant="outlined">
              <CardContent>
                <Stack
                  direction={{ xs: 'column', md: 'row' }}
                  justifyContent="space-between"
                  alignItems={{ xs: 'flex-start', md: 'center' }}
                  spacing={2}
                >
                  <Box>
                    <Stack direction="row" alignItems="center" spacing={1.5}>
                      <Typography variant="h5">{patient.name}</Typography>
                      <Chip
                        size="small"
                        color={patient.medicalRecordNo ? 'default' : 'error'}
                        variant={patient.medicalRecordNo ? 'filled' : 'outlined'}
                        label={patient.medicalRecordNo ? `病历号 ${patient.medicalRecordNo}` : '病历号未配置'}
                      />
                    </Stack>
                    <Stack direction="row" alignItems="center" spacing={1} sx={{ mt: 0.5, color: 'text.secondary' }}>
                      <Typography variant="body2" color="text.secondary">
                        入院时间：{patient.admissionTime}
                      </Typography>
                      <Button
                        size="small"
                        variant="text"
                        startIcon={<EditOutlinedIcon sx={{ fontSize: 16 }} />}
                        onClick={() => setBasicInfoOpen(true)}
                        aria-label="修改基本信息"
                        sx={{ color: 'rgba(255,233,166,0.86)', fontWeight: 600, minWidth: 0 }}
                      >
                        修改基本信息
                      </Button>
                    </Stack>
                  </Box>
                </Stack>
                <Divider sx={{ my: 2 }} />
                <Grid container spacing={3}>
                  <Grid item xs={6} sm={3}>
                    <StatItem label="检验报告数" value={patient.stats.reportCount} />
                  </Grid>
                  <Grid item xs={6} sm={3}>
                    <StatItem label="病历记录数" value={patient.stats.recordCount} />
                  </Grid>
                  <Grid item xs={6} sm={3}>
                    <StatItem label="最近报告时间" value={patient.stats.lastReportTime || '—'} />
                  </Grid>
                  <Grid item xs={6} sm={3}>
                    <StatItem
                      label="住院天数"
                      value={patient.stats.hospitalDays != null ? `${patient.stats.hospitalDays} 天` : '—'}
                    />
                  </Grid>
                </Grid>
              </CardContent>
            </Card>

            <Card variant="outlined">
              <CardContent>
                <Stack direction="row" justifyContent="space-between" alignItems="center" spacing={2}>
                  <Box>
                    <Typography variant="h6">住院记录</Typography>
                    <Typography variant="caption" color="text.secondary">
                      同一患者可多次住院；仅保留一个在院记录，新增较新住院时旧在院记录会自动出院。
                    </Typography>
                  </Box>
                  <Button
                    size="small"
                    variant="outlined"
                    startIcon={<EditOutlinedIcon />}
                    onClick={() => {
                      setEditingVisit(null);
                      setVisitDialogOpen(true);
                    }}
                  >
                    新增住院
                  </Button>
                </Stack>
                <Divider sx={{ my: 1.5 }} />
                <Stack spacing={1}>
                  {(patient.visits || []).length === 0 ? (
                    <Typography variant="body2" color="text.secondary">
                      暂无住院记录。
                    </Typography>
                  ) : (
                    (patient.visits || []).map((visit) => (
                      <Stack
                        key={visit.id}
                        direction={{ xs: 'column', md: 'row' }}
                        spacing={1}
                        alignItems={{ xs: 'flex-start', md: 'center' }}
                        justifyContent="space-between"
                        sx={{
                          p: 1.25,
                          border: '1px solid',
                          borderColor: visit.isActive ? 'success.main' : 'divider',
                          borderRadius: 1.5,
                          bgcolor: visit.isActive ? 'rgba(76,175,80,0.06)' : undefined,
                        }}
                      >
                        <Box>
                          <Stack direction="row" spacing={1} alignItems="center" useFlexGap flexWrap="wrap">
                            <Typography variant="body2" sx={{ fontWeight: 600 }}>
                              {visit.admissionTime.slice(0, 16)} ~ {visit.dischargeTime ? visit.dischargeTime.slice(0, 16) : '在院'}
                            </Typography>
                            {visit.isActive ? <Chip size="small" color="success" label="在院" /> : <Chip size="small" variant="outlined" label="已出院" />}
                            {visit.inpatientSerialNo ? <Chip size="small" variant="outlined" label={`流水号 ${visit.inpatientSerialNo}`} /> : null}
                          </Stack>
                          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
                            床号 {visit.bedNo || '—'} · 年龄 {visit.ageAtAdmission ?? '—'} · 病历 {visit.recordCount ?? 0} · 检验 {visit.labCount ?? 0} · 检查 {visit.imagingCount ?? 0}
                          </Typography>
                          <Typography variant="caption" color="text.secondary">
                            主诊断：{firstDiagnosis(visit.primaryDiagnosis) || '—'}
                          </Typography>
                        </Box>
                        <Stack direction="row" spacing={0.5} sx={{ flexShrink: 0 }}>
                          <Button
                            size="small"
                            onClick={() => {
                              setEditingVisit(visit);
                              setVisitDialogOpen(true);
                            }}
                          >
                            编辑
                          </Button>
                          {visit.isActive ? (
                            <Button
                              size="small"
                              onClick={() => setDischargeTarget(visit)}
                            >
                              办理出院
                            </Button>
                          ) : (
                            <Tooltip
                              title={
                                (patient.visits || []).some((v) => v.isActive)
                                  ? '该患者已有在院记录，请先办理当前在院记录出院后再召回'
                                  : '恢复为在院记录'
                              }
                            >
                              <span>
                                <Button
                                  size="small"
                                  disabled={(patient.visits || []).some((v) => v.isActive)}
                                  onClick={() => setRecallTarget(visit)}
                                >
                                  召回出院
                                </Button>
                              </span>
                            </Tooltip>
                          )}
                        </Stack>
                      </Stack>
                    ))
                  )}
                </Stack>
              </CardContent>
            </Card>

            <Card variant="outlined">
              <CardContent>
                <Stack direction="row" justifyContent="space-between" alignItems="flex-start" spacing={2}>
                  <Box>
                    <Typography variant="h6">病情资料</Typography>
                    <Typography variant="caption" color="text.secondary">
                      病历生成与检验分析会每次自动引用以下内容，仅用于生成提示，不包含姓名 / 病历号 / 入院时间。
                    </Typography>
                  </Box>
                  <Button size="small" startIcon={<EditOutlinedIcon />} onClick={() => setEditOpen(true)}>
                    编辑
                  </Button>
                </Stack>
                <Divider sx={{ my: 1.5 }} />
                <ClinicalSummary patient={patient} />
              </CardContent>
            </Card>

            <Card variant="outlined">
              <Tabs value={tab} onChange={(_, v) => setTab(v)} sx={{ px: 2, borderBottom: '1px solid', borderColor: 'divider' }}>
                <Tab label="病历记录" />
                <Tab label="检验结果" />
                <Tab label="数据归属" />
              </Tabs>
              <Box sx={{ p: 2 }}>
                {tab === 0 ? (
                  <RecordsTab patientId={patientId} onOpen={(rid) => navigate(`/patients/${patientId}/record?recordId=${rid}`)} />
                ) : tab === 1 ? (
                  <ReportsTab patientId={patientId} onOpen={() => navigate(`/patients/${patientId}/analysis`)} />
                ) : (
                  <VisitAssignmentTab patientId={patientId} visits={patient.visits || []} />
                )}
              </Box>
            </Card>

            <EditClinicalDialog
              open={editOpen}
              patient={patient}
              onClose={() => setEditOpen(false)}
              onSaved={() => detailState.reload()}
            />

            <PatientBasicInfoDialog
              open={basicInfoOpen}
              patient={patient}
              onClose={() => setBasicInfoOpen(false)}
              onSaved={handleBasicInfoSaved}
            />

            <VisitDialog
              key={editingVisit ? `edit-${editingVisit.id}` : 'new-visit'}
              open={visitDialogOpen}
              patientId={patientId}
              visit={editingVisit}
              onClose={() => {
                setVisitDialogOpen(false);
                setEditingVisit(null);
              }}
              onSaved={() => {
                setVisitDialogOpen(false);
                setEditingVisit(null);
                detailState.reload();
              }}
            />

            <Dialog
              open={dischargeTarget !== null}
              onClose={() => !discharging && setDischargeTarget(null)}
              maxWidth="xs"
              fullWidth
            >
              <DialogTitle>确认办理出院？</DialogTitle>
              <DialogContent dividers>
                <Typography variant="body2" color="text.secondary">
                  患者 <b>{patient.name}</b> 本次住院：
                </Typography>
                <Typography variant="body2" sx={{ mt: 0.75 }}>
                  {dischargeTarget?.admissionTime.slice(0, 16)} ~ 在院
                  {dischargeTarget?.inpatientSerialNo ? ` · 流水号 ${dischargeTarget.inpatientSerialNo}` : ''}
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5 }}>
                  办理出院后，该记录将标记为已出院，不能再作为当前住院；历史病历、检验和检查不会删除。
                </Typography>
              </DialogContent>
              <DialogActions>
                <Button onClick={() => setDischargeTarget(null)} disabled={discharging}>
                  取消
                </Button>
                <Button
                  variant="contained"
                  color="error"
                  onClick={() => void handleConfirmDischarge()}
                  disabled={discharging}
                  sx={{ color: '#ffffff', fontWeight: 700 }}
                >
                  {discharging ? '办理中…' : '确认出院'}
                </Button>
              </DialogActions>
            </Dialog>

            <Dialog
              open={recallTarget !== null}
              onClose={() => !recalling && setRecallTarget(null)}
              maxWidth="xs"
              fullWidth
            >
              <DialogTitle>确认召回出院？</DialogTitle>
              <DialogContent dividers>
                <Typography variant="body2" color="text.secondary">
                  患者 <b>{patient.name}</b> 本次住院：
                </Typography>
                <Typography variant="body2" sx={{ mt: 0.75 }}>
                  {recallTarget?.admissionTime.slice(0, 16)} ~{' '}
                  {recallTarget?.dischargeTime?.slice(0, 16) || '—'}
                  {recallTarget?.inpatientSerialNo ? ` · 流水号 ${recallTarget.inpatientSerialNo}` : ''}
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5 }}>
                  召回后该记录将恢复为「在院」，并重新成为当前住院；仅在患者没有其他在院记录时允许召回。
                </Typography>
              </DialogContent>
              <DialogActions>
                <Button onClick={() => setRecallTarget(null)} disabled={recalling}>
                  取消
                </Button>
                <Button
                  variant="contained"
                  onClick={() => void handleConfirmRecall()}
                  disabled={recalling}
                >
                  {recalling ? '召回中…' : '确认召回'}
                </Button>
              </DialogActions>
            </Dialog>
          </Stack>
        ) : null}
      </LoadingState>
    </Box>
  );
}

/** 编辑病情资料的弹窗：六个字段都可改，留空即清空该字段 */
function EditClinicalDialog({
  open,
  patient,
  onClose,
  onSaved,
}: {
  open: boolean;
  patient: PatientDetail;
  onClose: () => void;
  onSaved: () => void;
}) {
  /** 打开时的档案内容，用于判断「有没有改过」 */
  const baseline = useMemo(() => clinicalFromPatient(patient), [patient]);
  const [values, setValues] = useState<ClinicalValues>(() => clinicalFromPatient(patient));
  const [saving, setSaving] = useState(false);

  // 每次打开都以档案里的最新内容为起点（避免上次编辑的残留）
  useEffect(() => {
    if (open) setValues(clinicalFromPatient(patient));
  }, [open, patient]);

  const dirty = useMemo(() => clinicalChanged(values, baseline), [values, baseline]);

  // 点遮罩不关、Esc/取消有改动先确认——避免一键误关把整段病史丢掉
  const requestClose = useDialogCloseGuard({
    dirty,
    busy: saving,
    onClose,
    message: '病情资料有未保存的修改，确定关闭并放弃吗？',
  });

  async function handleSave() {
    setSaving(true);
    try {
      await patientsApi.update(patient.id, clinicalPayload(values));
      notify('病情资料已保存', 'success');
      onSaved();
      onClose();
    } catch {
      /* 已 toast */
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onClose={requestClose} maxWidth="md" fullWidth>
      <DialogTitle>编辑病情资料</DialogTitle>
      <DialogContent dividers>
        <ClinicalFieldsForm values={values} onChange={setValues} disabled={saving} />
      </DialogContent>
      <DialogActions>
        <Button onClick={() => requestClose()} disabled={saving}>
          取消
        </Button>
        <Button variant="contained" onClick={handleSave} disabled={saving}>
          {saving ? '保存中…' : '保存'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function RecordsTab({ patientId, onOpen }: { patientId: number; onOpen: (recordId: number) => void }) {
  const { data, loading, error, reload } = useApi(() => recordsApi.list(patientId), [patientId]);
  const records: MedicalRecordBrief[] = data ?? [];
  return (
    <LoadingState
      loading={loading}
      error={error}
      onRetry={reload}
      empty={records.length === 0}
      emptyText="暂无病历记录，可点击「生成病历」创建"
      minHeight={160}
    >
      <List>
        {records.map((r) => {
          const seqLabel = recordSequenceLabel(r);
          return (
            <ListItem
              key={r.id}
              divider
              secondaryAction={
                <Button size="small" onClick={() => onOpen(r.id)}>
                  查看
                </Button>
              }
            >
              <ListItemText
                primary={
                  <Stack direction="row" spacing={1} alignItems="center" useFlexGap flexWrap="wrap">
                    {seqLabel ? <Chip size="small" variant="outlined" color="primary" label={seqLabel} /> : null}
                    {isPresentIllnessRewriteRecord(r) ? (
                      <Chip size="small" variant="outlined" color="secondary" label="入院记录 · 现病史改写" />
                    ) : null}
                    <Typography variant="body2" color={r.diagnosis ? 'text.primary' : 'text.secondary'}>
                      {r.diagnosis ? `诊断：${r.diagnosis}` : '（未填写诊断）'}
                    </Typography>
                  </Stack>
                }
                secondary={`${r.createdAt} · 模板 ${r.templateVersion ?? '—'} · ${r.summary}`}
              />
            </ListItem>
          );
        })}
      </List>
    </LoadingState>
  );
}

function ReportsTab({ patientId, onOpen }: { patientId: number; onOpen: () => void }) {
  const { data, loading, error, reload } = useApi(() => labsApi.reports(patientId), [patientId]);
  const reports: LabReportBrief[] = data ?? [];
  return (
    <LoadingState
      loading={loading}
      error={error}
      onRetry={reload}
      empty={reports.length === 0}
      emptyText="暂无检验结果，可点击「检验分析」拉取或手工录入"
      emptyAction={
        <Button variant="outlined" onClick={onOpen}>
          去检验检测分析
        </Button>
      }
      minHeight={160}
    >
      <List>
        {reports.map((r) => (
          <ListItem
            key={r.id}
            divider
            secondaryAction={
              <Button size="small" onClick={onOpen}>
                查看
              </Button>
            }
          >
            <ListItemText
              primary={`${r.reportTime}${r.reportType ? ` · ${r.reportType}` : ''}`}
              secondary={`报告号 ${r.reportNo ?? '—'} · 指标 ${r.itemCount} 项 · 异常 ${r.abnormalCount} 项`}
            />
          </ListItem>
        ))}
      </List>
    </LoadingState>
  );
}

/** 新增/编辑住院记录 */
function VisitDialog({
  open,
  patientId,
  visit,
  onClose,
  onSaved,
}: {
  open: boolean;
  patientId: number;
  visit: PatientVisit | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [admissionTime, setAdmissionTime] = useState('');
  const [dischargeTime, setDischargeTime] = useState('');
  const [bedNo, setBedNo] = useState('');
  const [age, setAge] = useState('');
  const [serial, setSerial] = useState('');
  const [diagnosis, setDiagnosis] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setAdmissionTime(visit?.admissionTime?.slice(0, 16) ?? formatDateTime(new Date()).slice(0, 16));
    setDischargeTime(visit?.dischargeTime?.slice(0, 16) ?? '');
    setBedNo(visit?.bedNo ?? '');
    setAge(visit?.ageAtAdmission == null ? '' : String(visit.ageAtAdmission));
    setSerial(visit?.inpatientSerialNo ?? '');
    setDiagnosis(visit?.primaryDiagnosis ?? '');
    setSaving(false);
  }, [open, visit]);

  async function handleSave() {
    if (!admissionTime.trim()) {
      notify('请填写入院时间', 'warning');
      return;
    }
    setSaving(true);
    try {
      const dto = {
        admissionTime: admissionTime.trim(),
        dischargeTime: dischargeTime.trim() || null,
        bedNo: bedNo.trim(),
        ageAtAdmission: age.trim() === '' ? null : Number(age.trim()),
        inpatientSerialNo: serial.trim(),
        primaryDiagnosis: diagnosis.trim(),
      };
      if (visit) await visitsApi.update(visit.id, dto);
      else await visitsApi.create(patientId, dto);
      notify(visit ? '住院记录已更新' : '住院记录已创建', 'success');
      onSaved();
    } catch {
      /* 已由统一拦截器 toast */
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onClose={() => !saving && onClose()} maxWidth="sm" fullWidth>
      <DialogTitle>{visit ? '编辑住院记录' : '新增住院记录'}</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2} sx={{ mt: 1 }}>
          <TextField
            label="入院时间"
            size="small"
            fullWidth
            required
            value={admissionTime}
            onChange={(e) => setAdmissionTime(e.target.value)}
            placeholder="2026-12-18 09:00"
            helperText="格式：YYYY-MM-DD HH:mm；不能晚于当前时间"
          />
          <TextField
            label="出院时间（留空表示在院）"
            size="small"
            fullWidth
            value={dischargeTime}
            onChange={(e) => setDischargeTime(e.target.value)}
            placeholder="留空表示在院"
          />
          <Stack direction="row" spacing={2}>
            <TextField
              label="床号"
              size="small"
              fullWidth
              value={bedNo}
              onChange={(e) => setBedNo(e.target.value)}
            />
            <TextField
              label="年龄"
              size="small"
              fullWidth
              value={age}
              onChange={(e) => setAge(e.target.value.replace(/[^\d]/g, ''))}
            />
          </Stack>
          <TextField
            label="住院流水号"
            size="small"
            fullWidth
            value={serial}
            onChange={(e) => setSerial(e.target.value)}
            helperText="用于标识本次住院；同一患者不可重复"
          />
          <TextField
            label="主诊断"
            size="small"
            fullWidth
            multiline
            minRows={2}
            value={diagnosis}
            onChange={(e) => setDiagnosis(e.target.value)}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>取消</Button>
        <Button variant="contained" onClick={() => void handleSave()} disabled={saving}>
          {saving ? '保存中…' : '保存'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** 手工调整病历 / 检验 / 检查报告所属住院 */
function VisitAssignmentTab({
  patientId,
  visits,
}: {
  patientId: number;
  visits: PatientVisit[];
}) {
  const recordsState = useApi(() => recordsApi.list(patientId), [patientId]);
  const labsState = useApi(() => labsApi.reports(patientId), [patientId]);
  const imagingState = useApi(() => imagingApi.reports(patientId), [patientId]);
  const records: MedicalRecordBrief[] = recordsState.data ?? [];
  const labs: LabReportBrief[] = labsState.data ?? [];
  const imaging: ImagingReportBrief[] = imagingState.data ?? [];
  const [busy, setBusy] = useState<string | null>(null);

  async function move(type: 'record' | 'lab' | 'imaging', itemId: number, visitId: number) {
    setBusy(`${type}-${itemId}`);
    try {
      await visitsApi.reassign(type, itemId, visitId);
      notify('归属已更新', 'success');
      if (type === 'record') await recordsState.reload();
      if (type === 'lab') await labsState.reload();
      if (type === 'imaging') await imagingState.reload();
    } catch {
      /* 已 toast */
    } finally {
      setBusy(null);
    }
  }

  function visitSelect(type: 'record' | 'lab' | 'imaging', itemId: number, current: number | null | undefined) {
    return (
      <Select
        size="small"
        value={current ?? ''}
        displayEmpty
        disabled={busy === `${type}-${itemId}`}
        onChange={(e) => void move(type, itemId, Number(e.target.value))}
        sx={{ minWidth: 170 }}
        inputProps={{ 'aria-label': '调整住院归属' }}
      >
        <MenuItem value="" disabled>未归属</MenuItem>
        {visits.map((v) => (
          <MenuItem key={v.id} value={v.id}>
            {v.admissionTime.slice(0, 10)} ~ {v.dischargeTime ? v.dischargeTime.slice(0, 10) : '在院'}{v.inpatientSerialNo ? ` · ${v.inpatientSerialNo}` : ''}
          </MenuItem>
        ))}
      </Select>
    );
  }

  return (
    <Stack spacing={2}>
      <Typography variant="caption" color="text.secondary">
        如自动归属不正确，可直接在这里调整每条病历、检验报告、检查报告所属的住院记录。
      </Typography>
      <LoadingState loading={recordsState.loading || labsState.loading || imagingState.loading} error={recordsState.error || labsState.error || imagingState.error} onRetry={() => { recordsState.reload(); labsState.reload(); imagingState.reload(); }} empty={false} minHeight={80}>
        <Stack spacing={2}>
          <Box>
            <Typography variant="subtitle2" sx={{ mb: 0.75 }}>病历记录（{records.length}）</Typography>
            {records.length === 0 ? <Typography variant="caption" color="text.secondary">暂无病历记录</Typography> : (
              <Stack spacing={0.75}>
                {records.map((r) => (
                  <Stack key={r.id} direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ xs: 'stretch', sm: 'center' }} justifyContent="space-between" sx={{ p: 1, border: '1px solid', borderColor: 'divider', borderRadius: 1 }}>
                    <Typography variant="caption" color="text.secondary">
                      {r.createdAt} · {r.diagnosis || '（未填写诊断）'} · {r.summary.slice(0, 30)}
                    </Typography>
                    {visitSelect('record', r.id, r.visitId)}
                  </Stack>
                ))}
              </Stack>
            )}
          </Box>
          <Divider />
          <Box>
            <Typography variant="subtitle2" sx={{ mb: 0.75 }}>检验报告（{labs.length}）</Typography>
            {labs.length === 0 ? <Typography variant="caption" color="text.secondary">暂无检验报告</Typography> : (
              <Stack spacing={0.75}>
                {labs.map((r) => (
                  <Stack key={r.id} direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ xs: 'stretch', sm: 'center' }} justifyContent="space-between" sx={{ p: 1, border: '1px solid', borderColor: 'divider', borderRadius: 1 }}>
                    <Typography variant="caption" color="text.secondary">
                      {r.reportTime} {r.reportType ? `· ${r.reportType}` : ''} · 报告号 {r.reportNo ?? '—'}
                    </Typography>
                    {visitSelect('lab', r.id, r.visitId)}
                  </Stack>
                ))}
              </Stack>
            )}
          </Box>
          <Divider />
          <Box>
            <Typography variant="subtitle2" sx={{ mb: 0.75 }}>检查报告（{imaging.length}）</Typography>
            {imaging.length === 0 ? <Typography variant="caption" color="text.secondary">暂无检查报告</Typography> : (
              <Stack spacing={0.75}>
                {imaging.map((r) => (
                  <Stack key={r.id} direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ xs: 'stretch', sm: 'center' }} justifyContent="space-between" sx={{ p: 1, border: '1px solid', borderColor: 'divider', borderRadius: 1 }}>
                    <Typography variant="caption" color="text.secondary">
                      {r.examDate} {r.examType ? `· ${r.examType}` : ''} {r.bodyPart ? `· ${r.bodyPart}` : ''}
                    </Typography>
                    {visitSelect('imaging', r.id, r.visitId)}
                  </Stack>
                ))}
              </Stack>
            )}
          </Box>
        </Stack>
      </LoadingState>
    </Stack>
  );
}
