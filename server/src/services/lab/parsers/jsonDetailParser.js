/**
 * 报告「逐项指标（明细）」结构化解析器。
 *
 * 背景：院内智方 ReportFormService 列表接口（SelectReportSort）只返回报告级字段，
 *       **不含逐项检验值**。逐项结果（项目名/结果值/单位/异常标记）需另行请求明细接口。
 *       经真实数据实测，明细端点与结构**已确认**（详见 lab-page.http.json 的 detail 段 _meta）：
 *
 *         POST ServiceWCF/ReportFormService.svc/ResultMhistory
 *              body: { ReportFormID: string[], SectionType: number[], PatNO: string }
 *                    —— 必须一次性批量传入**全部** ReportFormID（只传 1 个仅回 1 份的指标；
 *                       一次传入全部才一次拿回全部指标，实测 6 个 ID → 74 个指标）。
 *              成功: { ResultDataFormatType:'JSON', ResultDataValue:'<json字符串>', success:true, ErrorInfo:'' }
 *              无数据时 ResultDataValue 为 "[[]]"。
 *
 * 明细响应结构（实测）：内层解析后是**二维数组（报告分组 × 明细行）**：
 *         [ [ 行, 行, ... ], [ 行, ... ], ... ]
 *       每个明细行自带 `ReportFormID`，因此回填时**按行上的 ReportFormID 归类**，不依赖分组顺序。
 *       分组首行常是元数据行（ItemCname/ItemEname 为空，只有 CName/SectionName/ReportFormID），必须过滤。
 *       行字段：CheckDate, CheckTime, ResultStatus, ReceiveDate, ItemNo, CName, SectionName,
 *              PatNo, ReportFormID, ItemCname, ItemValue, ItemUnit, ReportValue, ItemEname
 *
 * 契约（本解析器只做「稳妥解码」，绝不伪造）：
 *   - 解 WCF 双层信封（内层经 parseEnvelopeValue 做长整数保护后二次 JSON.parse）。
 *   - 顶层数组（分组）→ 扁平化一层 → 过滤有效行（ItemCname/ItemEname 非空）→ 映射为 LabItem[]。
 *   - **参考区间（refRange）拿不到**：实测明细接口不含该字段，PreviewReport 返回空、GetKnowledgeBase 404
 *     → 置 null，不伪造；异常标记优先用 ResultStatus（空串=正常），不做区间推断。
 *   - 每个 LabItem 附带 `reportFormId`（内部字段，供上层分组回填；入库时被忽略）。
 *   - 任何解析异常/空内容 → 返回 []，交由上层保证 items 为空而非报错。
 */
import { textParser } from './textParser.js';
import { getByPath, maybeJson, parseEnvelopeValue } from './wcf.js';

/** 从一行中按映射规格取值（string=单字段；string[]=按序取首个非空） */
function pick(row, spec) {
  if (spec === undefined || spec === null) return null;
  const keys = Array.isArray(spec) ? spec : [spec];
  for (const key of keys) {
    const v = row ? row[key] : undefined;
    if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
  }
  return null;
}

export const jsonDetailParser = {
  /**
   * 解析明细响应为 LabItem[]。
   * @param {object|string} data 明细接口响应（对象或文本）
   * @param {object} [response] lab-page.http.json 的 detail.response 段
   *   - envelope.dataPath / successPath：WCF 信封解包
   *   - itemsPath：结果数组在 payload 中的路径（可空=payload 即二维数组）
   *   - fieldMapping：对象行的字段映射（itemName/itemKey/resultValue/unit/refRange/abnormalFlag/reportFormId/itemNo/sectionName）
   *   - columns：位置数组行的列序（兼容旧配置，实际未使用）
   * @returns {Array<object>} LabItem[]（无数据/未配置映射时返回 []，绝不伪造）
   */
  parse(data, response = {}) {
    if (data === null || data === undefined || data === '') return [];

    let payload = maybeJson(data);
    if (typeof payload === 'string') return []; // 非 JSON 文本（如渲染页 HTML）→ 本解析器不处理

    // WCF 双层信封（内层做长整数保护）
    const env = response.envelope || {};
    if (env.dataPath) {
      if (env.successPath && getByPath(payload, env.successPath) === false) return [];
      payload = parseEnvelopeValue(getByPath(payload, env.dataPath));
    }
    if (payload === null || payload === undefined || payload === '') return [];

    const node = response.itemsPath ? getByPath(payload, response.itemsPath) : payload;
    if (!Array.isArray(node) || node.length === 0) return [];

    // 二维数组（报告分组 × 明细行）→ 扁平化一层；已是扁平对象行数组（rows[0] 为对象）则不展平
    let rows = node;
    if (rows.length && Array.isArray(rows[0])) rows = rows.flat(1);

    const mapping = response.fieldMapping;
    const columns = response.columns;

    if (Array.isArray(columns) && columns.length) return this._mapByColumns(rows, columns);
    if (!mapping) return [];
    return this._mapByFields(rows, mapping);
  },

  /**
   * 对象行 + fieldMapping → LabItem[]（附 reportFormId/itemNo/sectionName）。
   * @param {Array<object>} rows
   * @param {Record<string,string|string[]>} mapping
   * @returns {Array<object>}
   */
  _mapByFields(rows, mapping) {
    const out = [];
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
      const itemName = pick(
        row,
        mapping.itemName ?? ['itemName', 'ItemName', 'ItemCname', 'ItemCName', 'name'],
      );
      const itemKey = pick(row, mapping.itemKey ?? ['itemKey', 'ItemEname', 'ItemEName']);
      // 元数据行过滤：ItemCname 与 ItemEname 均为空（分组首行）→ 丢弃
      if (!itemName && !itemKey) continue;

      const item = textParser._buildItem({
        itemName: itemName ?? itemKey,
        itemKey,
        resultValue: pick(row, mapping.resultValue ?? ['resultValue', 'ItemValue', 'ReportValue']),
        unit: pick(row, mapping.unit ?? ['unit', 'ItemUnit']),
        // 院内明细接口未提供参考区间 → 保持 null（不伪造）
        refRange: pick(row, mapping.refRange ?? ['refRange', 'RefRange']),
        abnormalFlag: pick(row, mapping.abnormalFlag ?? ['abnormalFlag', 'ResultStatus', 'Flag']),
      });
      if (!item) continue;

      // 行自带 ReportFormID → 供上层分组回填（内部字段）
      const rfid = pick(row, mapping.reportFormId ?? ['ReportFormID', 'reportFormId']);
      if (rfid) item.reportFormId = rfid;
      const itemNo = pick(row, mapping.itemNo ?? ['ItemNo']);
      if (itemNo) item.itemNo = itemNo;
      const sectionName = pick(row, mapping.sectionName ?? ['SectionName']);
      if (sectionName) item.sectionName = sectionName;
      out.push(item);
    }
    return out;
  },

  /**
   * 位置数组行 + columns → LabItem[]（兼容旧配置；当前明细为对象行，未使用）。
   * @param {Array<Array>} rows
   * @param {string[]} columns 列名（下标 i → 字段名）
   * @returns {Array<object>}
   */
  _mapByColumns(rows, columns) {
    const idx = {};
    columns.forEach((name, i) => {
      if (name) idx[name] = i;
    });
    const out = [];
    for (const row of rows) {
      if (!Array.isArray(row) || !row.length) continue;
      const cell = (name) => (idx[name] === undefined ? null : row[idx[name]]);
      const item = textParser._buildItem({
        itemName: cell('itemName') ?? cell('ItemName') ?? cell('ItemCname'),
        itemKey: cell('itemKey') ?? cell('ItemEname'),
        resultValue: cell('resultValue') ?? cell('ItemValue') ?? cell('ReportValue'),
        unit: cell('unit') ?? cell('ItemUnit'),
        refRange: cell('refRange') ?? cell('RefRange'),
        abnormalFlag: cell('abnormalFlag') ?? cell('ResultStatus') ?? cell('Flag'),
      });
      if (item) out.push(item);
    }
    return out;
  },
};

export default jsonDetailParser;
