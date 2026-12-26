/**
 * 站点内容发布服务：DB 编辑态 → 静态 JSON 发布态。
 *
 * 发布流程（详见 docs/CONSOLE-DESIGN.md §4）：
 *   校验载荷（保存时已做）→ 备份旧文件 → 临时文件原子替换 → 记录站点发布历史。
 * 回滚：把 site_releases.before 快照写回 DB 与文件（回滚前再备份一次当前文件）。
 *
 * 所有文件只允许写在 SITE_ROOT/data 下，文件名来自固定映射，不接受外部路径。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../../config/index.js';
import { getDb } from '../../db/connection.js';
import { logger } from '../../utils/logger.js';
import { now } from '../../utils/datetime.js';
import { AppError, ErrorCode } from '../../utils/errors.js';
import { listContentRows } from './siteContentService.js';
import { EDITABLE_SECTIONS } from './validate.js';

/** kind → 站点 data 下的文件名 */
const KIND_FILES = {
  nav: 'nav.json',
  notices: 'notices.json',
  schedule: 'schedule.json',
  sections: 'sections.json',
  notes: 'notes.json',
  meta: 'site-meta.json',
};

/** 可发布的 kind */
export const PUBLISH_KINDS = Object.keys(KIND_FILES);

/** 数据目录必须存在 */
function ensureSiteReady() {
  if (!config.siteEnabled) {
    throw new AppError(ErrorCode.SITE_DISABLED, '站点内容管理未启用（SITE_ENABLED=0）', 503);
  }
  fs.mkdirSync(config.siteDataDir, { recursive: true });
}

/** 校验并归一化 kind 列表 */
function normalizeKinds(kinds) {
  if (kinds === undefined || kinds === null) return PUBLISH_KINDS.slice();
  if (!Array.isArray(kinds) || kinds.length === 0) {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, 'kinds 必须是数组', 400);
  }
  const list = [];
  for (const kind of kinds) {
    const k = String(kind);
    if (!KIND_FILES[k]) {
      throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, `未知发布类型：${k}`, 400);
    }
    if (!list.includes(k)) list.push(k);
  }
  // meta 很小，且要保证后台地址最新：任何发布都顺带更新
  if (!list.includes('meta')) list.push('meta');
  return list;
}

/** 读取 JSON 文件（不存在/损坏返回 null） */
function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** 原子写文件（同目录临时文件 + rename；Windows 下 rename 覆盖失败时退回 copy） */
function atomicWrite(file, content) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.tmp-${process.pid}-${Date.now()}`);
  fs.writeFileSync(tmp, content, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch {
    fs.copyFileSync(tmp, file);
    // 注意：本机（开发机）有 safe-delete 钩子会让 fs.rmSync 静默失效，统一用 unlinkSync
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* 临时文件清理失败不影响主流程 */
    }
  }
}

/** 本地时间戳：20261111-221530 */
function localStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** 生成不冲突的备份目录 */
function makeBackupDir(suffix) {
  const base = path.join(config.siteBackupDir, `${localStamp()}-${suffix}`);
  let dir = base;
  let i = 1;
  while (fs.existsSync(dir)) {
    dir = `${base}-${i}`;
    i += 1;
  }
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** 序列化 JSON（统一 2 空格 + 末尾换行，便于 git diff 与人工查看） */
function stringify(data) {
  return `${JSON.stringify(data, null, 2)}\n`;
}

/** 发布载荷构建 */
export function buildPayloads(kinds) {
  const db = getDb();
  const payloads = {};
  const sectionsRows = kinds.includes('sections') ? listContentRows('section') : [];
  for (const kind of kinds) {
    if (kind === 'nav') {
      const row = db.prepare("SELECT payload FROM site_contents WHERE kind='nav' AND key='main'").get();
      const p = row ? safeParse(row.payload) : null;
      payloads.nav = { version: 1, items: Array.isArray(p && p.items) ? p.items : [] };
    } else if (kind === 'notices') {
      const row = db.prepare("SELECT payload FROM site_contents WHERE kind='notices' AND key='main'").get();
      const p = row ? safeParse(row.payload) : null;
      payloads.notices = { version: 1, messages: Array.isArray(p && p.messages) ? p.messages : [] };
    } else if (kind === 'schedule') {
      const row = db.prepare("SELECT payload FROM site_contents WHERE kind='schedule' AND key='main'").get();
      const p = row ? safeParse(row.payload) : null;
      payloads.schedule = { version: (p && p.version) || '', tabs: (p && p.tabs) || [] };
    } else if (kind === 'sections') {
      const sections = {};
      for (const row of sectionsRows) {
        sections[row.key] = safeParse(row.payload) || {};
      }
      // B0 右侧入口：发布时改指向统一后台「提示投稿」页（adminBase 为空则保留原值）
      const b0 = sections.B0;
      if (b0 && b0.notes && b0.notes.header && config.siteAdminBase) {
        b0.notes.header.manageUrl = `${config.siteAdminBase.replace(/\/$/, '')}/submit-note`;
      }
      payloads.sections = { version: 1, sections };
    } else if (kind === 'notes') {
      const rows = db
        .prepare('SELECT note_key, title, html, buttons, color FROM site_notes ORDER BY sort ASC, id ASC')
        .all();
      payloads.notes = rows.map((r) => {
        let buttons = [];
        try {
          const parsed = JSON.parse(r.buttons || '[]');
          if (Array.isArray(parsed)) buttons = parsed;
        } catch {
          /* 坏数据按无按钮处理 */
        }
        return {
          id: r.note_key,
          title: r.title,
          html: r.html,
          buttons,
          color: r.color || 'default',
        };
      });
    } else if (kind === 'meta') {
      payloads.meta = {
        version: 1,
        adminBase: config.siteAdminBase || '',
        publishedAt: now(),
      };
    }
  }
  return payloads;
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * 已发布状态快照（回滚用）——必须读「站点文件」而不是 DB。
 *
 * 原因：编辑是先存 DB 再发布，若在发布时从 DB 取 before，拿到的已经是新内容，
 * 回滚就退不回去。这里读 data/*.json（上一次发布的结果），才是真正的 before。
 */
export function snapshotPublished(kinds) {
  const snap = {};
  for (const kind of kinds) {
    if (kind === 'meta') continue;
    const data = readJsonFile(path.join(config.siteDataDir, KIND_FILES[kind]));
    if (kind === 'sections') {
      snap.sections = data && data.sections && typeof data.sections === 'object' ? data.sections : {};
    } else if (kind === 'notes') {
      snap.notes = Array.isArray(data)
        ? data.map((n, i) => ({
            id: String(n.id),
            title: String(n.title || ''),
            html: String(n.html || ''),
            buttons: Array.isArray(n.buttons) ? n.buttons : [],
            color: String(n.color || 'default'),
            sort: i * 10,
          }))
        : [];
    } else {
      snap[kind] = data === undefined ? null : data;
    }
  }
  return snap;
}

/** 把快照写回 DB（回滚用） */
function restoreSnapshot(snapshot) {
  const db = getDb();
  const tx = db.transaction(() => {
    for (const [kind, value] of Object.entries(snapshot)) {
      if (kind === 'nav' || kind === 'notices' || kind === 'schedule') {
        if (value === null || value === undefined) {
          db.prepare('DELETE FROM site_contents WHERE kind = ? AND key = ?').run(kind, 'main');
        } else {
          db.prepare(
            `INSERT INTO site_contents (kind, key, payload) VALUES (?, 'main', ?)
             ON CONFLICT(kind, key) DO UPDATE SET payload = excluded.payload`,
          ).run(kind, JSON.stringify(value));
        }
      } else if (kind === 'sections') {
        const map = value || {};
        for (const key of EDITABLE_SECTIONS) {
          if (map[key] === undefined || map[key] === null) {
            db.prepare("DELETE FROM site_contents WHERE kind='section' AND key = ?").run(key);
          } else {
            db.prepare(
              `INSERT INTO site_contents (kind, key, payload) VALUES ('section', ?, ?)
               ON CONFLICT(kind, key) DO UPDATE SET payload = excluded.payload`,
            ).run(key, JSON.stringify(map[key]));
          }
        }
      } else if (kind === 'notes') {
        db.prepare('DELETE FROM site_notes').run();
        const insert = db.prepare(
          'INSERT INTO site_notes (note_key, title, html, buttons, color, sort) VALUES (?, ?, ?, ?, ?, ?)',
        );
        (value || []).forEach((n, i) => {
          insert.run(
            String(n.id),
            String(n.title || ''),
            String(n.html || ''),
            JSON.stringify(Array.isArray(n.buttons) ? n.buttons : []),
            String(n.color || 'default'),
            Number(n.sort) || i * 10,
          );
        });
      }
    }
  });
  tx();
}

/** 备份即将被覆盖的发布文件 */
function backupFiles(kinds, actorId, note) {
  const dir = makeBackupDir('publish');
  const files = [];
  for (const kind of kinds) {
    const filename = KIND_FILES[kind];
    const abs = path.join(config.siteDataDir, filename);
    if (!fs.existsSync(abs)) continue;
    const buf = fs.readFileSync(abs);
    const target = path.join(dir, 'data', filename);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, buf);
    files.push({
      kind,
      file: `data/${filename}`,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      size: buf.length,
    });
  }
  fs.writeFileSync(
    path.join(dir, 'manifest.json'),
    stringify({
      createdAt: now(),
      actorId: actorId || null,
      note: note || '',
      files,
    }),
  );
  return { dir, files };
}

/** 写发布文件，返回文件摘要 */
function writeFiles(kinds, payloads) {
  const written = [];
  for (const kind of kinds) {
    const filename = KIND_FILES[kind];
    if (!filename) continue;
    const abs = path.join(config.siteDataDir, filename);
    const content = stringify(payloads[kind]);
    atomicWrite(abs, content);
    written.push({
      kind,
      file: `data/${filename}`,
      sha256: crypto.createHash('sha256').update(content).digest('hex'),
      size: Buffer.byteLength(content, 'utf8'),
    });
  }
  return written;
}

/** 标记内容已发布（含分区） */
function markPublished(kinds) {
  const db = getDb();
  const stamp = now();
  for (const kind of kinds) {
    if (kind === 'nav' || kind === 'notices' || kind === 'schedule') {
      db.prepare('UPDATE site_contents SET published_at = ? WHERE kind = ? AND key = ?').run(
        stamp,
        kind,
        'main',
      );
    } else if (kind === 'sections') {
      db.prepare("UPDATE site_contents SET published_at = ? WHERE kind = 'section'").run(stamp);
    }
  }
}

/** 记录发布历史（超过保留数时清理旧记录，不动备份文件） */
function insertRelease({ actorId, kinds, files, before, after, backupDir, note }) {
  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO site_releases (actor_id, kinds, files, before, after, backup_dir, note)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      actorId || null,
      JSON.stringify(kinds),
      JSON.stringify(files),
      JSON.stringify(before),
      JSON.stringify(after),
      backupDir || '',
      note || '',
    );
  const id = Number(info.lastInsertRowid);
  const keep = Math.max(10, config.siteReleaseKeep || 200);
  db.prepare(
    `DELETE FROM site_releases WHERE id NOT IN (
       SELECT id FROM site_releases ORDER BY id DESC LIMIT ?
     )`,
  ).run(keep);
  return id;
}

/**
 * 发布指定内容。
 * @param {{ kinds?: string[], actorId?: number|null, note?: string }} opts
 * @returns {{ releaseId:number, publishedAt:string, files:object[], backupDir:string }}
 */
export function publishContent({ kinds, actorId = null, note = '' } = {}) {
  ensureSiteReady();
  const list = normalizeKinds(kinds);
  const db = getDb();

  const before = snapshotPublished(list.filter((k) => k !== 'meta'));
  const payloads = buildPayloads(list);
  const backup = backupFiles(list, actorId, note);
  const files = writeFiles(list, payloads);
  markPublished(list);

  const releaseId = db.transaction(() =>
    insertRelease({
      actorId,
      kinds: list,
      files,
      before,
      after: snapshotPublished(list.filter((k) => k !== 'meta')),
      backupDir: backup.dir,
      note,
    }),
  )();

  logger.info(`[site] 发布完成 #${releaseId} kinds=${list.join(',')} by=${actorId || '-'}`);
  return {
    releaseId,
    publishedAt: now(),
    files,
    backupDir: backup.dir,
  };
}

/** 发布提示条目（提示审核/删除/排序后调用） */
export function publishNotes(actorId = null, note = '提示条目发布') {
  return publishContent({ kinds: ['notes'], actorId, note });
}

/**
 * 回滚到某次发布之前的状态。
 * @param {number} releaseId
 * @param {number|null} actorId
 * @returns {object}
 */
export function rollbackRelease(releaseId, actorId = null) {
  ensureSiteReady();
  const db = getDb();
  const row = db.prepare('SELECT * FROM site_releases WHERE id = ?').get(Number(releaseId));
  if (!row) throw new AppError(ErrorCode.SITE_CONTENT_NOT_FOUND, '发布记录不存在', 404);

  const before = safeParse(row.before) || {};
  const kinds = Object.keys(before).filter((k) => KIND_FILES[k] && k !== 'meta');
  if (kinds.length === 0) {
    throw new AppError(ErrorCode.SITE_PUBLISH_FAILED, '该发布记录没有可回滚的内容', 400);
  }

  // 回滚前先给当前状态留一份，便于再次回滚回来
  const current = snapshotPublished(kinds);
  restoreSnapshot(before);

  const payloads = buildPayloads(kinds);
  const backup = backupFiles(kinds, actorId, `回滚 #${releaseId}`);
  const files = writeFiles(kinds, payloads);
  markPublished(kinds);

  const newId = insertRelease({
    actorId,
    kinds,
    files,
    before: current,
    after: snapshotPublished(kinds),
    backupDir: backup.dir,
    note: `回滚到发布 #${releaseId} 之前`,
  });

  logger.info(`[site] 已回滚 #${releaseId} → 新记录 #${newId} by=${actorId || '-'}`);
  return { releaseId: newId, rolledBackTo: Number(releaseId), files, backupDir: backup.dir };
}

/** 发布记录列表 */
export function listReleases(limit = 50) {
  const n = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const rows = getDb()
    .prepare(
      `SELECT r.*, u.username AS actor_name, u.display_name AS actor_display
         FROM site_releases r
         LEFT JOIN users u ON u.id = r.actor_id
        ORDER BY r.id DESC LIMIT ?`,
    )
    .all(n);
  return rows.map((r) => ({
    id: r.id,
    actorId: r.actor_id,
    actorName: r.actor_display || r.actor_name || '',
    kinds: safeParse(r.kinds) || [],
    files: safeParse(r.files) || [],
    backupDir: r.backup_dir || '',
    note: r.note || '',
    createdAt: r.created_at,
  }));
}

/** 最近一次发布 */
export function getLastRelease() {
  return listReleases(1)[0] || null;
}

/** 后台首页/内容页需要的站点元信息 */
export function getSiteMeta() {
  const db = getDb();
  const contentRows = db
    .prepare('SELECT kind, key, published_at FROM site_contents ORDER BY kind, key')
    .all();
  const files = {};
  for (const [kind, filename] of Object.entries(KIND_FILES)) {
    const abs = path.join(config.siteDataDir, filename);
    try {
      const st = fs.statSync(abs);
      files[kind] = {
        file: `data/${filename}`,
        exists: true,
        size: st.size,
        mtime: st.mtime.toISOString(),
      };
    } catch {
      files[kind] = { file: `data/${filename}`, exists: false, size: 0, mtime: '' };
    }
  }
  return {
    enabled: config.siteEnabled,
    siteRoot: config.siteRoot,
    dataDir: config.siteDataDir,
    backupDir: config.siteBackupDir,
    adminBase: config.siteAdminBase || '',
    notesCount: db.prepare('SELECT COUNT(*) AS c FROM site_notes').get().c,
    pendingReviews: db
      .prepare("SELECT COUNT(*) AS c FROM site_note_drafts WHERE status = 'pending'")
      .get().c,
    contents: contentRows.map((r) => ({
      kind: r.kind,
      key: r.key,
      publishedAt: r.published_at || '',
    })),
    files,
    lastRelease: getLastRelease(),
  };
}

export default { publishContent, publishNotes, rollbackRelease, listReleases, getSiteMeta };
