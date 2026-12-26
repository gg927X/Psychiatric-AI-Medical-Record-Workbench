/**
 * 提示条目服务：已发布内容 + 草稿/审核队列 + 留痕，发布由 sitePublish 负责。
 *
 * 流程（沿用 tips 的约定）：
 *   编辑保存草稿(editing) → 提交审核(pending) → 管理员通过：写 site_notes + 导出 notes.json
 *   → 驳回：填原因，编辑可继续改后重新提交。
 * 普通编辑永远改不到已发布内容；管理员可直接发布/删除。
 */
import { getDb } from '../../db/connection.js';
import { AppError, ErrorCode } from '../../utils/errors.js';
import { now } from '../../utils/datetime.js';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../../config/index.js';
import { sanitizeNoteHtml, cleanNoteTitle } from './sanitize.js';
import { publishNotes, publishContent } from './sitePublish.js';

const KEY_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const MAX_HTML_BYTES = 200 * 1024;
const MAX_TITLE = 60;
const MAX_BUTTONS = 30;
const BUTTON_COLORS = new Set(['blue', 'red', 'orange', 'yellow', 'green', 'cyan']);
/** 主站提示标题胶囊固定色板 */
export const NOTE_COLORS = ['default', 'gold', 'blue', 'red', 'orange', 'yellow', 'green', 'cyan'];
const NOTE_COLOR_SET = new Set(NOTE_COLORS);

function normalizeNoteColor(value) {
  const color = String(value || '').trim();
  if (!NOTE_COLOR_SET.has(color)) {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, '提示颜色不合法', 400);
  }
  return color;
}

/** 解析 buttons JSON（旧数据/坏数据返回 []） */
function parseButtons(raw) {
  try {
    const list = JSON.parse(raw || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/**
 * 校验结构化按钮：
 *  - label/url 必填；url 允许 http(s) 与站内相对路径，拒绝 javascript:/data: 等；
 *  - color 仅限既有按钮颜色；sub 可选。
 * 传入 undefined 表示“调用方未提供”，由上层决定是否保留旧值。
 */
function normalizeButtons(input) {
  if (input === undefined) return undefined;
  if (!Array.isArray(input)) {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, 'buttons 必须是数组', 400);
  }
  if (input.length > MAX_BUTTONS) {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, `按钮最多 ${MAX_BUTTONS} 个`, 400);
  }
  return input.map((raw, index) => {
    if (!raw || typeof raw !== 'object') {
      throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, `第 ${index + 1} 个按钮格式错误`, 400);
    }
    const label = cleanNoteTitle(raw.label, MAX_TITLE);
    if (!label) {
      throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, `第 ${index + 1} 个按钮缺少文字`, 400);
    }
    const url = String(raw.url || '').trim();
    if (!url) {
      throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, `第 ${index + 1} 个按钮缺少链接`, 400);
    }
    if (url.length > 1000 || /[\u0000-\u001f]/.test(url) || url.includes('..') || /^\s*(javascript|vbscript|data)\s*:/i.test(url)) {
      throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, `第 ${index + 1} 个按钮链接不合法`, 400);
    }
    const color = BUTTON_COLORS.has(String(raw.color || '')) ? String(raw.color) : 'blue';
    const sub = cleanNoteTitle(raw.sub, 60);
    return sub ? { label, url, color, sub } : { label, url, color };
  });
}

/** 读取当前用户对某条目的最新草稿（editing / rejected / pending） */
function findMyDraft(noteKey, userId) {
  return (
    getDb()
      .prepare(
        `SELECT * FROM site_note_drafts
          WHERE note_key = ? AND submitter_id = ? AND status IN ('editing','rejected','pending')
          ORDER BY id DESC LIMIT 1`,
      )
      .get(noteKey, userId) || null
  );
}

/** 草稿行 → 对外对象 */
function toDraft(d) {
  return {
    id: d.id,
    noteKey: d.note_key,
    title: d.title,
    html: d.html,
    buttons: parseButtons(d.buttons),
    status: d.status,
    reviewNote: d.review_note || '',
    createdAt: d.created_at,
    updatedAt: d.updated_at,
  };
}

/** 写留痕 */
function addRevision(noteKey, action, { title, html, actorId, note } = {}) {
  getDb()
    .prepare(
      'INSERT INTO site_note_revisions (note_key, action, title, html, actor_id, note) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(noteKey, action, title || null, html || null, actorId || null, note || '');
}

/** 入参校验：key / title / html / buttons */
function normalizeInput(key, { title, html, buttons }, { requireTitle = true } = {}) {
  const noteKey = String(key || '').trim();
  if (!KEY_RE.test(noteKey)) {
    throw new AppError(
      ErrorCode.SITE_INVALID_PAYLOAD,
      '提示 id 仅支持 1-32 位小写字母/数字/短横线（如 ct-mri）',
      400,
    );
  }
  const safeTitle = cleanNoteTitle(title, MAX_TITLE);
  if (requireTitle && !safeTitle) {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, '标题不能为空', 400);
  }
  const rawHtml = String(html || '');
  if (Buffer.byteLength(rawHtml, 'utf8') > MAX_HTML_BYTES) {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, '正文过大（> 200KB）', 400);
  }
  const safeHtml = sanitizeNoteHtml(rawHtml);
  const safeButtons = normalizeButtons(buttons);
  return { noteKey, title: safeTitle, html: safeHtml, buttons: safeButtons };
}

/** 已发布条目 */
function getPublished(noteKey) {
  return getDb().prepare('SELECT * FROM site_notes WHERE note_key = ?').get(noteKey) || null;
}

/**
 * 提示列表：已发布 + 我的草稿 + 待审数量。
 * @param {{ id:number, role:string }} user
 */
export function listNotes(user) {
  const db = getDb();
  const published = db
    .prepare('SELECT note_key, title, color, sort, updated_at FROM site_notes ORDER BY sort ASC, id ASC')
    .all()
    .map((r) => ({
      key: r.note_key,
      title: r.title,
      color: r.color || 'default',
      sort: r.sort,
      updatedAt: r.updated_at,
    }));
  const myDrafts = db
    .prepare(
      `SELECT * FROM site_note_drafts
        WHERE submitter_id = ? AND status IN ('editing','pending','rejected')
        ORDER BY updated_at DESC, id DESC`,
    )
    .all(user.id)
    .map(toDraft);
  const pendingCount =
    user.role === 'admin'
      ? db.prepare("SELECT COUNT(*) AS c FROM site_note_drafts WHERE status = 'pending'").get().c
      : 0;
  return { published, myDrafts, pendingCount };
}

/** 单条：已发布内容 + 我的草稿 */
export function getNote(noteKey, user) {
  const key = String(noteKey || '').trim();
  if (!KEY_RE.test(key)) {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, '提示 id 非法', 400);
  }
  const published = getPublished(key);
  const my = user.role === 'editor' || user.role === 'admin' ? findMyDraft(key, user.id) : null;
  const history = getDb()
    .prepare(
      `SELECT r.*, u.display_name AS actor_display, u.username AS actor_name
         FROM site_note_revisions r LEFT JOIN users u ON u.id = r.actor_id
        WHERE r.note_key = ? ORDER BY r.id DESC LIMIT 20`,
    )
    .all(key)
    .map((r) => ({
      id: r.id,
      action: r.action,
      title: r.title || '',
      actor: r.actor_display || r.actor_name || '',
      note: r.note || '',
      createdAt: r.created_at,
    }));
  return {
    key,
    title: published ? published.title : '',
    html: published ? published.html : '',
    buttons: published ? parseButtons(published.buttons) : [],
    published: published
      ? {
          title: published.title,
          html: published.html,
          buttons: parseButtons(published.buttons),
          color: published.color || 'default',
          updatedAt: published.updated_at,
        }
      : null,
    myDraft: my ? toDraft(my) : null,
    history,
  };
}

/**
 * 保存我的草稿；submit=true 时同时提交审核。
 * @param {string} noteKey
 * @param {{ title:string, html:string, submit?:boolean, note?:string }} input
 * @param {{ id:number }} user
 */
export function saveDraft(noteKey, input, user) {
  const { noteKey: key, title, html, buttons } = normalizeInput(noteKey, input);
  const db = getDb();
  const existing = findMyDraft(key, user.id);
  const submit = Boolean(input && input.submit);
  const buttonsJson = JSON.stringify(buttons === undefined ? parseButtons(existing && existing.buttons) : buttons);
  let draftId;
  if (existing) {
    db.prepare(
      `UPDATE site_note_drafts
          SET title = ?, html = ?, buttons = ?, status = ?, review_note = NULL, reviewer_id = NULL
        WHERE id = ?`,
    ).run(title, html, buttonsJson, submit ? 'pending' : 'editing', existing.id);
    draftId = existing.id;
  } else {
    const info = db
      .prepare(
        `INSERT INTO site_note_drafts (note_key, title, html, buttons, status, submitter_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(key, title, html, buttonsJson, submit ? 'pending' : 'editing', user.id);
    draftId = Number(info.lastInsertRowid);
  }
  addRevision(key, submit ? 'save_submit' : 'save', {
    title,
    html,
    actorId: user.id,
    note: (input && input.note) || '',
  });
  return { id: draftId, noteKey: key, status: submit ? 'pending' : 'editing' };
}

/** 撤回自己的待审草稿 */
export function withdrawDraft(noteKey, user) {
  const db = getDb();
  const draft = db
    .prepare(
      `SELECT * FROM site_note_drafts
        WHERE note_key = ? AND submitter_id = ? AND status = 'pending'
        ORDER BY id DESC LIMIT 1`,
    )
    .get(noteKey, user.id);
  if (!draft) {
    throw new AppError(ErrorCode.SITE_CONTENT_NOT_FOUND, '没有可撤回的待审草稿', 404);
  }
  db.prepare("UPDATE site_note_drafts SET status = 'withdrawn' WHERE id = ?").run(draft.id);
  addRevision(noteKey, 'withdraw', { title: draft.title, actorId: user.id });
  return { ok: true };
}

/** 待审列表（管理员） */
export function listPending() {
  return getDb()
    .prepare(
      `SELECT d.*, u.display_name AS submitter_display, u.username AS submitter_name
         FROM site_note_drafts d LEFT JOIN users u ON u.id = d.submitter_id
        WHERE d.status = 'pending' ORDER BY d.updated_at ASC, d.id ASC`,
    )
    .all()
    .map((d) => ({
      id: d.id,
      noteKey: d.note_key,
      title: d.title,
      html: d.html,
      buttons: parseButtons(d.buttons),
      submitter: d.submitter_display || d.submitter_name || '',
      createdAt: d.created_at,
      updatedAt: d.updated_at,
    }));
}

/**
 * 通过审核：写已发布表 + 作废同条目其他待审 + 发布 notes.json。
 * @param {number} draftId
 * @param {{ title?:string, html?:string, note?:string }} patch 审核时可顺手改稿
 * @param {{ id:number }} reviewer
 */
export function approveDraft(draftId, patch, reviewer) {
  const db = getDb();
  const draft = db.prepare('SELECT * FROM site_note_drafts WHERE id = ?').get(Number(draftId));
  if (!draft) throw new AppError(ErrorCode.SITE_CONTENT_NOT_FOUND, '待审草稿不存在', 404);
  if (draft.status !== 'pending') {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, '该草稿不在待审状态', 400);
  }
  const merged = normalizeInput(
    draft.note_key,
    {
      title: patch && patch.title !== undefined ? patch.title : draft.title,
      html: patch && patch.html !== undefined ? patch.html : draft.html,
      buttons: patch && patch.buttons !== undefined ? patch.buttons : parseButtons(draft.buttons),
    },
    { requireTitle: true },
  );
  const mergedButtonsJson = JSON.stringify(merged.buttons || []);

  const tx = db.transaction(() => {
    const existing = getPublished(draft.note_key);
    if (existing) {
      db.prepare(
        'UPDATE site_notes SET title = ?, html = ?, buttons = ?, updated_by = ? WHERE note_key = ?',
      ).run(merged.title, merged.html, mergedButtonsJson, reviewer.id, draft.note_key);
    } else {
      const maxSort = db.prepare('SELECT COALESCE(MAX(sort), 0) AS m FROM site_notes').get().m;
      db.prepare(
        'INSERT INTO site_notes (note_key, title, html, buttons, sort, updated_by) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(draft.note_key, merged.title, merged.html, mergedButtonsJson, Number(maxSort) + 10, reviewer.id);
    }
    db.prepare(
      "UPDATE site_note_drafts SET status = 'approved', reviewer_id = ?, review_note = ? WHERE id = ?",
    ).run(reviewer.id, (patch && patch.note) || '', draft.id);
    // 同条目其他待审自动作废（避免互相覆盖）
    db.prepare(
      `UPDATE site_note_drafts
          SET status = 'rejected', reviewer_id = ?, review_note = '已有更新版本通过审核'
        WHERE note_key = ? AND status = 'pending' AND id <> ?`,
    ).run(reviewer.id, draft.note_key, draft.id);
  });
  tx();

  addRevision(draft.note_key, 'approve', {
    title: merged.title,
    html: merged.html,
    actorId: reviewer.id,
    note: (patch && patch.note) || '',
  });
  publishNotes(reviewer.id, `通过审核：${draft.note_key}`);
  return { ok: true, key: draft.note_key };
}

/** 驳回 */
export function rejectDraft(draftId, reason, reviewer) {
  const db = getDb();
  const draft = db.prepare('SELECT * FROM site_note_drafts WHERE id = ?').get(Number(draftId));
  if (!draft) throw new AppError(ErrorCode.SITE_CONTENT_NOT_FOUND, '待审草稿不存在', 404);
  if (draft.status !== 'pending') {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, '该草稿不在待审状态', 400);
  }
  const text = String(reason || '').trim();
  if (!text) throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, '驳回必须填写原因', 400);
  db.prepare(
    "UPDATE site_note_drafts SET status = 'rejected', reviewer_id = ?, review_note = ? WHERE id = ?",
  ).run(reviewer.id, text, draft.id);
  addRevision(draft.note_key, 'reject', {
    title: draft.title,
    actorId: reviewer.id,
    note: text,
  });
  return { ok: true };
}

/** 管理员直接发布（新建/修改） */
export function publishDirect(noteKey, input, user) {
  const merged = normalizeInput(noteKey, input);
  const db = getDb();
  const existing = getPublished(merged.noteKey);
  const buttonsJson = JSON.stringify(
    merged.buttons === undefined ? parseButtons(existing && existing.buttons) : merged.buttons,
  );
  if (existing) {
    db.prepare(
      'UPDATE site_notes SET title = ?, html = ?, buttons = ?, updated_by = ? WHERE note_key = ?',
    ).run(merged.title, merged.html, buttonsJson, user.id, merged.noteKey);
  } else {
    const maxSort = db.prepare('SELECT COALESCE(MAX(sort), 0) AS m FROM site_notes').get().m;
    db.prepare(
      'INSERT INTO site_notes (note_key, title, html, buttons, sort, updated_by) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(merged.noteKey, merged.title, merged.html, buttonsJson, Number(maxSort) + 10, user.id);
  }
  addRevision(merged.noteKey, 'publish', {
    title: merged.title,
    html: merged.html,
    actorId: user.id,
  });
  publishNotes(user.id, `直接发布：${merged.noteKey}`);
  return { ok: true, key: merged.noteKey };
}

/** 删除条目（进回收站，可还原） */
export function removeNote(noteKey, user) {
  const key = String(noteKey || '').trim();
  const db = getDb();
  const existing = getPublished(key);
  if (!existing) throw new AppError(ErrorCode.SITE_CONTENT_NOT_FOUND, '提示条目不存在', 404);
  db.transaction(() => {
    db.prepare(
      `INSERT INTO site_note_trash (note_key, title, html, buttons, sort, deleted_by)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(existing.note_key, existing.title, existing.html, existing.buttons || '[]', existing.sort, user.id);
    db.prepare('DELETE FROM site_notes WHERE note_key = ?').run(key);
    db.prepare('DELETE FROM site_note_drafts WHERE note_key = ?').run(key);
  })();
  addRevision(key, 'delete', { title: existing.title, actorId: user.id, note: '移入回收站' });
  publishNotes(user.id, `删除提示（回收站）：${key}`);
  return { ok: true, trashed: true };
}

/** 回收站列表（管理员） */
export function listTrash() {
  return getDb()
    .prepare(
      `SELECT t.*, u.display_name AS actor_display, u.username AS actor_name
         FROM site_note_trash t LEFT JOIN users u ON u.id = t.deleted_by
        ORDER BY t.id DESC LIMIT 100`,
    )
    .all()
    .map((r) => ({
      id: r.id,
      key: r.note_key,
      title: r.title,
      html: r.html,
      buttons: parseButtons(r.buttons),
      sort: r.sort,
      deletedBy: r.actor_display || r.actor_name || '',
      deletedAt: r.deleted_at,
    }));
}

/** 从回收站还原 */
export function restoreTrash(id, user) {
  const db = getDb();
  const row = db.prepare('SELECT * FROM site_note_trash WHERE id = ?').get(Number(id));
  if (!row) throw new AppError(ErrorCode.SITE_CONTENT_NOT_FOUND, '回收站记录不存在', 404);
  const exists = getPublished(row.note_key);
  if (exists) {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, '同 id 的提示已存在，无法还原（请先改名或删除现有条目）', 400);
  }
  db.transaction(() => {
    db.prepare(
      'INSERT INTO site_notes (note_key, title, html, buttons, sort, updated_by) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(row.note_key, row.title, row.html, row.buttons || '[]', row.sort, user.id);
    db.prepare('DELETE FROM site_note_trash WHERE id = ?').run(row.id);
  })();
  addRevision(row.note_key, 'restore', { title: row.title, actorId: user.id });
  publishNotes(user.id, `还原提示：${row.note_key}`);
  return { ok: true, key: row.note_key };
}

/** 彻底删除回收站条目 */
export function purgeTrash(id) {
  const info = getDb().prepare('DELETE FROM site_note_trash WHERE id = ?').run(Number(id));
  if (info.changes === 0) throw new AppError(ErrorCode.SITE_CONTENT_NOT_FOUND, '回收站记录不存在', 404);
  return { ok: true };
}

/** 调整顺序 */
export function reorderNotes(keys, user) {
  if (!Array.isArray(keys) || keys.length === 0) {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, 'keys 必须是非空数组', 400);
  }
  const db = getDb();
  const tx = db.transaction(() => {
    const update = db.prepare('UPDATE site_notes SET sort = ?, updated_by = ? WHERE note_key = ?');
    keys.forEach((key, index) => update.run(index * 10, user.id, String(key)));
  });
  tx();
  addRevision('*', 'reorder', { actorId: user.id, note: keys.join(',') });
  publishNotes(user.id, '调整提示顺序');
  return { ok: true };
}

/** 调整已发布提示的标题胶囊颜色并立即发布 */
export function setNoteColor(noteKey, color, user) {
  const key = String(noteKey || '').trim();
  if (!KEY_RE.test(key)) {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, '提示 id 非法', 400);
  }
  const normalized = normalizeNoteColor(color);
  const info = getDb()
    .prepare('UPDATE site_notes SET color = ?, updated_by = ? WHERE note_key = ?')
    .run(normalized, user.id, key);
  if (info.changes === 0) {
    throw new AppError(ErrorCode.SITE_CONTENT_NOT_FOUND, '提示不存在', 404);
  }
  addRevision(key, 'appearance', { actorId: user.id, note: `color=${normalized}` });
  publishNotes(user.id, '调整提示标题颜色');
  return { ok: true, color: normalized };
}

/**
 * 一次性兼容迁移：旧版本的按钮是直接写进提示 HTML 的，新增结构化 buttons 字段后，
 * 启动时把「buttons 为空 + HTML 里有 glass-button-box」的条目拆成 buttons + 干净正文。
 * 幂等；成功后重新发布 notes.json。
 */
export function migrateInlineNoteButtons(actorId = null) {
  const db = getDb();
  const rows = db
    .prepare("SELECT note_key, html, buttons FROM site_notes WHERE buttons = '[]' AND html LIKE '%glass-button-box%'")
    .all();
  if (!rows.length) return 0;
  const colorByClass = {
    'glass-button': 'red',
    'glass-button0': 'blue',
    'glass-button1': 'orange',
    'glass-button2': 'yellow',
    'glass-button3': 'green',
    'glass-button4': 'cyan',
  };
  const decode = (s) =>
    String(s || '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
  const update = db.prepare('UPDATE site_notes SET buttons = ?, html = ?, updated_by = ? WHERE note_key = ?');
  let changed = 0;
  const tx = db.transaction(() => {
    for (const row of rows) {
      const buttons = [];
      const re =
        /<a\s+class="(glass-button[^"]*)"\s+href="([^"]*)"[^>]*>\s*<span class="btn-main">([\s\S]*?)<\/span>(?:\s*<span class="btn-sub">([\s\S]*?)<\/span>)?/g;
      let m;
      while ((m = re.exec(row.html || ''))) {
        const label = decode(m[3].replace(/<[^>]+>/g, '')).trim();
        const url = decode(m[2]).trim();
        if (!label || !url) continue;
        const color = colorByClass[m[1].split(/\s+/)[0]] || 'blue';
        const sub = m[4] ? decode(m[4].replace(/<[^>]+>/g, '')).trim() : '';
        buttons.push(sub ? { label, url, color, sub } : { label, url, color });
      }
      if (!buttons.length) continue;
      let clean = String(row.html || '').replace(/<div class="glass-button-box">[\s\S]*?<\/div>/g, '');
      clean = clean.replace(/<p><strong>快速入口<\/strong><\/p>/g, '').trim();
      update.run(JSON.stringify(buttons), clean, actorId, row.note_key);
      changed += 1;
    }
  });
  tx();
  if (changed > 0) publishNotes(actorId, '兼容迁移：提示内联按钮转为结构化按钮');
  return changed;
}

/**
 * 兼容旧版 B0：把顶部 guides 里的「医保相关按钮」并入医保提示，并把
 * 操作流程/物理治疗/病历书写/异常问题解决/临床相关整体转成独立提示。
 * 只处理仍存在于 guides 的分组；迁移后清空这些 guides 并发布 sections + notes。
 */
export function migrateB0GuideGroups(actorId = null) {
  const db = getDb();
  const row = db.prepare("SELECT payload FROM site_contents WHERE kind = 'section' AND key = 'B0'").get();
  if (!row || !row.payload) return 0;
  let b0;
  try {
    b0 = JSON.parse(row.payload);
  } catch {
    return 0;
  }
  if (!b0 || typeof b0 !== 'object' || !Array.isArray(b0.guides)) return 0;

  const mapping = [
    { title: '医保相关', key: 'insurance', isInsurance: true },
    { title: '操作流程', key: 'guide-operation' },
    { title: '物理治疗相关', key: 'guide-physical' },
    { title: '病历书写相关', key: 'guide-record' },
    { title: '异常问题解决', key: 'guide-troubleshoot' },
    { title: '临床相关', key: 'guide-clinical' },
  ];
  const wantedTitles = new Set(mapping.map((m) => m.title));
  const present = b0.guides.filter((g) => g && wantedTitles.has(g.title));
  if (!present.length) return 0;

  const groups = new Map(present.map((g) => [g.title, g]));
  const notes = db.prepare('SELECT note_key, title, html, buttons, sort FROM site_notes ORDER BY sort ASC, id ASC').all();
  const byKey = new Map(notes.map((n) => [n.note_key, n]));
  const nowText = now();

  const mergeButtons = (oldRaw, nextRaw) => {
    const result = [];
    const seen = new Set();
    for (const b of [...parseButtons(oldRaw), ...(nextRaw || [])]) {
      if (!b || !b.label || !b.url) continue;
      const k = `${b.label}\u0000${b.url}`;
      if (seen.has(k)) continue;
      seen.add(k);
      result.push(b);
    }
    return result;
  };

  const tx = db.transaction(() => {
    // 医保按钮并入现有医保提示
    const insuranceGroup = groups.get('医保相关');
    if (insuranceGroup) {
      const mergedButtons = mergeButtons(
        byKey.get('insurance')?.buttons,
        normalizeButtons(insuranceGroup.buttons || []) || [],
      );
      if (byKey.has('insurance')) {
        db.prepare('UPDATE site_notes SET buttons = ?, updated_by = ?, updated_at = ? WHERE note_key = ?').run(
          JSON.stringify(mergedButtons),
          actorId,
          nowText,
          'insurance',
        );
      } else {
        db.prepare(
          'INSERT INTO site_notes (note_key, title, html, buttons, sort, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        ).run('insurance', '医保相关', '', JSON.stringify(mergedButtons), 20, actorId, nowText);
      }
    }

    // 其余分组转独立提示（已有同 key 时只合并缺失按钮，不覆盖人工正文）
    for (const item of mapping.filter((m) => !m.isInsurance)) {
      const group = groups.get(item.title);
      if (!group) continue;
      const nextButtons = normalizeButtons(group.buttons || []) || [];
      const existing = byKey.get(item.key);
      if (existing) {
        const mergedButtons = mergeButtons(existing.buttons, nextButtons);
        db.prepare('UPDATE site_notes SET buttons = ?, updated_by = ?, updated_at = ? WHERE note_key = ?').run(
          JSON.stringify(mergedButtons),
          actorId,
          nowText,
          item.key,
        );
      } else {
        db.prepare(
          'INSERT INTO site_notes (note_key, title, html, buttons, sort, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        ).run(item.key, item.title, '', JSON.stringify(nextButtons), 9999, actorId, nowText);
        byKey.set(item.key, { note_key: item.key, title: item.title, html: '', buttons: JSON.stringify(nextButtons) });
      }
    }

    // 从 B0 guides 移除已迁移分组
    b0.guides = b0.guides.filter((g) => !(g && wantedTitles.has(g.title)));
    db.prepare('UPDATE site_contents SET payload = ?, updated_by = ?, updated_at = ? WHERE kind = ? AND key = ?').run(
      JSON.stringify(b0),
      actorId,
      nowText,
      'section',
      'B0',
    );

    // 排序：医保后依次放五个新提示，其余已有提示保持相对顺序
    const all = db.prepare('SELECT note_key FROM site_notes ORDER BY sort ASC, id ASC').all().map((x) => x.note_key);
    const newKeys = mapping.filter((m) => !m.isInsurance).map((m) => m.key);
    const head = ['death-discussion', 'other', 'insurance'].filter((k) => all.includes(k));
    const desired = [...head, ...newKeys.filter((k) => all.includes(k)), ...all.filter((k) => !head.includes(k) && !newKeys.includes(k))];
    const setSort = db.prepare('UPDATE site_notes SET sort = ? WHERE note_key = ?');
    desired.forEach((key, index) => setSort.run(index * 10, key));
  });
  tx();

  publishContent({
    kinds: ['sections', 'notes'],
    actorId,
    note: '兼容迁移：B0 顶部医保按钮与五个分组并入其他提示',
  });
  return present.length;
}

/**
 * 把「/content/.../xxx.htm」按钮改成同名 xlsx（仅当站点里确实存在该 xlsx）。
 * 这是内容维护方式从「Excel 导出 htm」切换到「VibeOffice 直接打开 xlsx」的数据迁移。
 */
export function migrateContentButtonsToXlsx(actorId = null) {
  const db = getDb();
  if (!config.siteEnabled) return 0;
  const rows = db.prepare('SELECT note_key, buttons FROM site_notes ORDER BY sort ASC, id ASC').all();
  const update = db.prepare('UPDATE site_notes SET buttons = ?, updated_at = ? WHERE note_key = ?');
  const nowText = now();
  let changedNotes = 0;
  let changedButtons = 0;
  const tx = db.transaction(() => {
    for (const row of rows) {
      let buttons;
      try {
        buttons = JSON.parse(row.buttons || '[]');
      } catch {
        continue;
      }
      if (!Array.isArray(buttons) || !buttons.length) continue;
      let local = 0;
      const next = buttons.map((button) => {
        if (!button || typeof button.url !== 'string') return button;
        const url = button.url;
        if (!url.startsWith('/content/') || !/\.htm$/i.test(url.split(/[?#]/)[0])) return button;
        const xlsxUrl = url.replace(/\.htm$/i, '.xlsx');
        const rel = decodeURIComponent(xlsxUrl.split(/[?#]/)[0]).replace(/^\/+/, '');
        const abs = path.resolve(config.siteRoot, rel);
        if (!abs.startsWith(path.resolve(config.siteRoot))) return button;
        if (!fs.existsSync(abs)) return button;
        local += 1;
        return { ...button, url: xlsxUrl };
      });
      if (local > 0) {
        update.run(JSON.stringify(next), nowText, row.note_key);
        changedNotes += 1;
        changedButtons += local;
      }
    }
  });
  tx();
  if (changedButtons > 0) publishNotes(actorId, '提示按钮改为直接打开 VibeOffice 的 xlsx 文件');
  return changedButtons;
}

/** 某条目的留痕（含正文，供历史弹窗） */
export function getHistory(noteKey) {
  return getDb()
    .prepare(
      `SELECT r.*, u.display_name AS actor_display, u.username AS actor_name
         FROM site_note_revisions r LEFT JOIN users u ON u.id = r.actor_id
        WHERE r.note_key = ? ORDER BY r.id DESC LIMIT 50`,
    )
    .all(String(noteKey))
    .map((r) => ({
      id: r.id,
      action: r.action,
      title: r.title || '',
      html: r.html || '',
      actor: r.actor_display || r.actor_name || '',
      note: r.note || '',
      createdAt: r.created_at,
    }));
}

export default {
  listNotes,
  getNote,
  saveDraft,
  withdrawDraft,
  listPending,
  approveDraft,
  rejectDraft,
  publishDirect,
  removeNote,
  reorderNotes,
  setNoteColor,
  migrateInlineNoteButtons,
  migrateB0GuideGroups,
  migrateContentButtonsToXlsx,
  getHistory,
  listTrash,
  restoreTrash,
  purgeTrash,
};
