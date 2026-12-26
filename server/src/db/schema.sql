-- =====================================================================
-- AI病历生成与结果分析系统（精神科）· SQLite 完整 DDL
-- 文件：server/src/db/schema.sql
-- 说明：7 张主表 + audit_logs，含主键、外键、唯一约束、索引、created_at/updated_at
--       默认值与自动维护 updated_at 的触发器。时间统一 TEXT 存储 YYYY-MM-DD HH:mm:ss（本地时间）。
-- 执行：由 server/src/db/seed.js 读取并通过 db.exec() 执行（可重复执行，幂等）。
-- =====================================================================

-- ============ 基础 PRAGMA ============
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

-- ============ 1. 用户 ============
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_no       TEXT,                              -- 对外用户ID：8 位纯数字（10000001 起）；唯一索引在 migrateSchema 中建
  username      TEXT    NOT NULL UNIQUE,
  password_hash TEXT    NOT NULL,
  display_name  TEXT    NOT NULL DEFAULT '',
  role          TEXT    NOT NULL DEFAULT 'user',  -- 'admin' | 'user'
  token_version INTEGER NOT NULL DEFAULT 0,       -- 令牌版本：改密/重置密码时 +1，使已签发 JWT 全部失效
  created_at    TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at    TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(username);

-- ============ 2. 用户配置（1 对 1） ============
CREATE TABLE IF NOT EXISTS user_settings (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id             INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  deepseek_api_key    TEXT,                     -- DeepSeek provider 的 Key（仅服务端存储）
  provider            TEXT    NOT NULL DEFAULT 'deepseek',  -- 'deepseek' | 'openai_compatible'
  base_url            TEXT,                     -- 仅 provider='openai_compatible' 时生效；空则回退默认
  custom_api_key      TEXT,                     -- 自定义 provider 的 Key（仅服务端存储）
  model_name          TEXT    NOT NULL DEFAULT 'deepseek-chat',
  gen_params          TEXT    NOT NULL DEFAULT '{}',  -- JSON: {wordRange, style, templateOverride,...}
  onboarding_completed INTEGER NOT NULL DEFAULT 0,     -- 0=未完成首次引导，1=已完成
  updated_at          TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);

-- ============ 3. 患者 ============
CREATE TABLE IF NOT EXISTS patients (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name              TEXT    NOT NULL,
  name_initials     TEXT,                    -- 姓名拼音首字母（小写，搜索用）
  name_pinyin       TEXT,                    -- 姓名全拼（小写，搜索用）
  medical_record_no TEXT    NOT NULL DEFAULT '', -- 病历号；导入患者可为空，待用户后续补填
  admission_time    TEXT    NOT NULL,        -- 'YYYY-MM-DD HH:mm:ss'
  archived          INTEGER NOT NULL DEFAULT 0, -- 1 = 已归档，不在当前患者列表展示
  archived_at       TEXT,                    -- 归档时间 'YYYY-MM-DD HH:mm:ss'
  bed_no            TEXT,                    -- 床号（保留前导零文本）
  gender            TEXT,                    -- 性别：男 / 女
  age               INTEGER,                 -- 年龄（整数）
  inpatient_serial_no TEXT,                  -- 住院流水号（系统记录，前台暂不显示）
  -- 病情资料：供病历生成 / 检验分析复用（可为空，建档后补充）
  chief_complaint   TEXT,                    -- 主诉
  present_illness   TEXT,                    -- 现病史
  past_history      TEXT,                    -- 既往病史
  current_diagnosis TEXT,                    -- 目前诊断
  mental_exam       TEXT,                    -- 精神检查
  current_medication TEXT,                   -- 目前用药
  created_at        TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at        TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_patients_user_mrn
  ON patients(user_id, medical_record_no)
  WHERE medical_record_no IS NOT NULL AND medical_record_no <> '';
CREATE INDEX IF NOT EXISTS idx_patients_user   ON patients(user_id);
CREATE INDEX IF NOT EXISTS idx_patients_mrn    ON patients(user_id, medical_record_no);
-- 拼音索引由 migrateSchema 在补齐 name_initials 列后创建（兼容历史库）

-- 住院记录：同一患者可以多次住院；病历号是患者身份，住院流水号是一次住院的标识
CREATE TABLE IF NOT EXISTS patient_visits (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id          INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  user_id             INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  inpatient_serial_no TEXT,
  admission_time      TEXT    NOT NULL,
  discharge_time      TEXT,
  bed_no              TEXT,
  age_at_admission    INTEGER,
  primary_diagnosis   TEXT,
  source              TEXT    NOT NULL DEFAULT 'manual',
  source_batch_id     TEXT,
  created_at          TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at          TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_visits_patient ON patient_visits(patient_id, admission_time DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_visits_serial
  ON patient_visits(patient_id, inpatient_serial_no)
  WHERE inpatient_serial_no IS NOT NULL AND inpatient_serial_no <> '';

-- ============ 4. 检验报告 ============
CREATE TABLE IF NOT EXISTS lab_reports (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id  INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  visit_id    INTEGER REFERENCES patient_visits(id) ON DELETE SET NULL,
  report_time TEXT    NOT NULL,              -- 报告/采样时间（趋势时间轴）
  report_no   TEXT,
  report_type TEXT,
  fetched_at  TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  source_url  TEXT,
  raw_payload TEXT,                          -- JSON 原始解析数据（回溯）
  UNIQUE (patient_id, report_no, report_time)
);
CREATE INDEX IF NOT EXISTS idx_reports_patient ON lab_reports(patient_id, report_time);

-- ============ 5. 检验单项指标 ============
CREATE TABLE IF NOT EXISTS lab_items (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id     INTEGER NOT NULL REFERENCES lab_reports(id) ON DELETE CASCADE,
  item_name     TEXT    NOT NULL,
  item_key      TEXT,                        -- 标准化键（英文缩写，用于跨报告对齐）
  result_value  TEXT,
  numeric_value REAL,                        -- 可空；绘图用
  unit          TEXT,
  ref_range     TEXT,
  abnormal_flag TEXT    NOT NULL DEFAULT 'N' -- 'H' | 'L' | 'N'
);
CREATE INDEX IF NOT EXISTS idx_items_report ON lab_items(report_id);
CREATE INDEX IF NOT EXISTS idx_items_key    ON lab_items(item_key);

-- ============ 6. 生成病历 ============
CREATE TABLE IF NOT EXISTS medical_records (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id       INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  visit_id         INTEGER REFERENCES patient_visits(id) ON DELETE SET NULL,
  diagnosis        TEXT,
  history          TEXT,
  current_medication TEXT,                   -- 保存到历史时的用药快照（供「载入」还原）
  content          TEXT    NOT NULL,         -- 最终正文（可编辑后保存）
  content_raw      TEXT,                     -- AI 原始输出
  template_version TEXT,
  record_date      TEXT,                     -- 记录日期 'YYYY-MM-DD'（批量生成带序号与日期；单份可为空）
  seq_no           INTEGER,                  -- 同批次内的序号（从 1 开始；单份可为空）
  batch_id         TEXT,                     -- 批次标识（同一次批量生成/保存共用）
  created_at       TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at       TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_records_patient ON medical_records(patient_id, created_at);
-- 注意：batch_id 索引不写在这里。老库的 medical_records 无该列时，本文件里的
-- CREATE TABLE IF NOT EXISTS 不会补列，`CREATE INDEX ... (batch_id)` 会直接报
-- 「no such column」导致启动失败。故由 seed.js#migrateSchema() 先 ALTER 补列、再建索引。

-- ============ 7. AI 分析记录 ============
CREATE TABLE IF NOT EXISTS ai_analyses (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  patient_id    INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  analysis_type TEXT    NOT NULL,            -- 'lab_interpret' | 'lab_trend' | 'imaging_interpret' | 'imaging_summary'
  report_ids    TEXT    NOT NULL DEFAULT '[]', -- JSON 数组（影像模块存 imaging_reports.id）
  prompt        TEXT,
  result        TEXT,
  result_json   TEXT,                        -- 结构化结果 JSON（影像分析用；解析失败为 NULL）
  model_name    TEXT,
  created_at    TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_analyses_patient ON ai_analyses(patient_id, created_at);

-- ============ 7b. AI 聊天会话与消息 ============
CREATE TABLE IF NOT EXISTS chat_conversations (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT    NOT NULL DEFAULT '新对话',
  created_at  TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at  TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_chat_conversations_user ON chat_conversations(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS chat_messages (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
  role            TEXT    NOT NULL,            -- user | assistant
  content         TEXT    NOT NULL,
  created_at      TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_conversation ON chat_messages(conversation_id, id);

-- ============ 7c. RSS / Atom 订阅 ============
CREATE TABLE IF NOT EXISTS rss_sources (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT    NOT NULL,
  url           TEXT    NOT NULL,
  category      TEXT    NOT NULL DEFAULT '综合',
  enabled       INTEGER NOT NULL DEFAULT 1,
  sort_order    INTEGER NOT NULL DEFAULT 0,
  last_fetch_at TEXT,
  last_error    TEXT,
  created_at    TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at    TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_rss_sources_enabled ON rss_sources(enabled, sort_order, id);

CREATE TABLE IF NOT EXISTS rss_items (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id     INTEGER NOT NULL REFERENCES rss_sources(id) ON DELETE CASCADE,
  guid          TEXT    NOT NULL,
  title         TEXT    NOT NULL,
  link          TEXT,
  summary       TEXT    NOT NULL DEFAULT '',
  published_at  TEXT,
  created_at    TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE (source_id, guid)
);
CREATE INDEX IF NOT EXISTS idx_rss_items_source ON rss_items(source_id, published_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS rss_user_subscriptions (
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_id     INTEGER NOT NULL REFERENCES rss_sources(id) ON DELETE CASCADE,
  created_at    TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (user_id, source_id)
);

CREATE TABLE IF NOT EXISTS rss_user_item_states (
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id       INTEGER NOT NULL REFERENCES rss_items(id) ON DELETE CASCADE,
  read_at       TEXT,
  favorite_at   TEXT,
  PRIMARY KEY (user_id, item_id)
);
CREATE INDEX IF NOT EXISTS idx_rss_states_user ON rss_user_item_states(user_id, read_at, favorite_at);

-- ============ 8. 操作审计（P2 建议项，预留） ============
CREATE TABLE IF NOT EXISTS audit_logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action     TEXT    NOT NULL,               -- 'login' | 'generate' | 'fetch_lab' | 'save_record' ...
  target     TEXT,
  detail     TEXT,
  created_at TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_logs(user_id, created_at);

-- ============ 9. 系统公告 ============
-- 用途：登录页与全局「公告台」弹窗展示的通知，由管理员在「公告管理」页维护。
-- 展示规则：enabled=1 的公告按 sort_order 升序（同序按 id 倒序，新公告在前）取前 10 条。
CREATE TABLE IF NOT EXISTS announcements (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT    NOT NULL,
  content    TEXT    NOT NULL,
  level      TEXT    NOT NULL DEFAULT 'info',   -- 'info' 普通通知 | 'important' 重要提醒
  enabled    INTEGER NOT NULL DEFAULT 1,        -- 1=展示，0=停用（保留内容但不弹出）
  sort_order INTEGER NOT NULL DEFAULT 0,        -- 数值小的排前面
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_announcements_enabled ON announcements(enabled, sort_order, id);

-- ============ 10. 影像检查报告（RIS） ============
-- 用途：按病历号从院内 RIS 拉取的影像报告元数据 + 报告正文（影像描述 / 影像结论）。
-- 说明：
--   * row_key 是**首次插入时**生成的唯一标记（'meta:<hash16>'，由列表元数据派生），**此后不再变更**；
--     历史库中可能残留 'req:<requisitionid>' 形式，仅为兼容保留。
--     早期设计会在取到正文后把 key 升级为 'req:<id>'，但列表页算出的仍是 'meta:*'，
--     于是「取过正文 → 再拉列表」会因冲突键对不上而插入重复行（QA 缺陷 D1）。
--     故 row_key 一经写入即恒定，报告身份完全由它决定，取正文与重复拉取都不参与判重、都不改动它。
--     键的算法：'meta:' + sha1(医院|patientId|检查日期|类型|部位|方法|科室|dupIndex) 前 16 位
--     （patientId 为库内患者 id，非病历号）；
--     dupIndex 是「同一元组内的出现序号」——同一天同部位做两次检查即 dupIndex=0/1，各自独立成行；
--     整表行号 seq 不参与该键，故院内列表新增记录不会让既有行换键。
--   * requisition_id 为院内申请单号，取正文后回填，**只是信息列**（普通索引），不参与任何唯一键，
--     回填时也**不得**修改 row_key（早期设计在此把 key 升级为 'req:<id>'，正是 D1 重复行的根因）。
--   * hospital_name / report_title 只入库展示，**不进入 AI 提示词**（含机构名，属身份线索）。
CREATE TABLE IF NOT EXISTS imaging_reports (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id        INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  visit_id          INTEGER REFERENCES patient_visits(id) ON DELETE SET NULL,
  row_key           TEXT    NOT NULL,              -- 唯一标记：meta:<hash16>（写一次，不再变更）
  requisition_id    TEXT,                          -- 院内申请单号（requisitionid），正文取到后回填
  exam_date         TEXT    NOT NULL,              -- 'YYYY-MM-DD'（院内为 yyyyMMdd）
  exam_type         TEXT,                          -- 原样存院内类型码：CT/DX/ES/MG/MR/RF/US/XA
  body_part         TEXT,
  exam_method       TEXT,
  exam_dept         TEXT,
  hospital_name     TEXT,                          -- 仅入库，不送 LLM
  report_title      TEXT,                          -- #lblTitle，仅入库展示
  finding           TEXT,                          -- 影像描述 #lblFinding
  impression        TEXT,                          -- 影像结论 #lblImpression
  detail_status     TEXT    NOT NULL DEFAULT 'pending',  -- pending | ok | failed
  detail_error      TEXT,
  detail_fetched_at TEXT,
  fetched_at        TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  source_url        TEXT,
  raw_payload       TEXT,                          -- 原始解析数据（回溯）
  UNIQUE (patient_id, row_key)
);
CREATE INDEX IF NOT EXISTS idx_imaging_patient ON imaging_reports(patient_id, exam_date DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_imaging_status  ON imaging_reports(patient_id, detail_status);
CREATE INDEX IF NOT EXISTS idx_imaging_req     ON imaging_reports(patient_id, requisition_id);

-- ============ 11. 系统级全局提示词（管理员可编辑，覆盖内置默认） ============
-- 空表 = 全站使用内置默认模板；system/user 任一列为 NULL 表示该段回落内置默认。
CREATE TABLE IF NOT EXISTS system_prompts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  prompt_key TEXT NOT NULL UNIQUE,        -- 'medical-record'|'lab-interpret'|'lab-trend'|'imaging-interpret'|'imaging-summary'
  system     TEXT,                        -- NULL = 使用内置默认 system 段
  user       TEXT,                        -- NULL = 使用内置默认 user 段
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TRIGGER IF NOT EXISTS trg_system_prompts_updated
AFTER UPDATE ON system_prompts FOR EACH ROW BEGIN
  UPDATE system_prompts SET updated_at = datetime('now','localtime') WHERE id = OLD.id;
END;

-- ============ 12. 病种进展模板（批量病历的病种管理） ============
-- 用途：管理员可维护「疾病种类 + 病种进展提示词」。批量生成时优先取本表最新 prompt，
--       DB 无数据时回落内置文件（server/src/prompts/progressions/*.txt）。
-- 说明：
--   * 首次初始化时由 seed.js 把 7 个内置模板写入（builtin=1），已存在 key 不覆盖管理员修改；
--   * builtin=1 的模板可编辑/停用，但不可删除；generic（通用模板）始终启用、不可停用/删除；
--   * keywords 为逗号分隔的诊断关键词，priority 越小越优先（帕金森/痴呆需优先于抑郁/焦虑等共病词）。
CREATE TABLE IF NOT EXISTS record_progression_templates (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  template_key TEXT    NOT NULL UNIQUE,        -- 模板 key（内置固定；自定义 custom-<ts>-<rand>）
  label        TEXT    NOT NULL,               -- 病种中文名
  keywords     TEXT    NOT NULL DEFAULT '',    -- 逗号分隔诊断关键词
  prompt       TEXT    NOT NULL DEFAULT '',    -- 病种进展参考（注入批量生成的附加指令）
  builtin      INTEGER NOT NULL DEFAULT 0,     -- 1=内置（不可删除）
  enabled      INTEGER NOT NULL DEFAULT 1,     -- 1=启用（停用后不出现在列表/自动匹配）
  sort_no      INTEGER NOT NULL DEFAULT 100,   -- 列表展示顺序
  priority     INTEGER NOT NULL DEFAULT 50,    -- 自动匹配优先级（越小越优先）
  updated_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at   TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_progression_enabled_sort
  ON record_progression_templates(enabled, sort_no);
CREATE TRIGGER IF NOT EXISTS trg_progression_templates_updated
AFTER UPDATE ON record_progression_templates FOR EACH ROW BEGIN
  UPDATE record_progression_templates SET updated_at = datetime('now','localtime') WHERE id = OLD.id;
END;

-- ============ 触发：自动维护 updated_at ============
CREATE TRIGGER IF NOT EXISTS trg_users_updated
AFTER UPDATE ON users FOR EACH ROW BEGIN
  UPDATE users SET updated_at = datetime('now','localtime') WHERE id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_settings_updated
AFTER UPDATE ON user_settings FOR EACH ROW BEGIN
  UPDATE user_settings SET updated_at = datetime('now','localtime') WHERE id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_patients_updated
AFTER UPDATE ON patients FOR EACH ROW BEGIN
  UPDATE patients SET updated_at = datetime('now','localtime') WHERE id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_records_updated
AFTER UPDATE ON medical_records FOR EACH ROW BEGIN
  UPDATE medical_records SET updated_at = datetime('now','localtime') WHERE id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_announcements_updated
AFTER UPDATE ON announcements FOR EACH ROW BEGIN
  UPDATE announcements SET updated_at = datetime('now','localtime') WHERE id = OLD.id;
END;

-- =====================================================================
-- 统一后台 · 站点内容（2026-11-11 新增）
-- 详见 docs/CONSOLE-DESIGN.md。编辑态存 DB，发布态写 public/data/*.json。
-- =====================================================================

-- 站点内容编辑态：kind = nav | notices | section | schedule
--   nav / notices / schedule 使用 key='main'；section 使用分区 id（B0/B1/B2/B7/B8/B10/B13）
CREATE TABLE IF NOT EXISTS site_contents (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  kind         TEXT    NOT NULL,
  key          TEXT    NOT NULL DEFAULT 'main',
  payload      TEXT    NOT NULL DEFAULT '{}',   -- JSON 文本
  updated_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at   TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  published_at TEXT,
  UNIQUE (kind, key)
);

-- 发布记录：一次发布一行（含 before/after 快照，支持整批回滚）
CREATE TABLE IF NOT EXISTS site_releases (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  kinds      TEXT NOT NULL DEFAULT '[]',   -- JSON 数组，如 ["nav","notices"]
  files      TEXT NOT NULL DEFAULT '[]',   -- JSON 数组，发布/回滚涉及的文件
  before     TEXT NOT NULL DEFAULT '{}',   -- JSON：发布前各 kind 的 payload
  after      TEXT NOT NULL DEFAULT '{}',   -- JSON：发布后各 kind 的 payload
  backup_dir TEXT NOT NULL DEFAULT '',
  note       TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_site_releases_created ON site_releases(created_at DESC, id DESC);

-- 已发布提示条目（对应站点 data/notes.json）
CREATE TABLE IF NOT EXISTS site_notes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  note_key   TEXT    NOT NULL UNIQUE,   -- 英文短横线，如 ct-mri；发布后不可改
  title      TEXT    NOT NULL,
  html       TEXT    NOT NULL DEFAULT '',
  buttons    TEXT    NOT NULL DEFAULT '[]',  -- JSON: [{label,url,color,sub}]
  color      TEXT    NOT NULL DEFAULT 'default', -- 主站标题胶囊颜色：default|gold|blue|red|orange|yellow|green|cyan
  sort       INTEGER NOT NULL DEFAULT 100,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_site_notes_sort ON site_notes(sort, id);

-- 提示草稿 / 审核队列
CREATE TABLE IF NOT EXISTS site_note_drafts (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  note_key     TEXT    NOT NULL,
  title        TEXT    NOT NULL DEFAULT '',
  html         TEXT    NOT NULL DEFAULT '',
  buttons      TEXT    NOT NULL DEFAULT '[]',
  status       TEXT    NOT NULL DEFAULT 'editing', -- editing|pending|approved|rejected|withdrawn
  submitter_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewer_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  review_note  TEXT,
  created_at   TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at   TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_site_note_drafts_key    ON site_note_drafts(note_key, status);
CREATE INDEX IF NOT EXISTS idx_site_note_drafts_status ON site_note_drafts(status, updated_at DESC);

-- 提示操作留痕
CREATE TABLE IF NOT EXISTS site_note_revisions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  note_key   TEXT    NOT NULL,
  action     TEXT    NOT NULL,   -- save_submit|approve|reject|withdraw|publish|delete|reorder
  title      TEXT,
  html       TEXT,
  actor_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  note       TEXT,
  created_at TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_site_note_revisions_key ON site_note_revisions(note_key, id DESC);

-- 站点资源上传审计（图片/PDF/视频替换）
CREATE TABLE IF NOT EXISTS site_assets (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  rel_path    TEXT    NOT NULL,   -- 相对 SITE_ROOT，如 assets/img/xx.png
  sha256      TEXT    NOT NULL,
  size        INTEGER NOT NULL DEFAULT 0,
  backup_path TEXT,
  actor_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_site_assets_path ON site_assets(rel_path, id DESC);

-- 更新任务（Phase 2：上传更新包自动部署）
CREATE TABLE IF NOT EXISTS deploy_jobs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  target      TEXT    NOT NULL,   -- aisite | site
  package     TEXT    NOT NULL,
  sha256      TEXT,
  status      TEXT    NOT NULL DEFAULT 'pending', -- pending|uploaded|running|success|failed|rolled_back
  version     TEXT,              -- 更新包版本（AI站 manifest.version；主站可用 manifest.version/包名）
  git_sha     TEXT,              -- 更新包对应提交（AI站 deploy-manifest.gitShort）
  release_notes TEXT,            -- 包内 RELEASE-NOTES.md / UPDATE.txt 摘要（管理员可见）
  backup_dir  TEXT,
  log         TEXT    NOT NULL DEFAULT '',
  actor_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  finished_at TEXT
);

-- 站点留言反馈（主页「问题反馈」栏目；从 tips 迁入）
CREATE TABLE IF NOT EXISTS site_feedback (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL DEFAULT '',
  dept       TEXT NOT NULL DEFAULT '',
  contact    TEXT NOT NULL DEFAULT '',
  content    TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'new',   -- new | done | hidden
  reply      TEXT NOT NULL DEFAULT '',
  replied_at TEXT NOT NULL DEFAULT '',
  replied_by TEXT NOT NULL DEFAULT '',
  client     TEXT NOT NULL DEFAULT '',      -- sha1(真实来源 IP) 前 12 位，不存明文 IP
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_site_feedback_status ON site_feedback(status, id DESC);

-- 提示条目回收站：删除先进这里，可还原或彻底删除
CREATE TABLE IF NOT EXISTS site_note_trash (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  note_key   TEXT NOT NULL,
  title      TEXT NOT NULL,
  html       TEXT NOT NULL DEFAULT '',
  buttons    TEXT NOT NULL DEFAULT '[]',
  sort       INTEGER NOT NULL DEFAULT 100,
  deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  deleted_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_site_note_trash_key ON site_note_trash(note_key, id DESC);

CREATE TRIGGER IF NOT EXISTS trg_site_contents_updated
AFTER UPDATE ON site_contents FOR EACH ROW BEGIN
  UPDATE site_contents SET updated_at = datetime('now','localtime') WHERE id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_site_notes_updated
AFTER UPDATE ON site_notes FOR EACH ROW BEGIN
  UPDATE site_notes SET updated_at = datetime('now','localtime') WHERE id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_site_note_drafts_updated
AFTER UPDATE ON site_note_drafts FOR EACH ROW BEGIN
  UPDATE site_note_drafts SET updated_at = datetime('now','localtime') WHERE id = OLD.id;
END;
