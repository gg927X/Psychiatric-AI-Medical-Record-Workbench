/**
 * ExtJS 页面交互动作执行器（browser 通道与探测脚本共用）。
 * 职责：把 lab-page.selectors.json 中「外置的动作序列」翻译为 Playwright 操作，实现页面交互的零硬编码。
 * 支持动作类型：fill / fillDate / click / selectTab / waitFor / waitForXhr / sleep / press。
 * 说明：仅做「动作执行」与「XHR 收集」，不负责解析结果；解析交给 domParser / jsonReportParser。
 */
import { config } from '../../config/index.js';
import { AppError, ErrorCode } from '../../utils/errors.js';

/**
 * 替换字符串中的 {{key}} 占位符（支持 medicalRecordNo/startDate/endDate 等）。
 * @param {*} input
 * @param {Record<string, *>} vars
 * @returns {*}
 */
export function applyVars(input, vars) {
  if (typeof input !== 'string') return input;
  return input.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, name) =>
    vars && vars[name] !== undefined && vars[name] !== null ? String(vars[name]) : '',
  );
}

/** Playwright 模块加载 Promise（进程内仅动态导入一次，避免把 ~1s 的 import 成本算进请求） */
let chromiumModulePromise = null;

/** 动态加载 Playwright Chromium（未安装时给出明确指引；结果进程内缓存） */
export async function loadChromium() {
  if (!chromiumModulePromise) {
    chromiumModulePromise = import('playwright')
      .then((pw) => pw.chromium)
      .catch((err) => {
        chromiumModulePromise = null; // 允许下次重试
        throw new AppError(
          ErrorCode.LAB_PAGE_UNREACHABLE,
          `Playwright 未安装：请在 server 目录执行 npm i playwright && npx playwright install chromium（${err?.message || 'import 失败'}）`,
          502,
        );
      });
  }
  return chromiumModulePromise;
}

/** 预热 Playwright 模块（供服务启动时后台调用，令 browser 通道首次请求无需承担 import 成本） */
export function warmUpChromium() {
  return loadChromium()
    .then(() => true)
    .catch(() => false);
}

/**
 * 启动浏览器：优先使用配置的 LAB_BROWSER_CHANNEL；未配置时依次回退到自带 Chromium / 系统 Chrome / Edge。
 * @param {import('playwright').BrowserType} chromium
 * @param {{headless?:boolean, channel?:string}} [opts]
 * @returns {Promise<import('playwright').Browser>}
 */
export async function launchBrowser(chromium, opts = {}) {
  const headless = opts.headless ?? config.labHeadless;
  const channel = opts.channel ?? config.labBrowserChannel;
  const candidates = channel
    ? [{ channel }, { channel: 'chrome' }, { channel: 'msedge' }, {}]
    : [{}, { channel: 'chrome' }, { channel: 'msedge' }];
  let lastError = null;
  for (const extra of candidates) {
    try {
      return await chromium.launch({ headless, ...extra });
    } catch (err) {
      lastError = err;
    }
  }
  throw new AppError(
    ErrorCode.LAB_PAGE_UNREACHABLE,
    `无法启动浏览器：${lastError?.message || '未知错误'}（可设置 LAB_BROWSER_CHANNEL=chrome|msedge 复用系统浏览器）`,
    502,
  );
}

/**
 * 建立 XHR/接口响应追踪器：收集匹配 captureAll 的响应体，供后续解析。
 * @param {import('playwright').Page} page
 * @param {string} [captureAll] 只需包含即记录的子串（如 'ServiceWCF'）；空则记录全部
 * @returns {{records:object[], last:(pattern?:string)=>object|null, waitFor:(pattern:string, timeoutMs:number)=>Promise<object|null>}}
 */
export function createXhrTracker(page, captureAll = '') {
  const records = [];
  page.on('response', async (resp) => {
    const url = resp.url();
    if (captureAll && !url.includes(captureAll)) return;
    let body = null;
    try {
      body = await resp.text();
    } catch {
      body = null;
    }
    records.push({
      url,
      status: resp.status(),
      contentType: resp.headers()['content-type'] || null,
      body,
    });
  });

  const match = (pattern) => {
    for (let i = records.length - 1; i >= 0; i -= 1) {
      if (!pattern || records[i].url.includes(pattern)) return records[i];
    }
    return null;
  };

  return {
    records,
    last: (pattern) => match(pattern),
    async waitFor(pattern, timeoutMs) {
      const found = match(pattern);
      if (found) return found;
      const deadline = Date.now() + (timeoutMs || config.labQueryTimeoutMs);
      while (Date.now() < deadline) {
        // eslint-disable-next-line no-await-in-loop
        await page.waitForTimeout(100);
        const hit = match(pattern);
        if (hit) return hit;
      }
      return null;
    },
  };
}

/** 点击元素：优先原生点击，失败后回退 DOM click（兼容 ExtJS 按钮） */
async function clickEl(page, selector) {
  if (!selector) return;
  try {
    await page.click(selector, { timeout: 5000 });
    return;
  } catch {
    /* 回退 DOM 点击 */
  }
  await page
    .evaluate((sel) => {
      const el = document.querySelector(sel);
      if (el) el.click();
    }, selector)
    .catch(() => {});
}

/**
 * 填入普通文本字段。
 * strategy：
 *  - 'extSetValue' | 'auto'（默认）：优先用 ExtJS 组件 setValue（按 el 的 name/组件 id 定位），失败回退 DOM 赋值 + input/change 事件；
 *  - 'native'：Playwright page.fill；
 *  - 'type' | 'clickThenType'：点击后逐字符键入（模拟真实录入）。
 * @returns {Promise<string>} 执行结果标记（ext/dom/native/type），便于诊断
 */
async function fillField(page, selector, value, strategy) {
  if (!selector) return 'no-selector';
  const s = String(strategy || 'auto').toLowerCase();
  const val = value === undefined || value === null ? '' : String(value);
  if (s === 'native') {
    await page.fill(selector, val);
    return 'native';
  }
  if (s === 'type' || s === 'clickthentype') {
    await page.click(selector, { timeout: 5000 }).catch(() => {});
    await page.fill(selector, '').catch(() => {});
    await page.keyboard.type(val, { delay: 30 });
    return 'type';
  }
  return page.evaluate(
    ({ sel, v }) => {
      const el = document.querySelector(sel);
      if (!el) return 'no-el';
      try {
        if (typeof Ext !== 'undefined') {
          let cmp = null;
          if (el.id && el.id.endsWith('-inputEl')) cmp = Ext.getCmp(el.id.slice(0, -'-inputEl'.length));
          if (!cmp && el.getAttribute && el.getAttribute('name')) {
            const byName = Ext.ComponentQuery.query(`[name=${el.getAttribute('name')}]`);
            if (byName && byName.length) cmp = byName[0];
          }
          if (cmp && typeof cmp.setValue === 'function') {
            cmp.setValue(v);
            return 'ext';
          }
        }
      } catch {
        /* 回退 DOM */
      }
      el.focus();
      el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return 'dom';
    },
    { sel: selector, v: val },
  );
}

/**
 * 填入日期字段（ExtJS datefield）：优先组件 setValue(Date)，回退 DOM 赋值 Y-m-d。
 * @returns {Promise<string>} 执行结果标记
 */
async function fillDate(page, selector, value) {
  if (!selector) return 'no-selector';
  const val = value === undefined || value === null ? '' : String(value);
  return page.evaluate(
    ({ sel, v }) => {
      const el = document.querySelector(sel);
      const cmpId = el && el.id && el.id.endsWith('-inputEl') ? el.id.slice(0, -'-inputEl'.length) : null;
      try {
        if (typeof Ext !== 'undefined' && cmpId) {
          const cmp = Ext.getCmp(cmpId);
          if (cmp && typeof cmp.setValue === 'function') {
            const m = String(v).match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
            if (m) {
              cmp.setValue(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
              return 'ext-date';
            }
          }
        }
      } catch {
        /* 回退 DOM */
      }
      if (el) {
        el.focus();
        el.value = v;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return 'dom-date';
      }
      return 'no-el';
    },
    { sel: selector, v: val },
  );
}

/**
 * 执行一段外置动作序列。
 * @param {{page:import('playwright').Page, xhr:object}} ctx
 * @param {Array<{type:string,[k:string]:*}>} actions
 * @param {Record<string,*>} vars 占位符变量
 * @param {{timeoutMs?:number, capturePattern?:string}} [options]
 * @returns {Promise<{executed:Array<{type:string,result?:string}>}>}
 */
export async function runQueryActions(ctx, actions, vars, options = {}) {
  const timeout = options.timeoutMs || config.labQueryTimeoutMs;
  const capturePattern = options.capturePattern;
  const executed = [];

  for (const raw of actions || []) {
    if (!raw || !raw.type) continue;
    const type = String(raw.type).toLowerCase();
    const selector = raw.selector ? applyVars(raw.selector, vars) : undefined;
    const value = raw.value !== undefined ? applyVars(String(raw.value), vars) : undefined;
    let result;

    switch (type) {
      case 'waitfor':
        await ctx.page
          .waitForSelector(selector, { timeout: raw.timeoutMs || timeout, state: raw.state || 'visible' })
          .catch(() => {});
        result = 'ok';
        break;
      case 'sleep':
        await ctx.page.waitForTimeout(raw.ms || 300);
        result = 'ok';
        break;
      case 'fill':
        result = await fillField(ctx.page, selector, value, raw.strategy);
        break;
      case 'filldate':
        result = await fillDate(ctx.page, selector, value);
        break;
      case 'click':
      case 'selecttab':
        await clickEl(ctx.page, selector);
        result = 'ok';
        break;
      case 'press':
        await ctx.page.keyboard.press(raw.key || 'Enter');
        result = 'ok';
        break;
      case 'waitforxhr': {
        const hit = await ctx.xhr.waitFor(raw.urlPattern || capturePattern, raw.timeoutMs || timeout);
        result = hit ? 'hit' : 'timeout';
        break;
      }
      default:
        result = `skip:${type}`;
        break;
    }
    executed.push({ type, selector, result });
  }

  return { executed };
}

export default { applyVars, loadChromium, launchBrowser, createXhrTracker, runQueryActions };
