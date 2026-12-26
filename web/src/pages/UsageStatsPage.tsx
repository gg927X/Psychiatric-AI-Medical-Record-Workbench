/**
 * 账号用量：管理员按账号查看各项功能的累计 / 时间范围用量。
 * 仅展示计数，不返回患者姓名、病历号等隐私信息。
 */
import { useState } from 'react';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Tab from '@mui/material/Tab';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Tabs from '@mui/material/Tabs';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { adminApi } from '../api/admin';
import { useApi } from '../hooks/useApi';
import LoadingState from '../components/LoadingState';
import { formatDateTime } from '../utils/siteFormat';
import type { AdminUsageUser } from '../types';

const RANGE_OPTIONS = [
  { value: 0, label: '累计' },
  { value: 7, label: '近 7 天' },
  { value: 30, label: '近 30 天' },
  { value: 90, label: '近 90 天' },
];

/** 柱状图系列：每个账号一组，颜色与表格口径一致 */
const USAGE_SERIES = [
  { key: 'patients', label: '患者', color: '#3291b4' },
  { key: 'records', label: '病历', color: '#f5be78' },
  { key: 'labReports', label: '检验', color: '#4ade80' },
  { key: 'imagingReports', label: '检查', color: '#b388ff' },
  { key: 'analyses', label: 'AI 分析', color: '#ff8a80' },
] as const;

function roleLabel(role: AdminUsageUser['role']): string {
  if (role === 'admin') return '管理员';
  if (role === 'editor') return '内容编辑';
  return '普通用户';
}

function CountChip({ label, value }: { label: string; value: number }) {
  if (!value) return null;
  return <Chip size="small" variant="outlined" label={`${label} ${value}`} />;
}

export default function UsageStatsPage() {
  const [days, setDays] = useState(0);
  const [chartMetric, setChartMetric] = useState<keyof AdminUsageUser['counts']>('patients');
  const { data, loading, error, reload } = useApi(() => adminApi.usage(days), [days]);
  const users = data?.users ?? [];
  const totals = users.reduce(
    (acc, item) => ({
      patients: acc.patients + item.counts.patients,
      records: acc.records + item.counts.records,
      labReports: acc.labReports + item.counts.labReports,
      imagingReports: acc.imagingReports + item.counts.imagingReports,
      analyses: acc.analyses + item.counts.analyses,
    }),
    { patients: 0, records: 0, labReports: 0, imagingReports: 0, analyses: 0 },
  );

  const selectedSeries = USAGE_SERIES.find((series) => series.key === chartMetric) || USAGE_SERIES[0];
  const maxUsage = Math.max(1, ...users.map((user) => user.counts[chartMetric]));

  return (
    <Box>
      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 2 }}>
        <Box>
          <Typography variant="h5" sx={{ fontWeight: 700 }}>
            账号用量
          </Typography>
          <Typography variant="caption" color="text.secondary">
            按账号查看患者、病历、检验、检查及 AI 分析的使用量；仅统计计数，不含患者隐私信息。
          </Typography>
        </Box>
        <Box sx={{ minWidth: 300 }}>
          <Tabs
            value={days}
            onChange={(_, value: number) => setDays(value)}
            variant="scrollable"
            scrollButtons={false}
            sx={{ minHeight: 36, '& .MuiTab-root': { minHeight: 36, py: 0.5 } }}
          >
            {RANGE_OPTIONS.map((item) => (
              <Tab key={item.value} value={item.value} label={item.label} />
            ))}
          </Tabs>
        </Box>
      </Stack>

      <LoadingState
        loading={loading}
        error={error}
        onRetry={reload}
        empty={users.length === 0}
        emptyText="暂无账号数据"
        minHeight={200}
      >
        <Card variant="outlined" sx={{ mb: 2 }}>
          <CardContent>
            <Stack direction="row" spacing={1.5} useFlexGap flexWrap="wrap">
              <Chip variant="outlined" label={`账号 ${users.length}`} />
              <Chip variant="outlined" label={`患者 ${totals.patients}`} />
              <Chip variant="outlined" label={`病历 ${totals.records}`} />
              <Chip variant="outlined" label={`检验报告 ${totals.labReports}`} />
              <Chip variant="outlined" label={`检查报告 ${totals.imagingReports}`} />
              <Chip variant="outlined" label={`AI 分析 ${totals.analyses}`} />
            </Stack>
          </CardContent>
        </Card>

        <Card variant="outlined" sx={{ mb: 2 }}>
          <CardContent>
            <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1.5 }}>
              <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
                各账号功能用量对比
              </Typography>
              <ToggleButtonGroup
                size="small"
                exclusive
                value={chartMetric}
                onChange={(_, value: keyof AdminUsageUser['counts'] | null) => {
                  if (value) setChartMetric(value);
                }}
                aria-label="选择图表指标"
              >
                {USAGE_SERIES.map((series) => (
                  <ToggleButton key={series.key} value={series.key} sx={{ px: 1.25, py: 0.25 }}>
                    <Stack direction="row" spacing={0.5} alignItems="center">
                      <Box sx={{ width: 8, height: 8, borderRadius: '2px', background: series.color }} />
                      <Typography variant="caption">{series.label}</Typography>
                    </Stack>
                  </ToggleButton>
                ))}
              </ToggleButtonGroup>
            </Stack>

            <Box
              sx={{
                display: 'flex',
                alignItems: 'flex-end',
                gap: 2,
                minHeight: 220,
                overflowX: 'auto',
                pb: 0.5,
              }}
              role="img"
              aria-label="各账号功能用量柱状图"
            >
              {users.map((user) => {
                const value = user.counts[chartMetric];
                return (
                  <Box key={user.id} sx={{ flexShrink: 0, width: 120, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                    <Box
                      sx={{
                        height: 160,
                        display: 'flex',
                        alignItems: 'flex-end',
                        justifyContent: 'center',
                        width: '100%',
                        borderBottom: '1px solid',
                        borderColor: 'divider',
                      }}
                    >
                      <Box
                        title={`${user.displayName || user.username} · ${selectedSeries.label}：${value}`}
                        sx={{
                          width: 36,
                          height: `${value ? Math.max(4, (value / maxUsage) * 100) : 2}%`,
                          borderRadius: '3px 3px 0 0',
                          background: selectedSeries.color,
                          opacity: value ? 1 : 0.14,
                          transition: 'height .3s ease',
                        }}
                      />
                    </Box>
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      sx={{ mt: 0.75, maxWidth: 110, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    >
                      {user.displayName || user.username}
                    </Typography>
                    <Typography variant="caption" sx={{ color: selectedSeries.color, fontWeight: 600 }}>
                      {value}
                    </Typography>
                  </Box>
                );
              })}
            </Box>
          </CardContent>
        </Card>

        <TableContainer component={Card} variant="outlined">
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>账号</TableCell>
                <TableCell>角色</TableCell>
                <TableCell align="right">患者</TableCell>
                <TableCell align="right">病历</TableCell>
                <TableCell align="right">检验报告</TableCell>
                <TableCell align="right">检查报告</TableCell>
                <TableCell align="right">AI 分析</TableCell>
                <TableCell>分析明细</TableCell>
                <TableCell>最近使用</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {users.map((user) => (
                <TableRow key={user.id} hover>
                  <TableCell>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                      {user.displayName || user.username}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      {user.userNo || '—'} · {user.username}
                    </Typography>
                  </TableCell>
                  <TableCell>
                    <Chip size="small" variant="outlined" label={roleLabel(user.role)} />
                  </TableCell>
                  <TableCell align="right">{user.counts.patients}</TableCell>
                  <TableCell align="right">{user.counts.records}</TableCell>
                  <TableCell align="right">{user.counts.labReports}</TableCell>
                  <TableCell align="right">{user.counts.imagingReports}</TableCell>
                  <TableCell align="right">{user.counts.analyses}</TableCell>
                  <TableCell>
                    <Stack direction="row" spacing={0.5} useFlexGap flexWrap="wrap">
                      <CountChip label="检验解读" value={user.analysisTypes.labInterpret} />
                      <CountChip label="检验趋势" value={user.analysisTypes.labTrend} />
                      <CountChip label="检验综合" value={user.analysisTypes.labSummary} />
                      <CountChip label="影像解读" value={user.analysisTypes.imagingInterpret} />
                      <CountChip label="影像综合" value={user.analysisTypes.imagingSummary} />
                      <CountChip label="联合综合" value={user.analysisTypes.comprehensive} />
                      {user.counts.analyses === 0 ? (
                        <Typography variant="caption" color="text.secondary">
                          —
                        </Typography>
                      ) : null}
                    </Stack>
                  </TableCell>
                  <TableCell>
                    <Typography variant="caption" color="text.secondary">
                      {user.lastActiveAt ? formatDateTime(user.lastActiveAt) : '未使用'}
                    </Typography>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      </LoadingState>
    </Box>
  );
}
