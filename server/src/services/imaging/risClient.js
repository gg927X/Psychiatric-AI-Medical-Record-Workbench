/**
 * RIS（院内影像报告系统）HTTP 客户端。
 * 职责：只做协议——查询列表、取单份正文、GB2312 编解码、viewstate 回填；
 *       不碰数据库、不认识 `patientId`（那是 service 的事）。
 *
 * 协议事实（已实测确认，改动前请先复测）：
 *  1) `GET  <base>/ReportList.aspx` → 抽取 `form#form1` 的全部 hidden 字段（`__VIEWSTATE` 等）；
 *  2) `POST <base>/ReportList.aspx`，`Content-Type: application/x-www-form-urlencoded`，
 *     body = 全部 hidden + `txtPatientID=<病历号>` + `btnSearch=查询`（可选 `txtStartDate`/`txtEndDate`，
 *     格式 `yyyy-MM-dd`）→ 返回列表页 HTML（`table#GridViewRptList`，无分页，全量返回）；
 *  3) `POST` 同一 URL，body = 同一份 hidden + `GridViewRptList$ctlNN$ID_ViewReport=RIS报告`
 *     → 响应内嵌 `window.open('ViewPDF.aspx?...')`；
 *  4) `GET` 该 URL（无需 cookie）→ 报告页 `#lblTitle` / `#lblFinding` / `#lblImpression`。
 *
 * 编码要点（最容易踩的坑）：
 *  - **请求体必须 GB2312 编码**：Node 没有内置 GB2312 编码器，只能用 `iconv-lite`；
 *    若误用 `Buffer.from(str,'gb2312')`（不存在该编码）会静默按 utf8 处理，院内查询恒返回 0 条，
 *    表现为"这位患者没做过检查"，极难排查；
 *  - **响应用 `TextDecoder('gb18030')`**：GB18030 是 GB2312 超集，Node 内置 ICU 支持，零依赖。
 */
import iconv from 'iconv-lite';
import { config } from '../../config/index.js';
import { AppError, ErrorCode } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { extractHiddenFields, parseRows, parseSummary } from './parsers/risListParser.js';
import { extractReportUrl, parseReport } from './parsers/risReportParser.js';

/** 列表 / 查询页路径（相对 RIS 根地址） */
const LIST_PATH = '/ReportList.aspx';
/** 「详情」按钮的固定值（院内页面写死的中文） */
const REPORT_BUTTON_VALUE = 'RIS报告';
/** 病历号字段名 */
const PATIENT_ID_FIELD = 'txtPatientID';
/** 查询按钮字段名 */
const SEARCH_BUTTON_FIELD = 'btnSearch';
/** 查询按钮的固定值 */
const SEARCH_BUTTON_VALUE = '查询';
/** 日期范围字段名（格式 yyyy-MM-dd） */
const START_DATE_FIELD = 'txtStartDate';
const END_DATE_FIELD = 'txtEndDate';

/** 两位补零（`ctl2` → `02`；院内按钮 name 就是两位数字） */
const pad2 = (n) => String(n).padStart(2, '0');

/** application/x-www-form-urlencoded 中无需转义的字节 */
const UNRESERVED_BYTE = /[A-Za-z0-9*\-._]/;

/**
 * 单个键/值 → GB2312 字节的百分号编码（与浏览器提交 gb2312 页面的行为一致）。
 *
 * 关键点：**先转 GB2312 字节，再逐字节 %XX**。
 * 如果直接用 `URLSearchParams`（它只会按 UTF-8 做百分号编码），中文会变成
 * `%E6%9F%A5%E8%AF%A2` 这类 UTF-8 序列，院内服务端按 gb2312 解出来就是乱码——
 * 这正是「查询恒返回 0 条、看起来像患者没做检查」的根因（设计 §9.1 R1）。
 *
 * @param {unknown} value
 * @returns {string}
 */
function escapeGbk(value) {
  const bytes = iconv.encode(String(value), 'gb2312');
  let out = '';
  for (const byte of bytes) {
    if (byte === 0x20) {
      out += '+';
      continue;
    }
    const ch = String.fromCharCode(byte);
    out += UNRESERVED_BYTE.test(ch) ? ch : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}

/**
 * 表单对象 → GB2312 编码的 Buffer（application/x-www-form-urlencoded 线格式）。
 *
 * 空串必须保留（`__EVENTTARGET` / `__EVENTARGUMENT` 常为空但要提交），
 * 只丢弃 `undefined` / `null`。
 *
 * @param {Record<string, unknown>} obj
 * @returns {Buffer}
 */
export function encodeGbkForm(obj = {}) {
  const pairs = [];
  for (const [key, value] of Object.entries(obj || {})) {
    if (value === undefined || value === null) continue;
    pairs.push(`${escapeGbk(key)}=${escapeGbk(value)}`);
  }
  // 拼好的串已是纯 ASCII（百分号编码后），iconv.encode 只是把「按 gb2312 语义生成的串」落成字节，
  // 保证调用方拿到的一定是 Buffer，避免有人后续误改成 Buffer.from(str,'gb2312')（该编码不存在）。
  return iconv.encode(pairs.join('&'), 'gb2312');
}

/**
 * 响应字节 → 字符串（GB18030 解码，覆盖 GB2312）。
 * @param {ArrayBuffer|Buffer|Uint8Array} buf
 * @returns {string}
 */
export function decodeGbk(buf) {
  if (typeof buf === 'string') return buf;
  return new TextDecoder('gb18030').decode(buf);
}

/**
 * 从响应 HTML 里提取 `window.open(...)` 的 URL（可绝对化）。
 * 实现放在报告页解析器里，这里只做转发，保持"编解码/网络"与"DOM 解析"职责分离。
 * @param {string} html
 * @param {string} [baseUrl]
 * @returns {string|null}
 */
export function extractOpenUrl(html, baseUrl = '') {
  return extractReportUrl(html, baseUrl);
}

/**
 * 取 RIS 根地址（未配置时按设计抛 5101，绝不伪造数据）。
 * @returns {string}
 */
function resolveBaseUrl() {
  const base = String(config.risBaseUrl || '').trim();
  if (!base) {
    throw new AppError(
      ErrorCode.IMAGING_PAGE_UNREACHABLE,
      '未配置院内 RIS 地址（RIS_BASE_URL），无法拉取影像报告',
      502,
    );
  }
  return base.replace(/\/+$/, '');
}

/**
 * 把 Set-Cookie 头拼成请求用的 Cookie 字符串（只取 name=value）。
 * @param {string[]} setCookies
 * @returns {string}
 */
function toCookieHeader(setCookies) {
  return (setCookies || [])
    .map((sc) => String(sc || '').split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
}

/**
 * 建立连接阶段的额外时限（毫秒）。
 *
 * 为什么要单独限一次：总超时（`RIS_QUERY_TIMEOUT_MS`，默认 8s）对「院内服务器正常但查询慢」
 * 是合理预算，但对「地址写错 / 网段不通 / 服务没起」这类**连不上**的情况，
 * 让医生盯着转圈 8 秒毫无意义（QA 缺陷 D6 实测黑洞地址耗时 8032ms）。
 * 因此连接阶段单独设 2.5s 上限，一旦拿到响应头就解除——只约束「连不上」，不约束「查得慢」。
 */
const CONNECT_TIMEOUT_MS = 2500;

/** 常见网络错误的可读中文说明（undici 只给 "fetch failed"，对医生毫无帮助） */
const NETWORK_ERROR_TEXT = Object.freeze({
  ECONNREFUSED: '连接被拒绝，院内 RIS 服务可能未启动',
  ECONNRESET: '连接被院内服务器重置',
  ENOTFOUND: '院内 RIS 地址无法解析，请检查 RIS_BASE_URL 配置',
  EAI_AGAIN: '院内 RIS 地址解析失败（DNS 暂时不可用）',
  EHOSTUNREACH: '主机不可达，请检查院内网络是否连通',
  ENETUNREACH: '网络不可达，请检查院内网络是否连通',
  ETIMEDOUT: '连接超时',
  UND_ERR_CONNECT_TIMEOUT: '连接超时',
  UND_ERR_SOCKET: '连接被对端关闭',
  CERT_HAS_EXPIRED: '院内 RIS 证书已过期',
  DEPTH_ZERO_SELF_SIGNED_CERT: '院内 RIS 使用了自签名证书',
});

/**
 * 网络异常 → 可读中文。
 * @param {unknown} err
 * @returns {string}
 */
function describeNetworkError(err) {
  const code = String(err?.cause?.code || err?.code || '');
  if (NETWORK_ERROR_TEXT[code]) return NETWORK_ERROR_TEXT[code];
  const message = String(err?.cause?.message || err?.message || '').trim();
  if (/fetch failed/i.test(message)) return '网络请求失败，无法连接院内 RIS 服务';
  return message || '网络错误';
}

/**
 * 发送请求并按 GB18030 解出文本；网络错误 / 超时 / 非 2xx 一律归一为 5101。
 *
 * 计时口径：总超时覆盖「连接 + 响应头 + 读完响应体」，连接阶段另有 2.5s 上限。
 * @param {string} url
 * @param {RequestInit} init
 * @param {number} timeoutMs
 * @returns {Promise<{text: string, setCookies: string[]}>}
 */
async function requestText(url, init, timeoutMs) {
  const controller = new AbortController();
  const connectLimit = Math.min(CONNECT_TIMEOUT_MS, timeoutMs);
  /** 当前阶段：'connect' 尚未拿到响应头，'body' 已拿到响应头、正在读正文 */
  let phase = 'connect';
  let timedOut = false;

  const totalTimer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const connectTimer = setTimeout(() => {
    if (phase === 'connect') {
      timedOut = true;
      controller.abort();
    }
  }, connectLimit);

  try {
    const resp = await fetch(url, { ...init, signal: controller.signal });
    phase = 'body';
    clearTimeout(connectTimer);

    if (!resp.ok) {
      throw new AppError(
        ErrorCode.IMAGING_PAGE_UNREACHABLE,
        `院内 RIS 系统暂时无法访问（HTTP ${resp.status}）`,
        502,
      );
    }

    // 读正文也放在计时范围内：否则服务端「连上了但不发数据」会让请求无限挂起
    const buffer = await resp.arrayBuffer();
    const setCookies =
      typeof resp.headers.getSetCookie === 'function' ? resp.headers.getSetCookie() : [];
    return { text: decodeGbk(buffer), setCookies };
  } catch (err) {
    if (err instanceof AppError) throw err;

    // 用户可见文案只用中文可读原因；原始异常（含 undici 的 "fetch failed"）只进日志，
    // 不能让医生在界面上看到英文堆栈（QA 缺陷 D6）。
    const reason = timedOut
      ? phase === 'connect'
        ? `连接超时（${connectLimit}ms 内未能建立连接）`
        : `请求超时（${timeoutMs}ms 未返回结果）`
      : describeNetworkError(err);
    logger.warn(
      `院内 RIS 访问失败：${url.split('?')[0]}（${reason}；原始错误：${
        String(err?.cause?.code || err?.code || err?.message || 'unknown')
      }）`,
    );
    throw new AppError(
      ErrorCode.IMAGING_PAGE_UNREACHABLE,
      `院内影像系统连接失败，请确认当前是否处于院内网络环境（${reason}）`,
      502,
    );
  } finally {
    clearTimeout(totalTimer);
    clearTimeout(connectTimer);
  }
}

/**
 * 从报告页 URL 里取申请单号（requisitionid）。
 * @param {string} url
 * @returns {string|null}
 */
function parseRequisitionId(url) {
  if (!url) return null;
  try {
    const value = new URL(url).searchParams.get('requisitionid');
    return value ? String(value).trim() || null : null;
  } catch {
    const matched = String(url).match(/[?&]requisitionid=([^&]+)/i);
    return matched ? decodeURIComponent(matched[1]) : null;
  }
}

export const risClient = {
  /**
   * 查询某病历号的影像列表（GET 取 viewstate → POST 查询）。
   *
   * @param {{medicalRecordNo: string, startDate?: string, endDate?: string}} params
   * @returns {Promise<{
   *   session: {baseUrl: string, hidden: Record<string,string>, cookie: string},
   *   rows: Array<object>, totalCount: number|null, warnings: string[]
   * }>}
   */
  async query({ medicalRecordNo, startDate, endDate } = {}) {
    const baseUrl = resolveBaseUrl();
    const mrn = String(medicalRecordNo ?? '').trim();
    if (!mrn) {
      throw new AppError(ErrorCode.INVALID_PARAM, '缺少病历号，无法查询影像报告', 400);
    }
    const timeoutMs = config.risQueryTimeoutMs;
    const warnings = [];

    // ① 取列表页的隐藏字段（一次会话的 viewstate 可反复用于多行取正文）
    const opened = await requestText(`${baseUrl}${LIST_PATH}`, { method: 'GET' }, timeoutMs);
    const hidden = extractHiddenFields(opened.text);
    if (!hidden.__VIEWSTATE) {
      logger.warn('影像查询页未取到 __VIEWSTATE（页面结构可能已变更，查询可能返回登录页）');
      warnings.push('RIS 查询页结构异常（未取到视图状态），结果可能不完整');
    }
    const cookie = toCookieHeader(opened.setCookies);

    // ② 提交查询：hidden 原样回填 + 病历号 + 查询按钮
    const form = {
      ...hidden,
      [PATIENT_ID_FIELD]: mrn,
      [SEARCH_BUTTON_FIELD]: SEARCH_BUTTON_VALUE,
    };
    if (startDate) form[START_DATE_FIELD] = startDate;
    if (endDate) form[END_DATE_FIELD] = endDate;

    const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
    if (cookie) headers.Cookie = cookie;

    const posted = await requestText(
      `${baseUrl}${LIST_PATH}`,
      { method: 'POST', headers, body: encodeGbkForm(form) },
      timeoutMs,
    );

    // ③ 解析：总数（lblWarning）+ 数据行（GridViewRptList）
    const summary = parseSummary(posted.text);
    const rows = parseRows(posted.text);

    // 解析到 0 行时留一条带 totalCount 的 warning：
    // 用于区分「患者真的没做过检查（totalCount=0/无相关数据）」与「编码错导致查询为空（totalCount=null）」。
    if (rows.length === 0) {
      logger.warn(
        `影像列表解析到 0 行（totalCount=${summary.totalCount ?? '未知'}，empty=${summary.empty}）：` +
          '若 totalCount 有值则可能是页面结构或编码异常',
      );
    }
    if (summary.totalCount !== null && rows.length > 0 && rows.length < summary.totalCount) {
      warnings.push(`本次解析 ${rows.length}/${summary.totalCount} 条，可能有遗漏`);
    }

    // POST 响应里通常带新的 __VIEWSTATE，用它覆盖更稳妥（旧 viewstate 在部分版本会失效）
    const refreshed = extractHiddenFields(posted.text);
    const sessionHidden = Object.keys(refreshed).length > 0 ? { ...hidden, ...refreshed } : hidden;

    return {
      session: {
        baseUrl,
        hidden: sessionHidden,
        cookie: cookie || toCookieHeader(posted.setCookies),
      },
      rows,
      totalCount: summary.totalCount,
      warnings,
    };
  },

  /**
   * 取单份报告正文（POST 带 ViewReport 按钮 → 提取 URL → GET 报告页 → 解析）。
   *
   * 约定：**任何失败都不抛**，返回 `{ok:false, error}`，由 service 决定记 `failed` 还是忽略——
   * 单份失败绝不能影响列表、其他报告乃至其他模块。
   *
   * @param {{session: {baseUrl:string, hidden:Record<string,string>, cookie:string}, ctlIndex:number}} params
   * @returns {Promise<{ok:boolean, requisitionId?:string|null, title?:string, finding?:string,
   *   impression?:string, sourceUrl?:string, error?:string}>}
   */
  async fetchReport({ session, ctlIndex } = {}) {
    if (!session || !session.baseUrl) {
      return { ok: false, error: 'RIS 会话缺失，请重新拉取影像列表' };
    }
    const index = Number(ctlIndex);
    if (!Number.isInteger(index) || index <= 0) {
      return { ok: false, error: `报告行号非法（${ctlIndex}）` };
    }

    const timeoutMs = config.risQueryTimeoutMs;
    const buttonName = `GridViewRptList$ctl${pad2(index)}$ID_ViewReport`;

    try {
      const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
      if (session.cookie) headers.Cookie = session.cookie;

      const posted = await requestText(
        `${session.baseUrl}${LIST_PATH}`,
        {
          method: 'POST',
          headers,
          body: encodeGbkForm({ ...session.hidden, [buttonName]: REPORT_BUTTON_VALUE }),
        },
        timeoutMs,
      );

      const reportUrl = extractReportUrl(posted.text, session.baseUrl);
      if (!reportUrl) {
        return { ok: false, error: '报告页链接未找到（院内页面结构可能已变更）' };
      }

      const got = await requestText(reportUrl, { method: 'GET' }, timeoutMs);
      const report = parseReport(got.text);
      if (!report.structureOk) {
        return { ok: false, error: '报告页结构不符合预期（未找到影像描述/影像结论字段）' };
      }

      return {
        ok: true,
        requisitionId: parseRequisitionId(reportUrl),
        title: report.title,
        finding: report.finding,
        impression: report.impression,
        sourceUrl: reportUrl,
      };
    } catch (err) {
      return { ok: false, error: err?.message || '取报告正文失败' };
    }
  },
};

export default risClient;
