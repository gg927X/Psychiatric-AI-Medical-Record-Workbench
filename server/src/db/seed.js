/**
 * 数据库初始化与种子数据。
 * 职责：读取 schema.sql 建表（幂等），并按需创建初始账号与默认配置行。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { getDb } from './connection.js';
import { config } from '../config/index.js';
import { USER_NO_BASE, assignUserNo, backfillUserNo } from '../utils/userNo.js';
import { pinyinOfName } from '../utils/pinyin.js';
import { seedSiteContent } from '../services/site/siteSeed.js';
import { recordProgressionService } from '../services/recordProgressionService.js';
import { migrateInlineNoteButtons, migrateB0GuideGroups, migrateContentButtonsToXlsx } from '../services/site/noteService.js';
import { DB_SCHEMA_VERSION } from './schemaVersion.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

/** bcrypt 加盐轮数 */
const SALT_ROUNDS = 10;

/**
 * 执行 schema.sql（全量 DDL，幂等）。
 * @returns {string[]} 执行后数据库中存在的业务表名
 */
export function runSchema() {
  const db = getDb();
  const sql = fs.readFileSync(SCHEMA_PATH, 'utf8');
  db.exec(sql);
  db.pragma(`user_version = ${DB_SCHEMA_VERSION}`);
  return listTables();
}

/** 患者病情字段（老库需补列；列名为固定白名单，可安全拼入 DDL） */
const PATIENT_CLINICAL_COLUMNS = [
  'chief_complaint', // 主诉
  'present_illness', // 现病史
  'past_history', // 既往病史
  'current_diagnosis', // 目前诊断
  'mental_exam', // 精神检查
  'current_medication', // 目前用药
];

/** 病人列表导入新增的患者字段（老库需补列；固定白名单） */
const PATIENT_LIST_COLUMNS = [
  ['bed_no', 'TEXT'], // 床号（保留前导零）
  ['gender', 'TEXT'], // 性别
  ['age', 'INTEGER'], // 年龄
  ['inpatient_serial_no', 'TEXT'], // 住院流水号（暂不展示）
];

/**
 * 多住院迁移：建住院记录表，为每个存量患者生成默认住院，并把历史病历/检验/检查归入该次住院。
 * 幂等；已有住院记录的患者不会重复生成。
 */
function migratePatientVisits(db) {
  const ensureVisitColumn = (table) => {
    const cols = db.pragma(`table_info(${table})`).map((col) => col.name);
    if (cols.length > 0 && !cols.includes('visit_id')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN visit_id INTEGER REFERENCES patient_visits(id) ON DELETE SET NULL`);
    }
  };
  ensureVisitColumn('lab_reports');
  ensureVisitColumn('medical_records');
  ensureVisitColumn('imaging_reports');

  const missingVisits = db
    .prepare(
      `SELECT p.* FROM patients p
        WHERE NOT EXISTS (SELECT 1 FROM patient_visits v WHERE v.patient_id = p.id)
        ORDER BY p.id ASC`,
    )
    .all();
  if (missingVisits.length > 0) {
    const insertVisit = db.prepare(
      `INSERT INTO patient_visits
         (patient_id, user_id, inpatient_serial_no, admission_time, discharge_time, bed_no,
          age_at_admission, primary_diagnosis, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 'migration', ?, ?)`,
    );
    const backfill = db.transaction((rows) => {
      for (const p of rows) {
        insertVisit.run(
          p.id,
          p.user_id,
          p.inpatient_serial_no || null,
          p.admission_time,
          p.bed_no || null,
          p.age === null || p.age === undefined ? null : Number(p.age),
          p.current_diagnosis || null,
          p.created_at || null,
          p.updated_at || null,
        );
      }
    });
    backfill(missingVisits);
  }

  // 历史业务数据默认归入该患者的当前/最近住院（每个存量患者迁移后只有一条默认住院）
  const defaultVisitSql =
    `(SELECT v.id FROM patient_visits v WHERE v.patient_id = %TABLE%.patient_id
      ORDER BY (v.discharge_time IS NULL) DESC, v.admission_time DESC, v.id DESC LIMIT 1)`;
  for (const table of ['lab_reports', 'medical_records', 'imaging_reports']) {
    db.exec(`UPDATE ${table} SET visit_id = ${defaultVisitSql.replace('%TABLE%', table)} WHERE visit_id IS NULL`);
  }

  db.exec('CREATE INDEX IF NOT EXISTS idx_reports_visit ON lab_reports(visit_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_records_visit ON medical_records(visit_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_imaging_visit ON imaging_reports(visit_id)');
}

/**
 * 重建 patients 表，移除旧的 UNIQUE(user_id, medical_record_no) 表约束，
 * 改为「仅非空病历号唯一」的部分唯一索引，允许导入患者暂不配置病历号。
 * 必须在 foreign_keys=OFF 下执行，避免 DROP TABLE 触发子表外键行为。
 */
function rebuildPatientsTableForOptionalMrn(db) {
  const oldColumns = db.pragma('table_info(patients)').map((col) => col.name);
  const targetColumns = [
    'id', 'user_id', 'name', 'name_initials', 'name_pinyin', 'medical_record_no',
    'admission_time', 'archived', 'archived_at', 'bed_no', 'gender', 'age',
    'inpatient_serial_no', 'chief_complaint', 'present_illness', 'past_history',
    'current_diagnosis', 'mental_exam', 'current_medication', 'created_at', 'updated_at',
  ];
  const copyColumns = targetColumns.filter((col) => oldColumns.includes(col));
  const hadFk = Number(db.pragma('foreign_keys', { simple: true })) === 1;

  if (hadFk) db.pragma('foreign_keys = OFF');
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('DROP TABLE IF EXISTS patients_new');
      db.exec(`
CREATE TABLE patients_new (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id             INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name                TEXT    NOT NULL,
  name_initials       TEXT,
  name_pinyin         TEXT,
  medical_record_no   TEXT    NOT NULL DEFAULT '',
  admission_time      TEXT    NOT NULL,
  archived            INTEGER NOT NULL DEFAULT 0,
  archived_at         TEXT,
  bed_no              TEXT,
  gender              TEXT,
  age                 INTEGER,
  inpatient_serial_no TEXT,
  chief_complaint     TEXT,
  present_illness     TEXT,
  past_history        TEXT,
  current_diagnosis   TEXT,
  mental_exam         TEXT,
  current_medication  TEXT,
  created_at          TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at          TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
      `);
      db.exec(
        `INSERT INTO patients_new (${copyColumns.join(', ')}) SELECT ${copyColumns.join(', ')} FROM patients`,
      );
      db.exec('DROP TABLE patients');
      db.exec('ALTER TABLE patients_new RENAME TO patients');
      db.exec('CREATE INDEX IF NOT EXISTS idx_patients_user ON patients(user_id)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_patients_mrn ON patients(user_id, medical_record_no)');
      db.exec(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_patients_user_mrn ON patients(user_id, medical_record_no) WHERE medical_record_no IS NOT NULL AND medical_record_no <> ''",
      );
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* ignore rollback error */
      }
      throw err;
    }
  } finally {
    if (hadFk) db.pragma('foreign_keys = ON');
  }
}

/**
 * 幂等迁移：补齐历史库缺失的列/约束/数据（不依赖 schema.sql 的 CREATE IF NOT EXISTS）。
 * 处理项：
 *   1) users.role        —— 老库缺角色列（管理员功能引入）；
 *   2) users.user_no     —— 8 位纯数字用户编号（对外展示的用户 ID）；
 *   3) user_no 回填      —— 存量账号按 id 升序补成 10000001、10000002…
 *   4) user_no 唯一索引  —— 必须在回填之后建，避免历史重复值导致建索引失败；
 *   5) patients 病情字段 —— 主诉/现病史/既往病史/目前诊断/精神检查/目前用药；
 *   6) ai_analyses.result_json —— 影像 AI 分析的结构化结果（老库补列）；
 *   7) uq_imaging_reports_req —— 清理历史中间构建遗留的申请单号唯一索引（SQLite 不随 DDL 删除回收）。
 * 说明：可安全重复执行；已是新库时除回填外均为空操作。
 * @returns {{ migrated: boolean, userNoBackfilled: number }}
 */
export function migrateSchema() {
  const db = getDb();
  let migrated = false;

  const columns = db.pragma('table_info(users)');
  const hasRole = columns.some((col) => col.name === 'role');
  if (!hasRole) {
    db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'");
    migrated = true;
  }

  const hasUserNo = columns.some((col) => col.name === 'user_no');
  if (!hasUserNo) {
    db.exec('ALTER TABLE users ADD COLUMN user_no TEXT');
    migrated = true;
  }

  // 令牌版本（改密吊销旧会话）：老库补列，幂等；新库由 schema.sql 直接带。
  if (!columns.some((col) => col.name === 'token_version')) {
    db.exec('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0');
    migrated = true;
  }

  // 患者病情字段：老库逐列补齐（ADD COLUMN 可空，不加默认值，避免全表重写）
  const patientCols = db.pragma('table_info(patients)').map((col) => col.name);
  for (const col of PATIENT_CLINICAL_COLUMNS) {
    if (!patientCols.includes(col)) {
      db.exec(`ALTER TABLE patients ADD COLUMN ${col} TEXT`);
      migrated = true;
    }
  }
  // 患者归档：老库补列（幂等）
  if (!patientCols.includes('archived')) {
    db.exec('ALTER TABLE patients ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
    migrated = true;
  }
  if (!patientCols.includes('archived_at')) {
    db.exec('ALTER TABLE patients ADD COLUMN archived_at TEXT');
    migrated = true;
  }
  // 病人列表导入字段：老库逐列补齐
  for (const [col, ddl] of PATIENT_LIST_COLUMNS) {
    if (!patientCols.includes(col)) {
      db.exec(`ALTER TABLE patients ADD COLUMN ${col} ${ddl}`);
      migrated = true;
    }
  }
  // 允许导入患者暂不配置病历号：旧表若仍带表级 UNIQUE(user_id, medical_record_no)，重建表约束。
  const patientTableSql =
    db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='patients'").get()?.sql || '';
  if (/UNIQUE\s*\(\s*user_id\s*,\s*medical_record_no\s*\)/i.test(patientTableSql)) {
    rebuildPatientsTableForOptionalMrn(db);
    migrated = true;
  }
  // 仅非空病历号在账号内唯一；导入的未配置病历号患者可以有多条空值
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_patients_user_mrn ON patients(user_id, medical_record_no) WHERE medical_record_no IS NOT NULL AND medical_record_no <> ''",
  );

  // 姓名拼音：存量患者回填，并建立搜索索引（生产库部署后由迁移自动生成）
  if (!patientCols.includes('name_initials')) {
    db.exec('ALTER TABLE patients ADD COLUMN name_initials TEXT');
    migrated = true;
  }
  if (!patientCols.includes('name_pinyin')) {
    db.exec('ALTER TABLE patients ADD COLUMN name_pinyin TEXT');
    migrated = true;
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_patients_pinyin ON patients(user_id, name_initials)');
  const pendingPinyin = db
    .prepare("SELECT id, name FROM patients WHERE name_initials IS NULL OR name_initials = ''")
    .all();
  if (pendingPinyin.length > 0) {
    const updatePinyin = db.prepare(
      'UPDATE patients SET name_initials = ?, name_pinyin = ? WHERE id = ?',
    );
    const backfill = db.transaction((rows) => {
      for (const row of rows) {
        const py = pinyinOfName(row.name);
        updatePinyin.run(py.initials, py.full, row.id);
      }
    });
    backfill(pendingPinyin);
    migrated = true;
  }

  // AI 分析结构化结果（影像模块）：老库补列，幂等。
  // 新库由 schema.sql 的建表语句直接带该列，这里只处理历史库；ALTER TABLE 不可重入，故必须先判断。
  const analysisCols = db.pragma('table_info(ai_analyses)').map((col) => col.name);
  if (!analysisCols.includes('result_json')) {
    db.exec('ALTER TABLE ai_analyses ADD COLUMN result_json TEXT');
    migrated = true;
  }

  // —— user_settings 多 Provider + 首次引导（老库补列，幂等）——
  // provider 带非空默认值，SQLite 中合法且不触发全表重写；列名为固定白名单，可安全拼入 DDL。
  const settingsCols = db.pragma('table_info(user_settings)').map((col) => col.name);
  const settingsAdditions = [
    ['provider', "TEXT NOT NULL DEFAULT 'deepseek'"],
    ['base_url', 'TEXT'],
    ['custom_api_key', 'TEXT'],
    ['onboarding_completed', 'INTEGER NOT NULL DEFAULT 0'],
  ];
  for (const [col, ddl] of settingsAdditions) {
    if (!settingsCols.includes(col)) {
      db.exec(`ALTER TABLE user_settings ADD COLUMN ${col} ${ddl}`);
      migrated = true;
    }
  }

  // —— medical_records 用药快照 + 批量生成字段（老库补列，幂等）——
  const recordCols = db.pragma('table_info(medical_records)').map((col) => col.name);
  const recordAdditions = [
    ['current_medication', 'TEXT'],
    ['record_date', 'TEXT'], // 记录日期 'YYYY-MM-DD'
    ['seq_no', 'INTEGER'], // 同批次内序号（1 起）
    ['batch_id', 'TEXT'], // 批次标识
  ];
  for (const [col, ddl] of recordAdditions) {
    if (!recordCols.includes(col)) {
      db.exec(`ALTER TABLE medical_records ADD COLUMN ${col} ${ddl}`);
      migrated = true;
    }
  }
  // 按批次查询索引：旧库需在 ALTER 补列之后才能建；新库同样由这里建
  // （schema.sql 不再直接建该索引，否则老库启动会在 CREATE INDEX 处报 no such column）
  db.exec('CREATE INDEX IF NOT EXISTS idx_records_batch ON medical_records(batch_id)');

  // ── 提示条目结构化按钮（老库补列，幂等）──
  for (const table of ['site_notes', 'site_note_drafts', 'site_note_trash']) {
    try {
      const cols = db.pragma(`table_info(${table})`).map((col) => col.name);
      if (cols.length > 0 && !cols.includes('buttons')) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN buttons TEXT NOT NULL DEFAULT '[]'`);
        migrated = true;
      }
    } catch {
      /* 表尚未创建时忽略，schema.sql 会补 */
    }
  }

  // ── 已发布提示的标题胶囊颜色（老库补列，幂等）──
  try {
    const cols = db.pragma('table_info(site_notes)').map((col) => col.name);
    if (cols.length > 0 && !cols.includes('color')) {
      db.exec("ALTER TABLE site_notes ADD COLUMN color TEXT NOT NULL DEFAULT 'default'");
      migrated = true;
    }
  } catch {
    /* 表尚未创建时忽略，schema.sql 会补 */
  }

  // ── deploy_jobs 版本/发布说明（老库补列，幂等）──
  // 上传时存入包内 manifest.version / gitShort / RELEASE-NOTES，供更新中心展示历史更新内容。
  const deployCols = db.pragma('table_info(deploy_jobs)').map((col) => col.name);
  if (deployCols.length > 0) {
    const deployAdditions = [
      ['version', 'TEXT'],
      ['git_sha', 'TEXT'],
      ['release_notes', 'TEXT'],
    ];
    for (const [col, ddl] of deployAdditions) {
      if (!deployCols.includes(col)) {
        db.exec(`ALTER TABLE deploy_jobs ADD COLUMN ${col} ${ddl}`);
        migrated = true;
      }
    }
  }

  // 存量账号回填 8 位编号（幂等：已有编号的不动）
  const { backfilled } = backfillUserNo(db);
  // 回填完成后再建唯一索引，保证「用户 ID」全局不重复
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_user_no ON users(user_no)');

  // 兜底：任何绕过 userService 的直接 INSERT（脚本/测试/未来新增入口）也自动获得 8 位编号。
  // 公式与 utils/userNo.js 共用同一个常量，避免两处口径不一致。
  db.exec(`
CREATE TRIGGER IF NOT EXISTS trg_users_user_no
AFTER INSERT ON users FOR EACH ROW
WHEN NEW.user_no IS NULL OR TRIM(NEW.user_no) = ''
BEGIN
  UPDATE users SET user_no = CAST(${USER_NO_BASE} + NEW.id AS TEXT) WHERE id = NEW.id;
END;
`);

  // 清理历史中间构建遗留的唯一索引（SQLite 删 DDL 不会回收索引）。
  // 该索引会让「两行写入同一 requisition_id」时抛 UNIQUE constraint failed 且无法自愈。
  // 位置：initDatabase 中 runSchema() 已先建好 imaging_reports 表，故此处执行满足「表就绪后再清理」；
  // 索引在干净库上本就不存在，IF EXISTS 使其为幂等空操作。
  db.exec('DROP INDEX IF EXISTS uq_imaging_reports_req');

  // 多住院迁移：为存量患者创建默认住院，并把历史病历/检验/检查归入该住院
  migratePatientVisits(db);

  return { migrated, userNoBackfilled: backfilled };
}

/**
 * 列出当前数据库中的所有业务表（排除 sqlite 内部表）。
 * @returns {string[]}
 */
export function listTables() {
  const db = getDb();
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
}

/**
 * 确保指定用户存在 user_settings 行（不存在则插入默认行）。
 * @param {number} userId
 * @returns {{ created: boolean }}
 */
export function ensureSettingsRow(userId) {
  const db = getDb();
  const row = db.prepare('SELECT id FROM user_settings WHERE user_id = ?').get(userId);
  if (row) return { created: false };
  db.prepare(
    'INSERT INTO user_settings (user_id, model_name, gen_params) VALUES (?, ?, ?)',
  ).run(userId, config.deepseekDefaultModel, '{}');
  return { created: true };
}

/**
 * 创建/校验初始账号（读 .env 的 INIT_ADMIN_USER / INIT_ADMIN_PASSWORD）。
 * @returns {{ id: number, username: string, created: boolean }}
 */
export function ensureAdmin() {
  const db = getDb();
  const username = config.initAdminUser;
  const password = config.initAdminPassword;

  const existing = db.prepare('SELECT id, username, role FROM users WHERE username = ?').get(username);
  if (existing) {
    // 老库升级场景：已存在的初始账号也需要补成管理员角色
    if (existing.role !== 'admin') {
      db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(existing.id);
    }
    ensureSettingsRow(existing.id);
    return { id: existing.id, username: existing.username, created: false };
  }

  if (!String(password ?? '').trim()) {
    throw new Error(
      '首次初始化数据库需要设置 INIT_ADMIN_PASSWORD（请在 server/.env 中填写强密码，或在首次初始化时通过环境变量提供）。',
    );
  }
  const passwordHash = bcrypt.hashSync(password, SALT_ROUNDS);
  // 全新库：migrateSchema 执行时还没有任何账号，无法回填，因此插入后立即分配 8 位编号
  const info = db
    .prepare('INSERT INTO users (username, password_hash, display_name, role) VALUES (?, ?, ?, ?)')
    .run(username, passwordHash, '管理员', 'admin');
  const userId = Number(info.lastInsertRowid);
  assignUserNo(db, userId);
  ensureSettingsRow(userId);
  return { id: userId, username, created: true };
}

/**
 * 初始化数据库：建表 + 种子账号（幂等，可安全重复调用）。
 * @returns {{ tables: string[], admin: { id: number, username: string, created: boolean }, dbPath: string }}
 */
export function initDatabase() {
  const tables = runSchema();
  migrateSchema(); // 建表后、种子前：为历史库补齐新增列
  const admin = ensureAdmin();
  // 病种进展模板 seed（幂等：只补缺失的内置 key，绝不覆盖管理员修改）
  let progressionTemplates = { inserted: 0, skipped: true };
  try {
    progressionTemplates = recordProgressionService.ensureSeeded();
  } catch (err) {
    progressionTemplates = { inserted: 0, skipped: true, error: err.message };
  }
  // 站点内容种子：首次运行时从站点 data/content.js + notes.json 抽取（幂等，失败不影响启动）
  let site = { seeded: false, reason: 'skipped' };
  if (config.siteEnabled) {
    try {
      site = seedSiteContent();
    } catch (err) {
      site = { seeded: false, reason: err.message };
    }
  } else {
    site = { seeded: false, reason: 'site-disabled' };
  }
  // 兼容旧版本：把提示 HTML 中的内联按钮拆成结构化 buttons（幂等）
  let noteButtonsMigrated = 0;
  try {
    noteButtonsMigrated = migrateInlineNoteButtons(admin.id);
  } catch (err) {
    /* 迁移失败不影响启动；管理后台仍可手工编辑 */
  }
  // 兼容旧版本 B0：顶部指南分组整体并入「其他提示」（幂等）
  let b0GuideGroupsMigrated = 0;
  try {
    b0GuideGroupsMigrated = migrateB0GuideGroups(admin.id);
  } catch (err) {
    /* 迁移失败不影响启动；内容中心仍可手工调整 */
  }
  // 提示按钮：有同名 xlsx 的 .htm 改为直接打开 xlsx（幂等）
  let xlsxButtonsMigrated = 0;
  try {
    xlsxButtonsMigrated = migrateContentButtonsToXlsx(admin.id);
  } catch (err) {
    /* 迁移失败不影响启动 */
  }
  return { tables, admin, site, progressionTemplates, noteButtonsMigrated, b0GuideGroupsMigrated, xlsxButtonsMigrated, dbPath: config.dbPath };
}

export default initDatabase;
