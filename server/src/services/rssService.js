/**
 * RSS / Atom 订阅服务。
 *
 * 安全边界（当前 Demo）：
 *  - 用户不能提交订阅 URL，只能订阅管理员维护的服务器源；
 *  - 管理员源允许 http/https 或本站相对路径；
 *  - 前端只展示纯文本摘要，不执行订阅源 HTML；
 *  - 单次抓取限制大小与超时，定时后台刷新。
 */
import fxp from '../../vendor/fast-xml-parser/src/fxp.js';
import { getDb } from '../db/connection.js';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';
import { AppError, ErrorCode } from '../utils/errors.js';

const FETCH_TIMEOUT_MS = 10000;
const MAX_FEED_BYTES = 2 * 1024 * 1024;
const MAX_ITEMS_PER_REFRESH = 100;
const SUMMARY_MAX = 800;
const xmlParser = new fxp.XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  trimValues: true,
  parseTagValue: false,
});

function toArray(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function textOf(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (typeof value === 'object') {
    if (typeof value['#text'] === 'string') return value['#text'];
    if (typeof value._ === 'string') return value._;
  }
  return '';
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

/** 部分 RSS 会把 CDATA 作为转义文本返回，先拆掉 CDATA 包装再处理 */
function cleanText(value) {
  return decodeEntities(textOf(value))
    .trim()
    .replace(/^<!\[CDATA\[/i, '')
    .replace(/\]\]>$/i, '')
    .trim();
}

function summaryText(value) {
  const raw = cleanText(value);
  const plain = raw.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ');
  return plain.replace(/\s+/g, ' ').trim().slice(0, SUMMARY_MAX);
}

function itemLink(item) {
  const link = item.link;
  if (typeof link === 'string') return cleanText(link);
  const links = toArray(link);
  const alternate = links.find((entry) => {
    if (!entry || typeof entry !== 'object') return false;
    return !entry['@_rel'] || entry['@_rel'] === 'alternate';
  });
  if (alternate && alternate['@_href']) return cleanText(alternate['@_href']);
  if (typeof item.guid === 'object' && item.guid['@_isPermaLink'] !== 'false') return cleanText(item.guid);
  return cleanText(item.guid) || cleanText(item.id) || '';
}

function parseFeed(xml, source) {
  const doc = xmlParser.parse(xml);
  const rss = doc.rss?.channel;
  const atom = doc.feed;
  const rdf = doc['rdf:RDF'];
  const rawItems = rss?.item || atom?.entry || rdf?.item || [];
  return toArray(rawItems)
    .slice(0, MAX_ITEMS_PER_REFRESH)
    .map((item, index) => {
      const title = summaryText(item.title) || '(无标题)';
      const link = itemLink(item);
      const guid = String(cleanText(item.guid) || cleanText(item.id) || link || `${title}-${index}`);
      const publishedRaw =
        cleanText(item.pubDate) ||
        cleanText(item.published) ||
        cleanText(item.updated) ||
        cleanText(item['dc:date']) ||
        cleanText(item.date);
      const published = normalizeDate(publishedRaw);
      const summary =
        summaryText(item.description) ||
        summaryText(item.summary) ||
        summaryText(item.content) ||
        summaryText(item['content:encoded']) ||
        '';
      return { guid, title, link, summary, publishedAt: published };
    })
    .filter((item) => item.guid && item.title);
}

function normalizeDate(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function attrOf(node, name) {
  if (!node || typeof node !== 'object') return '';
  const key = Object.keys(node).find(
    (item) => item.startsWith('@_') && item.slice(2).toLowerCase() === name.toLowerCase(),
  );
  return key ? cleanText(node[key]) : '';
}

/** 递归收集 OPML 的 outline；分类取最近一级有名称的分组。 */
function collectOpmlOutlines(outlines, parentCategory, result) {
  for (const node of toArray(outlines)) {
    if (!node || typeof node !== 'object') continue;
    const name = cleanText(attrOf(node, 'title') || attrOf(node, 'text'));
    const xmlUrl = cleanText(attrOf(node, 'xmlUrl'));
    const category = cleanText(attrOf(node, 'category')) || parentCategory;
    if (xmlUrl) {
      result.push({
        name: name || `订阅源 ${result.length + 1}`,
        url: xmlUrl,
        category: category || 'OPML 导入',
      });
    }
    if (node.outline) collectOpmlOutlines(node.outline, name || parentCategory, result);
  }
}

function resolveSourceUrl(url) {
  const value = String(url || '').trim();
  if (/^https?:\/\//i.test(value)) return value;
  if (value.startsWith('/')) return `http://127.0.0.1:${config.port}${value}`;
  throw new AppError(ErrorCode.INVALID_PARAM, '订阅源地址只支持 http/https 或本站相对路径', 400);
}

async function fetchFeed(source) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(resolveSourceUrl(source.url), {
      signal: controller.signal,
      headers: {
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5',
        'User-Agent': 'AIsite-RSS/1.0',
      },
      redirect: 'follow',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > MAX_FEED_BYTES) throw new Error(`订阅源过大（${buffer.length} 字节）`);
    return buffer.toString('utf8');
  } finally {
    clearTimeout(timer);
  }
}

function upsertItems(sourceId, items) {
  const db = getDb();
  const insert = db.prepare(
    `INSERT INTO rss_items (source_id, guid, title, link, summary, published_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(source_id, guid) DO UPDATE SET
       title = excluded.title, link = excluded.link, summary = excluded.summary,
       published_at = excluded.published_at`,
  );
  const tx = db.transaction(() => {
    for (const item of items) {
      insert.run(sourceId, item.guid, item.title, item.link || null, item.summary, item.publishedAt);
    }
  });
  tx();
}

function markSource(sourceId, error) {
  const db = getDb();
  if (error) {
    db.prepare(
      "UPDATE rss_sources SET last_fetch_at = datetime('now','localtime'), last_error = ?, updated_at = datetime('now','localtime') WHERE id = ?",
    ).run(String(error).slice(0, 500), sourceId);
  } else {
    db.prepare(
      "UPDATE rss_sources SET last_fetch_at = datetime('now','localtime'), last_error = NULL, updated_at = datetime('now','localtime') WHERE id = ?",
    ).run(sourceId);
  }
}

export const rssService = {
  ensureDefaultSources() {
    const db = getDb();
    const count = db.prepare('SELECT COUNT(*) AS c FROM rss_sources').get().c;
    if (count > 0) return;
    db.prepare(
      "INSERT INTO rss_sources (name, url, category, enabled, sort_order) VALUES (?, ?, ?, 1, 0)",
    ).run('系统示例资讯', '/api/public/rss-demo.xml', '示例');
    logger.info('[rss] 已创建默认示例订阅源');
  },

  listAdminSources() {
    return getDb()
      .prepare(
        `SELECT s.*,
           (SELECT COUNT(*) FROM rss_items i WHERE i.source_id = s.id) AS item_count
         FROM rss_sources s
         ORDER BY s.sort_order ASC, s.id ASC`,
      )
      .all()
      .map((row) => ({
        id: row.id,
        name: row.name,
        url: row.url,
        category: row.category,
        enabled: Boolean(row.enabled),
        sortOrder: row.sort_order,
        itemCount: row.item_count,
        lastFetchAt: row.last_fetch_at,
        lastError: row.last_error,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));
  },

  createSource(dto) {
    const name = String(dto.name || '').trim();
    const url = String(dto.url || '').trim();
    const category = String(dto.category || '综合').trim() || '综合';
    if (!name || !url) throw new AppError(ErrorCode.INVALID_PARAM, '名称和订阅地址不能为空', 400);
    resolveSourceUrl(url);
    const info = getDb()
      .prepare(
        'INSERT INTO rss_sources (name, url, category, enabled, sort_order) VALUES (?, ?, ?, ?, ?)',
      )
      .run(name, url, category, dto.enabled === false ? 0 : 1, Number(dto.sortOrder) || 0);
    return this.listAdminSources().find((source) => source.id === Number(info.lastInsertRowid));
  },

  /** 导入 OPML：管理员上传文件，批量创建订阅源；重复 URL 自动跳过。 */
  importOpml(buffer) {
    let doc;
    try {
      doc = xmlParser.parse(Buffer.from(buffer).toString('utf8'));
    } catch {
      throw new AppError(ErrorCode.INVALID_PARAM, 'OPML 文件解析失败，请确认文件格式', 400);
    }
    const body = doc?.opml?.body || doc?.OPML?.body || doc?.body;
    if (!body?.outline) {
      throw new AppError(ErrorCode.INVALID_PARAM, 'OPML 文件中没有找到 outline 订阅列表', 400);
    }

    const collected = [];
    collectOpmlOutlines(body.outline, '', collected);
    const total = collected.length;
    if (total > 300) {
      throw new AppError(ErrorCode.INVALID_PARAM, '单次最多导入 300 个订阅源', 400);
    }

    const db = getDb();
    const existingUrls = new Set(
      db.prepare('SELECT url FROM rss_sources').all().map((row) => String(row.url).trim()),
    );
    const seenInFile = new Set();
    const nextSort = (db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS n FROM rss_sources').get().n || 0) + 1;
    let imported = 0;
    let duplicates = 0;
    let invalid = 0;

    const insert = db.prepare(
      'INSERT INTO rss_sources (name, url, category, enabled, sort_order) VALUES (?, ?, ?, 1, ?)',
    );
    const tx = db.transaction(() => {
      for (const feed of collected) {
        const url = String(feed.url || '').trim();
        if (!/^https?:\/\//i.test(url)) {
          invalid += 1;
          continue;
        }
        if (existingUrls.has(url) || seenInFile.has(url)) {
          duplicates += 1;
          continue;
        }
        seenInFile.add(url);
        insert.run(
          String(feed.name || '未命名订阅源').trim().slice(0, 80),
          url,
          String(feed.category || 'OPML 导入').trim().slice(0, 40) || 'OPML 导入',
          nextSort + imported,
        );
        imported += 1;
      }
    });
    tx();
    return {
      total,
      imported,
      duplicates,
      invalid,
      sources: this.listAdminSources(),
    };
  },

  updateSource(id, dto) {
    const existing = getDb().prepare('SELECT * FROM rss_sources WHERE id = ?').get(id);
    if (!existing) throw new AppError(ErrorCode.RSS_SOURCE_NOT_FOUND, '订阅源不存在', 404);
    const name = dto.name !== undefined ? String(dto.name).trim() : existing.name;
    const url = dto.url !== undefined ? String(dto.url).trim() : existing.url;
    const category = dto.category !== undefined ? String(dto.category).trim() || '综合' : existing.category;
    if (!name || !url) throw new AppError(ErrorCode.INVALID_PARAM, '名称和订阅地址不能为空', 400);
    resolveSourceUrl(url);
    getDb()
      .prepare(
        `UPDATE rss_sources SET name = ?, url = ?, category = ?, enabled = ?, sort_order = ?,
           updated_at = datetime('now','localtime') WHERE id = ?`,
      )
      .run(
        name,
        url,
        category,
        dto.enabled === undefined ? existing.enabled : dto.enabled ? 1 : 0,
        dto.sortOrder === undefined ? existing.sort_order : Number(dto.sortOrder) || 0,
        id,
      );
    return this.listAdminSources().find((source) => source.id === Number(id));
  },

  removeSource(id) {
    const info = getDb().prepare('DELETE FROM rss_sources WHERE id = ?').run(id);
    if (!info.changes) throw new AppError(ErrorCode.RSS_SOURCE_NOT_FOUND, '订阅源不存在', 404);
  },

  async refreshSource(id) {
    const source = getDb().prepare('SELECT * FROM rss_sources WHERE id = ?').get(id);
    if (!source) throw new AppError(ErrorCode.RSS_SOURCE_NOT_FOUND, '订阅源不存在', 404);
    try {
      const xml = await fetchFeed(source);
      const items = parseFeed(xml, source);
      upsertItems(source.id, items);
      markSource(source.id, null);
      logger.info(`[rss] ${source.name} 刷新完成，${items.length} 条`);
      return { sourceId: source.id, count: items.length };
    } catch (err) {
      markSource(source.id, err?.message || err);
      logger.warn(`[rss] ${source.name} 刷新失败：${err?.message || err}`);
      throw err;
    }
  },

  async refreshAll() {
    const sources = getDb().prepare('SELECT id, name FROM rss_sources WHERE enabled = 1 ORDER BY sort_order, id').all();
    const results = [];
    for (const source of sources) {
      try {
        results.push(await this.refreshSource(source.id));
      } catch (err) {
        results.push({ sourceId: source.id, error: err?.message || String(err) });
      }
    }
    return results;
  },

  listUserSources(userId) {
    return getDb()
      .prepare(
        `SELECT s.*,
           EXISTS(SELECT 1 FROM rss_user_subscriptions sub WHERE sub.user_id = ? AND sub.source_id = s.id) AS subscribed,
           (SELECT COUNT(*) FROM rss_items i
             LEFT JOIN rss_user_item_states st ON st.item_id = i.id AND st.user_id = ?
             WHERE i.source_id = s.id AND st.read_at IS NULL) AS unread_count
         FROM rss_sources s
         WHERE s.enabled = 1
         ORDER BY s.sort_order ASC, s.id ASC`,
      )
      .all(userId, userId)
      .map((row) => ({
        id: row.id,
        name: row.name,
        category: row.category,
        subscribed: Boolean(row.subscribed),
        unreadCount: Number(row.unread_count) || 0,
        lastFetchAt: row.last_fetch_at,
        lastError: row.last_error,
      }));
  },

  setSubscriptions(userId, sourceIds) {
    const ids = [...new Set((sourceIds || []).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0))];
    const db = getDb();
    const validIds = new Set(
      db.prepare('SELECT id FROM rss_sources WHERE enabled = 1').all().map((row) => row.id),
    );
    const tx = db.transaction(() => {
      db.prepare('DELETE FROM rss_user_subscriptions WHERE user_id = ?').run(userId);
      const insert = db.prepare('INSERT INTO rss_user_subscriptions (user_id, source_id) VALUES (?, ?)');
      for (const id of ids) if (validIds.has(id)) insert.run(userId, id);
    });
    tx();
    return this.listUserSources(userId);
  },

  listItems(userId, { sourceIds = [], unreadOnly = false, favoriteOnly = false, category = '' } = {}) {
    const subscribed = getDb()
      .prepare('SELECT source_id FROM rss_user_subscriptions WHERE user_id = ?')
      .all(userId)
      .map((row) => row.source_id);
    if (!subscribed.length) return [];
    const filterIds = sourceIds.length ? sourceIds.filter((id) => subscribed.includes(id)) : subscribed;
    if (!filterIds.length) return [];

    const placeholders = filterIds.map(() => '?').join(',');
    const conditions = [`i.source_id IN (${placeholders})`];
    const params = [userId, ...filterIds];
    if (unreadOnly) conditions.push('st.read_at IS NULL');
    if (favoriteOnly) conditions.push('st.favorite_at IS NOT NULL');
    if (category) {
      conditions.push('s.category = ?');
      params.push(category);
    }
    params.push(200);
    const rows = getDb()
      .prepare(
        `SELECT i.*, s.name AS source_name, s.category,
           st.read_at, st.favorite_at
         FROM rss_items i
         JOIN rss_sources s ON s.id = i.source_id
         LEFT JOIN rss_user_item_states st ON st.item_id = i.id AND st.user_id = ?
         WHERE ${conditions.join(' AND ')}
         ORDER BY COALESCE(i.published_at, i.created_at) DESC, i.id DESC
         LIMIT ?`,
      )
      .all(...params);
    return rows.map((row) => ({
      id: row.id,
      sourceId: row.source_id,
      sourceName: row.source_name,
      category: row.category,
      title: row.title,
      link: row.link,
      summary: row.summary,
      publishedAt: row.published_at,
      read: Boolean(row.read_at),
      favorite: Boolean(row.favorite_at),
    }));
  },

  markRead(userId, itemId, read = true) {
    this.assertSubscribedItem(userId, itemId);
    getDb()
      .prepare(
        `INSERT INTO rss_user_item_states (user_id, item_id, read_at)
         VALUES (?, ?, ${read ? "datetime('now','localtime')" : 'NULL'})
         ON CONFLICT(user_id, item_id) DO UPDATE SET read_at = ${read ? "datetime('now','localtime')" : 'NULL'}`,
      )
      .run(userId, itemId);
  },

  setFavorite(userId, itemId, favorite) {
    this.assertSubscribedItem(userId, itemId);
    getDb()
      .prepare(
        `INSERT INTO rss_user_item_states (user_id, item_id, favorite_at)
         VALUES (?, ?, ${favorite ? "datetime('now','localtime')" : 'NULL'})
         ON CONFLICT(user_id, item_id) DO UPDATE SET favorite_at = ${favorite ? "datetime('now','localtime')" : 'NULL'}`,
      )
      .run(userId, itemId);
  },

  assertSubscribedItem(userId, itemId) {
    const row = getDb()
      .prepare(
        `SELECT i.id FROM rss_items i
          JOIN rss_user_subscriptions sub ON sub.source_id = i.source_id AND sub.user_id = ?
          WHERE i.id = ?`,
      )
      .get(userId, itemId);
    if (!row) throw new AppError(ErrorCode.RSS_ITEM_NOT_FOUND, '订阅内容不存在或未订阅', 404);
  },

  startScheduler() {
    if (this._timer) return;
    const interval = Math.max(60 * 1000, Number(process.env.RSS_REFRESH_INTERVAL_MS) || 15 * 60 * 1000);
    const run = () => {
      this.refreshAll().catch((err) => logger.warn(`[rss] 定时刷新失败：${err?.message || err}`));
    };
    setTimeout(run, 3000).unref?.();
    this._timer = setInterval(run, interval);
    this._timer.unref?.();
    logger.info(`[rss] 定时刷新已启动，间隔 ${Math.round(interval / 60000)} 分钟`);
  },
};

export default rssService;
