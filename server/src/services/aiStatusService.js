/**
 * AI（DeepSeek）官方服务状态订阅服务。
 *
 * 数据来源：`https://status.deepseek.com/feed.atom`（官方 Statuspage 的 Atom 订阅）。
 * 每条 `<entry>` 是一起事件，正文里带 `Status:`（resolved / investigating / identified / monitoring）
 * 与 `Affected components:`。**没有「当前总状态」字段**，所以「是否异常」只能由「最近一起未恢复的事件」推断。
 *
 * 判定规则（写死在此，避免各处口径不一）：
 *   - 只看最近 48 小时内更新、且 Status 不是 `resolved` 的事件；
 *   - `investigating` / `identified` → `outage`（服务不可用或大面积异常）；
 *   - `monitoring` / `update` / 其他未恢复词 → `degraded`（官方仍在处理，可能抖动）；
 *   - 没有进行中的事件 → `operational`；
 *   - 抓不到订阅 → `unknown`，**且绝不阻断业务**（fail-open）：
 *     院内网络若访问不了 status.deepseek.com，不能因此让医生用不了 AI。
 *
 * 缓存策略：进程内缓存（默认 60s），避免每次点按钮都打官方站点；
 * 抓取失败时保留上一次结果最多 10 分钟并标记 `stale`（宁可继续拦住，也不要在事故期间放开），
 * 超过 10 分钟则降级为 `unknown`（放开）。
 */
import * as cheerio from 'cheerio';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';

/** 状态等级（前端按 level 决定配色与文案） */
export const AI_LEVEL = {
  OPERATIONAL: 'operational',
  DEGRADED: 'degraded',
  OUTAGE: 'outage',
  UNKNOWN: 'unknown',
};

/** Status 词 → 等级 + 中文标签 */
const STATUS_MAP = {
  resolved: { level: AI_LEVEL.OPERATIONAL, zh: '已恢复' },
  monitoring: { level: AI_LEVEL.DEGRADED, zh: '观察中' },
  update: { level: AI_LEVEL.DEGRADED, zh: '进展更新' },
  identified: { level: AI_LEVEL.OUTAGE, zh: '已定位' },
  investigating: { level: AI_LEVEL.OUTAGE, zh: '排查中' },
};

/** 只有这个时间窗内未恢复的事件才算「进行中」——更早的未恢复事件多半是官方漏更状态 */
const ACTIVE_WINDOW_MS = 48 * 60 * 60 * 1000;
/** 抓取失败后，上一次结果最多继续生效多久 */
const STALE_KEEP_MS = 10 * 60 * 1000;
/** 抓取失败时的负缓存时长上限（避免离线状态下每次请求都去撞超时） */
const NEGATIVE_TTL_MAX_MS = 30 * 1000;

/**
 * 缓存对象。
 * `lastAttemptAt` 与 `at` 分开：失败时只推进 lastAttemptAt（用于负缓存），
 * 不推进 at（at 表示「这份 payload 是哪次成功抓取的」）。
 * @type {{ at: number, lastAttemptAt: number, payload: object } | null}
 */
let cache = null;
/** 进行中的抓取（并发去重：多个 AI 按钮同时点，只发一次请求） */
let inflight = null;
/** 上一次写日志的等级，避免每个请求都刷一条 warn */
let lastLoggedLevel = null;

/** 只解一层 HTML 实体（summary 若被整体转义，先还原成标签再走文本提取） */
function decodeEntitiesOnce(s) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** 把 HTML 片段转成纯文本（按段落分行；前端禁止 innerHTML，直接展示这段文本） */
function htmlToText(html) {
  if (!html) return '';
  // 官方 feed 目前是未转义的内联 HTML；若将来改成实体转义（&lt;p&gt;），这里兜一层，
  // 否则 Status 行取不到 → 会被误判成「官方正常」，属于最危险的失败方向
  let source = html;
  if (!/<[a-z!/]/i.test(source) && source.includes('&lt;')) source = decodeEntitiesOnce(source);
  const $ = cheerio.load(`<div id="__root">${source}</div>`);
  const blocks = [];
  $('#__root')
    .find('p, li')
    .each((_, el) => {
      const t = $(el).text().replace(/\s+/g, ' ').trim();
      if (t) blocks.push(t);
    });
  if (!blocks.length) {
    const t = $('#__root').text().replace(/\s+/g, ' ').trim();
    if (t) blocks.push(t);
  }
  return blocks.join('\n');
}

/**
 * 解析 Atom 文本。
 * 导出为纯函数便于单测（不依赖网络）。
 * @param {string} xml Atom 原文
 * @returns {{ provider: string, level: string, blocked: boolean, message: string,
 *   statusRaw: string, statusText: string,
 *   incident: null | { title: string, body: string, affectedComponents: string[],
 *     updatedAt: string, link: string },
 *   checkedAt: string }}
 */
export function parseFeed(xml) {
  const $ = cheerio.load(xml, { xmlMode: true });
  const entries = [];

  $('entry').each((_, el) => {
    const $el = $(el);
    const title = $el.find('title').first().text().replace(/\s+/g, ' ').trim();
    const updatedRaw = $el.find('updated').first().text().trim();
    const updatedMs = Date.parse(updatedRaw);
    let link = '';
    $el.find('link').each((__, l) => {
      const href = $(l).attr('href');
      if (!link && href) link = href;
    });
    const summaryHtml = $el.find('summary').first().html() || $el.find('content').first().html() || '';
    const text = htmlToText(summaryHtml);

    const statusMatch = text.match(/Status:\s*([A-Za-z]+)/i);
    const statusRaw = statusMatch ? statusMatch[1].toLowerCase() : '';
    const compMatch = text.match(/(?:Affected components|受影响[^\n:：]*)\s*[:：]\s*([^\n]+)/i);
    const affectedComponents = compMatch
      ? compMatch[1]
          .split(/[,，、]/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

    // 正文去掉 Status / 受影响组件两行（它们已经结构化返回，避免前端重复展示）
    const body = text
      .split('\n')
      .filter((line) => {
        const l = line.trim();
        return l && !/^Status:/i.test(l) && !/^(Affected components|受影响)/i.test(l);
      })
      .join('\n');

    entries.push({
      title,
      updatedMs: Number.isFinite(updatedMs) ? updatedMs : 0,
      updatedAt: updatedRaw,
      link,
      statusRaw,
      body,
      affectedComponents,
    });
  });

  entries.sort((a, b) => b.updatedMs - a.updatedMs);
  const now = Date.now();

  // 防御：有 entry 但一条都取不到 Status（官方改版 / 解析失效）→ 绝不能报「正常」，
  // 这是最危险的失败方向；降级为 unknown 并说明原因，由前端 fail-open 放行。
  if (entries.length && !entries.some((e) => e.statusRaw)) {
    return {
      provider: 'deepseek',
      level: AI_LEVEL.UNKNOWN,
      blocked: false,
      message: '已获取官方通告但格式无法解析，AI 功能仍可正常尝试',
      statusRaw: '',
      statusText: '',
      incident: null,
      degradeReason: '官方通告缺少 Status 字段（可能已改版）',
      checkedAt: new Date(now).toISOString(),
    };
  }

  // 窗口内最近的「未恢复」事件即为进行中事件
  const active = entries.find(
    (e) => e.updatedMs >= now - ACTIVE_WINDOW_MS && e.statusRaw && e.statusRaw !== 'resolved',
  );

  if (!active) {
    return {
      provider: 'deepseek',
      level: AI_LEVEL.OPERATIONAL,
      blocked: false,
      message: 'DeepSeek 官方服务运行正常',
      statusRaw: 'resolved',
      statusText: '已恢复',
      incident: null,
      checkedAt: new Date(now).toISOString(),
    };
  }

  const mapped = STATUS_MAP[active.statusRaw] || { level: AI_LEVEL.DEGRADED, zh: '处理中' };
  const level = mapped.level;
  return {
    provider: 'deepseek',
    level,
    blocked: level === AI_LEVEL.OUTAGE || level === AI_LEVEL.DEGRADED,
    message:
      level === AI_LEVEL.OUTAGE
        ? `DeepSeek 官方服务异常（${mapped.zh}）：${active.title}`
        : `DeepSeek 官方服务波动（${mapped.zh}）：${active.title}`,
    statusRaw: active.statusRaw,
    statusText: mapped.zh,
    incident: {
      title: active.title,
      body: active.body,
      affectedComponents: active.affectedComponents,
      updatedAt: active.updatedAt,
      link: active.link,
    },
    checkedAt: new Date(now).toISOString(),
  };
}

/** 抓取订阅原文（超时由配置控制） */
async function fetchFeed() {
  const res = await fetch(config.aiStatusFeedUrl, {
    headers: {
      accept: 'application/atom+xml, application/xml, text/xml, */*',
      'user-agent': 'psych-medrecord-assistant/1.0 (AI status monitor)',
    },
    signal: AbortSignal.timeout(config.aiStatusTimeoutMs),
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`状态源返回 HTTP ${res.status}`);
  return res.text();
}

/** 抓取失败时的降级 payload（fail-open：blocked 恒为 false） */
function unknownPayload(reason) {
  return {
    provider: 'deepseek',
    level: AI_LEVEL.UNKNOWN,
    blocked: false,
    message: '无法获取 DeepSeek 官方服务状态，AI 功能仍可正常尝试',
    statusRaw: '',
    statusText: '',
    incident: null,
    degradeReason: reason,
    checkedAt: new Date().toISOString(),
  };
}

/** 真正执行一次抓取并按需落缓存 */
async function refresh() {
  const now = Date.now();
  try {
    const xml = await fetchFeed();
    const parsed = parseFeed(xml);
    const payload = {
      ...parsed,
      feedUrl: config.aiStatusFeedUrl,
      fetchedAt: new Date(now).toISOString(),
      stale: false,
      degradeReason: '',
    };
    cache = { at: now, lastAttemptAt: now, payload };
    if (parsed.level !== lastLoggedLevel) {
      lastLoggedLevel = parsed.level;
      if (parsed.level === AI_LEVEL.OPERATIONAL) logger.info('[ai-status] DeepSeek 官方服务运行正常');
      else logger.warn(`[ai-status] ${parsed.message}`);
    }
    return payload;
  } catch (err) {
    const reason =
      err?.name === 'TimeoutError' || err?.name === 'AbortError'
        ? `状态源响应超时（上限 ${config.aiStatusTimeoutMs}ms）`
        : err?.message || '状态源不可达';
    if (lastLoggedLevel !== 'error') {
      lastLoggedLevel = 'error';
      logger.warn(`[ai-status] 拉取官方状态失败：${reason}`);
    }
    const negativeTtl = Math.min(config.aiStatusTtlMs, NEGATIVE_TTL_MAX_MS);
    if (cache && now - cache.at < STALE_KEEP_MS) {
      // 上一次成功结果仍在保鲜期：继续沿用（标 stale），避免事故期间因网络抖动放开拦截
      const payload = { ...cache.payload, stale: true, degradeReason: reason };
      cache = { at: cache.at, lastAttemptAt: now - config.aiStatusTtlMs + negativeTtl, payload };
      return payload;
    }
    const payload = {
      ...unknownPayload(reason),
      feedUrl: config.aiStatusFeedUrl,
      fetchedAt: new Date(now).toISOString(),
      stale: false,
    };
    cache = { at: 0, lastAttemptAt: now - config.aiStatusTtlMs + negativeTtl, payload };
    return payload;
  }
}

/**
 * 取当前状态（带缓存与并发去重）。
 * @param {{ refresh?: boolean }} [opts] refresh=true 时绕过缓存（给前端「重新检查」用）
 */
export async function getStatus(opts = {}) {
  if (!config.aiStatusEnabled) {
    return {
      provider: 'deepseek',
      level: AI_LEVEL.UNKNOWN,
      blocked: false,
      message: 'AI 服务状态订阅已关闭（AI_STATUS_ENABLED=0）',
      statusRaw: '',
      statusText: '',
      incident: null,
      feedUrl: '',
      fetchedAt: null,
      stale: false,
      degradeReason: '',
      enabled: false,
      checkedAt: new Date().toISOString(),
    };
  }

  const now = Date.now();
  const fresh = cache && now - cache.lastAttemptAt < config.aiStatusTtlMs;
  if (!opts.refresh && fresh) return { ...cache.payload, enabled: true };
  if (inflight) return inflight;

  inflight = refresh()
    .then((payload) => ({ ...payload, enabled: true }))
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** 仅供测试/诊断：清空进程内缓存 */
export function clearStatusCache() {
  cache = null;
  inflight = null;
  lastLoggedLevel = null;
}

export const aiStatusService = { getStatus, parseFeed, clearStatusCache, AI_LEVEL };
export default aiStatusService;
