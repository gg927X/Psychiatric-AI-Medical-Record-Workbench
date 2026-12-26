/**
 * 患者列表页：表格 + 搜索 + 新增 + Excel 导入（预览/错误行标注）+ 分页 + 三态。
 *
 * 分页/搜索条件放在 `listQueryStore` 而不是组件 state：进详情页再退回时本页会被卸载，
 * 用组件 state 会把「每页 20 条 + 第 3 页」重置回「10 条 + 第 1 页」。
 */
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import Grid from '@mui/material/Grid';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import FormControlLabel from '@mui/material/FormControlLabel';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TablePagination from '@mui/material/TablePagination';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AddIcon from '@mui/icons-material/Add';
import ArchiveIcon from '@mui/icons-material/Archive';
import UnarchiveIcon from '@mui/icons-material/Unarchive';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import EditNoteIcon from '@mui/icons-material/EditNote';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutline';
import PersonOutlineIcon from '@mui/icons-material/PersonOutline';
import ScienceIcon from '@mui/icons-material/Science';
import SearchIcon from '@mui/icons-material/Search';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import { patientsApi } from '../api/patients';
import { notify } from '../api/notify';
import { useApi } from '../hooks/useApi';
import { useDialogCloseGuard } from '../hooks/useDialogCloseGuard';
import { firstDiagnosis } from '../utils/diagnosis';
import { PAGE_SIZE_OPTIONS, useListQuery } from '../store/listQueryStore';
import { usePatientStore } from '../store/patientStore';
import LoadingState from '../components/LoadingState';
import ImportExcelDialog from '../components/ImportExcelDialog';
import {
  ClinicalFieldsForm,
  clinicalPayload,
  emptyClinical,
  hasAnyClinical,
} from '../components/PatientClinicalFields';
import type { ClinicalValues } from '../components/PatientClinicalFields';
import type { Patient } from '../types';

export default function PatientListPage() {
  const navigate = useNavigate();
  const [query, updateQuery] = useListQuery('patients');
  const { keyword, searchTerm, page, size } = query;
  const [importOpen, setImportOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  /** 是否查看已归档患者；默认只看当前患者 */
  const [showArchived, setShowArchived] = useState(false);
  /** 归档/删除确认弹窗 */
  const [confirmAction, setConfirmAction] = useState<null | { kind: 'archive' | 'delete'; patient: Patient }>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const clearCurrent = usePatientStore((s) => s.clear);
  const current = usePatientStore((s) => s.current);

  const { data, loading, error, reload } = useApi(
    () => patientsApi.list({ keyword: searchTerm, page: page + 1, size, archived: showArchived }),
    [searchTerm, page, size, showArchived],
  );

  const list: Patient[] = data?.list ?? [];
  const total = data?.total ?? 0;

  // 页码越界自愈：删掉最后一页仅有的患者、或把「每页 50」改回「10」后，
  // 记住的页码可能已经超出总页数，此时回落到最后一页，避免看到空列表。
  useEffect(() => {
    if (loading || total === 0 || list.length > 0 || page === 0) return;
    const lastPage = Math.max(0, Math.ceil(total / size) - 1);
    if (page > lastPage) updateQuery({ page: lastPage });
  }, [loading, total, list.length, page, size, updateQuery]);

  function handleSearch() {
    updateQuery({ page: 0, searchTerm: keyword });
  }

  // 输入即搜索：300ms 防抖，避免每个按键都请求一次；中文输入法组合期间不触发。
  const composingRef = useRef(false);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (composingRef.current) return;
      if (keyword === searchTerm) return;
      updateQuery({ page: 0, searchTerm: keyword });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [keyword, searchTerm, updateQuery]);

  async function handleDelete(patient: Patient) {
    try {
      await patientsApi.remove(patient.id);
      notify('患者已删除', 'success');
      reload();
    } catch {
      /* 已 toast */
    }
  }

  async function handleArchive(patient: Patient) {
    try {
      await patientsApi.archive(patient.id);
      if (current?.id === patient.id) clearCurrent();
      notify('患者已归档', 'success');
      reload();
    } catch {
      /* 已 toast */
    }
  }

  async function handleRestore(patient: Patient) {
    try {
      await patientsApi.restore(patient.id);
      notify('患者已恢复到当前列表', 'success');
      reload();
    } catch {
      /* 已 toast */
    }
  }

  async function handleConfirmAction() {
    if (!confirmAction) return;
    setConfirmBusy(true);
    try {
      if (confirmAction.kind === 'archive') await handleArchive(confirmAction.patient);
      else await handleDelete(confirmAction.patient);
      setConfirmAction(null);
    } finally {
      setConfirmBusy(false);
    }
  }

  return (
    <Box>
      <Card variant="outlined" sx={{ p: 2, mb: 2 }}>
        <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
          <TextField
            size="small"
            placeholder="输入姓名、病历号或拼音首字母，实时搜索"
            value={keyword}
            onChange={(e) => updateQuery({ keyword: e.target.value })}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={(e) => {
              composingRef.current = false;
              const value = (e.target as HTMLInputElement).value;
              updateQuery({ page: 0, searchTerm: value });
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSearch();
            }}
            sx={{ width: 300 }}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" />
                </InputAdornment>
              ),
            }}
          />
          <Button variant="contained" onClick={handleSearch}>
            搜索
          </Button>
          {searchTerm ? (
            <Button onClick={() => updateQuery({ keyword: '', searchTerm: '', page: 0 })}>重置</Button>
          ) : null}
          <Box sx={{ flexGrow: 1 }} />
          <Button variant="outlined" startIcon={<UploadFileIcon />} onClick={() => setImportOpen(true)}>
            Excel 导入
          </Button>
          <Button variant="contained" startIcon={<AddIcon />} onClick={() => setCreateOpen(true)}>
            新增患者
          </Button>
          <FormControlLabel
            control={
              <Switch
                size="small"
                checked={showArchived}
                onChange={(e) => {
                  setShowArchived(e.target.checked);
                  updateQuery({ page: 0 });
                }}
              />
            }
            label="显示已归档"
            sx={{ ml: 0, '& .MuiFormControlLabel-label': { fontSize: 13 } }}
          />
        </Stack>
      </Card>

      <Card variant="outlined">
        <LoadingState
          loading={loading}
          error={error}
          onRetry={reload}
          empty={list.length === 0}
          emptyText={
            searchTerm
              ? '未找到匹配的患者'
              : showArchived
                ? '暂无已归档患者'
                : '暂无患者数据，可通过「Excel 导入」或「新增患者」建档'
          }
          emptyAction={
            <Stack direction="row" spacing={1}>
              <Button variant="outlined" startIcon={<UploadFileIcon />} onClick={() => setImportOpen(true)}>
                Excel 导入
              </Button>
              <Button variant="contained" startIcon={<AddIcon />} onClick={() => setCreateOpen(true)}>
                新增患者
              </Button>
            </Stack>
          }
        >
          <TableContainer>
            {/* 紧凑表格：行高与内边距收紧，一屏能多看几行（院内系统同类列表的一致做法） */}
            <Table size="small" sx={{ '& .MuiTableCell-root': { py: 0.6, px: 1.5 } }}>
              <TableHead>
                <TableRow>
                  <TableCell sx={{ fontWeight: 600 }}>床号</TableCell>
                  <TableCell sx={{ fontWeight: 600 }}>姓名</TableCell>
                  <TableCell sx={{ fontWeight: 600 }}>性别</TableCell>
                  <TableCell sx={{ fontWeight: 600 }}>年龄</TableCell>
                  <TableCell sx={{ fontWeight: 600 }}>诊断</TableCell>
                  <TableCell sx={{ fontWeight: 600 }}>病历号</TableCell>
                  <TableCell sx={{ fontWeight: 600 }}>入院时间</TableCell>
                  <TableCell sx={{ fontWeight: 600, width: 520 }}>操作</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {list.map((p) => (
                  <TableRow
                    key={p.id}
                    hover
                    selected={current?.id === p.id}
                    sx={
                      current?.id === p.id
                        ? {
                            bgcolor: 'rgba(216,180,106,0.10)',
                            boxShadow: 'inset 3px 0 0 #d8b46a',
                            '&.Mui-selected:hover': { bgcolor: 'rgba(216,180,106,0.14)' },
                          }
                        : undefined
                    }
                  >
                    <TableCell sx={{ whiteSpace: 'nowrap', color: 'text.secondary' }}>
                      {p.bedNo || '—'}
                    </TableCell>
                    <TableCell
                      sx={{ fontWeight: 500, cursor: 'pointer', whiteSpace: 'nowrap' }}
                      onDoubleClick={() => navigate(`/patients/${p.id}`)}
                    >
                      {p.name}
                      {current?.id === p.id ? (
                        <Chip
                          size="small"
                          label="当前"
                          color="primary"
                          sx={{ ml: 1, height: 18, fontSize: 10 }}
                        />
                      ) : null}
                      {p.archived ? (
                        <Chip
                          size="small"
                          label="已归档"
                          variant="outlined"
                          sx={{ ml: 1, height: 18, fontSize: 10, color: 'text.secondary' }}
                        />
                      ) : null}
                    </TableCell>
                    <TableCell sx={{ color: 'text.secondary', whiteSpace: 'nowrap' }}>{p.gender || '—'}</TableCell>
                    <TableCell sx={{ color: 'text.secondary', whiteSpace: 'nowrap' }}>{p.age === null || p.age === undefined ? '—' : `${p.age}岁`}</TableCell>
                    <TableCell sx={{ maxWidth: 220 }}>
                      {firstDiagnosis(p.currentDiagnosis) ? (
                        <Tooltip title={p.currentDiagnosis}>
                          <Typography
                            variant="body2"
                            noWrap
                            sx={{ maxWidth: 220, color: 'text.secondary' }}
                          >
                            {firstDiagnosis(p.currentDiagnosis)}
                          </Typography>
                        </Tooltip>
                      ) : (
                        <Typography variant="body2" color="text.secondary">—</Typography>
                      )}
                    </TableCell>
                    <TableCell sx={{ fontFamily: 'Consolas,Menlo,monospace' }}>
                      {p.medicalRecordNo ? (
                        p.medicalRecordNo
                      ) : (
                        <Tooltip title="该患者尚未配置病历号">
                          <IconButton
                            size="small"
                            aria-label="该患者尚未配置病历号"
                            onClick={(e) => e.currentTarget.focus()}
                            sx={{ p: 0.25, color: 'error.main' }}
                          >
                            <ErrorOutlineIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      )}
                    </TableCell>
                    <TableCell sx={{ color: 'text.secondary', whiteSpace: 'nowrap' }}>{p.admissionTime}</TableCell>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>
                      <Stack direction="row" spacing={0.5} alignItems="center">
                        <Button
                          size="small"
                          variant="outlined"
                          startIcon={<PersonOutlineIcon sx={{ width: '18.56px !important', height: '18.56px !important' }} />}
                          onClick={() => navigate(`/patients/${p.id}`)}
                          sx={{ color: '#FFE9A6', borderColor: 'rgba(216,180,106,0.4)', minWidth: 0, px: 1, py: 0.25, fontSize: 12, fontWeight: 600 }}
                        >
                          患者信息
                        </Button>
                        <Button
                          size="small"
                          variant="outlined"
                          startIcon={<EditNoteIcon sx={{ width: '18.56px !important', height: '18.56px !important' }} />}
                          onClick={() => navigate(`/patients/${p.id}/record`)}
                          sx={{ color: '#FFE9A6', borderColor: 'rgba(216,180,106,0.4)', minWidth: 0, px: 1, py: 0.25, fontSize: 12, fontWeight: 600 }}
                        >
                          病历生成
                        </Button>
                        <Button
                          size="small"
                          variant="outlined"
                          startIcon={<ScienceIcon sx={{ width: '18.56px !important', height: '18.56px !important' }} />}
                          onClick={() => navigate(`/patients/${p.id}/analysis`)}
                          sx={{ color: '#FFE9A6', borderColor: 'rgba(216,180,106,0.4)', minWidth: 0, px: 1, py: 0.25, fontSize: 12, fontWeight: 600 }}
                        >
                          检验检查分析
                        </Button>
                        {showArchived ? (
                          <Button
                            size="small"
                            variant="outlined"
                            startIcon={<UnarchiveIcon sx={{ width: '18.56px !important', height: '18.56px !important' }} />}
                            aria-label="恢复患者"
                            onClick={() => handleRestore(p)}
                            sx={{ color: '#FFE9A6', borderColor: 'rgba(160,220,170,0.4)', minWidth: 0, px: 1, py: 0.25, fontSize: 12, fontWeight: 600 }}
                          >
                            恢复
                          </Button>
                        ) : (
                          <Tooltip title="归档">
                            <IconButton
                              size="small"
                              aria-label="归档"
                              onClick={() => setConfirmAction({ kind: 'archive', patient: p })}
                              sx={{ color: '#d8b46a', '&:hover': { color: '#f3dc9f' } }}
                            >
                              <ArchiveIcon sx={{ width: '18.56px', height: '18.56px' }} />
                            </IconButton>
                          </Tooltip>
                        )}
                        <Tooltip title="删除">
                          <IconButton
                            size="small"
                            aria-label="删除"
                            onClick={() => setConfirmAction({ kind: 'delete', patient: p })}
                            sx={{ color: '#d8b46a', '&:hover': { color: '#f3dc9f' } }}
                          >
                            <DeleteOutlineIcon sx={{ width: '18.56px', height: '18.56px' }} />
                          </IconButton>
                        </Tooltip>
                      </Stack>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
          <TablePagination
            component="div"
            count={total}
            page={page}
            onPageChange={(_, p) => updateQuery({ page: p })}
            rowsPerPage={size}
            onRowsPerPageChange={(e) => {
              // 改每页条数后回到第 1 页（否则原来的页码可能已越界），并记住这个偏好
              updateQuery({ size: parseInt(e.target.value, 10), page: 0 });
            }}
            rowsPerPageOptions={PAGE_SIZE_OPTIONS}
            labelRowsPerPage="每页"
            labelDisplayedRows={({ from, to, count }) => `${from}-${to} / 共 ${count} 条`}
          />
        </LoadingState>
      </Card>

      <Dialog open={confirmAction !== null} onClose={() => !confirmBusy && setConfirmAction(null)} maxWidth="xs" fullWidth>
        <DialogTitle>{confirmAction?.kind === 'delete' ? '删除患者' : '归档患者'}</DialogTitle>
        <DialogContent>
          <Typography variant="body2" sx={{ color: 'text.secondary', lineHeight: 1.8 }}>
            {confirmAction?.kind === 'delete'
              ? `确认删除患者「${confirmAction.patient.name}」及其全部病历、检验数据？删除后不可恢复。`
              : `确认归档患者「${confirmAction?.patient.name}」？归档后不会出现在当前患者列表，可在“显示已归档”中恢复。`}
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmAction(null)} disabled={confirmBusy}>
            取消
          </Button>
          <Button
            variant="contained"
            color={confirmAction?.kind === 'delete' ? 'error' : 'primary'}
            onClick={() => void handleConfirmAction()}
            disabled={confirmBusy}
          >
            {confirmBusy ? '处理中…' : confirmAction?.kind === 'delete' ? '确认删除' : '确认归档'}
          </Button>
        </DialogActions>
      </Dialog>

      <ImportExcelDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={() => reload()}
      />
      <CreatePatientDialog open={createOpen} onClose={() => setCreateOpen(false)} onCreated={() => reload()} />
    </Box>
  );
}

/** 新增患者弹窗：身份信息 + 病情资料（六个字段可留空，之后在详情页补充） */
function CreatePatientDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [name, setName] = useState('');
  const [medicalRecordNo, setMedicalRecordNo] = useState('');
  const [admissionTime, setAdmissionTime] = useState('');
  const [clinical, setClinical] = useState<ClinicalValues>(emptyClinical);
  const [submitting, setSubmitting] = useState(false);

  /** 有任何一项填了东西就算「改过」，误点遮罩时不至于把刚填的档案丢掉 */
  const dirty =
    name.trim() !== '' ||
    medicalRecordNo.trim() !== '' ||
    admissionTime.trim() !== '' ||
    hasAnyClinical(clinical);

  const requestClose = useDialogCloseGuard({
    dirty,
    busy: submitting,
    onClose,
    message: '患者信息尚未保存，确定关闭并放弃吗？',
  });

  function reset() {
    setName('');
    setMedicalRecordNo('');
    setAdmissionTime('');
    setClinical(emptyClinical());
  }

  async function handleSubmit() {
    if (!name.trim() || !medicalRecordNo.trim() || !admissionTime.trim()) {
      notify('请完整填写姓名、病历号与入院时间', 'warning');
      return;
    }
    setSubmitting(true);
    try {
      await patientsApi.create({
        name: name.trim(),
        medicalRecordNo: medicalRecordNo.trim(),
        admissionTime,
        ...clinicalPayload(clinical),
      });
      notify('患者创建成功', 'success');
      reset();
      onCreated();
      onClose();
    } catch {
      /* 已 toast（4001 重复病历号等） */
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onClose={requestClose} maxWidth="md" fullWidth>
      <DialogTitle>
        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          spacing={{ xs: 0.5, sm: 1.25 }}
          alignItems={{ xs: 'flex-start', sm: 'baseline' }}
        >
          <Typography component="span" variant="h6" sx={{ flexShrink: 0 }}>
            新增患者
          </Typography>
          <Typography component="span" variant="body2" color="text.secondary" sx={{ fontSize: 12.5, lineHeight: 1.6 }}>
            病人信息可由医院 HIS导出的病人列表直接导入
            <Box component="span" sx={{ color: 'warning.main', fontWeight: 600 }}>
              *注意：患者的病历号/ID号请在患者信息处或者医院 HIS左上角查看。
            </Box>
          </Typography>
        </Stack>
      </DialogTitle>
      <DialogContent dividers>
        <Grid container spacing={2} sx={{ mt: 0 }}>
          <Grid item xs={12} sm={4}>
            <TextField
              label="姓名"
              value={name}
              onChange={(e) => setName(e.target.value)}
              fullWidth
              size="small"
            />
          </Grid>
          <Grid item xs={12} sm={4}>
            <TextField
              label="病历号"
              value={medicalRecordNo}
              onChange={(e) => setMedicalRecordNo(e.target.value)}
              fullWidth
              size="small"
              helperText="注意：不要输入50开头的8位数病历号"
              FormHelperTextProps={{ sx: { color: 'warning.main' } }}
            />
          </Grid>
          <Grid item xs={12} sm={4}>
            <TextField
              label="入院时间"
              placeholder="如 2026-10-01 09:00:00"
              helperText="支持 2026-10-01、2026/10/01 等常见格式"
              value={admissionTime}
              onChange={(e) => setAdmissionTime(e.target.value)}
              fullWidth
              size="small"
            />
          </Grid>
        </Grid>

        <Divider sx={{ my: 2 }} />
        <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
          病情资料
        </Typography>
        <Typography variant="caption" color="text.secondary">
          以下内容会随患者档案长期保存，「病历生成」与「检验分析」每次自动引用；现在可留空，之后再补。
        </Typography>
        <Box sx={{ mt: 1.5 }}>
          <ClinicalFieldsForm values={clinical} onChange={setClinical} disabled={submitting} />
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={() => requestClose()} disabled={submitting}>
          取消
        </Button>
        <Button variant="contained" onClick={handleSubmit} disabled={submitting}>
          {submitting ? '保存中…' : '保存'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
