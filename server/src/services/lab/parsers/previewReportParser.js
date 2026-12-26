/**
 * 「结果」预览页（PreviewReport）解析器 —— 唯一能拿到**参考区间**的数据源。
 *
 * 背景（真实实测）：院内 ReportFormService.svc 的明细接口 `ResultMhistory` 只返回
 *   CheckDate / CheckTime / ResultStatus / ItemNo / CName / SectionName / PatNo /
 *   ReportFormID / ItemCname / ItemValue / ItemUnit / ReportValue / ItemEname，
 *   **不含参考区间**。而医生站页面右侧「结果」表格里的「参考值」列，来自
 *   `GET PreviewReport?ReportFormID=&SectionType=&ModelType=result&sortFields=disporder,asc`，
 *   响应外层是 WCF 信封，`ResultDataValue` 是一段 **HTML 字符串**，其中
 *   `<table id="normalxsl" class="normitem">` 的表头为：
 *     序号 | 检验项目 | 英文名称 | 结果 | 状态 | 单位 | 参考值 | 临床意义
 *   数据行与表头列序一致（行首还有一个复选框单元格）。
 *
 * 契约：只做稳妥提取 —— 表头按**文字**定位列（不写死列序），取不到的字段置空，
 *       绝不推断、绝不伪造。SectionNo 参数实测可省略（带与不带响应完全一致）。
 */
import * as cheerio from 'cheerio';

/** 默认表头文字 → 内部字段名（可在模板 response.headers 覆盖） */
const DEFAULT_HEADERS = {
  itemName: '检验项目',
  itemKey: '英文名称',
  resultValue: '结果',
  abnormalFlag: '状态',
  unit: '单位',
  refRange: '参考值',
};

/** 单元格文本归一：合并空白、去除不可见字符与全角空格 */
function cleanText(raw) {
  return String(raw ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 在表头行里定位各列的单元格下标（缺失列返回 -1） */
function locateColumns(headerTexts, headers) {
  const map = {};
  for (const [field, label] of Object.entries(headers)) {
    map[field] = headerTexts.findIndex((t) => t === label);
  }
  // 「检验项目」列必须存在，否则认为不是结果表
  if (map.itemName < 0) return null;
  return map;
}

export const previewReportParser = {
  /**
   * 解析 PreviewReport 返回的 HTML。
   * @param {string} html 内层 HTML（WCF 信封解包后的 ResultDataValue）
   * @param {object} [response] lab-page.http.json 的 refRange.response 段
   *   - tableSelector：结果表选择器（默认 `table#normalxsl`，退化为 `table.normitem`）
   *   - headers：表头文字映射（覆盖 DEFAULT_HEADERS）
   * @returns {Array<{itemName:string,itemKey:string,resultValue:string,unit:string,refRange:string,abnormalFlag:string}>}
   */
  parse(html, response = {}) {
    if (typeof html !== 'string' || !html.trim()) return [];

    const $ = cheerio.load(html);
    let table = $(response.tableSelector || 'table#normalxsl').first();
    if (!table.length) table = $('table.normitem').first();
    if (!table.length) return [];

    const headers = { ...DEFAULT_HEADERS, ...(response.headers || {}) };
    const out = [];
    let columns = null;

    table.find('tr').each((_, tr) => {
      // 只取直接子单元格：序号列内嵌了隐藏小表，用 children 可避免把嵌套单元格当成本行列
      const cells = $(tr).children('td');
      if (!cells.length) return;
      const texts = cells.map((__, td) => cleanText($(td).text())).get();

      if (!columns) {
        columns = locateColumns(texts, headers);
        return; // 表头行本身不入结果
      }

      const cell = (field) => {
        const idx = columns[field];
        return idx >= 0 && idx < texts.length ? texts[idx] : '';
      };

      const itemName = cell('itemName');
      const itemKey = cell('itemKey');
      if (!itemName && !itemKey) return; // 空行/分隔行/嵌套表行

      out.push({
        itemName,
        itemKey,
        resultValue: cell('resultValue'),
        unit: cell('unit'),
        refRange: cell('refRange'),
        abnormalFlag: cell('abnormalFlag'),
      });
    });

    return out;
  },

  /**
   * 把参考区间合并进已有指标列表（不新增指标、不改结果值，只补 refRange）。
   * 匹配优先级：英文缩写（itemKey）→ 项目名（itemName），均做去空白/大写归一。
   * @param {Array<object>} items ResultMhistory 解析出的 LabItem[]
   * @param {Array<object>} previewRows previewReportParser.parse 的结果
   * @returns {number} 实际补充了参考区间的指标数
   */
  mergeInto(items, previewRows) {
    if (!Array.isArray(items) || !items.length || !Array.isArray(previewRows) || !previewRows.length) {
      return 0;
    }
    const norm = (s) => String(s ?? '').replace(/\s+/g, '').toUpperCase();

    const byKey = new Map();
    const byName = new Map();
    for (const row of previewRows) {
      if (!row.refRange) continue;
      if (row.itemKey) byKey.set(norm(row.itemKey), row.refRange);
      if (row.itemName) byName.set(norm(row.itemName), row.refRange);
    }

    let filled = 0;
    for (const item of items) {
      if (item.refRange) continue;
      const key = norm(item.itemKey);
      const name = norm(item.itemName);
      const ref = (key && byKey.get(key)) || (name && byName.get(name)) || '';
      if (ref) {
        item.refRange = ref;
        filled += 1;
      }
    }
    return filled;
  },
};

export default previewReportParser;
