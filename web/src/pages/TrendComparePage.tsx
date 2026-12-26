/**
 * 纵向趋势对比页。
 *
 * 交互重构（原版「勾报告 → 一次画全部指标」在真实报告下不可用）：
 *   1) 选报告（≥2 份，按时间升序展示，自动读取）；
 *   2) 从这些报告里**挑选具体指标**（可搜索、可按「仅异常」筛、默认推荐有异常且多次有值的项目）；
 *   3) 每个指标单独成图（各自 Y 轴 + 参考区间带），避免 70+ 项挤在同一条轴上被压成直线；
 *   4) AI 趋势分析只针对所勾选的指标，未选中的指标不送入模型。
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Checkbox from '@mui/material/Checkbox';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import Divider from '@mui/material/Divider';
import InputAdornment from '@mui/material/InputAdornment';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import SearchIcon from '@mui/icons-material/Search';
import PsychologyIcon from '@mui/icons-material/Psychology';
import { labsApi } from '../api/labs';
import { analysesApi } from '../api/analyses';
import { patientsApi } from '../api/patients';
import { useApi } from '../hooks/useApi';
import { notify } from '../api/notify';
import LoadingState from '../components/LoadingState';
import TrendChart from '../components/TrendChart';
import TrendSmallMultiples from '../components/TrendSmallMultiples';
import { FLAG_HIGH_COLOR, FLAG_LOW_COLOR } from '../components/AbnormalFlagLegend';
import { ClinicalCitationChips } from '../components/PatientClinicalFields';
import type { LabReportBrief, PatientDetail, TrendData, TrendSeries } from '../types';

/** 自动推荐时最多预选几个指标（再多图就看不过来了，可自行追加） */
const RECOMMEND_LIMIT = 6;

function keyOf(s: TrendSeries): string {
  return s.seriesKey ?? s.itemKey ?? s.itemName;
}

/**
 * 推荐指标：优先「有异常且多次有数值」的项目——这类才真正需要看趋势。
 * 若都正常，则退化为「数值点最多」的项目，保证进页面就有图可看。
 */
function recommendKeys(series: TrendSeries[]): string[] {
  const scored = [...series].sort((a, b) => {
    const abnormal = (b.abnormalCount ?? 0) - (a.abnormalCount ?? 0);
    if (abnormal !== 0) return abnormal;
    return (b.numericCount ?? 0) - (a.numericCount ?? 0);
  });
  const multi = scored.filter((s) => (s.numericCount ?? 0) >= 2);
  return (multi.length ? multi : scored).slice(0, RECOMMEND_LIMIT).map(keyOf);
}

/** 行内取值：数值点优先，非数值结果（阴性/阳性）原样显示 */
function cellValue(s: TrendSeries, reportId: number): { text: string; flag: string | null } {
  const p = s.points.find((x) => x.reportId === reportId);
  if (!p) return { text: '—', flag: null };
  const text = p.resultValue ?? (p.value === null ? '—' : String(p.value));
  return { text, flag: p.abnormalFlag };
}

export default function TrendComparePage() {
  const { id } = useParams();
  const patientId = Number(id);
  const navigate = useNavigate();

  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [trend, setTrend] = useState<TrendData | null>(null);
  const [loadingTrend, setLoadingTrend] = useState(false);
  const [pickedKeys, setPickedKeys] = useState<string[]>([]);
  const [keyword, setKeyword] = useState('');
  const [onlyAbnormal, setOnlyAbnormal] = useState(false);
  const [chartMode, setChartMode] = useState<'multi' | 'single'>('multi');
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisText, setAnalysisText] = useState<string | null>(null);

  const patientState = useApi(() => patientsApi.detail(patientId), [patientId]);
  const patient = patientState.data as PatientDetail | null;
  const reportsState = useApi(() => labsApi.reports(patientId), [patientId]);
  // 时间升序：趋势图从左到右读更符合直觉
  const reports: LabReportBrief[] = useMemo(() => {
    const list = reportsState.data ?? [];
    return [...list].sort((a, b) => String(a.reportTime).localeCompare(String(b.reportTime)));
  }, [reportsState.data]);

  const selectionKey = useMemo(() => [...selectedIds].sort((a, b) => a - b).join(','), [selectedIds]);

  // 选够 2 份即自动读取指标；报告选择变化时自动重读，并尽量保留已勾选的指标
  useEffect(() => {
    if (selectedIds.length < 2) {
      setTrend(null);
      setPickedKeys([]);
      setAnalysisText(null);
      return undefined;
    }
    let cancelled = false;
    setLoadingTrend(true);
    setAnalysisText(null);
    labsApi
      .trendData(patientId, selectedIds)
      .then((data) => {
        if (cancelled) return;
        setTrend(data);
        setPickedKeys((prev) => {
          const stillExists = prev.filter((k) => data.series.some((s) => keyOf(s) === k));
          return stillExists.length ? stillExists : recommendKeys(data.series);
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setTrend(null);
        const e = err as { code?: number; message?: string };
        if (e?.code === 5020) notify('至少需要 2 次检验记录才能进行纵向对比', 'info');
      })
      .finally(() => {
        if (!cancelled) setLoadingTrend(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patientId, selectionKey]);

  function toggleReport(rid: number) {
    setSelectedIds((prev) => (prev.includes(rid) ? prev.filter((x) => x !== rid) : [...prev, rid]));
  }

  function toggleKey(key: string) {
    setPickedKeys((prev) => (prev.includes(key) ? prev.filter((x) => x !== key) : [...prev, key]));
  }

  const allSeries: TrendSeries[] = trend?.series ?? [];

  /** 指标选择器里可见的行（搜索 + 仅异常） */
  const visibleSeries = useMemo(() => {
    const kw = keyword.trim().toUpperCase();
    return allSeries.filter((s) => {
      if (onlyAbnormal && !(s.abnormalCount ?? 0)) return false;
      if (!kw) return true;
      return s.itemName.toUpperCase().includes(kw) || (s.itemKey ?? '').toUpperCase().includes(kw);
    });
  }, [allSeries, keyword, onlyAbnormal]);

  const pickedSeries = useMemo(
    () => pickedKeys.map((k) => allSeries.find((s) => keyOf(s) === k)).filter((s): s is TrendSeries => Boolean(s)),
    [pickedKeys, allSeries],
  );

  const timeline = trend?.timeline ?? [];
  const canBuild = selectedIds.length >= 2 && Boolean(trend);
  const canAnalyze = canBuild && pickedKeys.length > 0;

  async function handleAnalyze() {
    if (!canAnalyze) {
      notify('请先选择报告并勾选要分析的指标', 'warning');
      return;
    }
    setAnalyzing(true);
    try {
      const res = await analysesApi.trend(patientId, selectedIds, pickedKeys);
      setAnalysisText(res.result);
      notify(res.mock ? 'AI 趋势分析完成（Mock 模式）' : 'AI 趋势分析完成', 'success');
    } catch {
      /* 已 toast */
    } finally {
      setAnalyzing(false);
    }
  }

  return (
    <Box>
      <Button startIcon={<ArrowBackIcon />} onClick={() => navigate('/patients')} sx={{ mb: 1 }}>
        返回患者管理
      </Button>

      <Box sx={{ mb: 2 }}>
        <Typography variant="h5">纵向趋势对比</Typography>
        {patient ? (
          <Typography variant="body2" color="text.secondary">
            {patient.name} · 病历号 {patient.medicalRecordNo}
          </Typography>
        ) : null}
        {patient ? (
          <ClinicalCitationChips patient={patient} onEdit={() => navigate(`/patients/${patientId}`)} />
        ) : null}
      </Box>

      {/* 与「单次解读」同属检验分析，顶部 Tab 可直接切回，不必退回患者详情 */}      {/* 第 1 步：选报告 */}
      <Card variant="outlined" sx={{ mb: 2 }}>
        <CardContent>
          <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }} flexWrap="wrap" gap={1}>
            <Typography variant="h6">
              <Box component="span" sx={{ color: '#d8b46a', fontSize: 20, fontWeight: 800, mr: 1 }}>
                第 1 步
              </Box>
              选择检验报告
              <Typography component="span" variant="body2" color="text.secondary" sx={{ ml: 1 }}>
                （共 {reports.length} 份，已选 {selectedIds.length} 份，≥2 份即可对比）
              </Typography>
            </Typography>
            <Stack direction="row" spacing={1}>
              <Button
                size="small"
                onClick={() => setSelectedIds(reports.map((r) => r.id))}
                disabled={reports.length < 2}
              >
                全选
              </Button>
              <Button size="small" onClick={() => setSelectedIds([])} disabled={!selectedIds.length}>
                清空
              </Button>
            </Stack>
          </Stack>

          <LoadingState
            loading={reportsState.loading}
            error={reportsState.error}
            onRetry={reportsState.reload}
            empty={reports.length === 0}
            emptyText="暂无检验报告，请先在「检验分析」页拉取或手工录入"
            minHeight={120}
          >
            {/* 报告选择：三列紧凑网格（原先一行行折行堆叠，30+ 份报告会把页面撑成一片文字墙） */}
            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr', lg: 'repeat(3, 1fr)' },
                gap: 0.75,
                maxHeight: 300,
                overflowY: 'auto',
                pr: 0.5,
              }}
            >
              {reports.map((r) => {
                const checked = selectedIds.includes(r.id);
                return (
                  <Box
                    key={r.id}
                    onClick={() => toggleReport(r.id)}
                    role="checkbox"
                    aria-checked={checked}
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        toggleReport(r.id);
                      }
                    }}
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 0.5,
                      px: 0.75,
                      py: 0.5,
                      minWidth: 0,
                      cursor: 'pointer',
                      borderRadius: '10px',
                      border: '1px solid',
                      borderColor: checked ? 'rgba(50,145,180,0.6)' : 'divider',
                      background: checked ? 'rgba(50,145,180,0.14)' : 'rgba(255,255,255,0.03)',
                      boxShadow: checked
                        ? 'inset 0 1px 0 rgba(255,255,255,0.25), 0 0 16px -6px rgba(50,145,180,0.7)'
                        : 'inset 0 1px 0 rgba(255,255,255,0.12)',
                      transition: 'background-color .2s ease, border-color .2s ease, box-shadow .2s ease',
                      '&:hover': {
                        borderColor: checked ? 'rgba(50,145,180,0.8)' : 'rgba(180,220,255,0.35)',
                        background: checked ? 'rgba(50,145,180,0.2)' : 'rgba(255,255,255,0.07)',
                      },
                      '&:focus-visible': { outline: '2px solid #3291b4', outlineOffset: 1 },
                    }}
                  >
                    <Checkbox
                      size="small"
                      checked={checked}
                      onChange={() => toggleReport(r.id)}
                      onClick={(e) => e.stopPropagation()}
                      sx={{ p: 0.25, ml: -0.25 }}
                    />
                    <Box sx={{ minWidth: 0, flex: 1, lineHeight: 1.25 }}>
                      <Typography
                        component="div"
                        sx={{
                          fontSize: 12,
                          fontWeight: checked ? 600 : 500,
                          fontVariantNumeric: 'tabular-nums',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {r.reportTime.slice(0, 16)}
                      </Typography>
                      <Tooltip title={r.reportType || '未标注报告类型'} placement="top" enterDelay={500}>
                        <Typography
                          component="div"
                          variant="caption"
                          color="text.secondary"
                          sx={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                        >
                          {r.reportType || '未标注类型'}
                          <Box component="span" sx={{ color: 'text.primary', ml: 0.5, opacity: 0.75 }}>
                            · {r.itemCount} 项
                          </Box>
                        </Typography>
                      </Tooltip>
                    </Box>
                  </Box>
                );
              })}
            </Box>
          </LoadingState>

          {selectedIds.length < 2 ? (
            <Alert severity="info" sx={{ mt: 2 }}>
              至少勾选 2 次检验记录才能做纵向对比（当前已选 {selectedIds.length} 份）。
            </Alert>
          ) : null}
        </CardContent>
      </Card>

      {/* 第 2 步：选指标 */}
      {selectedIds.length >= 2 ? (
        <Card variant="outlined" sx={{ mb: 2 }}>
          <CardContent>
            <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }} flexWrap="wrap" gap={1}>
              <Typography variant="h6">
                <Box component="span" sx={{ color: '#d8b46a', fontSize: 20, fontWeight: 800, mr: 1 }}>
                  第 2 步
                </Box>
                选择指标
                {loadingTrend ? null : (
                  <Typography component="span" variant="body2" color="text.secondary" sx={{ ml: 1 }}>
                    （这些报告共 {allSeries.length} 项，已勾选 {pickedKeys.length} 项）
                  </Typography>
                )}
              </Typography>
              <Stack direction="row" spacing={1} alignItems="center">
                <Button size="small" onClick={() => setPickedKeys(visibleSeries.map(keyOf))} disabled={!visibleSeries.length}>
                  全选当前
                </Button>
                <Button size="small" onClick={() => setPickedKeys([])} disabled={!pickedKeys.length}>
                  清空
                </Button>
                <Button size="small" onClick={() => setPickedKeys(recommendKeys(allSeries))} disabled={!allSeries.length}>
                  恢复推荐
                </Button>
              </Stack>
            </Stack>

            <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }} flexWrap="wrap">
              <TextField
                size="small"
                placeholder="搜索指标（中文名或英文缩写，如 WBC / 白细胞）"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                sx={{ width: { xs: '100%', sm: 320 } }}
                InputProps={{
                  startAdornment: (
                    <InputAdornment position="start">
                      <SearchIcon fontSize="small" />
                    </InputAdornment>
                  ),
                }}
              />
              <Chip
                label="仅看有异常的指标"
                size="small"
                color={onlyAbnormal ? 'primary' : 'default'}
                variant={onlyAbnormal ? 'filled' : 'outlined'}
                onClick={() => setOnlyAbnormal((v) => !v)}
              />
              {keyword ? <Chip label="清除搜索" size="small" variant="outlined" onClick={() => setKeyword('')} /> : null}
            </Stack>

            {loadingTrend ? (
              <Stack direction="row" spacing={1} alignItems="center" sx={{ py: 3, justifyContent: 'center' }}>
                <CircularProgress size={20} />
                <Typography variant="body2" color="text.secondary">
                  正在读取所选报告的指标…
                </Typography>
              </Stack>
            ) : allSeries.length === 0 ? (
              <Typography variant="body2" color="text.secondary" sx={{ py: 2 }}>
                所选报告没有可取的趋势指标。
              </Typography>
            ) : (
              <TableContainer sx={{ maxHeight: 320, border: '1px solid', borderColor: 'divider', borderRadius: '10px' }}>
                <Table size="small" stickyHeader>
                  <TableHead>
                    <TableRow>
                      <TableCell padding="checkbox">
                        <Checkbox
                          size="small"
                          indeterminate={
                            visibleSeries.length > 0 && visibleSeries.every((s) => pickedKeys.includes(keyOf(s)))
                              ? false
                              : visibleSeries.some((s) => pickedKeys.includes(keyOf(s)))
                          }
                          checked={visibleSeries.length > 0 && visibleSeries.every((s) => pickedKeys.includes(keyOf(s)))}
                          onChange={(e) => {
                            const keys = visibleSeries.map(keyOf);
                            setPickedKeys((prev) =>
                              e.target.checked
                                ? Array.from(new Set([...prev, ...keys]))
                                : prev.filter((k) => !keys.includes(k)),
                            );
                          }}
                        />
                      </TableCell>
                      <TableCell sx={{ fontWeight: 600 }}>指标</TableCell>
                      <TableCell sx={{ fontWeight: 600 }}>样本</TableCell>
                      <TableCell sx={{ fontWeight: 600 }}>单位</TableCell>
                      <TableCell align="center" sx={{ fontWeight: 600 }}>
                        有值次数
                      </TableCell>
                      <TableCell align="center" sx={{ fontWeight: 600 }}>
                        异常
                      </TableCell>
                      <TableCell sx={{ fontWeight: 600 }}>参考区间</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {visibleSeries.map((s) => {
                      const key = keyOf(s);
                      const checked = pickedKeys.includes(key);
                      return (
                        <TableRow
                          key={key}
                          hover
                          selected={checked}
                          onClick={() => toggleKey(key)}
                          sx={{ cursor: 'pointer' }}
                        >
                          <TableCell padding="checkbox">
                            <Checkbox size="small" checked={checked} onChange={() => toggleKey(key)} onClick={(e) => e.stopPropagation()} />
                          </TableCell>
                          <TableCell sx={{ fontWeight: checked ? 600 : 400 }}>
                            {s.itemName}
                            {s.itemKey ? (
                              <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 0.75 }}>
                                {s.itemKey}
                              </Typography>
                            ) : null}
                          </TableCell>
                          <TableCell sx={{ color: 'text.secondary' }}>{s.sampleCategory ?? '—'}</TableCell>
                          <TableCell sx={{ color: 'text.secondary' }}>{s.unit ?? '—'}</TableCell>
                          <TableCell align="center">
                            <Typography
                              component="span"
                              variant="caption"
                              color={s.numericCount === 1 ? 'text.secondary' : 'inherit'}
                            >
                              {s.numericCount ?? 0}/{timeline.length}
                              {s.numericCount === 1 ? '（仅 1 点，无趋势）' : ''}
                            </Typography>
                          </TableCell>
                          <TableCell align="center">
                            {s.abnormalCount ? (
                              <Chip
                                size="small"
                                color="error"
                                variant="outlined"
                                label={`${s.abnormalCount} 次`}
                                sx={{ height: 20 }}
                              />
                            ) : (
                              <Typography component="span" variant="caption" color="text.secondary">
                                —
                              </Typography>
                            )}
                          </TableCell>
                          <TableCell sx={{ color: 'text.secondary' }}>{s.refRange ?? '—'}</TableCell>
                        </TableRow>
                      );
                    })}
                    {visibleSeries.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={7} align="center" sx={{ py: 3, color: 'text.secondary' }}>
                          没有匹配的指标，试试清除搜索或取消「仅看有异常的指标」。
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </TableBody>
                </Table>
              </TableContainer>
            )}
          </CardContent>
        </Card>
      ) : null}

      {/* 第 3 步：图表 */}
      {canBuild ? (
        <Card variant="outlined" sx={{ mb: 2 }}>
          <CardContent>
            <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }} flexWrap="wrap" gap={1}>
              <Typography variant="h6">
                <Box component="span" sx={{ color: '#d8b46a', fontSize: 20, fontWeight: 800, mr: 1 }}>
                  第 3 步
                </Box>
                趋势图
                <Typography component="span" variant="body2" color="text.secondary" sx={{ ml: 1 }}>
                  （{pickedKeys.length} 个指标 · 缺失点不连线）
                </Typography>
              </Typography>
              <Stack direction="row" spacing={1} alignItems="center">
                <ToggleButtonGroup
                  size="small"
                  exclusive
                  value={chartMode}
                  onChange={(_, v) => v && setChartMode(v)}
                >
                  <ToggleButton value="multi">分指标查看</ToggleButton>
                  <ToggleButton value="single">同轴对比</ToggleButton>
                </ToggleButtonGroup>
                <Tooltip title="AI 只分析你勾选的指标">
                  <span>
                    <Button
                      variant="outlined"
                      startIcon={<PsychologyIcon />}
                      disabled={!canAnalyze || analyzing}
                      onClick={handleAnalyze}
                    >
                      {analyzing ? '分析中…' : 'AI 趋势分析'}
                    </Button>
                  </span>
                </Tooltip>
              </Stack>
            </Stack>

            {pickedKeys.length === 0 ? (
              <Alert severity="info">请先在上方「选择指标」中勾选要观察的项目（至少 1 项）。</Alert>
            ) : chartMode === 'multi' ? (
              <TrendSmallMultiples trend={trend as TrendData} seriesKeys={pickedKeys} />
            ) : (
              <>
                <TrendChart trend={trend as TrendData} seriesKeys={pickedKeys} />
                {pickedKeys.length > 1 ? (
                  <Typography variant="caption" color="text.secondary">
                    提示：同轴对比会把所有指标画在一条数值轴上，量级差异大的项目（如血小板与白细胞）会互相压平；
                    想看清各自的趋势请切回「分指标查看」。
                  </Typography>
                ) : null}
              </>
            )}
          </CardContent>
        </Card>
      ) : null}

      {/* 第 4 步：明细表 + AI 结论 */}
      {canBuild && pickedSeries.length ? (
        <Stack spacing={2}>
          <Card variant="outlined">
            <CardContent>
              <Typography variant="h6" sx={{ mb: 1 }}>
                数值明细（行=指标，列=各次报告；缺失显示「—」）
              </Typography>
              <TableContainer sx={{ maxHeight: 460 }}>
                <Table size="small" className="trend-table" stickyHeader>
                  <TableHead>
                    <TableRow>
                      <TableCell>指标</TableCell>
                      <TableCell>单位</TableCell>
                      <TableCell>参考区间</TableCell>
                      {timeline.map((t) => (
                        <TableCell key={t.reportId} align="right">
                          {t.reportTime.slice(0, 16)}
                        </TableCell>
                      ))}
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {pickedSeries.map((s) => (
                      <TableRow key={keyOf(s)} hover>
                        <TableCell sx={{ fontWeight: 500 }}>
                          {s.itemName}
                          {s.sampleCategory ? (
                            <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 0.5 }}>
                              （{s.sampleCategory}）
                            </Typography>
                          ) : null}
                        </TableCell>
                        <TableCell>{s.unit ?? '—'}</TableCell>
                        <TableCell sx={{ color: 'text.secondary', whiteSpace: 'nowrap' }}>{s.refRange ?? '—'}</TableCell>
                        {timeline.map((t) => {
                          const { text, flag } = cellValue(s, t.reportId);
                          const isAbn = Boolean(flag && flag !== 'N');
                          return (
                            <TableCell
                              key={t.reportId}
                              align="right"
                              sx={{
                                color: flag === 'H' ? FLAG_HIGH_COLOR : flag === 'L' ? FLAG_LOW_COLOR : 'inherit',
                                fontWeight: isAbn ? 700 : 400,
                              }}
                            >
                              {text}
                              {flag === 'H' ? ' ↑' : flag === 'L' ? ' ↓' : ''}
                            </TableCell>
                          );
                        })}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
            </CardContent>
          </Card>

          {analysisText ? (
            <Card variant="outlined">
              <CardContent>
                <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }} flexWrap="wrap">
                  <Typography variant="h6">AI 趋势分析</Typography>
                  <Chip size="small" color="primary" variant="outlined" label="变化趋势 / 可能原因" />
                  <Chip size="small" variant="outlined" label={`仅分析 ${pickedKeys.length} 个所选指标`} />
                </Stack>
                <Divider sx={{ mb: 1.5 }} />
                <Typography component="div" sx={{ whiteSpace: 'pre-wrap', lineHeight: 1.9 }}>
                  {analysisText}
                </Typography>
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
                  以上为 AI 生成的趋势参考，须由医师结合临床综合判断。
                </Typography>
              </CardContent>
            </Card>
          ) : null}
        </Stack>
      ) : null}
    </Box>
  );
}
