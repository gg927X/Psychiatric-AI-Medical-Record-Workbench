/**
 * 管理台统计服务（管理员专用）。
 *
 * 职责：为「管理中心」总览页提供**聚合数据**。
 *
 * 隐私与安全（硬约束）：
 *   - 只输出计数、日期与账号维度的元信息；**绝不返回患者姓名、病历号、入院时间、报告正文**；
 *   - **绝不返回任何密钥**（DeepSeek Key / 自定义 Key 一律不出现，只返回「已配置账号数」）；
 *   - **不返回数据库文件路径**（路径里可能含 Windows 用户名），只返回体积。
 *
 * 口径说明：
 *   - 「今日新增」「近 7 日」统一用 **SQLite 的 date('now','localtime')** 计算，
 *     不在 Node 侧拼日期：库里的 created_at 是 localtime 写入的，用前者才能与数据同源，
 *     否则跨时区/夏令时会整体错位一天。
 *   - 统计覆盖全库（管理员视角），不按 user_id 过滤。
 */
import fs from 'node:fs';
import { getDb } from '../db/connection.js';
import { config } from '../config/index.js';
import { now } from '../utils/datetime.js';

/** 趋势图天数（含今天） */
export const TREND_DAYS = 7;
/** 最近账号 / 公告取几条 */
const RECENT_LIMIT = 5;

/** 取首行首列（COUNT 结果） */
function scalar(sql) {
  const row = getDb().prepare(sql).get();
  if (!row) return 0;
  return Number(Object.values(row)[0]) || 0;
}

/** 数据库文件体积（取不到按 0 处理，不影响页面） */
function dbSizeBytes() {
  try {
    return fs.statSync(config.dbPath).size;
  } catch {
    return 0;
  }
}

/**
 * 近 N 日趋势：用递归 CTE 生成连续日期，避免「某天没有数据就整天缺失」导致柱子错位。
 * @returns {Array<{ date: string, label: string, patients: number, records: number, analyses: number }>}
 */
function buildTrend() {
  const rows = getDb()
    .prepare(
      `WITH RECURSIVE days(day) AS (
         SELECT date('now','localtime','-${TREND_DAYS - 1} day')
         UNION ALL
         SELECT date(day, '+1 day') FROM days WHERE day < date('now','localtime')
       )
       SELECT
         d.day AS day,
         (SELECT COUNT(*) FROM patients       p WHERE date(p.created_at) = d.day) AS patients,
         (SELECT COUNT(*) FROM medical_records r WHERE date(r.created_at) = d.day) AS records,
         (SELECT COUNT(*) FROM ai_analyses     a WHERE date(a.created_at) = d.day) AS analyses
       FROM days d`,
    )
    .all();
  return rows.map((r) => ({
    date: r.day,
    // 只给 MM-DD：图表横轴要短，完整日期放 title
    label: String(r.day).slice(5),
    patients: Number(r.patients) || 0,
    records: Number(r.records) || 0,
    analyses: Number(r.analyses) || 0,
  }));
}

/** 最近创建的账号（仅元信息，不含 Key） */
function recentUsers() {
  return getDb()
    .prepare(
      `SELECT u.id, u.user_no, u.username, u.display_name, u.role, u.created_at,
              EXISTS(
                SELECT 1 FROM user_settings s
                 WHERE s.user_id = u.id
                   AND (COALESCE(s.deepseek_api_key,'') <> '' OR COALESCE(s.custom_api_key,'') <> '')
              ) AS has_api_key
         FROM users u
        ORDER BY u.id DESC
        LIMIT ?`,
    )
    .all(RECENT_LIMIT)
    .map((r) => ({
      id: r.id,
      userNo: r.user_no || '',
      username: r.username,
      displayName: r.display_name || '',
      role: r.role === 'admin' ? 'admin' : 'user',
      createdAt: r.created_at,
      hasApiKey: Boolean(r.has_api_key),
    }));
}

/** 最近更新的公告（只取展示所需字段，正文可能较长，这里不带） */
function recentAnnouncements() {
  return getDb()
    .prepare(
      `SELECT id, title, level, enabled, updated_at
         FROM announcements
        ORDER BY datetime(updated_at) DESC, id DESC
        LIMIT ?`,
    )
    .all(RECENT_LIMIT)
    .map((r) => ({
      id: r.id,
      title: r.title,
      level: r.level === 'important' ? 'important' : 'info',
      enabled: Boolean(r.enabled),
      updatedAt: r.updated_at,
    }));
}

export const adminService = {
  /** 管理台总览 */
  overview() {
    const totals = {
      users: scalar('SELECT COUNT(*) FROM users'),
      admins: scalar("SELECT COUNT(*) FROM users WHERE role = 'admin'"),
      usersWithKey: scalar(
        `SELECT COUNT(*) FROM user_settings
          WHERE COALESCE(deepseek_api_key,'') <> '' OR COALESCE(custom_api_key,'') <> ''`,
      ),
      patients: scalar('SELECT COUNT(*) FROM patients'),
      records: scalar('SELECT COUNT(*) FROM medical_records'),
      labReports: scalar('SELECT COUNT(*) FROM lab_reports'),
      imagingReports: scalar('SELECT COUNT(*) FROM imaging_reports'),
      analyses: scalar('SELECT COUNT(*) FROM ai_analyses'),
      announcements: scalar('SELECT COUNT(*) FROM announcements'),
      announcementsEnabled: scalar('SELECT COUNT(*) FROM announcements WHERE enabled = 1'),
    };

    // 今日新增：同一套 date('now','localtime') 口径
    const today = {
      users: scalar("SELECT COUNT(*) FROM users WHERE date(created_at) = date('now','localtime')"),
      patients: scalar("SELECT COUNT(*) FROM patients WHERE date(created_at) = date('now','localtime')"),
      records: scalar(
        "SELECT COUNT(*) FROM medical_records WHERE date(created_at) = date('now','localtime')",
      ),
      analyses: scalar("SELECT COUNT(*) FROM ai_analyses WHERE date(created_at) = date('now','localtime')"),
    };

    return {
      totals,
      today,
      trend: buildTrend(),
      recentUsers: recentUsers(),
      recentAnnouncements: recentAnnouncements(),
      runtime: {
        // 只暴露「怎么连的」，不暴露「连到哪」：院内地址与 Key 都不出现在这里
        llmMock: config.llmMock,
        labFetchMode: config.labFetchMode,
        risConfigured: Boolean(config.risBaseUrl),
        dbSizeBytes: dbSizeBytes(),
        nodeVersion: process.version,
        generatedAt: new Date().toISOString(),
      },
    };
  },

  /** 管理员：按账号统计功能用量（只返回计数，不含患者隐私数据） */
  usage(days = 0) {
    const db = getDb();
    const rangeDays = Math.max(0, Math.min(3650, Number(days) || 0));
    const dayFilter = rangeDays > 0
      ? `date(created_at) >= date('now','localtime','-${rangeDays - 1} day')`
      : '1 = 1';
    const reportDayFilter = rangeDays > 0
      ? `date(r.fetched_at) >= date('now','localtime','-${rangeDays - 1} day')`
      : '1 = 1';

    const users = db
      .prepare(
        `SELECT u.id, u.user_no, u.username, u.display_name, u.role, u.created_at,
           (SELECT COUNT(*) FROM patients p WHERE p.user_id = u.id AND ${dayFilter.replace(/created_at/g, 'p.created_at')}) AS patients,
           (SELECT COUNT(*) FROM medical_records m WHERE m.user_id = u.id AND ${dayFilter.replace(/created_at/g, 'm.created_at')}) AS records,
           (SELECT COUNT(*) FROM lab_reports r JOIN patients p ON p.id = r.patient_id WHERE p.user_id = u.id AND ${reportDayFilter}) AS lab_reports,
           (SELECT COUNT(*) FROM imaging_reports r JOIN patients p ON p.id = r.patient_id WHERE p.user_id = u.id AND ${reportDayFilter}) AS imaging_reports,
           (SELECT COUNT(*) FROM ai_analyses a WHERE a.user_id = u.id AND ${dayFilter.replace(/created_at/g, 'a.created_at')}) AS analyses
         FROM users u
         ORDER BY u.id ASC`,
      )
      .all();

    const typeRows = db
      .prepare(
        `SELECT user_id, analysis_type, COUNT(*) AS c
           FROM ai_analyses
          WHERE ${dayFilter}
          GROUP BY user_id, analysis_type`,
      )
      .all();
    const typeMap = new Map();
    for (const row of typeRows) {
      const bucket = typeMap.get(row.user_id) || {};
      bucket[row.analysis_type] = Number(row.c) || 0;
      typeMap.set(row.user_id, bucket);
    }

    const lastRows = db
      .prepare(
        `SELECT user_id, MAX(ts) AS last_at FROM (
           SELECT user_id, created_at AS ts FROM patients
           UNION ALL
           SELECT user_id, created_at AS ts FROM medical_records
           UNION ALL
           SELECT p.user_id, r.fetched_at AS ts FROM lab_reports r JOIN patients p ON p.id = r.patient_id
           UNION ALL
           SELECT p.user_id, r.fetched_at AS ts FROM imaging_reports r JOIN patients p ON p.id = r.patient_id
           UNION ALL
           SELECT user_id, created_at AS ts FROM ai_analyses
         )
         GROUP BY user_id`,
      )
      .all();
    const lastMap = new Map(lastRows.map((row) => [row.user_id, row.last_at]));

    return {
      rangeDays,
      generatedAt: now(),
      users: users.map((row) => {
        const types = typeMap.get(row.id) || {};
        return {
          id: row.id,
          userNo: row.user_no || '',
          username: row.username,
          displayName: row.display_name || '',
          role: row.role === 'admin' ? 'admin' : row.role === 'editor' ? 'editor' : 'user',
          createdAt: row.created_at,
          lastActiveAt: lastMap.get(row.id) || null,
          counts: {
            patients: Number(row.patients) || 0,
            records: Number(row.records) || 0,
            labReports: Number(row.lab_reports) || 0,
            imagingReports: Number(row.imaging_reports) || 0,
            analyses: Number(row.analyses) || 0,
          },
          analysisTypes: {
            labInterpret: types.lab_interpret || 0,
            labTrend: types.lab_trend || 0,
            labSummary: types.lab_summary || 0,
            imagingInterpret: types.imaging_interpret || 0,
            imagingSummary: types.imaging_summary || 0,
            comprehensive: types.lab_imaging_summary || 0,
          },
        };
      }),
    };
  },
};

export default adminService;
