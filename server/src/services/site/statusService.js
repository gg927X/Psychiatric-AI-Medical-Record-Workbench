/**
 * 运行状态服务：统一后台状态页用。
 * 聚合：本服务、站点目录、提示服务（tips 8002 过渡期）、磁盘、最近发布。
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { config } from '../../config/index.js';
import { getDb } from '../../db/connection.js';
import { getLastRelease } from './sitePublish.js';
import { recentAssets } from './assetService.js';
import { getAppInfo } from '../../utils/appInfo.js';

/** 探测 tips 服务（未启动时 alive=false，不抛错） */
function pingTips(timeoutMs = 1500) {
  return new Promise((resolve) => {
    const started = Date.now();
    const req = http.get(
      { host: '127.0.0.1', port: 8002, path: '/api/ping', timeout: timeoutMs },
      (res) => {
        res.resume();
        resolve({ alive: res.statusCode === 200, latencyMs: Date.now() - started });
      },
    );
    req.on('timeout', () => {
      req.destroy();
      resolve({ alive: false, latencyMs: Date.now() - started });
    });
    req.on('error', () => resolve({ alive: false, latencyMs: Date.now() - started }));
  });
}

/** 站点数据文件状态 */
function dataFiles() {
  const dir = config.siteDataDir;
  const names = ['nav.json', 'notices.json', 'sections.json', 'schedule.json', 'notes.json', 'site-meta.json'];
  const out = {};
  for (const name of names) {
    const abs = path.join(dir, name);
    try {
      const st = fs.statSync(abs);
      out[name] = { exists: true, size: st.size, mtime: st.mtime.toISOString() };
    } catch {
      out[name] = { exists: false, size: 0, mtime: '' };
    }
  }
  return out;
}

/** 磁盘空间（Windows/Node 18+ statfs） */
function diskInfo() {
  try {
    const st = fs.statfsSync(config.siteRoot);
    return {
      freeBytes: Number(st.bavail) * Number(st.bsize),
      totalBytes: Number(st.blocks) * Number(st.bsize),
    };
  } catch {
    return { freeBytes: 0, totalBytes: 0 };
  }
}

/**
 * 状态汇总。
 * @returns {Promise<object>}
 */
export async function getStatus() {
  const tips = await pingTips();
  const db = getDb();
  return {
    app: getAppInfo(),
    node: {
      version: process.version,
      uptimeSec: Math.round(process.uptime()),
      memoryMB: Math.round(process.memoryUsage().rss / 1024 / 1024),
      env: config.env,
      dbPath: config.dbPath,
    },
    site: {
      enabled: config.siteEnabled,
      root: config.siteRoot,
      rootExists: fs.existsSync(config.siteRoot),
      dataDir: config.siteDataDir,
      backupDir: config.siteBackupDir,
      files: dataFiles(),
    },
    services: { tips },
    counts: {
      contents: db.prepare('SELECT COUNT(*) AS c FROM site_contents').get().c,
      notes: db.prepare('SELECT COUNT(*) AS c FROM site_notes').get().c,
      pendingReviews: db
        .prepare("SELECT COUNT(*) AS c FROM site_note_drafts WHERE status = 'pending'")
        .get().c,
      releases: db.prepare('SELECT COUNT(*) AS c FROM site_releases').get().c,
      assets: db.prepare('SELECT COUNT(*) AS c FROM site_assets').get().c,
    },
    disk: diskInfo(),
    lastRelease: getLastRelease(),
    recentAssets: recentAssets(10),
    time: new Date().toISOString(),
  };
}

export default { getStatus };
