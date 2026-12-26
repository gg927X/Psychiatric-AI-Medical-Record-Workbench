/**
 * 侧栏直达入口的「选择患者」中转页。
 *
 * 背景：`/patients/:id/record`、`/patients/:id/labs`、`/patients/:id/imaging` 都强依赖患者 id，
 * 此前只能从患者列表点「小眼睛」进详情、再点按钮，入口很深。
 * 现在侧栏直接提供「病历生成 / 检验分析 / 检查分析」三个并列一级栏目，本页负责先把患者选出来，
 * 选中后跳转到对应的患者子页面（原页面无需改动）。
 *
 * 三个入口共用同一套 UI，仅标题/说明/目标路径/按钮文案不同。
 */
import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import InputAdornment from '@mui/material/InputAdornment';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TablePagination from '@mui/material/TablePagination';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import EditNoteIcon from '@mui/icons-material/EditNote';
import ScienceIcon from '@mui/icons-material/Science';
import SearchIcon from '@mui/icons-material/Search';
import VisibilityIcon from '@mui/icons-material/Visibility';
import { patientsApi } from '../api/patients';
import { usePatientStore } from '../store/patientStore';
import { PAGE_SIZE_OPTIONS, useListQuery } from '../store/listQueryStore';
import { useApi } from '../hooks/useApi';
import LoadingState from '../components/LoadingState';
import type { Patient } from '../types';

/** 支持从侧栏直达的三个任务 */
export type PatientTaskMode = 'record' | 'labs' | 'imaging' | 'analysis';

interface TaskConfig {
  /** 页面标题 */
  title: string;
  /** 一句话说明 */
  hint: string;
  /** 患者子路径段 */
  segment: string;
  /** 行内按钮文案 */
  actionLabel: string;
  /** 行内按钮图标：与侧栏同名栏目保持一致，视觉上「点了就去那一栏」 */
  icon: ReactNode;
}

const TASK_CONFIG: Record<PatientTaskMode, TaskConfig> = {
  record: {
    title: '病历生成',
    hint: '请选择要生成模拟病历的患者，进入后填写诊断与病情即可生成。',
    segment: 'record',
    actionLabel: '生成病历',
    icon: <EditNoteIcon fontSize="small" />,
  },
  labs: {
    title: '检验分析',
    hint: '请选择患者后进入检验结果分析，可拉取院内报告并做 AI 解读与纵向对比。',
    segment: 'labs',
    actionLabel: '分析检验',
    icon: <ScienceIcon fontSize="small" />,
  },
  imaging: {
    title: '检查分析',
    hint: '请选择患者后进入影像检查报告，可拉取院内 RIS 报告、查看影像描述与结论，并做 AI 解读与综合评估。',
    segment: 'imaging',
    actionLabel: '查看影像',
    icon: <VisibilityIcon fontSize="small" />,
  },
  analysis: {
    title: '检验检测分析',
    hint: '请选择患者后进入检验检测分析，可在页面内切换检验分析、检查分析和综合分析。',
    segment: 'analysis',
    actionLabel: '进入分析',
    icon: <ScienceIcon fontSize="small" />,
  },
};

export default function SelectPatientPage({ mode }: { mode: PatientTaskMode }) {
  const navigate = useNavigate();
  const cfg = TASK_CONFIG[mode];
  const current = usePatientStore((s) => s.current);
  const setCurrent = usePatientStore((s) => s.setCurrent);

  // 分页/搜索条件同样放进 store：选中患者会跳到子页面，本页卸载后条件不丢
  const [query, updateQuery] = useListQuery('patientPicker');
  const { keyword, searchTerm, page, size } = query;

  const { data, loading, error, reload } = useApi(
    () => patientsApi.list({ keyword: searchTerm, page: page + 1, size }),
    [searchTerm, page, size],
  );

  const list: Patient[] = data?.list ?? [];
  const total = data?.total ?? 0;

  // 页码越界自愈（同患者管理页）
  useEffect(() => {
    if (loading || total === 0 || list.length > 0 || page === 0) return;
    const lastPage = Math.max(0, Math.ceil(total / size) - 1);
    if (page > lastPage) updateQuery({ page: lastPage });
  }, [loading, total, list.length, page, size, updateQuery]);

  /** 选中患者：先同步到全局「当前患者」，再进入对应子页面 */
  function go(patient: Patient) {
    setCurrent({
      id: patient.id,
      name: patient.name,
      medicalRecordNo: patient.medicalRecordNo,
      admissionTime: patient.admissionTime,
    });
    navigate(`/patients/${patient.id}/${cfg.segment}`);
  }

  return (
    <Box>
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        justifyContent="space-between"
        alignItems={{ xs: 'stretch', sm: 'center' }}
        spacing={1.5}
        sx={{ mb: 2 }}
      >
        <Box>
          <Typography variant="h5">{cfg.title}</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            {cfg.hint}
          </Typography>
        </Box>
      </Stack>

      <Card variant="outlined" sx={{ mb: 2 }}>
        <CardContent sx={{ py: 1.5, '&:last-child': { pb: 1.5 } }}>
          <Stack direction="row" spacing={1}>
            <TextField
              size="small"
              placeholder="按姓名或病历号筛选患者"
              value={keyword}
              onChange={(e) => updateQuery({ keyword: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  updateQuery({ page: 0, searchTerm: keyword });
                }
              }}
              sx={{ maxWidth: 320 }}
              InputProps={{
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchIcon fontSize="small" />
                  </InputAdornment>
                ),
              }}
            />
            <Button
              variant="contained"
              onClick={() => {
                updateQuery({ page: 0, searchTerm: keyword });
              }}
            >
              搜索
            </Button>
            {searchTerm ? (
              <Button onClick={() => updateQuery({ keyword: '', searchTerm: '', page: 0 })}>重置</Button>
            ) : null}
          </Stack>
        </CardContent>
      </Card>

      <Card variant="outlined">
        <LoadingState
          loading={loading}
          error={error}
          onRetry={reload}
          empty={list.length === 0}
          emptyText={
            searchTerm ? '未找到匹配的患者' : '暂无患者数据，请先到「患者管理」通过 Excel 导入或新增患者建档'
          }
          emptyAction={
            <Button variant="outlined" onClick={() => navigate('/patients')}>
              前往患者管理
            </Button>
          }
        >
          <TableContainer>
            <Table>
              <TableHead>
                <TableRow>
                  {/* 与「患者管理」列表保持一致：操作列放最左 */}
                  <TableCell sx={{ width: 130 }}>操作</TableCell>
                  <TableCell>姓名</TableCell>
                  <TableCell>病历号</TableCell>
                  <TableCell>入院时间</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {list.map((p) => (
                  <TableRow
                    key={p.id}
                    hover
                    selected={current?.id === p.id}
                    sx={{ cursor: 'pointer' }}
                    onClick={() => go(p)}
                  >
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>
                      {/* 与「患者管理 → 查看详情」同一套按钮样式（outlined 玻璃 + 前置图标 + 600 字重） */}
                      <Button
                        size="small"
                        variant="outlined"
                        startIcon={cfg.icon}
                        onClick={(e) => {
                          e.stopPropagation();
                          go(p);
                        }}
                        aria-label={`${cfg.actionLabel}：${p.name}`}
                        sx={{ fontWeight: 600 }}
                      >
                        {cfg.actionLabel}
                      </Button>
                    </TableCell>
                    <TableCell sx={{ fontWeight: 500 }}>
                      <Stack direction="row" spacing={1} alignItems="center">
                        <span>{p.name}</span>
                        {current?.id === p.id ? (
                          /*
                            「当前患者」标记：用**琥珀金实心 + 深褐字**而不是品牌淡蓝描边。
                            原因：淡蓝描边在蓝底页面上与周围元素同色相，扫一眼看不出哪一行是当前患者；
                            金色是全站唯一未占用的高饱和色（品牌蓝=导航/AI，琥珀=免责提示，红/绿=异常/正常），
                            放在深青蓝底上对比度最高且不会被误读成「警告」。
                          */
                          <Chip
                            size="small"
                            label="当前"
                            sx={{
                              height: 20,
                              fontSize: 11,
                              fontWeight: 700,
                              letterSpacing: 0.6,
                              color: '#3a2500',
                              background: 'linear-gradient(180deg, #ffd76a 0%, #ffab1f 100%)',
                              border: '1px solid rgba(255,215,106,0.95)',
                              boxShadow:
                                '0 0 12px rgba(255,171,31,0.5), inset 0 1px 0 rgba(255,255,255,0.8)',
                            }}
                          />
                        ) : null}
                      </Stack>
                    </TableCell>
                    <TableCell>{p.medicalRecordNo}</TableCell>
                    <TableCell>{p.admissionTime}</TableCell>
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
              updateQuery({ size: parseInt(e.target.value, 10), page: 0 });
            }}
            rowsPerPageOptions={PAGE_SIZE_OPTIONS}
            labelRowsPerPage="每页"
            labelDisplayedRows={({ from, to, count }) => `${from}-${to} / 共 ${count} 条`}
          />
        </LoadingState>
      </Card>
    </Box>
  );
}
