/**
 * 病种进展模板服务（批量病历生成 + 后台病种管理）。
 *
 * 数据来源（优先级从高到低）：
 *  1) DB 表 record_progression_templates（管理员在「病种管理」中维护，批量生成使用最新 prompt）；
 *  2) 内置文件 server/src/prompts/progressions/<key>.txt（表不存在/无数据时的兜底，单元测试直接
 *     import 本模块也不会抛错）。
 *
 * 职责：
 *  - 批量生成侧：listTemplates / match / getTemplate / getProgressionText / buildInstruction；
 *  - 后台管理侧：listAdmin / create / update / remove / resetBuiltin / ensureSeeded。
 *
 * 关键约束：
 *  - 通用模板 generic 始终可用：不允许停用、不可删除，listTemplates / 6011 options 必含 generic；
 *  - 内置模板（builtin=1）可编辑/停用，但不可删除；自定义模板可删除；
 *  - 匹配优先级：帕金森 > 痴呆 > 精神分裂症 > 双相 > 抑郁 > 焦虑（priority 越小越优先），
 *    generic 不参与自动匹配（只作兜底）。
 */
import { getDb } from '../db/connection.js';
import { AppError, ErrorCode } from '../utils/errors.js';
import {
  BUILTIN_PROGRESSION_TEMPLATES,
  builtinAdminItems,
  getBuiltinMeta,
  isBuiltinKey,
  readBuiltinPrompt,
} from '../prompts/progressionBuiltins.js';

/** 相邻两份记录的默认间隔天数（产品要求：每份 +3 天） */
export const DEFAULT_INTERVAL_DAYS = 3;

/** 数据库表名 */
const TABLE = 'record_progression_templates';
/** 模板 key 规则（与 API zod 一致） */
const KEY_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
/** label 长度上限 */
const LABEL_MAX = 50;
/** prompt 长度上限 */
const PROMPT_MAX = 20000;
/** keywords 归一化后的总长度上限 */
const KEYWORDS_MAX_LEN = 500;
/** 通用模板 key（必须始终可用） */
const GENERIC_KEY = 'generic';
/** 自动匹配时交给 SQL 排序的兜底顺序 */
const DEFAULT_SORT_NO = 100;
const DEFAULT_PRIORITY = 50;

/* ============================ 基础工具 ============================ */

/** 获取 DB 连接；拿不到返回 null（不抛错，便于无 DB 环境的单元测试） */
function safeDb() {
  try {
    return getDb();
  } catch {
    return null;
  }
}

/** 表是否已创建 */
function tableReady(db) {
  try {
    return Boolean(
      db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(TABLE),
    );
  } catch {
    return false;
  }
}

/** 数值列兜底：非法/缺失时用默认值 */
function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 读取全部 DB 行；表不存在/读失败返回 null（调用方用内置兜底）。
 * @returns {object[]|null}
 */
function loadRows() {
  const db = safeDb();
  if (!db || !tableReady(db)) return null;
  try {
    return db.prepare(`SELECT * FROM ${TABLE} ORDER BY builtin DESC, sort_no ASC, id ASC`).all();
  } catch {
    return null;
  }
}

/**
 * 读取单行；表不存在/读失败返回 null。
 * @param {string} key
 * @returns {object|null}
 */
function readRow(key) {
  const db = safeDb();
  if (!db || !tableReady(db)) return null;
  try {
    return db.prepare(`SELECT * FROM ${TABLE} WHERE template_key = ?`).get(String(key || '').trim()) || null;
  } catch {
    return null;
  }
}

/** 需要写操作时取 DB；表不存在则抛 500（正常服务启动后表一定存在） */
function requireDb() {
  const db = safeDb();
  if (!db) {
    throw new AppError(ErrorCode.INTERNAL_ERROR, '数据库不可用，无法维护病种模板', 500);
  }
  if (!tableReady(db)) {
    throw new AppError(ErrorCode.INTERNAL_ERROR, '病种模板表不存在，请先执行数据库初始化', 500);
  }
  return db;
}

/** 逗号分隔串 → 关键词数组 */
function splitKeywords(value) {
  return String(value || '')
    .split(/[,，、;；\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 关键词输入归一化：支持逗号/顿号/分号/空格/数组 → 去重后的逗号串 */
function normalizeKeywordsInput(input) {
  if (input === undefined || input === null) return '';
  const raw = Array.isArray(input) ? input.join(',') : String(input);
  const parts = splitKeywords(raw);
  const seen = new Set();
  const out = [];
  for (const part of parts) {
    if (!seen.has(part)) {
      seen.add(part);
      out.push(part);
    }
  }
  const joined = out.join(',');
  if (joined.length > KEYWORDS_MAX_LEN) {
    throw new AppError(
      ErrorCode.INVALID_PARAM,
      `关键词总长度不能超过 ${KEYWORDS_MAX_LEN} 字`,
      400,
    );
  }
  return joined;
}

/** 校验 label（1-50 字） */
function validateLabel(label) {
  const s = String(label ?? '').trim();
  if (!s) throw new AppError(ErrorCode.INVALID_PARAM, '病种名称不能为空', 400);
  if (s.length > LABEL_MAX) {
    throw new AppError(ErrorCode.INVALID_PARAM, `病种名称最多 ${LABEL_MAX} 字`, 400);
  }
  return s;
}

/** 校验 prompt（非空、最多 20000 字） */
function validatePrompt(prompt) {
  const s = String(prompt ?? '').trim();
  if (!s) throw new AppError(ErrorCode.INVALID_PARAM, '病种进展提示词不能为空', 400);
  if (s.length > PROMPT_MAX) {
    throw new AppError(ErrorCode.INVALID_PARAM, `病种进展提示词最多 ${PROMPT_MAX} 字`, 400);
  }
  return s;
}

/** 校验 key 规则 */
function assertKeyShape(key) {
  const k = String(key ?? '').trim();
  if (!KEY_RE.test(k)) {
    throw new AppError(ErrorCode.INVALID_PARAM, `病种模板 key 不合法：${key}`, 400);
  }
  return k;
}

/** 生成唯一自定义 key：custom-<timestamp>-<rand> */
function generateCustomKey(db) {
  for (let i = 0; i < 50; i += 1) {
    const key = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const existing = db.prepare(`SELECT 1 AS ok FROM ${TABLE} WHERE template_key = ?`).get(key);
    if (!existing) return key;
  }
  throw new AppError(ErrorCode.INTERNAL_ERROR, '生成病种模板 key 失败，请重试', 500);
}

/** DB 行 → 管理接口条目 */
function toAdminItem(row) {
  return {
    key: row.template_key,
    label: row.label,
    keywords: splitKeywords(row.keywords),
    prompt: row.prompt || '',
    builtin: Boolean(row.builtin),
    enabled: Boolean(row.enabled),
    updatedAt: row.updated_at || null,
  };
}

/** 内置条目的兜底形态（表不存在/无该行时） */
function builtinItem(key) {
  const meta = getBuiltinMeta(key);
  if (!meta) return null;
  return {
    key: meta.key,
    label: meta.label,
    keywords: [...meta.keywords],
    prompt: readBuiltinPrompt(meta.key),
    builtin: true,
    enabled: true,
    updatedAt: null,
  };
}

/**
 * 确保某内置模板在 DB 中有行（用于 update/reset 旧库尚未 seed 的场景）。
 * @param {string} key
 * @returns {object} DB 行
 */
function ensureBuiltinRow(key) {
  const existing = readRow(key);
  if (existing) return existing;
  const meta = getBuiltinMeta(key);
  if (!meta) {
    throw new AppError(ErrorCode.INVALID_PARAM, `病种模板不存在：${key}`, 400);
  }
  const db = requireDb();
  db.prepare(
    `INSERT INTO ${TABLE}
       (template_key, label, keywords, prompt, builtin, enabled, sort_no, priority, updated_by)
     VALUES (?, ?, ?, ?, 1, 1, ?, ?, NULL)`,
  ).run(meta.key, meta.label, meta.keywords.join(','), readBuiltinPrompt(meta.key), meta.sortNo, meta.priority);
  return readRow(key);
}

/* ============================ 初始化 seed ============================ */

/**
 * 幂等补齐 7 个内置模板（已存在的 key 不覆盖管理员修改）。
 * 供 seed.js#initDatabase() 在 runSchema 之后调用；表不存在时返回 { inserted:0, skipped:true }。
 * @returns {{ inserted:number, skipped?:boolean }}
 */
export function ensureSeeded() {
  const db = safeDb();
  if (!db || !tableReady(db)) return { inserted: 0, skipped: true };
  const existing = new Set(
    db.prepare(`SELECT template_key FROM ${TABLE}`).all().map((r) => r.template_key),
  );
  const insert = db.prepare(
    `INSERT INTO ${TABLE}
       (template_key, label, keywords, prompt, builtin, enabled, sort_no, priority, updated_by)
     VALUES (?, ?, ?, ?, 1, 1, ?, ?, NULL)`,
  );
  let inserted = 0;
  const insertAll = db.transaction(() => {
    for (const meta of BUILTIN_PROGRESSION_TEMPLATES) {
      if (existing.has(meta.key)) continue;
      insert.run(meta.key, meta.label, meta.keywords.join(','), readBuiltinPrompt(meta.key), meta.sortNo, meta.priority);
      inserted += 1;
    }
  });
  insertAll();
  return { inserted };
}

/* ============================ 批量生成侧 ============================ */

/**
 * 启用中的模板选项（供 /api/records/progression-templates 与 6011 兜底选择）。
 * 通用模板 generic 始终包含且排在最后。
 * @returns {Array<{key:string,label:string}>}
 */
export function listTemplates() {
  const rows = loadRows();
  let items;
  if (rows && rows.length) {
    items = rows.map((row) => ({
      key: row.template_key,
      label: row.label,
      enabled: Boolean(row.enabled),
      builtin: Boolean(row.builtin),
      sortNo: num(row.sort_no, DEFAULT_SORT_NO),
      priority: num(row.priority, DEFAULT_PRIORITY),
      id: num(row.id, 0),
    }));
  } else {
    items = BUILTIN_PROGRESSION_TEMPLATES.map((meta) => ({
      key: meta.key,
      label: meta.label,
      enabled: true,
      builtin: true,
      sortNo: meta.sortNo,
      priority: meta.priority,
      id: 0,
    }));
  }

  const sorted = [...items].sort(
    (a, b) => a.sortNo - b.sortNo || a.priority - b.priority || a.id - b.id,
  );
  const enabled = sorted.filter((it) => it.enabled && it.key !== GENERIC_KEY);
  const generic = items.find((it) => it.key === GENERIC_KEY);
  enabled.push({
    key: GENERIC_KEY,
    label: (generic && generic.label) || (getBuiltinMeta(GENERIC_KEY) || {}).label || '通用病程模板',
  });
  return enabled.map(({ key, label }) => ({ key, label }));
}

/**
 * 按「目前诊断」自动匹配病种模板（DB 优先，内置兜底）。
 * @param {string} diagnosis
 * @returns {{key:string,label:string,matched:true}|null}
 */
export function match(diagnosis) {
  const text = String(diagnosis || '').trim();
  if (!text) return null;

  const rows = loadRows();
  let candidates;
  if (rows && rows.length) {
    candidates = rows
      .filter((row) => Boolean(row.enabled) && row.template_key !== GENERIC_KEY)
      .map((row) => ({
        key: row.template_key,
        label: row.label,
        keywords: splitKeywords(row.keywords),
        priority: num(row.priority, DEFAULT_PRIORITY),
        sortNo: num(row.sort_no, DEFAULT_SORT_NO),
        id: num(row.id, 0),
      }));
  } else {
    candidates = BUILTIN_PROGRESSION_TEMPLATES.filter((meta) => meta.key !== GENERIC_KEY).map(
      (meta) => ({
        key: meta.key,
        label: meta.label,
        keywords: [...meta.keywords],
        priority: meta.priority,
        sortNo: meta.sortNo,
        id: 0,
      }),
    );
  }

  candidates.sort((a, b) => a.priority - b.priority || a.sortNo - b.sortNo || a.id - b.id);
  for (const tpl of candidates) {
    if (tpl.keywords.length && tpl.keywords.some((kw) => text.includes(kw))) {
      return { key: tpl.key, label: tpl.label, matched: true };
    }
  }
  return null;
}

/**
 * 取模板定义（未知 key 抛 2001）。停用的模板仍可通过显式 key 使用（仅不在选项中展示）。
 * @param {string} key
 * @returns {{key:string,label:string}}
 */
export function getTemplate(key) {
  const k = String(key || '').trim();
  ensureKeyOrThrow(k);
  const row = readRow(k);
  if (row) return { key: row.template_key, label: row.label };
  const meta = getBuiltinMeta(k);
  if (meta) return { key: meta.key, label: meta.label };
  throw new AppError(
    ErrorCode.INVALID_PARAM,
    `未知的病种进展模板：${key}（可选：${listTemplates().map((x) => x.key).join('/')}）`,
    400,
  );
}

/** key 规则校验（供 getTemplate 复用，非法直接 2001） */
function ensureKeyOrThrow(key) {
  if (!KEY_RE.test(String(key || ''))) {
    throw new AppError(ErrorCode.INVALID_PARAM, `病种模板 key 不合法：${key}`, 400);
  }
}

/** 模板 key 是否可用（DB 行或内置文件） */
export function isKnownTemplate(key) {
  const k = String(key || '').trim();
  if (!KEY_RE.test(k)) return false;
  return Boolean(readRow(k)) || isBuiltinKey(k);
}

/**
 * 取病种进展参考全文：DB prompt 优先，其次内置文件。
 * @param {string} key
 * @returns {string}
 */
export function getProgressionText(key) {
  const k = String(key || '').trim();
  const row = readRow(k);
  if (row && String(row.prompt || '').trim()) return row.prompt;
  if (isBuiltinKey(k)) return readBuiltinPrompt(k);
  throw new AppError(ErrorCode.INVALID_PARAM, `病种进展模板不存在或内容为空：${key}`, 400);
}

/* ============================ 后台管理侧 ============================ */

/**
 * 后台列表（含停用、含 prompt 全文），内置模板按 sort_no 在前，自定义在后。
 * @returns {Array<{key:string,label:string,keywords:string[],prompt:string,builtin:boolean,enabled:boolean,updatedAt:string|null}>}
 */
export function listAdmin() {
  const rows = loadRows();
  if (!rows || rows.length === 0) return builtinAdminItems();
  const items = rows.map(toAdminItem);
  // 兜底：老库可能尚未 seed generic（表存在但无该行）
  if (!items.some((it) => it.key === GENERIC_KEY)) {
    const fallback = builtinItem(GENERIC_KEY);
    if (fallback) items.push(fallback);
  }
  return items;
}

/** 取单个后台条目（不存在时内置兜底，再不存在抛 2001） */
function getAdminItem(key) {
  const k = String(key || '').trim();
  const row = readRow(k);
  if (row) return toAdminItem(row);
  const fallback = builtinItem(k);
  if (fallback) return fallback;
  throw new AppError(ErrorCode.INVALID_PARAM, `病种模板不存在：${key}`, 400);
}

/**
 * 新建自定义病种模板。
 * @param {{label:string, keywords?:string|string[], prompt:string, enabled?:boolean}} input
 * @param {number} userId 操作者（写入 updated_by）
 * @returns {object}
 */
export function create(input = {}, userId) {
  const db = requireDb();
  const label = validateLabel(input.label);
  const prompt = validatePrompt(input.prompt);
  const keywords = normalizeKeywordsInput(input.keywords);
  const enabled = input.enabled === undefined || input.enabled === null ? true : Boolean(input.enabled);
  const key = generateCustomKey(db);
  db.prepare(
    `INSERT INTO ${TABLE}
       (template_key, label, keywords, prompt, builtin, enabled, sort_no, priority, updated_by)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)`,
  ).run(key, label, keywords, prompt, enabled ? 1 : 0, DEFAULT_SORT_NO, DEFAULT_PRIORITY, userId ?? null);
  return getAdminItem(key);
}

/**
 * 更新模板（可部分）。内置可编辑/停用，但 generic 强制保持启用。
 * @param {string} key
 * @param {{label?:string, keywords?:string|string[], prompt?:string, enabled?:boolean}} patch
 * @param {number} userId
 * @returns {object}
 */
export function update(key, patch = {}, userId) {
  const k = assertKeyShape(key);
  const db = requireDb();
  let row = readRow(k);
  if (!row) {
    // 老库尚未 seed 的内置模板：先补行再更新；自定义 key 不存在 → 2001
    if (!isBuiltinKey(k)) {
      throw new AppError(ErrorCode.INVALID_PARAM, `病种模板不存在：${key}`, 400);
    }
    row = ensureBuiltinRow(k);
  }

  const fields = [];
  const params = [];
  if (patch.label !== undefined) {
    fields.push('label = ?');
    params.push(validateLabel(patch.label));
  }
  if (patch.keywords !== undefined) {
    fields.push('keywords = ?');
    params.push(normalizeKeywordsInput(patch.keywords));
  }
  if (patch.prompt !== undefined) {
    fields.push('prompt = ?');
    params.push(validatePrompt(patch.prompt));
  }
  if (patch.enabled !== undefined) {
    let enabled = Boolean(patch.enabled);
    // 通用模板必须始终可用：禁止停用（强制保持启用，而不是报错，前端刷新后即为启用态）
    if (k === GENERIC_KEY && !enabled) enabled = true;
    fields.push('enabled = ?');
    params.push(enabled ? 1 : 0);
  }

  if (fields.length === 0) return getAdminItem(k);

  fields.push('updated_by = ?');
  params.push(userId ?? null);
  params.push(k);
  db.prepare(`UPDATE ${TABLE} SET ${fields.join(', ')} WHERE template_key = ?`).run(...params);
  return getAdminItem(k);
}

/**
 * 删除模板：内置（含 generic）拒绝，自定义可删。
 * @param {string} key
 * @returns {null}
 */
export function remove(key) {
  const k = assertKeyShape(key);
  const db = requireDb();
  const row = readRow(k);
  if (!row) {
    if (isBuiltinKey(k)) {
      throw new AppError(ErrorCode.INVALID_PARAM, '内置病种模板不可删除', 400);
    }
    throw new AppError(ErrorCode.INVALID_PARAM, `病种模板不存在：${key}`, 400);
  }
  if (row.builtin) {
    throw new AppError(ErrorCode.INVALID_PARAM, '内置病种模板不可删除', 400);
  }
  db.prepare(`DELETE FROM ${TABLE} WHERE template_key = ?`).run(k);
  return null;
}

/**
 * 恢复内置模板为文件默认内容（仅内置模板可用；generic 一并恢复为启用）。
 * @param {string} key
 * @param {number} userId
 * @returns {object}
 */
export function resetBuiltin(key, userId) {
  const k = assertKeyShape(key);
  const meta = getBuiltinMeta(k);
  if (!meta) {
    throw new AppError(ErrorCode.INVALID_PARAM, '仅内置病种模板可恢复默认', 400);
  }
  const db = requireDb();
  ensureBuiltinRow(k); // 老库未 seed 时先补行
  db.prepare(
    `UPDATE ${TABLE}
        SET label = ?, keywords = ?, prompt = ?, builtin = 1, enabled = 1,
            sort_no = ?, priority = ?, updated_by = ?
      WHERE template_key = ?`,
  ).run(meta.label, meta.keywords.join(','), readBuiltinPrompt(k), meta.sortNo, meta.priority, userId ?? null, k);
  return getAdminItem(k);
}

/* ============================ 附加指令构造 ============================ */

/** priorRecords 单条摘要长度上限（避免历史越多提示词越长） */
const PRIOR_SUMMARY_MAX = 120;
/** 最多注入的已生成记录条数（过多无意义，且会挤占模型注意力） */
const PRIOR_RECORDS_MAX = 6;

/**
 * 构造某一份记录的附加指令（纯文本，注入主模板 {{extraInstruction}}）。
 * @param {object} opts
 * @param {number} opts.index 本份序号（从 1 开始）
 * @param {number} opts.count 本批总份数
 * @param {string} opts.recordDate 本份记录日期 YYYY-MM-DD
 * @param {number} [opts.intervalDays=3] 相邻两份间隔天数
 * @param {{key:string,label:string}} opts.template 病种模板
 * @param {string[]} [opts.priorRecords] 本批次已成功生成的正文（用于避开重复）
 * @param {number} [opts.attempt=0] 第几次尝试（>0 表示因重复被重试，需加强去重要求）
 * @returns {string}
 */
export function buildInstruction({
  index = 1,
  count = 1,
  recordDate = '',
  intervalDays = DEFAULT_INTERVAL_DAYS,
  template = { key: GENERIC_KEY, label: '通用病程模板' },
  priorRecords = [],
  attempt = 0,
} = {}) {
  const tpl = {
    key: template.key || GENERIC_KEY,
    label: template.label || (getBuiltinMeta(template.key) || {}).label || '病程模板',
  };
  // DB 最新 prompt 优先；templateKey 由调用方保证合法（recordService 已做过校验）
  const progression = getProgressionText(tpl.key);
  const parts = [];

  parts.push('【批量病程记录附加要求】');
  parts.push(
    `本次为同一患者连续病程记录中的第 ${index} 份（共 ${count} 份），本份记录日期为 ${recordDate}；` +
      `相邻两份记录的日期间隔为 ${intervalDays} 天。日期与序号仅用于你把握病程节奏，` +
      '正文中禁止出现任何日期、序号或「第几份」字样。',
  );
  parts.push(`病种进展参考（${tpl.label}）：`);
  parts.push(progression);

  parts.push('写作硬性要求：');
  parts.push(
    '1. 必须与本批次已生成的记录明显不同：症状组合、描述顺序、句式与护理细节不得重复，' +
      '不得沿用上一份的表述。',
  );
  parts.push(
    '2. 症状强度、情绪、睡眠饮食、自知力、药物反应、护理级别与风险等级至少有一项随病程推进（或合理波动）而变化，' +
      '不能每份都写成同一状态，也不能毫无铺垫地突然好转或恶化。',
  );
  parts.push('3. 正文 180–260 字，纯文本，禁止任何 Markdown 标记（不要出现 #、*、-、** 等符号或标题）。');
  if (attempt > 0) {
    parts.push(
      '4. 上一次生成内容与已有记录过于相似（达到 90% 相似度），本次必须更换症状组合与句式结构，' +
        '不得复用上一版的描述顺序与用词。',
    );
  }

  const priors = Array.isArray(priorRecords) ? priorRecords.filter(Boolean) : [];
  if (priors.length === 0) {
    parts.push('本份为此批次第 1 份，无需避开更早的同批次记录。');
  } else {
    const recent = priors.slice(-PRIOR_RECORDS_MAX);
    const summaries = recent
      .map((text, i) => {
        const s = String(text).replace(/\s+/g, '');
        const clipped = s.length > PRIOR_SUMMARY_MAX ? `${s.slice(0, PRIOR_SUMMARY_MAX)}…` : s;
        return `${i + 1}. ${clipped}`;
      })
      .join('\n');
    parts.push('已生成记录的摘要（仅供避开重复，禁止照抄）：');
    parts.push(summaries);
  }

  return parts.join('\n');
}

export const recordProgressionService = {
  // 批量生成侧
  listTemplates,
  match,
  getTemplate,
  isKnownTemplate,
  getProgressionText,
  buildInstruction,
  // 初始化
  ensureSeeded,
  // 后台管理侧
  listAdmin,
  create,
  update,
  remove,
  resetBuiltin,
};

export default recordProgressionService;
