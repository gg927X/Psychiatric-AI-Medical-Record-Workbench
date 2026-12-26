/**
 * 修改患者基本信息弹窗：姓名 / 病历号 / 入院时间 三项一起编辑。
 *
 * 原先只有一个「修改入院时间」单字段弹窗；现在把姓名、病历号并入同一入口，
 * 避免用户为了改身份信息再去找其他入口。
 *  - 姓名、病历号：用于列表/检索；病历号在同一账号内唯一（后端 4001 兜底）；
 *  - 入院时间：影响住院天数与检验分析默认查询起点；
 *  - 只提交发生变化的字段；病历/检验通过内部 patient_id 关联，改病历号不会断开。
 */
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { patientsApi } from '../api/patients';
import { notify } from '../api/notify';
import { useDialogCloseGuard } from '../hooks/useDialogCloseGuard';
import { formatDateTime, normalizeAdmissionTime } from '../utils/admissionTime';
import type { Patient } from '../types';

export interface PatientBasicInfoDialogProps {
  open: boolean;
  patient: Patient | null;
  onClose: () => void;
  /** 保存成功，参数为后端返回的最新患者对象 */
  onSaved: (next: Patient) => void;
}

const ADMISSION_HINT =
  '支持 2026-10-05、2026/10/05 09:30、2026-10-05 09:30:00 等格式，留空不允许';

export default function PatientBasicInfoDialog({
  open,
  patient,
  onClose,
  onSaved,
}: PatientBasicInfoDialogProps) {
  const [name, setName] = useState('');
  const [medicalRecordNo, setMedicalRecordNo] = useState('');
  const [admissionTime, setAdmissionTime] = useState('');
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);

  // 每次打开都从当前档案回填，避免上一次残留
  useEffect(() => {
    if (!open) return;
    setName(patient?.name ?? '');
    setMedicalRecordNo(patient?.medicalRecordNo ?? '');
    setAdmissionTime(patient?.admissionTime ?? '');
    setTouched(false);
    setSaving(false);
    // 只跟随 open：打开期间父组件刷新不应覆盖用户正在输入的内容
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const nameNext = name.trim();
  const mrnNext = medicalRecordNo.trim();
  const admissionResult = normalizeAdmissionTime(admissionTime);

  const nameError = nameNext ? '' : '姓名不能为空';
  const mrnError = mrnNext ? '' : '病历号不能为空';
  const admissionError = admissionResult.error;
  const formError = Boolean(nameError || mrnError || admissionError);

  const dirty = Boolean(
    patient &&
      (nameNext !== patient.name ||
        mrnNext !== patient.medicalRecordNo ||
        (admissionResult.value ?? '') !== patient.admissionTime),
  );

  const requestClose = useDialogCloseGuard({
    dirty,
    busy: saving,
    onClose,
    message: '基本信息有未保存的修改，确定关闭并放弃吗？',
  });

  function handleFillNow() {
    setAdmissionTime(formatDateTime(new Date()));
    setTouched(false);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTouched(true);
    if (!patient || formError) return;

    const patch: { name?: string; medicalRecordNo?: string; admissionTime?: string } = {};
    if (nameNext !== patient.name) patch.name = nameNext;
    if (mrnNext !== patient.medicalRecordNo) patch.medicalRecordNo = mrnNext;
    if ((admissionResult.value ?? '') !== patient.admissionTime) {
      patch.admissionTime = admissionResult.value ?? '';
    }
    if (Object.keys(patch).length === 0) {
      notify('基本信息未变化，无需保存', 'info');
      onClose();
      return;
    }

    setSaving(true);
    try {
      const saved = await patientsApi.update(patient.id, patch);
      notify('基本信息已更新', 'success');
      onSaved(saved);
      onClose();
    } catch {
      /* 已由统一拦截器 toast（例如病历号重复 4001） */
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onClose={requestClose} maxWidth="sm" fullWidth>
      <Box component="form" onSubmit={handleSubmit} noValidate>
        <DialogTitle>修改基本信息</DialogTitle>
        <DialogContent dividers>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 2 }}>
            当前档案：{patient?.name || '—'} · 病历号 {patient?.medicalRecordNo || '—'}
          </Typography>

          <Stack spacing={2}>
            <TextField
              label="姓名"
              size="small"
              fullWidth
              autoFocus
              required
              value={name}
              disabled={saving}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => setTouched(true)}
              error={touched && !!nameError}
              helperText={touched && nameError ? nameError : '用于列表展示与检索'}
              inputProps={{ maxLength: 50 }}
            />

            <TextField
              label="病历号"
              size="small"
              fullWidth
              required
              value={medicalRecordNo}
              disabled={saving}
              onChange={(e) => setMedicalRecordNo(e.target.value)}
              onBlur={() => setTouched(true)}
              error={touched && !!mrnError}
              helperText={
                touched && mrnError
                  ? mrnError
                  : '同一账号内唯一；修改后不影响已关联的病历/检验（按内部 ID 关联）'
              }
              inputProps={{ maxLength: 64 }}
              sx={{ '& input': { fontFamily: 'Consolas,Menlo,monospace' } }}
            />
            <Typography variant="caption" sx={{ color: 'warning.main', display: 'block', mt: -1 }}>
              注意：不要输入50开头的8位数病历号
            </Typography>

            <TextField
              label="入院时间"
              size="small"
              fullWidth
              required
              value={admissionTime}
              disabled={saving}
              onChange={(e) => setAdmissionTime(e.target.value)}
              onBlur={() => setTouched(true)}
              error={touched && !!admissionError}
              helperText={touched && admissionError ? admissionError : ADMISSION_HINT}
            />

            <Stack direction="row" justifyContent="flex-end">
              <Button variant="text" size="small" onClick={handleFillNow} disabled={saving}>
                填入现在
              </Button>
            </Stack>

            <Typography variant="caption" color="text.secondary">
              修改入院时间后，住院天数与检验分析的默认查询起点（入院日 ~ 今天）会随之变化；
              已拉取的检验/影像报告不会删除。
            </Typography>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => requestClose()} disabled={saving}>
            取消
          </Button>
          <Button type="submit" variant="contained" disabled={saving || formError || !dirty}>
            {saving ? '保存中…' : '保存'}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
