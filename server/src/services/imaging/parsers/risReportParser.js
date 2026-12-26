/**
 * RIS 报告页解析器（纯函数，无网络、无数据库）。
 *
 * 两段式页面（实测）：
 *  1) POST `ReportList.aspx`（带 `GridViewRptList$ctlNN$ID_ViewReport=RIS报告`）返回的 HTML 里，
 *     内嵌一段 `window.open('ViewPDF.aspx?...')`，该 URL 带 `requisitionid` / `patientid` / `filepath`；
 *  2) GET 该 URL（无需 cookie）得到一个报告页，正文字段为 `#lblTitle` / `#lblFinding` / `#lblImpression`。
 *
 * 正文清洗规则：去 `\u00a0`、去行尾空白、连续 ≥3 个空行压成 2 个、整体 trim。
 * 保留换行是硬要求——影像描述是分条叙述的，压成一行会让医生难以核对原文。
 */
import * as cheerio from 'cheerio';

/** 空行压缩：连续 3 个及以上换行 → 保留 2 个 */
const BLANK_LINE_RUN = /\n{3,}/g;

/**
 * 从「详情」请求的响应里提取报告页 URL。
 * @param {string} html
 * @param {string} [baseUrl] 提供时把相对地址绝对化（院内页面给的是相对路径）
 * @returns {string|null}
 */
export function extractReportUrl(html, baseUrl = '') {
  if (!html || typeof html !== 'string') return null;
  const matched = html.match(/window\.open\(\s*['"]([^'"]+)['"]/i);
  if (!matched) return null;
  const raw = matched[1].replace(/&amp;/gi, '&').trim();
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) return raw;
  const base = String(baseUrl || '').trim();
  if (!base) return raw;
  try {
    return new URL(raw, base.endsWith('/') ? base : `${base}/`).toString();
  } catch {
    return raw;
  }
}

/**
 * 正文归一：去 `\u00a0`、去行尾空白、压缩连续空行、整体 trim。
 * @param {string} text
 * @returns {string}
 */
export function normalizeReportText(text) {
  return String(text ?? '')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(BLANK_LINE_RUN, '\n\n')
    .trim();
}

/**
 * 解析报告页正文。
 *
 * `structureOk` 用于区分「院内报告正文确实为空」与「页面改版、两个 id 都不存在」：
 * 只有后者才应记 `detail_status='failed'`；前者按约定记 `ok`（取到了，但院内就是空的）。
 *
 * @param {string} html
 * @returns {{title:string, finding:string, impression:string, structureOk:boolean}}
 */
export function parseReport(html) {
  if (!html || typeof html !== 'string') {
    return { title: '', finding: '', impression: '', structureOk: false };
  }
  const $ = cheerio.load(html);
  const pick = (selector) => normalizeReportText($(selector).first().text());

  const title = pick('#lblTitle');
  const finding = pick('#lblFinding');
  const impression = pick('#lblImpression');
  // 两个正文字段都不存在 → 视为页面结构不符合预期（院内改版），由调用方记 failed
  const structureOk = $('#lblFinding').length > 0 || $('#lblImpression').length > 0;

  return { title, finding, impression, structureOk };
}

export default { extractReportUrl, parseReport, normalizeReportText };
