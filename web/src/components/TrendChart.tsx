/**
 * ECharts 趋势折线图（按需引入 echarts 模块，避免打包完整 echarts 体积）。
 * 约定：缺失指标以 null 占位，不连点（connectNulls:false）；图例可按指标切换显示。
 *
 * 用途：仅在「同轴对比」模式下使用——当所选指标量级接近（如同一报告内的多个酶学指标）时才合适。
 *       量级差异大的指标请用 TrendSmallMultiples 分图展示。
 *
 * 配色：深色玻璃主题，坐标轴/网格线/提示框均显式取主题色，
 *       否则 ECharts 默认的深灰文字在深底上不可读。
 */
import ReactEChartsCore from 'echarts-for-react/lib/core';
import * as echarts from 'echarts/core';
import { LineChart } from 'echarts/charts';
import {
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TooltipComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { useTheme } from '@mui/material/styles';
import type { EChartsOption } from 'echarts';
import type { TrendData, TrendSeries } from '../types';
import { buildRefMarkLine } from '../utils/refRange';

// 仅注册折线图所需的模块（树摇：显著减小 echarts chunk）
echarts.use([LineChart, GridComponent, LegendComponent, TooltipComponent, MarkLineComponent, CanvasRenderer]);

/** 深色底上的系列配色（提亮一档，保证多条线可区分） */
const SERIES_COLORS = ['#3291b4', '#ff8a80', '#4ade80', '#ffb74d', '#b388ff', '#4dd0e1', '#f472b6', '#a3e635'];

export interface TrendChartProps {
  trend: TrendData;
  height?: number;
  /** 只画指定指标（seriesKey）；缺省画全部 */
  seriesKeys?: string[];
}

/** 只展示时间（YYYY-MM-DD HH:mm） */
function shortTime(t: string): string {
  return t ? t.slice(0, 16) : '';
}

/** 序列标签：带出样本类别与单位，避免「同缩写不同样本」在图例上无法区分 */
function seriesLabel(s: TrendSeries): string {
  const parts: string[] = [s.itemName];
  if (s.sampleCategory) parts.push(`·${s.sampleCategory}`);
  if (s.unit) parts.push(`(${s.unit})`);
  return parts.join('');
}

function keyOf(s: TrendSeries): string {
  return s.seriesKey ?? s.itemKey ?? s.itemName;
}

export default function TrendChart({ trend, height = 380, seriesKeys }: TrendChartProps) {
  const theme = useTheme();
  const axisText = theme.palette.text.secondary;
  const gridLine = 'rgba(180,220,255,0.10)';
  const axisLine = 'rgba(180,220,255,0.25)';

  const xData = trend.timeline.map((t) => shortTime(t.reportTime));
  // 按传入顺序取序列：与勾选顺序、明细表次序保持一致
  const visible = seriesKeys && seriesKeys.length
    ? seriesKeys
        .map((k) => trend.series.find((s) => keyOf(s) === k))
        .filter((s): s is TrendSeries => Boolean(s))
    : trend.series;

  const option: EChartsOption = {
    backgroundColor: 'transparent',
    textStyle: { color: axisText },
    tooltip: {
      trigger: 'axis',
      backgroundColor: 'rgba(12,30,52,0.95)',
      borderColor: 'rgba(180,220,255,0.25)',
      textStyle: { color: '#ffffff', fontSize: 12 },
      axisPointer: { type: 'line', lineStyle: { color: 'rgba(50,145,180,0.5)' } },
    },
    legend: {
      type: 'scroll',
      top: 0,
      textStyle: { color: theme.palette.text.primary, fontSize: 12 },
      inactiveColor: 'rgba(255,255,255,0.3)',
    },
    grid: { left: 56, right: 32, top: 44, bottom: xData.length > 4 ? 64 : 44 },
    xAxis: {
      type: 'category',
      // 两侧留半格：首末时间标签不会被画布裁掉
      boundaryGap: true,
      data: xData,
      axisLabel: { rotate: xData.length > 4 ? 30 : 0, hideOverlap: true, color: axisText, fontSize: 11 },
      axisLine: { lineStyle: { color: axisLine } },
      axisTick: { lineStyle: { color: axisLine } },
      splitLine: { show: false },
    },
    yAxis: {
      type: 'value',
      scale: true,
      axisLabel: { color: axisText, fontSize: 11 },
      axisLine: { show: false },
      splitLine: { lineStyle: { color: gridLine } },
    },
    series: visible.map((s, idx) => {
      // 只有一个指标时叠加参考区间虚线，多指标时叠加会互相遮挡，故不画
      const refLines = visible.length === 1 ? buildRefMarkLine(s.refRange, axisText) : [];
      const color = SERIES_COLORS[idx % SERIES_COLORS.length];
      return {
        id: keyOf(s), // 复合键：同缩写不同样本也各成一条
        name: seriesLabel(s),
        type: 'line' as const,
        connectNulls: false, // 缺失值不连点
        smooth: false,
        symbolSize: 7,
        emphasis: { focus: 'series' as const },
        color,
        itemStyle: { color, borderColor: color, borderWidth: 1 },
        lineStyle: { width: 2, shadowBlur: 8, shadowColor: `${color}55` },
        data: s.points.map((p) => p.value),
        markLine: refLines.length
          ? { silent: true, symbol: 'none', animation: false, data: refLines }
          : undefined,
      };
    }),
  };

  return (
    <ReactEChartsCore
      echarts={echarts}
      option={option}
      style={{ height, width: '100%' }}
      notMerge
      lazyUpdate
    />
  );
}
