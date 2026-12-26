/**
 * 病人列表导入弹窗。
 *
 * 流程：
 *  - 选择医院导出的病人列表 xlsx/xls → 直接上传解析并导入；
 *  - 若出现「同名但性别不同」的冲突，则暂停写入，展示冲突列表让用户逐个选择导入/跳过；
 *  - 确认后带冲突决定再次提交同一文件，完成写入；
 *  - 导入成功刷新患者列表；有失败/跳过行时留在弹窗展示明细。
 */
import { useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import FormControlLabel from '@mui/material/FormControlLabel';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { patientsApi } from '../api/patients';
import { notify } from '../api/notify';
import { useDialogCloseGuard } from '../hooks/useDialogCloseGuard';
import type { ImportConflict, ImportConflictDecisions, ImportResult } from '../types';

export interface ImportExcelDialogProps {
  open: boolean;
  onClose: () => void;
  /** 导入成功后回调（用于刷新列表） */
  onImported: (result: ImportResult) => void;
}

function summarize(result: ImportResult): string {
  return (
    `新增 ${result.createdCount ?? 0} 人，更新 ${result.updatedCount ?? 0} 人` +
    (result.newVisitCount ? `，新增住院 ${result.newVisitCount} 次` : '') +
    (result.skippedCount ? `，跳过 ${result.skippedCount} 行` : '') +
    (result.failCount ? `，失败 ${result.failCount} 行` : '')
  );
}

export default function ImportExcelDialog({ open, onClose, onImported }: ImportExcelDialogProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [conflicts, setConflicts] = useState<ImportConflict[] | null>(null);
  const [decisions, setDecisions] = useState<ImportConflictDecisions>({});

  function reset() {
    setFile(null);
    setResult(null);
    setConflicts(null);
    setDecisions({});
    setImporting(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  function handleClose() {
    reset();
    onClose();
  }

  const requestClose = useDialogCloseGuard({
    dirty: Boolean(conflicts),
    busy: importing,
    onClose: handleClose,
    message: '尚有同名患者冲突未确认，关闭后不会导入，确定关闭吗？',
  });

  async function runImport(conflictDecisions?: ImportConflictDecisions) {
    if (!file) {
      notify('请先选择病人列表文件（.xlsx / .xls）', 'warning');
      return;
    }
    setImporting(true);
    try {
      const res = await patientsApi.importExcel(file, conflictDecisions);
      if (res.needsConfirmation && res.conflicts && res.conflicts.length > 0) {
        setConflicts(res.conflicts);
        setDecisions(
          Object.fromEntries(res.conflicts.map((item) => [String(item.row), 'skip'])) as ImportConflictDecisions,
        );
        setResult(null);
        notify(`发现 ${res.conflicts.length} 条同名患者冲突，请确认导入或跳过`, 'warning');
        return;
      }

      setConflicts(null);
      setResult(res);
      onImported(res);
      notify(`导入完成：${summarize(res)}`, res.failCount > 0 ? 'warning' : 'success');

      // 全部成功且没有跳过/失败时，自动关闭，直接展示刷新后的患者列表
      if ((res.failCount ?? 0) === 0 && (res.skippedCount ?? 0) === 0) {
        reset();
        onClose();
      }
    } catch {
      /* 错误已由统一拦截器 toast */
    } finally {
      setImporting(false);
    }
  }

  function handleFileChange(nextFile: File | null) {
    setFile(nextFile);
    setResult(null);
    setConflicts(null);
    setDecisions({});
  }

  function decisionOf(row: number): 'import' | 'skip' {
    return decisions[String(row)] === 'import' ? 'import' : 'skip';
  }

  function setAllDecisions(value: 'import' | 'skip') {
    if (!conflicts) return;
    setDecisions(
      Object.fromEntries(conflicts.map((item) => [String(item.row), value])) as ImportConflictDecisions,
    );
  }

  return (
    <Dialog open={open} onClose={requestClose} maxWidth={conflicts ? 'lg' : 'md'} fullWidth>
      <DialogTitle>{conflicts ? '同名患者冲突确认' : '导入病人列表'}</DialogTitle>
      <DialogContent dividers>
        {conflicts && conflicts.length > 0 ? (
          <Stack spacing={2}>
            <Alert severity="warning">
              以下患者与系统已有患者同名，但存在性别不同的情况，可能存在同名患者。请逐个选择「导入」或「跳过」；
              选择导入时，新患者姓名会在姓名后自动追加序号（如 张三2）。确认前不会写入数据库。
            </Alert>
            <Stack direction="row" spacing={1}>
              <Button size="small" variant="outlined" onClick={() => setAllDecisions('import')}>
                全部导入
              </Button>
              <Button size="small" variant="outlined" onClick={() => setAllDecisions('skip')}>
                全部跳过
              </Button>
            </Stack>
            <Stack spacing={1.5} sx={{ maxHeight: '52vh', overflowY: 'auto', pr: 0.5 }}>
              {conflicts.map((conflict) => (
                <Card key={conflict.row} variant="outlined" sx={{ p: 1.75 }}>
                  <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ xs: 'flex-start', sm: 'center' }} justifyContent="space-between">
                    <Box>
                      <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                        第 {conflict.row} 行：{conflict.imported.name}
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        导入信息：{conflict.imported.gender || '—'} / {conflict.imported.age === null ? '—' : `${conflict.imported.age}岁`} / 床号 {conflict.imported.bedNo || '—'} / 入院 {conflict.imported.admissionTime || '—'}
                      </Typography>
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                        诊断：{conflict.imported.diagnosis || '—'} · 住院流水号 {conflict.imported.inpatientSerialNo || '—'}
                      </Typography>
                    </Box>
                    <RadioGroup
                      row
                      value={decisionOf(conflict.row)}
                      onChange={(e) =>
                        setDecisions((prev) => ({
                          ...prev,
                          [String(conflict.row)]: e.target.value as 'import' | 'skip',
                        }))
                      }
                    >
                      <FormControlLabel value="import" control={<Radio size="small" />} label="导入" />
                      <FormControlLabel value="skip" control={<Radio size="small" />} label="跳过" />
                    </RadioGroup>
                  </Stack>
                  <Divider sx={{ my: 1 }} />
                  <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
                    系统已有同名患者：
                  </Typography>
                  <Stack spacing={0.5} sx={{ mt: 0.5 }}>
                    {conflict.candidates.map((candidate) => (
                      <Typography key={candidate.id} variant="caption" color="text.secondary">
                        {candidate.name} · {candidate.gender || '—'} / {candidate.age === null ? '—' : `${candidate.age}岁`} · 床号 {candidate.bedNo || '—'} · 病历号 {candidate.medicalRecordNo || '未配置'} · 入院 {candidate.admissionTime || '—'}
                        {candidate.archived ? ' · 已归档' : ''}
                        {' · '}诊断：{candidate.currentDiagnosis || '—'}
                      </Typography>
                    ))}
                  </Stack>
                </Card>
              ))}
            </Stack>
          </Stack>
        ) : result ? (
          <Stack spacing={2}>
            <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap' }}>
              <Chip color="success" size="small" label={`新增 ${result.createdCount ?? 0}`} />
              <Chip color="info" size="small" label={`更新 ${result.updatedCount ?? 0}`} />
              {result.newVisitCount ? <Chip color="info" size="small" variant="outlined" label={`新增住院 ${result.newVisitCount}`} /> : null}
              <Chip color="warning" size="small" label={`跳过 ${result.skippedCount}`} />
              <Chip color="error" size="small" label={`失败 ${result.failCount}`} />
              <Chip size="small" variant="outlined" label={`合计 ${result.total}`} />
            </Stack>
            <Alert severity={result.failCount > 0 ? 'warning' : 'info'} icon={false}>
              导入已完成，患者列表已刷新。未配置病历号的患者会在病历号列显示红色提示，请进入患者信息补充。
            </Alert>
            {result.errors.length > 0 ? (
              <Alert severity="warning">
                <Typography variant="body2" sx={{ fontWeight: 600, mb: 0.5 }}>
                  未导入明细（共 {result.errors.length} 条）：
                </Typography>
                <Box component="ul" sx={{ m: 0, pl: 2.5, maxHeight: 220, overflow: 'auto' }}>
                  {result.errors.map((item, index) => (
                    <li key={`${item.row}-${index}`}>
                      第 {item.row} 行{item.name ? `（${item.name}）` : ''}：{item.reason}
                      <Typography component="span" variant="caption" sx={{ ml: 0.5, color: 'text.secondary' }}>
                        [{item.type === 'skipped' ? '跳过' : '失败'}]
                      </Typography>
                    </li>
                  ))}
                </Box>
              </Alert>
            ) : null}
          </Stack>
        ) : (
          <Stack spacing={2}>
            <Alert severity="info">
              支持医院信息系统导出的病人列表 <b>.xlsx / .xls</b>，需包含列：
              <b>床号、姓名、性别、年龄、入院时间、诊断、住院流水号</b>。系统会自动跳过标题行。
              <br />
              文件中的「住院流水号」只记录在系统，不会作为病历号；导入后病历号由用户在患者信息中自行填写。
            </Alert>
            <Alert severity="warning" icon={false}>
              同名患者处理：同名且性别相同 → 直接更新；同名但性别不同 → 弹出冲突提示，由用户决定导入（姓名后加序号）或跳过。
              同一文件中住院流水号重复的行会整行报错。
            </Alert>

            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} alignItems="center">
              <Button variant="outlined" component="label">
                选择文件
                <input
                  ref={fileInputRef}
                  hidden
                  type="file"
                  accept=".xlsx,.xls"
                  onChange={(e) => handleFileChange(e.target.files?.[0] ?? null)}
                />
              </Button>
              <Typography variant="body2" color={file ? 'text.primary' : 'text.secondary'}>
                {file ? `${file.name}（${Math.round(file.size / 1024)} KB）` : '未选择文件'}
              </Typography>
            </Stack>
          </Stack>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={() => requestClose()} disabled={importing}>
          {conflicts ? '取消' : '关闭'}
        </Button>
        {conflicts ? (
          <Button variant="contained" onClick={() => void runImport(decisions)} disabled={importing}>
            {importing ? '导入中…' : '确认导入'}
          </Button>
        ) : result ? null : (
          <Button variant="contained" onClick={() => void runImport()} disabled={!file || importing}>
            {importing ? '导入中…' : '开始导入'}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
