/**
 * 站点内容种子：首次启动时从站点现有 data/content.js（与 notes.json）抽取
 * 导航、通知、分区内容、排班、提示条目，写入编辑态表。
 *
 * 只在表为空时执行；之后后台 DB 是唯一编辑源，content.js 仅作为前端兜底。
 * 解析方式：vm 沙箱执行 content.js（它只给 window.* 赋值），不引入 eval 以外的依赖。
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { getDb } from '../../db/connection.js';
import { config } from '../../config/index.js';
import { logger } from '../../utils/logger.js';
import { EDITABLE_SECTIONS } from './validate.js';

/** 读取并解析 content.js，返回其中的 window 对象；失败返回 null */
function loadContentJs(contentPath) {
  try {
    const code = fs.readFileSync(contentPath, 'utf8');
    const sandbox = { window: {} };
    vm.runInNewContext(code, sandbox, { timeout: 3000, filename: contentPath });
    return sandbox.window;
  } catch (err) {
    logger.warn(`[site] 解析 content.js 失败（将跳过分区/导航种子）：${err.message}`);
    return null;
  }
}

/** 读取站点 data 下的 JSON（失败返回 null） */
function readSiteJson(name) {
  try {
    return JSON.parse(fs.readFileSync(path.join(config.siteDataDir, name), 'utf8'));
  } catch {
    return null;
  }
}

/** 把一个内容对象写入 site_contents（仅当不存在） */
function insertContent(db, kind, key, payload, actorId = null) {
  db.prepare(
    `INSERT INTO site_contents (kind, key, payload, updated_by)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(kind, key) DO NOTHING`,
  ).run(kind, key, JSON.stringify(payload), actorId);
}

/**
 * 首次启动种子。幂等：site_contents / site_notes 已有数据时直接返回。
 * @returns {{ seeded: boolean, reason?: string, contents?: number, notes?: number }}
 */
export function seedSiteContent() {
  if (!config.siteEnabled) return { seeded: false, reason: 'disabled' };

  const db = getDb();
  const contentCount = db.prepare('SELECT COUNT(*) AS c FROM site_contents').get().c;
  const noteCount = db.prepare('SELECT COUNT(*) AS c FROM site_notes').get().c;
  if (contentCount > 0 && noteCount > 0) return { seeded: false, reason: 'already-seeded' };

  const contentPath = path.join(config.siteDataDir, 'content.js');
  if (!fs.existsSync(contentPath)) {
    logger.warn(`[site] 未找到站点内容源 ${contentPath}，跳过站点内容种子（SITE_ROOT 配置是否正确？）`);
    return { seeded: false, reason: 'content.js-not-found' };
  }

  const win = loadContentJs(contentPath);
  if (!win) return { seeded: false, reason: 'parse-failed' };

  let contents = 0;
  let notes = 0;

  const tx = db.transaction(() => {
    if (contentCount === 0) {
      if (Array.isArray(win.NAV_ITEMS)) {
        insertContent(db, 'nav', 'main', { version: 1, items: win.NAV_ITEMS });
        contents += 1;
      }
      if (Array.isArray(win.NOTICE_MESSAGES)) {
        insertContent(db, 'notices', 'main', { version: 1, messages: win.NOTICE_MESSAGES });
        contents += 1;
      }
      // 排班：优先 data/schedule.json（当前线上生效版本），否则退回 SECTIONS.B12
      const scheduleFile = readSiteJson('schedule.json');
      if (scheduleFile && Array.isArray(scheduleFile.tabs)) {
        insertContent(db, 'schedule', 'main', {
          version: scheduleFile.version || '',
          tabs: scheduleFile.tabs,
        });
        contents += 1;
      } else if (win.SECTIONS && win.SECTIONS.B12 && Array.isArray(win.SECTIONS.B12.tabs)) {
        insertContent(db, 'schedule', 'main', {
          version: win.SECTIONS.B12.version || '',
          tabs: win.SECTIONS.B12.tabs,
        });
        contents += 1;
      }
      if (win.SECTIONS) {
        for (const key of EDITABLE_SECTIONS) {
          const section = win.SECTIONS[key];
          if (section && typeof section === 'object') {
            insertContent(db, 'section', key, section);
            contents += 1;
          }
        }
      }
    }

    if (noteCount === 0) {
      const published = readSiteJson('notes.json');
      const source = Array.isArray(published) ? published : Array.isArray(win.NOTES_B0) ? win.NOTES_B0 : [];
      const insertNote = db.prepare(
        'INSERT INTO site_notes (note_key, title, html, sort) VALUES (?, ?, ?, ?)',
      );
      source.forEach((item, index) => {
        if (!item || !item.id || !item.title) return;
        insertNote.run(String(item.id), String(item.title), String(item.html || ''), index * 10);
        notes += 1;
      });
    }
  });
  tx();

  logger.info(`[site] 站点内容种子完成：内容 ${contents} 项 / 提示 ${notes} 条（源：${contentPath}）`);
  return { seeded: true, contents, notes };
}

export default seedSiteContent;
