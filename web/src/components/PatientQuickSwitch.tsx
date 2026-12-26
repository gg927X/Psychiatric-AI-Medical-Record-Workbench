/**
 * 病历生成页顶部「患者快速切换」mini 下拉框。
 * 选项统一只展示「床号-姓名-性别」；支持床号、姓名、病历号模糊搜索，以及拼音全拼、姓名首字母缩写搜索。
 */
import { useEffect, useRef, useState } from 'react';
import Autocomplete from '@mui/material/Autocomplete';
import Box from '@mui/material/Box';
import CircularProgress from '@mui/material/CircularProgress';
import InputAdornment from '@mui/material/InputAdornment';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import SwapHorizIcon from '@mui/icons-material/SwapHoriz';
import { patientsApi } from '../api/patients';
import type { Patient } from '../types';

export interface PatientQuickSwitchProps {
  currentPatientId: number;
  currentPatientName?: string;
  /** 当前患者展示文案：床号-姓名-性别 */
  currentPatientLabel?: string;
  disabled?: boolean;
  onSelect: (patient: Patient) => void;
}

export default function PatientQuickSwitch({
  currentPatientId,
  currentPatientName,
  currentPatientLabel,
  disabled = false,
  onSelect,
}: PatientQuickSwitchProps) {
  const [options, setOptions] = useState<Patient[]>([]);
  const [inputValue, setInputValue] = useState('');
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const requestSeq = useRef(0);

  useEffect(() => {
    if (!open || disabled) return undefined;
    const seq = ++requestSeq.current;
    setLoading(true);
    const timer = window.setTimeout(() => {
      patientsApi
        .list({ keyword: inputValue.trim(), page: 1, size: 20 })
        .then((res) => {
          if (seq !== requestSeq.current) return;
          setOptions(res.list);
        })
        .catch(() => {
          if (seq !== requestSeq.current) return;
          setOptions([]);
        })
        .finally(() => {
          if (seq === requestSeq.current) setLoading(false);
        });
    }, 220);
    return () => window.clearTimeout(timer);
  }, [open, inputValue, disabled]);

  return (
    <Box sx={{ width: { xs: '100%', sm: 280 } }}>
      <Autocomplete
        size="small"
        sx={{
          '& .MuiOutlinedInput-root': { height: '36.75px', py: 0 },
          '& .MuiInputBase-input': { py: 0 },
        }}
        disabled={disabled}
        open={open}
        value={null}
        options={options}
        loading={loading}
        inputValue={inputValue}
        filterOptions={(items) => items}
        getOptionLabel={(option) =>
          `${option.bedNo?.trim() || '—'}-${option.name}-${option.gender?.trim() || '—'}`
        }
        isOptionEqualToValue={(option, value) => option.id === value.id}
        onOpen={() => setOpen(true)}
        onClose={() => {
          setOpen(false);
          setInputValue('');
        }}
        onInputChange={(_, value, reason) => {
          if (reason === 'input' || reason === 'clear') setInputValue(value);
        }}
        onChange={(_, value) => {
          if (!value) return;
          setOpen(false);
          setInputValue('');
          if (value.id !== currentPatientId) onSelect(value);
        }}
        noOptionsText={loading ? '搜索中…' : '没有匹配的患者'}
        loadingText="搜索中…"
        renderInput={(params) => (
          <TextField
            {...params}
            placeholder={
              currentPatientLabel || (currentPatientName ? currentPatientName : '床号-姓名-性别')
            }
            title="支持床号、姓名、病历号模糊搜索，以及拼音全拼和姓名首字母缩写搜索"
            inputProps={{
              ...params.inputProps,
              'aria-label': '快速切换患者',
            }}
            InputProps={{
              ...params.InputProps,
              startAdornment: (
                <InputAdornment position="start">
                  <SwapHorizIcon fontSize="small" sx={{ color: 'primary.main' }} />
                </InputAdornment>
              ),
              endAdornment: (
                <>
                  {loading ? <CircularProgress size={14} sx={{ mr: 0.5 }} /> : null}
                  {params.InputProps.endAdornment}
                </>
              ),
            }}
          />
        )}
        renderOption={(props, option) => (
          <Box component="li" {...props} key={option.id}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>
              {`${option.bedNo?.trim() || '—'}-${option.name}-${option.gender?.trim() || '—'}`}
            </Typography>
          </Box>
        )}
      />
    </Box>
  );
}
