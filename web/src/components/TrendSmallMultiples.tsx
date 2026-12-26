/**
 * 分指标趋势小图（small multiples）。
 *
 * 为什么不再用「所有指标同一条 Y 轴」：
 *   一次血常规/生化报告动辄 60~80 项，单位与量级差异极大（WBC 5~12×10^9/L、PLT 100~300×10^9/L、
 *   ALT 7~40 U/L、K 3.5~5.5 mmol/L）。画在同一条数值轴上时，小量级指标的曲线会被压成一条直线，
 *   完全看不出趋势——这正是「趋势分析不可用」的根因。
 *   因此每个选中的指标独立成图，各自一条 Y 轴，并在图上叠加该指标的参考区间带。
 *
 * 配色跟随深色玻璃主题：轴文字/网格线显式取主题色。
 */
import ReactEChartsCore from 'echarts-for-react/lib/core';
import * as echarts from 'echarts/core';
import { LineChart } from 'echarts/charts';
import { GridComponent, MarkLineComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { useTheme } from '@mui/material/styles';
import type { EChartsOption } from 'echarts';
import type { TrendData, TrendSeries } from '../types';
import { buildRefMarkLine } from '../utils/refRange';

echarts.use([LineChart, GridComponent, MarkLineComponent, TooltipComponent, CanvasRenderer]);

/** 深色底上的系列配色 */
const PALETTE = ['#3291b4', '#ff8a80', '#4ade80', '#ffb74d', '#b388ff', '#4dd0e1', '#f472b6', '#a3e635'];

export interface TrendSmallMultiplesProps {
  trend: TrendData;
  seriesKeys: string[];
  height?: number;
}

/** 只展示到分钟 */
function shortTime(t: string): string {
  return t ? t.slice(0, 16) : '';
}

function seriesOf(trend: TrendData, key: string): TrendSeries | undefined {
  return trend.series.find((s) => (s.seriesKey ?? s.itemKey ?? s.itemName) === key);
}

/** 单个指标的小图配置 */
function buildOption(
  trend: TrendData,
  series: TrendSeries,
  color: string,
  axisText: string,
): EChartsOption {
  const xData = trend.timeline.map((t) => shortTime(t.reportTime));
  const unit = series.unit ? `（${series.unit}）` : '';
  const gridLine = 'rgba(180,220,255,0.10)';
  const axisLine = 'rgba(180,220,255,0.22)';
  // 参考区间：上下限各一条虚线（不用色带，避免数值本身在区间内时整片盖住绘图区）
  const refLines = buildRefMarkLine(series.refRange, axisText);

  return {
    animation: false,
    backgroundColor: 'transparent',
    textStyle: { color: axisText },
    grid: { left: 48, right: 18, top: 18, bottom: xData.length > 4 ? 40 : 26 },
    tooltip: {
      trigger: 'axis',
      backgroundColor: 'rgba(12,30,52,0.95)',
      borderColor: 'rgba(180,220,255,0.25)',
      textStyle: { color: '#ffffff', fontSize: 12 },
      axisPointer: { type: 'line', lineStyle: { color: 'rgba(50,145,180,0.5)' } },
      formatter: (params: unknown) => {
        const arr = params as Array<{ axisValue: string; value: number | null }>;
        if (!Array.isArray(arr) || !arr.length) return '';
        const p = arr[0];
        const val = p.value === null || p.value === undefined ? '—' : p.value;
        const refText = series.refRange ? `<br/>参考区间：${series.refRange}` : '';
        return `${p.axisValue}<br/>${series.itemName}：<b>${val}</b>${unit}${refText}`;
      },
    },
    xAxis: {
      type: 'category',
      // 两侧留半格：首末时间标签不会被画布裁掉
      boundaryGap: true,
      data: xData,
      axisLabel: { fontSize: 10, rotate: xData.length > 4 ? 30 : 0, hideOverlap: true, color: axisText },
      axisLine: { lineStyle: { color: axisLine } },
      axisTick: { lineStyle: { color: axisLine } },
      splitLine: { show: false },
    },
    yAxis: {
      type: 'value',
      scale: true,
      axisLabel: { fontSize: 10, color: axisText },
      axisLine: { show: false },
      splitLine: { lineStyle: { color: gridLine } },
    },
    series: [
      {
        type: 'line',
        name: series.itemName,
        connectNulls: false, // 缺失值不连点，避免误导
        symbolSize: 6,
        data: series.points.map((p) => p.value),
        itemStyle: { color, borderColor: color, borderWidth: 1 },
        lineStyle: { width: 2, shadowBlur: 8, shadowColor: `${color}55` },
        markLine: refLines.length
          ? { silent: true, symbol: 'none', animation: false, data: refLines }
          : undefined,
      },
    ],
  };
}

export default function TrendSmallMultiples({ trend, seriesKeys, height = 168 }: TrendSmallMultiplesProps) {
  const theme = useTheme();
  const axisText = theme.palette.text.secondary;

  const picked = seriesKeys
    .map((key, idx) => ({ series: seriesOf(trend, key), color: PALETTE[idx % PALETTE.length] }))
    .filter((x): x is { series: TrendSeries; color: string } => Boolean(x.series));

  if (!picked.length) {
    return (
      <Typography variant="body2" color="text.secondary" sx={{ py: 3 }}>
        尚未选择指标，请在上方「选择指标」中勾选需要观察的项目。
      </Typography>
    );
  }

  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: '1fr', md: '1fr 1fr', xl: '1fr 1fr 1fr' },
        gap: 1.5,
      }}
    >
      {picked.map(({ series, color }) => (
        <Box
          key={series.seriesKey ?? series.itemName}
          sx={{
            borderRadius: '12px',
            p: 1,
            background: 'rgba(255,255,255,0.03)',
            border: '1px solid rgba(180,220,255,0.14)',
            boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.16)',
            transition: 'border-color .25s ease, box-shadow .25s ease',
            '&:hover': {
              borderColor: 'rgba(50,145,180,0.45)',
              boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.22), 0 0 20px -6px rgba(50,145,180,0.55)',
            },
          }}
        >
          <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 0.5, px: 0.5, mb: 0.25 }}>
            <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
              {series.itemName}
            </Typography>
            {series.unit ? (
              <Typography variant="caption" color="text.secondary">
                {series.unit}
              </Typography>
            ) : null}
            {series.refRange ? (
              <Typography variant="caption" color="text.secondary" sx={{ ml: 'auto' }}>
                参考 {series.refRange}
              </Typography>
            ) : null}
          </Box>
          <ReactEChartsCore
            echarts={echarts}
            option={buildOption(trend, series, color, axisText)}
            style={{ height, width: '100%' }}
            notMerge
            lazyUpdate
          />
        </Box>
      ))}
    </Box>
  );
}
