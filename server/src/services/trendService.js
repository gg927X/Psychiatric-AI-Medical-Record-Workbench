/**
 * 纵向趋势服务。
 * 职责：把同一患者多次检验报告按标准化的**复合对齐键**对齐，生成 timeline + series
 *       （缺失指标以 null 占位，不连点）。
 *
 * 对齐键（重要）：`itemKey | 样本类别 | 单位`
 *   - 仅用英文缩写（itemKey=ItemEname）会串台：不同样本类型会复用同一缩写
 *     （如血液 RBC 与尿液镜检 RBC 同为 'RBC'，但单位与生理意义完全不同）。
 *   - 故叠加 **归一化样本类别**（由 lab_reports.report_type 经 sampleCategoryOf 得出，如 血/尿/凝血/生化）
 *     与 **单位**两个维度，保证「一条序列内的数据点单位唯一、样本类别唯一」。
 *   - 未命中字典的项目用 `name:<中文名>` 作基键，同样叠加样本类别与单位。
 */
import { AppError, ErrorCode } from '../utils/errors.js';
import { labService } from './labService.js';
import { sampleCategoryOf } from './lab/normalize/sampleCategory.js';

export const trendService = {
  /**
   * 构建趋势数据（取数 + 校验 + 对齐 + 可选指标筛选）。
   * @param {number} userId
   * @param {number} patientId
   * @param {number[]} reportIds
   * @param {string[]} [seriesKeys] 为空则返回全部序列；非空则只保留指定指标
   * @returns {{timeline:object[], series:object[]}}
   */
  buildTrend(userId, patientId, reportIds, seriesKeys) {
    // getReportsByIds 内部已做患者归属校验，并按 report_time 升序返回
    const reports = labService.getReportsByIds(userId, patientId, reportIds);

    if (reports.length < 2) {
      throw new AppError(
        ErrorCode.LAB_REPORTS_INSUFFICIENT,
        '检验报告不足 2 次，无法进行纵向对比',
        200,
      );
    }

    const trend = this.alignReports(reports);
    return this.filterSeries(trend, seriesKeys);
  },

  /**
   * 纯函数：按 seriesKey 过滤序列（保持时间轴不变）。
   * 顺序按传入的 keys 顺序返回——与前端勾选顺序一致，图表与明细表次序才吻合。
   * 传入空数组 / 非数组 / 全部不匹配 → 原样返回（避免用户选空导致页面空白）。
   * @param {{timeline:object[], series:object[]}} trend
   * @param {string[]} [seriesKeys]
   */
  filterSeries(trend, seriesKeys) {
    const keys = Array.isArray(seriesKeys)
      ? Array.from(new Set(seriesKeys.filter((k) => typeof k === 'string' && k)))
      : [];
    if (keys.length === 0) return trend;
    const byKey = new Map((trend.series || []).map((s) => [s.seriesKey, s]));
    const series = keys.map((k) => byKey.get(k)).filter(Boolean);
    if (series.length === 0) return trend;
    return { ...trend, series };
  },

  /**
   * 纯函数：把已取到的报告数组（含 items / reportType）对齐为 timeline + series。
   * 便于单测（不依赖数据库）。
   * @param {Array<{id:number, reportTime:string, reportNo?:string|null, reportType?:string|null, items:Array<object>}>} reports
   * @returns {{timeline:object[], series:object[]}}
   */
  alignReports(reports) {
    const timeline = reports.map((r) => ({
      reportId: r.id,
      reportTime: r.reportTime,
      reportNo: r.reportNo ?? null,
      reportType: r.reportType ?? null,
    }));

    // 复合对齐键：基键(itemKey 或 name:中文名) + 样本类别 + 单位；保留首次出现顺序
    const seriesMap = new Map();
    for (const report of reports) {
      const sampleCategory = sampleCategoryOf(report.reportType);
      for (const item of report.items || []) {
        const base = item.itemKey || `name:${item.itemName}`;
        const unit = item.unit || '';
        const key = `${base}|${sampleCategory}|${unit}`;
        if (!seriesMap.has(key)) {
          seriesMap.set(key, {
            seriesKey: key,
            itemKey: item.itemKey || null,
            itemName: item.itemName,
            sampleCategory,
            unit: item.unit || null,
            perReport: new Map(),
          });
        }
        const series = seriesMap.get(key);
        series.perReport.set(report.id, item);
        if (!series.unit && item.unit) series.unit = item.unit;
        if (!series.itemKey && item.itemKey) series.itemKey = item.itemKey;
        // 参考区间取首次出现且非空的值（同一项目跨报告应为同一区间）
        if (!series.refRange && item.refRange) series.refRange = String(item.refRange).trim();
      }
    }

    const series = Array.from(seriesMap.values()).map((s) => {
      const points = reports.map((report) => {
        const item = s.perReport.get(report.id);
        return {
          reportId: report.id,
          reportTime: report.reportTime,
          reportType: report.reportType ?? null, // 来源报告类别（供 tooltip 区分样本来源）
          value: item ? item.numericValue : null, // 缺失指标以 null 占位（前端不连点）
          resultValue: item ? item.resultValue : null,
          abnormalFlag: item ? item.abnormalFlag : null,
          refRange: item ? (item.refRange ?? null) : null,
        };
      });
      // 统计字段：供前端「指标选择器」排序与提示（有几次有效数值、几次异常）
      const numericCount = points.filter((p) => p.value !== null && Number.isFinite(p.value)).length;
      const abnormalCount = points.filter((p) => p.abnormalFlag && p.abnormalFlag !== 'N').length;
      return {
        seriesKey: s.seriesKey,
        itemKey: s.itemKey,
        itemName: s.itemName,
        sampleCategory: s.sampleCategory,
        unit: s.unit,
        refRange: s.refRange ?? null,
        numericCount,
        abnormalCount,
        points,
      };
    });

    return { timeline, series };
  },
};

export default trendService;
