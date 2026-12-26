/**
 * 检验指标表格（异常高亮：H→红↑、L→蓝↓）。
 */
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import type { LabItem } from '../types';
import { flagColor, flagSymbol, flagLabel } from './AbnormalFlagLegend';

export interface LabReportTableProps {
  items: LabItem[];
}

export default function LabReportTable({ items }: LabReportTableProps) {
  if (!items || items.length === 0) {
    return (
      <Typography variant="body2" color="text.secondary" sx={{ py: 2 }}>
        该报告暂无逐项指标数据。
      </Typography>
    );
  }

  return (
    <TableContainer component={Paper} variant="outlined">
      <Table size="small">
        <TableHead>
          <TableRow>
            <TableCell>检验项目</TableCell>
            <TableCell align="right">结果</TableCell>
            <TableCell>单位</TableCell>
            <TableCell>参考区间</TableCell>
            <TableCell align="center">标记</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {items.map((it) => {
            const color = flagColor(it.abnormalFlag);
            const sym = flagSymbol(it.abnormalFlag);
            return (
              <TableRow key={it.id} hover>
                <TableCell>
                  {it.itemName}
                  {it.itemKey ? (
                    <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 1 }}>
                      {it.itemKey}
                    </Typography>
                  ) : null}
                </TableCell>
                <TableCell align="right" sx={{ color, fontWeight: sym ? 700 : 400 }}>
                  {it.resultValue ?? '—'}
                </TableCell>
                <TableCell>{it.unit ?? '—'}</TableCell>
                <TableCell>{it.refRange ?? '—'}</TableCell>
                <TableCell align="center" sx={{ color, fontWeight: 700 }}>
                  {sym ? `${sym} ${flagLabel(it.abnormalFlag)}` : '—'}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableContainer>
  );
}
