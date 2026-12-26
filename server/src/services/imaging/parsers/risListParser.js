/**
 * RIS 列表页解析器（纯函数，无网络、无数据库）。
 *
 * 院内页面事实（已实测确认，不要改选择器去"适配"别的东西）：
 *  - 查询表单是 `form#form1`，ASP.NET WebForms 的全部状态都藏在 `input[type=hidden]` 里
 *    （`__VIEWSTATE` / `__VIEWSTATEGENERATOR` / `__SCROLLPOSITIONX` / `__SCROLLPOSITIONY` /
 *     `__EVENTTARGET` / `__EVENTARGUMENT`），这些字段必须原样回填，否则查询直接返回登录页；
 *  - 记录总数在 `#lblWarning`（文案形如「共20条记录」），无数据时为「无相关数据」且表格不存在；
 *  - 数据表是 `table#GridViewRptList`，全部 tr 中第一条是表头（用 th），其后每行 11 个 td：
 *    医院名称 | 病人ID | 病人姓名 | 病人类型 | 出生日期 | 检查科室 | 检查日期 | 检查类型 | 检查部位 | 检查方法 | 详情
 *  - 「详情」列里是 `input[value="RIS报告"]`，name 形如 `GridViewRptList$ctl02$ID_ViewReport`，
 *    其中的 `ctlNN` 是后续取该份正文时唯一可用的定位信息。
 */
import * as cheerio from 'cheerio';
import { AppError, ErrorCode } from '../../../utils/errors.js';
import { logger } from '../../../utils/logger.js';

/** 数据行列数（表头 11 列）；不符即拒绝入库，避免"错位"把科室写进日期列 */
const EXPECTED_CELL_COUNT = 11;

/** 列下标（与院内表头一一对应） */
const COL = Object.freeze({
  HOSPITAL_NAME: 0,
  PATIENT_ID: 1,
  PATIENT_NAME: 2,
  PATIENT_TYPE: 3,
  BIRTH_DATE: 4,
  EXAM_DEPT: 5,
  EXAM_DATE: 6,
  EXAM_TYPE: 7,
  BODY_PART: 8,
  EXAM_METHOD: 9,
  DETAIL: 10,
});

/**
 * 提取查询表单里的全部隐藏字段。
 * 主选择器是 `form#form1 input[type=hidden]`；页面改版导致取不到时退化为全页隐藏字段，
 * 并在日志里留痕（只记条数，不记内容——`__VIEWSTATE` 体积大且无诊断价值）。
 * @param {string} html
 * @returns {Record<string, string>}
 */
export function extractHiddenFields(html) {
  if (!html || typeof html !== 'string') return {};
  const $ = cheerio.load(html);
  const fields = {};

  const collect = ($inputs) => {
    $inputs.each((_, el) => {
      const name = $(el).attr('name');
      if (!name) return;
      fields[name] = $(el).attr('value') ?? '';
    });
  };

  collect($('form#form1 input[type="hidden"]'));
  if (Object.keys(fields).length === 0) {
    collect($('input[type="hidden"]'));
    logger.warn('影像列表页未找到 form#form1 的隐藏字段，已退化为全页隐藏字段（页面结构可能已变更）');
  }
  return fields;
}

/**
 * 解析记录总数与空态标记。
 * @param {string} html
 * @returns {{totalCount: number|null, empty: boolean, raw: string}}
 */
export function parseSummary(html) {
  if (!html || typeof html !== 'string') return { totalCount: null, empty: false, raw: '' };
  const $ = cheerio.load(html);
  const raw = $('#lblWarning').first().text().replace(/\s+/g, ' ').trim();

  if (/无相关数据/.test(raw)) return { totalCount: 0, empty: true, raw };

  const matched = raw.match(/共\s*(\d+)\s*条记录/);
  const totalCount = matched ? Number(matched[1]) : null;
  return { totalCount, empty: totalCount === 0, raw };
}

/**
 * 院内日期串（yyyyMMdd）→ 本地日期串（YYYY-MM-DD）。
 * 兼容 `yyyy-MM-dd` / `yyyy/MM/dd`（页面偶尔带分隔符），解析失败返回空串。
 * @param {string} raw
 * @returns {string}
 */
export function formatExamDate(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  const compact = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
  const dashed = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (dashed) {
    const mm = String(Number(dashed[2])).padStart(2, '0');
    const dd = String(Number(dashed[3])).padStart(2, '0');
    return `${dashed[1]}-${mm}-${dd}`;
  }
  return '';
}

/**
 * 从「详情」列的按钮 name 里取 ctl 序号（`GridViewRptList$ctl02$ID_ViewReport` → 2）。
 * @param {import('cheerio').CheerioAPI} $
 * @param {import('cheerio').Cheerio<any>} $row
 * @returns {number|null}
 */
function extractCtlIndex($, $row) {
  const $buttons = $row.find('input[type="submit"], input[type="button"], input');
  let found = null;
  $buttons.each((_, el) => {
    if (found !== null) return;
    const name = $(el).attr('name') || '';
    const value = $(el).attr('value') || '';
    const m = name.match(/\$ctl(\d+)\$/i);
    if (m && (value === 'RIS报告' || /ID_ViewReport/i.test(name))) {
      found = Number(m[1]);
    }
  });
  return found;
}

/**
 * 一行元数据 → 去重用的元组文本（医院|病人ID|日期|类型|部位|方法|科室）。
 *
 * 用于计算 `dupIndex`：院内列表没有稳定主键，同一天同一部位做两次检查时
 * 只能靠「同元组第几次出现」区分。**绝不能改用全局行号**——院内新增/撤回任意一条
 * 报告都会让其后所有行的全局行号漂移，进而让幂等键整体失效（QA 缺陷 D3）。
 * @param {{examDate:string, examType:string, bodyPart:string, examMethod:string,
 *   examDept:string, hospitalName:string, patientIdRaw:string}} row
 * @returns {string}
 */
function tupleKeyOf(row) {
  return [
    row.hospitalName,
    row.patientIdRaw,
    row.examDate,
    row.examType,
    row.bodyPart,
    row.examMethod,
    row.examDept,
  ]
    .map((v) => String(v ?? '').trim())
    .join('|');
}

/**
 * 解析数据行。
 *
 * 严格性：任何一行 `<td>` 数量不等于 11 立刻抛 5102（整批拒绝入库），
 * 因为错位入库比"少几行"危险得多——医生看到的是别人的检查部位或日期。
 * 缺少「详情」按钮的行无法取正文，跳过该行并记一条 warning（不影响其余行）。
 *
 * 两个序号字段，用途**完全不同**，不要混用：
 *  - `seq`：整张表的行号（0,1,2…），仅用于展示/排障，**不得**参与幂等键；
 *  - `dupIndex`：**同一元组内**的出现序号（0,1,2…），是幂等键的一部分。
 *
 * @param {string} html
 * @returns {Array<{ctlIndex:number, seq:number, dupIndex:number, examDate:string, examType:string,
 *   bodyPart:string, examMethod:string, examDept:string, hospitalName:string, patientIdRaw:string,
 *   patientName:string, patientType:string, birthDate:string}>}
 */
export function parseRows(html) {
  if (!html || typeof html !== 'string') return [];
  const $ = cheerio.load(html);
  const $table = $('#GridViewRptList');
  if ($table.length === 0) return [];

  const rows = [];
  let skippedWithoutButton = 0;
  let skippedWithoutDate = 0;
  /** 元组 → 已出现的次数（dupIndex 计数器） */
  const occurrence = new Map();
  let seq = 0;

  $table.find('tr').each((_, tr) => {
    const $row = $(tr);
    // 表头行用 th；同时兜住少数页面把表头也写成 td 的情况（首个单元格文本为「医院名称」）
    if ($row.find('th').length > 0) return;
    const $cells = $row.find('td');
    if ($cells.length === 0) return;

    if ($cells.length !== EXPECTED_CELL_COUNT) {
      throw new AppError(
        ErrorCode.IMAGING_PARSE_FAILED,
        `影像列表页结构不符合预期（数据行列数为 ${$cells.length}，期望 ${EXPECTED_CELL_COUNT}），已拒绝入库`,
        422,
      );
    }

    const text = (index) => $cells.eq(index).text().replace(/\s+/g, ' ').trim();
    const first = text(COL.HOSPITAL_NAME);
    if (first === '医院名称') return; // 表头写成了 td

    const examDate = formatExamDate(text(COL.EXAM_DATE));
    if (!examDate) {
      skippedWithoutDate += 1;
      return;
    }

    const ctlIndex = extractCtlIndex($, $row);
    if (!ctlIndex) {
      skippedWithoutButton += 1;
      return;
    }

    const fields = {
      examDate,
      examType: text(COL.EXAM_TYPE),
      bodyPart: text(COL.BODY_PART),
      examMethod: text(COL.EXAM_METHOD),
      examDept: text(COL.EXAM_DEPT),
      hospitalName: text(COL.HOSPITAL_NAME),
      patientIdRaw: text(COL.PATIENT_ID),
    };
    const key = tupleKeyOf(fields);
    const dupIndex = occurrence.get(key) ?? 0;
    occurrence.set(key, dupIndex + 1);

    rows.push({
      ctlIndex,
      seq,
      dupIndex,
      ...fields,
      patientName: text(COL.PATIENT_NAME),
      patientType: text(COL.PATIENT_TYPE),
      birthDate: text(COL.BIRTH_DATE),
    });
    seq += 1;
  });

  if (skippedWithoutButton > 0) {
    logger.warn(`影像列表有 ${skippedWithoutButton} 行缺少「RIS报告」按钮，已跳过（这些行无法取正文）`);
  }
  if (skippedWithoutDate > 0) {
    logger.warn(`影像列表有 ${skippedWithoutDate} 行检查日期无法解析，已跳过`);
  }
  return rows;
}

export default { extractHiddenFields, parseSummary, parseRows, formatExamDate };
