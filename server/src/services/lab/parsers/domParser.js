/**
 * DOM/HTML 检验结果解析器（browser / http 通道共用）。
 * 职责：基于外置选择器配置从 HTML 中提取指标行 → LabReport[]；选择器缺失或未配置时给出明确错误。
 * 说明：所有定位均来自 lab-page.selectors.json，代码零硬编码（页面 DDL 未知时仅返回空数组，不伪造数据）。
 */
import * as cheerio from 'cheerio';
import { AppError, ErrorCode } from '../../../utils/errors.js';
import { parseDateTime } from '../../../utils/datetime.js';
import { dictionary } from '../normalize/dictionary.js';
import { flag } from '../normalize/flag.js';

/** 从结果文本中提取数值 */
function parseNumeric(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const s = String(value).replace(/[,，]/g, '').trim();
  const m = s.match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

/** 选择器是否像「占位/未配置」 */
function isPlaceholder(value) {
  return !value || String(value).includes('TODO');
}

export const domParser = {
  /**
   * 解析 HTML → LabReport[]。
   * @param {string} html 页面 HTML
   * @param {object} selectors lab-page.selectors.json 内容
   * @param {{reportTime?:string, reportType?:string, reportNo?:string, sourceUrl?:string}} [options]
   * @returns {Array<object>}
   */
  parse(html, selectors, options = {}) {
    if (!html || typeof html !== 'string') {
      throw new AppError(ErrorCode.LAB_PARSE_FAILED, '未提供可解析的 HTML 内容', 422);
    }
    const results = selectors?.results;
    if (!results) {
      throw new AppError(
        ErrorCode.LAB_PARSE_FAILED,
        '选择器配置缺失 results 段，请先运行探测脚本并填写 lab-page.selectors.json',
        422,
      );
    }
    if (isPlaceholder(results.row)) {
      throw new AppError(
        ErrorCode.LAB_PARSE_FAILED,
        '选择器尚未配置（results.row 为占位值），请依据探测报告填写 lab-page.selectors.json',
        422,
      );
    }

    const $ = cheerio.load(html);

    // 报告列表模式：每一行 = 一份报告单（列表页网格），item 明细置空（不伪造）
    if ((results.rowType || 'item') === 'report') {
      return this._parseReportList($, results, options);
    }

    const $rows = results.table ? $(results.table).find(results.row) : $(results.row);
    const items = [];

    $rows.each((_, row) => {
      const $row = $(row);
      const cells = results.cells || {};
      let name;
      let value;
      let unit;
      let refRange;
      let rawFlag;

      if (cells.name) {
        name = $row.find(cells.name).first().text().trim();
        value = cells.value ? $row.find(cells.value).first().text().trim() : '';
        unit = cells.unit ? $row.find(cells.unit).first().text().trim() : '';
        refRange = cells.refRange ? $row.find(cells.refRange).first().text().trim() : '';
        rawFlag = cells.flag ? $row.find(cells.flag).first().text().trim() : '';
      } else {
        // 无单元格选择器时按列顺序兜底：项目 | 结果 | 单位 | 参考区间 | 标记
        const tds = $row.find('td').toArray().map((td) => $(td).text().trim());
        [name, value, unit, refRange, rawFlag] = tds;
      }

      const item = this._buildItem({ itemName: name, resultValue: value, unit, refRange, abnormalFlag: rawFlag });
      if (item) items.push(item);
    });

    if (options.itemsOnly) return items; // 供 http 通道直接取 items

    const reportTimeRaw = !isPlaceholder(results.reportTime) && results.reportTime
      ? $(results.reportTime).first().text().trim()
      : options.reportTime;
    const reportTypeRaw = !isPlaceholder(results.reportType) && results.reportType
      ? $(results.reportType).first().text().trim()
      : options.reportType;
    const reportNoRaw = !isPlaceholder(results.reportNo) && results.reportNo
      ? $(results.reportNo).first().text().trim()
      : options.reportNo;

    return [
      {
        reportTime: parseDateTime(reportTimeRaw) || parseDateTime(options.reportTime) || null,
        reportNo: reportNoRaw || null,
        reportType: reportTypeRaw || null,
        sourceUrl: options.sourceUrl || null,
        rawPayload: JSON.stringify({ source: 'dom', itemCount: items.length }),
        items,
      },
    ];
  },

  /**
   * 报告列表模式：把网格行解析为「报告单摘要」数组（每行一份报告，items 为空）。
   * 字段映射来自 results.fields（LabReport 字段 → 行内单元格选择器），如 reportTime/reportNo/reportType。
   * @param {import('cheerio').CheerioAPI} $
   * @param {object} results
   * @param {object} options
   * @returns {Array<object>} LabReport[]
   */
  _parseReportList($, results, options = {}) {
    const $rows = results.table ? $(results.table).find(results.row) : $(results.row);
    const fields = results.fields || {};
    const pick = ($row, sel) =>
      sel && !isPlaceholder(sel) ? $row.find(sel).first().text().replace(/\s+/g, ' ').trim() : '';

    const reports = [];
    $rows.each((_, row) => {
      const $row = $(row);
      const reportTimeRaw = pick($row, fields.reportTime);
      const reportTime = parseDateTime(reportTimeRaw) || parseDateTime(options.reportTime) || null;
      if (!reportTime) return; // 缺少报告时间无法入库
      reports.push({
        reportTime,
        reportNo: pick($row, fields.reportNo) || null,
        reportType: pick($row, fields.reportType) || null,
        sourceUrl: options.sourceUrl || null,
        rawPayload: JSON.stringify({
          source: 'dom-grid',
          patientName: pick($row, fields.patientName) || null,
          barcode: pick($row, fields.barcode) || null,
          reportTimeRaw,
        }),
        items: [],
      });
    });
    return reports;
  },

  /** 组装单个指标（与 textParser 规则一致） */
  _buildItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const itemName = String(raw.itemName ?? '').trim();
    if (!itemName) return null;
    const resultValue = raw.resultValue ?? null;
    const unit = raw.unit ?? null;
    const refRange = raw.refRange ?? null;
    const numericValue = parseNumeric(resultValue);
    const abnormalFlag = flag.resolve(raw.abnormalFlag, numericValue, refRange);
    return {
      itemName,
      itemKey: dictionary.normalizeKey(itemName),
      resultValue: resultValue === null || resultValue === undefined || resultValue === '' ? null : String(resultValue),
      numericValue,
      unit: unit === null || unit === undefined || unit === '' ? null : String(unit),
      refRange: refRange === null || refRange === undefined || refRange === '' ? null : String(refRange),
      abnormalFlag,
    };
  },
};

export default domParser;
