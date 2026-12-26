/**
 * http 通道适配器（复刻院内 Network 请求）。
 * 职责：按 lab-page.http.json 模板拼装请求、发送、解析响应 → LabReport[]。
 * 说明：模板需用户提供 Network 信息后填充；未配置时给出明确 5001 错误（不伪造数据）。
 */
import fs from 'node:fs';
import { config } from '../../../config/index.js';
import { AppError, ErrorCode } from '../../../utils/errors.js';
import { textParser } from '../parsers/textParser.js';
import { domParser } from '../parsers/domParser.js';
import { jsonReportParser } from '../parsers/jsonReportParser.js';
import { jsonDetailParser } from '../parsers/jsonDetailParser.js';
import { previewReportParser } from '../parsers/previewReportParser.js';

/** 读取 http 模板 */
function loadTemplate() {
  const file = config.labHttpTemplatePath;
  if (!fs.existsSync(file)) {
    throw new AppError(
      ErrorCode.LAB_PAGE_UNREACHABLE,
      `http 通道模板文件不存在：${file}，请创建并填写 lab-page.http.json`,
      502,
    );
  }
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new AppError(
      ErrorCode.LAB_PAGE_UNREACHABLE,
      `http 通道模板解析失败：${err?.message || 'JSON 非法'}`,
      502,
    );
  }
}

/** 读取选择器（供 http 返回 HTML 时解析；缺失时返回空对象） */
function loadSelectors() {
  try {
    if (!fs.existsSync(config.labSelectorsPath)) return {};
    return JSON.parse(fs.readFileSync(config.labSelectorsPath, 'utf8'));
  } catch {
    return {};
  }
}

/** 替换模板占位符 {{key}} */
function applyPlaceholders(str, vars) {
  return String(str).replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, name) =>
    vars[name] === undefined || vars[name] === null ? '' : String(vars[name]),
  );
}

/**
 * 构建明细请求体：支持「数组占位符」——当模板某值恰为单个 `{{key}}` 且 vars[key] 为数组时，
 * 原样注入为 JSON 数组（明细接口的 ReportFormID/SectionType 需传数组）；其余按文本替换。
 * @param {object} payload 模板 payload
 * @param {Record<string,*>} vars
 * @returns {object}
 */
function buildDetailBody(payload, vars) {
  const out = {};
  for (const [k, v] of Object.entries(payload || {})) {
    if (typeof v === 'string') {
      const m = v.match(/^\{\{\s*([\w.-]+)\s*\}\}$/);
      if (m && Array.isArray(vars[m[1]])) {
        out[k] = [...vars[m[1]]];
        continue;
      }
      out[k] = applyPlaceholders(v, vars);
      continue;
    }
    out[k] = v;
  }
  return out;
}

/** 按点路径取值（如 'data.list'） */
function getByPath(obj, path) {
  if (!path) return obj;
  return String(path)
    .split('.')
    .reduce((acc, key) => (acc === null || acc === undefined ? acc : acc[key]), obj);
}

export const httpAdapter = {
  /**
   * @param {{medicalRecordNo:string, startTime:string, endTime:string}} params
   * @returns {Promise<Array<object>>}
   */
  async fetchLabReports({ medicalRecordNo, startTime, endTime }) {
    const tpl = loadTemplate();
    const rawUrl = tpl?.request?.url;
    if (!rawUrl || String(rawUrl).includes('TODO')) {
      throw new AppError(
        ErrorCode.LAB_PAGE_UNREACHABLE,
        'http 通道模板未配置（请在 lab-page.http.json 填写 request.url / method / payload）',
        502,
      );
    }

    // 供模板使用的占位符：除原始时间外，额外提供日期片段、时间戳与分页量，便于拼装院内接口 where 子句
    const vars = {
      medicalRecordNo,
      startTime,
      endTime,
      startDate: String(startTime || '').slice(0, 10),
      endDate: String(endTime || '').slice(0, 10),
      timestamp: Date.now(),
      limit: tpl.request.limit || 50,
    };
    const url = applyPlaceholders(rawUrl, vars);
    const method = String(tpl.request.method || 'GET').toUpperCase();
    const headers = {};
    for (const [k, v] of Object.entries(tpl.request.headers || {})) {
      headers[k] = applyPlaceholders(v, vars);
    }

    let body;
    if (method !== 'GET' && tpl.request.payload && Object.keys(tpl.request.payload).length) {
      body = applyPlaceholders(JSON.stringify(tpl.request.payload), vars);
      if (!headers['Content-Type'] && !headers['content-type']) {
        headers['Content-Type'] = 'application/json';
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.labQueryTimeoutMs);
    let resp;
    try {
      resp = await fetch(url, { method, headers, body, signal: controller.signal });
    } catch (err) {
      throw new AppError(
        ErrorCode.LAB_PAGE_UNREACHABLE,
        `http 通道请求失败：${err?.name === 'AbortError' ? '请求超时' : err?.message || '网络错误'}`,
        502,
      );
    } finally {
      clearTimeout(timer);
    }

    if (!resp.ok) {
      throw new AppError(ErrorCode.LAB_PAGE_UNREACHABLE, `http 通道返回异常状态 ${resp.status}`, 502);
    }

    const parseMode = tpl.response?.parseMode || 'json';

    if (parseMode === 'html') {
      const html = await resp.text();
      return domParser.parse(html, loadSelectors(), { sourceUrl: url });
    }

    let data;
    try {
      data = await resp.json();
    } catch {
      throw new AppError(ErrorCode.LAB_PARSE_FAILED, 'http 通道响应不是合法 JSON', 422);
    }

    // wcf-json：解 WCF 信封 + 字段映射为 LabReport[]（无 fieldMapping 返回 null 时回退文本解析）
    if (parseMode === 'wcf-json' || tpl.response?.fieldMapping) {
      const reports = jsonReportParser.parse(data, { ...tpl.response, sourceUrl: url });
      if (reports) {
        const withItems = await this._attachDetails(tpl, reports, { medicalRecordNo, vars });
        return this._attachRefRanges(tpl, withItems, { vars });
      }
    }

    const extracted = getByPath(data, tpl.response?.itemsPath);
    return textParser.parse(extracted === undefined ? data : extracted, { sourceUrl: url });
  },

  /**
   * 在已解析的报告列表上补拉「逐项指标（明细）」——**批量单次请求**。
   * 依据实测：明细接口（ResultMhistory）必须一次性传入全部 ReportFormID 才能一次拿回全部指标
   * （只传 1 个仅回 1 份）；故把该患者所有报告的 ReportFormID 与 SectionType 一起 POST 一次，
   * 再按响应行自带的 ReportFormID 归类回填 report.items（不依赖返回的分组顺序）。
   * 未配置 detail / 无 reportFormId / 请求失败时原样返回（items 保持空，绝不影响主流程、绝不伪造）。
   * @param {object} tpl lab-page.http.json
   * @param {Array<object>} reports LabReport[]
   * @param {{medicalRecordNo:string, vars:object}} ctx
   * @returns {Promise<Array<object>>}
   */
  async _attachDetails(tpl, reports, ctx) {
    const detail = tpl?.detail;
    if (!detail || detail.enabled === false || !Array.isArray(reports) || reports.length === 0) {
      return reports;
    }
    const rawUrl = detail.request?.url;
    if (!rawUrl || String(rawUrl).includes('TODO')) return reports; // 明细模板未配置 → items 保持空

    const hasMapping =
      (detail.response?.fieldMapping && Object.keys(detail.response.fieldMapping).length > 0) ||
      (Array.isArray(detail.response?.columns) && detail.response.columns.length > 0);
    if (!hasMapping) return reports;

    const targets = reports.filter((r) => r && r.reportFormId);
    if (!targets.length) return reports;

    // 批量入参：ReportFormID 为字符串数组；SectionType 为数字数组（缺失时缺省 1）
    const ids = targets.map((r) => String(r.reportFormId));
    const sectionTypes = targets.map((r) => {
      const n = Number(r.sectionType);
      return Number.isFinite(n) ? n : 1;
    });

    const method = String(detail.request.method || 'POST').toUpperCase();
    const vars = {
      ...ctx.vars,
      medicalRecordNo: ctx.medicalRecordNo,
      patientNo: ctx.medicalRecordNo,
      reportFormIds: ids, // 数组占位符 → 原样注入为 JSON 数组
      sectionTypes, // 数组占位符
      reportFormId: ids.join(','), // 兼容文本占位
      timestamp: Date.now(),
    };

    const url = applyPlaceholders(rawUrl, vars);
    const headers = {};
    for (const [k, v] of Object.entries(detail.request.headers || {})) {
      headers[k] = applyPlaceholders(v, vars);
    }
    let body;
    if (method !== 'GET' && detail.request.payload && Object.keys(detail.request.payload).length) {
      body = JSON.stringify(buildDetailBody(detail.request.payload, vars));
      if (!headers['Content-Type'] && !headers['content-type']) {
        headers['Content-Type'] = 'application/json; charset=utf-8';
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.labQueryTimeoutMs);
    try {
      const resp = await fetch(url, { method, headers, body, signal: controller.signal });
      if (!resp.ok) return reports;
      const data = parseModeJson(await resp.text());
      const items = jsonDetailParser.parse(data, { ...(detail.response || {}), sourceUrl: url });
      if (!Array.isArray(items) || !items.length) return reports;

      // 按行上的 ReportFormID 归类回填
      const byId = new Map();
      for (const it of items) {
        if (!it.reportFormId) continue;
        const key = String(it.reportFormId);
        if (!byId.has(key)) byId.set(key, []);
        byId.get(key).push(it);
      }
      for (const report of reports) {
        const list = report.reportFormId ? byId.get(String(report.reportFormId)) : null;
        if (list && list.length) report.items = list;
      }
    } catch {
      // 明细失败：忽略，items 保持空（不影响列表结果）
    } finally {
      clearTimeout(timer);
    }
    return reports;
  },

  /**
   * 补拉「参考区间」——逐份请求 PreviewReport 的 HTML 结果表。
   *
   * 为什么要多一个请求：明细接口 `ResultMhistory` 实测**不含**参考区间，
   * 参考值只出现在 PreviewReport 返回的 `<table id="normalxsl">` 里（与医生站右侧
   * 「结果」表格同一份数据）。两个接口各司其职：ResultMhistory 出指标与异常标记，
   * PreviewReport 出参考区间，最后由 itemKey/itemName 对齐合并。
   *
   * 策略：只为「已有指标但缺参考区间」的报告补拉，按 limit 截断；
   *       单份失败/超时静默跳过（参考区间属增强信息，绝不影响报告与指标本身）。
   * @param {object} tpl lab-page.http.json
   * @param {Array<object>} reports LabReport[]（items 已回填）
   * @param {{vars?:object}} [ctx]
   * @returns {Promise<Array<object>>}
   */
  async _attachRefRanges(tpl, reports, ctx = {}) {
    const cfg = tpl?.refRange;
    if (!cfg || cfg.enabled === false || !Array.isArray(reports) || reports.length === 0) return reports;

    const rawUrl = cfg.request?.url;
    if (!rawUrl || String(rawUrl).includes('TODO')) return reports;

    const limit = Number(cfg.limit) > 0 ? Number(cfg.limit) : 8;
    const targets = reports
      .filter(
        (r) =>
          r &&
          r.reportFormId &&
          Array.isArray(r.items) &&
          r.items.length > 0 &&
          r.items.some((it) => !it.refRange),
      )
      .slice(0, limit);
    if (!targets.length) return reports;

    // 串行请求：单机部署、并发只会给院内服务器添压力，且份数本来就少
    for (const report of targets) {
      const vars = {
        ...(ctx.vars || {}),
        reportFormId: report.reportFormId,
        sectionNo: report.sectionNo ?? '',
        sectionType: Number(report.sectionType) || 1,
        timestamp: Date.now(),
      };
      const url = applyPlaceholders(rawUrl, vars);
      const headers = {};
      for (const [k, v] of Object.entries(cfg.request.headers || {})) {
        headers[k] = applyPlaceholders(v, vars);
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), config.labQueryTimeoutMs);
      try {
        const resp = await fetch(url, {
          method: String(cfg.request.method || 'GET').toUpperCase(),
          headers,
          signal: controller.signal,
        });
        if (!resp.ok) continue;
        const envelope = parseModeJson(await resp.text());
        // WCF 信封：ResultDataValue 是 HTML 字符串（非 JSON）
        const html =
          envelope && typeof envelope === 'object'
            ? envelope.ResultDataValue ?? envelope.ResultData ?? ''
            : envelope;
        if (typeof html !== 'string' || !html) continue;
        const rows = previewReportParser.parse(html, cfg.response || {});
        previewReportParser.mergeInto(report.items, rows);
      } catch {
        // 参考区间补拉失败：跳过该份，保留已解析的指标
      } finally {
        clearTimeout(timer);
      }
    }
    return reports;
  },
};

/** 尽力解析 JSON 文本（失败返回原文本，交给下游兜底） */
function parseModeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export { buildDetailBody };
export default httpAdapter;
