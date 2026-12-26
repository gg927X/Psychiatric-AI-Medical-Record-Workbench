/**
 * 站点留言反馈（从 services/tips 迁入的「问题反馈」）。
 *
 * 公开：GET/POST /api/public/feedback（主页内嵌留言板直接消费，保持 tips 的返回结构）
 * 管理：GET /api/site/feedback、回复、标记、删除（admin）
 *
 * 防护：
 *   - 只存纯文本，前端 textContent 渲染；
 *   - 同客户端 60 秒一条（内存计数）；
 *   - 客户端标识取 X-Forwarded-For 首段后 sha1，不存明文 IP。
 */
import crypto from 'node:crypto';
import { getDb } from '../../db/connection.js';
import { now } from '../../utils/datetime.js';
import { AppError, ErrorCode } from '../../utils/errors.js';

const MIN_INTERVAL_MS = 60 * 1000;
const MAX_CONTENT = 1000;
const MAX_FIELD = 40;
const PUBLIC_LIMIT = 50;

/** clientHash → 上次提交时间 */
const lastPost = new Map();

/** 纯文本清洗：去控制字符、压缩空白、截断 */
function cleanText(value, limit) {
  const s = String(value || '')
    .split('')
    .filter((ch) => ch === '\n' || ch >= ' ')
    .join('')
    .trim();
  return s.slice(0, limit);
}

/** 客户端指纹（不存明文 IP） */
function clientHash(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '');
  const ip = fwd.split(',')[0].trim() || req.ip || req.socket?.remoteAddress || '';
  return crypto.createHash('sha1').update(ip).digest('hex').slice(0, 12);
}

function rowToPublic(row) {
  return {
    id: row.id,
    name: row.name || '匿名',
    dept: row.dept || '',
    content: row.content,
    created_at: row.created_at,
    reply: row.reply || '',
    replied_at: row.replied_at || '',
  };
}

function rowToAdmin(row) {
  return {
    id: row.id,
    name: row.name || '',
    dept: row.dept || '',
    contact: row.contact || '',
    content: row.content,
    created_at: row.created_at,
    client: row.client || '',
    status: row.status,
    reply: row.reply || '',
    replied_at: row.replied_at || '',
    replied_by: row.replied_by || '',
  };
}

/** 公开：最近留言（不含联系方式与指纹） */
export function listPublic(limit = 20) {
  const n = Math.min(Math.max(Number(limit) || 20, 1), PUBLIC_LIMIT);
  const db = getDb();
  const items = db
    .prepare("SELECT * FROM site_feedback WHERE status != 'hidden' ORDER BY id DESC LIMIT ?")
    .all(n)
    .map(rowToPublic);
  const total = db
    .prepare("SELECT COUNT(*) AS c FROM site_feedback WHERE status != 'hidden'")
    .get().c;
  return { ok: true, total, items };
}

/**
 * 公开：提交留言。
 * @param {{name?:string,dept?:string,contact?:string,content?:string}} body
 * @param {import('express').Request} req
 */
export function submitPublic(body, req) {
  const content = cleanText(body.content, MAX_CONTENT);
  if (content.length < 2) {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, '留言内容太短（至少 2 个字）', 400);
  }
  const client = clientHash(req);
  const nowTs = Date.now();
  const last = lastPost.get(client) || 0;
  if (nowTs - last < MIN_INTERVAL_MS) {
    const wait = Math.ceil((MIN_INTERVAL_MS - (nowTs - last)) / 1000);
    throw new AppError(ErrorCode.LOGIN_RATE_LIMITED, `提交太频繁，请 ${wait} 秒后再试`, 429);
  }
  lastPost.set(client, nowTs);
  // 一小时前的限流记录清理
  const cutoff = nowTs - 3600 * 1000;
  for (const [k, v] of lastPost.entries()) {
    if (v < cutoff) lastPost.delete(k);
  }
  const info = getDb()
    .prepare(
      `INSERT INTO site_feedback (name, dept, contact, content, client, status)
       VALUES (?, ?, ?, ?, ?, 'new')`,
    )
    .run(
      cleanText(body.name, MAX_FIELD),
      cleanText(body.dept, MAX_FIELD),
      cleanText(body.contact, MAX_FIELD),
      content,
      client,
    );
  return { ok: true, id: Number(info.lastInsertRowid) };
}

/** 管理：列表（含联系方式/指纹/状态） */
export function listAdmin(status = '') {
  const db = getDb();
  const allowed = ['new', 'done', 'hidden'];
  let sql = 'SELECT * FROM site_feedback';
  const args = [];
  if (allowed.includes(status)) {
    sql += ' WHERE status = ?';
    args.push(status);
  }
  sql += ' ORDER BY id DESC LIMIT 300';
  const items = db.prepare(sql).all(...args).map(rowToAdmin);
  const counts = {};
  for (const row of db.prepare('SELECT status, COUNT(*) AS n FROM site_feedback GROUP BY status').all()) {
    counts[row.status] = row.n;
  }
  return { items, counts };
}

/** 管理：标记状态 */
export function setStatus(id, status) {
  if (!['new', 'done', 'hidden'].includes(status)) {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, 'status 只能是 new / done / hidden', 400);
  }
  const info = getDb().prepare('UPDATE site_feedback SET status = ? WHERE id = ?').run(status, Number(id));
  if (info.changes === 0) {
    throw new AppError(ErrorCode.SITE_CONTENT_NOT_FOUND, '留言不存在', 404);
  }
  return { ok: true };
}

/** 管理：回复（回复即标记 done） */
export function reply(id, text, actorName) {
  const replyText = cleanText(text, 500);
  const info = getDb()
    .prepare(
      `UPDATE site_feedback
          SET reply = ?, replied_at = ?, replied_by = ?,
              status = CASE WHEN ? != '' THEN 'done' ELSE status END
        WHERE id = ?`,
    )
    .run(replyText, replyText ? now() : '', String(actorName || ''), replyText, Number(id));
  if (info.changes === 0) {
    throw new AppError(ErrorCode.SITE_CONTENT_NOT_FOUND, '留言不存在', 404);
  }
  return { ok: true };
}

/** 管理：删除 */
export function remove(id) {
  const info = getDb().prepare('DELETE FROM site_feedback WHERE id = ?').run(Number(id));
  if (info.changes === 0) {
    throw new AppError(ErrorCode.SITE_CONTENT_NOT_FOUND, '留言不存在', 404);
  }
  return { ok: true };
}

export default { listPublic, submitPublic, listAdmin, setStatus, reply, remove };
