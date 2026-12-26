/** 住院记录选择器（mini） */
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Typography from '@mui/material/Typography';
import type { PatientVisit } from '../types';

export interface VisitSelectProps {
  visits: PatientVisit[];
  value: number | null | undefined;
  onChange: (visitId: number) => void;
  disabled?: boolean;
}

function formatVisit(v: PatientVisit): string {
  const start = v.admissionTime?.slice(0, 10) || '—';
  const end = v.dischargeTime ? v.dischargeTime.slice(0, 10) : '在院';
  return `${start} ~ ${end}${v.inpatientSerialNo ? ` · ${v.inpatientSerialNo}` : ''}`;
}

export default function VisitSelect({ visits, value, onChange, disabled = false }: VisitSelectProps) {
  if (visits.length === 0) return null;
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
      <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
        当前住院
      </Typography>
      <Select
        size="small"
        value={value ?? ''}
        onChange={(e) => onChange(Number(e.target.value))}
        disabled={disabled}
        sx={{ minWidth: 250, maxWidth: 420 }}
        inputProps={{ 'aria-label': '选择住院记录' }}
      >
        {visits.map((v) => (
          <MenuItem key={v.id} value={v.id}>
            {formatVisit(v)}
          </MenuItem>
        ))}
      </Select>
      {visits.find((v) => v.id === value)?.isActive ? (
        <Chip size="small" color="success" label="在院" sx={{ height: 20 }} />
      ) : null}
    </Box>
  );
}
