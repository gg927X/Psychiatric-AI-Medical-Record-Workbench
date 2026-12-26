/**
 * SQLite 连接管理。
 * 职责：better-sqlite3 单例连接，开启外键与 WAL；按需创建数据库目录。
 */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from '../config/index.js';

/** @type {import('better-sqlite3').Database|null} */
let db = null;

/**
 * 获取数据库连接单例（首次调用时建立连接并设置 PRAGMA）。
 * @returns {import('better-sqlite3').Database}
 */
export function getDb() {
  if (db) return db;
  const dir = path.dirname(config.dbPath);
  fs.mkdirSync(dir, { recursive: true });
  db = new Database(config.dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  // 多进程并发写同一库（后端 + 迁移脚本 + 运维脚本）时，默认 0 等待会直接抛 SQLITE_BUSY，
  // 表现为随机的「写入失败 500」。SQLite 官方建议配合 WAL 设置一个 busy_timeout。
  db.pragma('busy_timeout = 5000');
  return db;
}

/**
 * 关闭数据库连接（进程退出时使用）。
 */
export function closeDb() {
  if (db) {
    try {
      db.close();
    } finally {
      db = null;
    }
  }
}

export default getDb;
