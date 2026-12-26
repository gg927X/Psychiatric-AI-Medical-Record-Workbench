/**
 * 站点内容编辑态服务（DB ↔ 载荷）。
 *
 * kind：nav | notices | schedule | section
 *   - nav / notices / schedule：key 固定 'main'
 *   - section：key 为分区 id（B0/B1/B2/B7/B8/B10/B13）
 */
import { getDb } from '../../db/connection.js';
import { AppError, ErrorCode } from '../../utils/errors.js';
import {
  EDITABLE_SECTIONS,
  validateNavPayload,
  validateNoticesPayload,
  validateSchedulePayload,
  validateSectionPayload,
} from './validate.js';

/** 单文档类内容 */
const DOC_KINDS = ['nav', 'notices', 'schedule'];
/** 分区类内容（聚合发布成 sections.json） */
const SECTION_KIND = 'section';

/** 解析载荷 JSON（坏数据回退空对象） */
function parsePayload(row) {
  if (!row) return null;
  try {
    return JSON.parse(row.payload);
  } catch {
    return {};
  }
}

/** 行 → 对外对象 */
function toContentItem(row) {
  return {
    kind: row.kind,
    key: row.key,
    updatedAt: row.updated_at || '',
    updatedBy: row.updated_by || null,
    publishedAt: row.published_at || '',
    payload: parsePayload(row),
  };
}

/**
 * 读取一项内容。
 * @param {string} kind
 * @param {string} [key='main']
 * @returns {object|null}
 */
export function getContent(kind, key = 'main') {
  const row = getDb()
    .prepare('SELECT * FROM site_contents WHERE kind = ? AND key = ?')
    .get(kind, key);
  return row ? toContentItem(row) : null;
}

/**
 * 列出全部内容（不含完整 payload 的仅摘要版仍带 payload；体量小，直接返回）。
 * @returns {object[]}
 */
export function listContents() {
  return getDb()
    .prepare('SELECT * FROM site_contents ORDER BY kind ASC, key ASC')
    .all()
    .map((row) => ({
      kind: row.kind,
      key: row.key,
      updatedAt: row.updated_at || '',
      updatedBy: row.updated_by || null,
      publishedAt: row.published_at || '',
    }));
}

/** 按 kind 选择校验器 */
function validatePayload(kind, key, payload) {
  if (kind === 'nav') return validateNavPayload(payload);
  if (kind === 'notices') return validateNoticesPayload(payload);
  if (kind === 'schedule') return validateSchedulePayload(payload);
  if (kind === SECTION_KIND) return validateSectionPayload(key, payload);
  return [`未知内容类型：${kind}`];
}

/**
 * 保存编辑态（不发布）。
 * @param {string} kind
 * @param {string} key
 * @param {*} payload
 * @param {number|null} actorId
 * @returns {object} 保存后的内容
 */
export function saveContent(kind, key, payload, actorId = null) {
  const isSection = kind === SECTION_KIND;
  if (!isSection && !DOC_KINDS.includes(kind)) {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, `未知内容类型：${kind}`, 400);
  }
  if (isSection && !EDITABLE_SECTIONS.includes(key)) {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, `不支持编辑的分区：${key}`, 400);
  }
  if (!isSection && key !== 'main') {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, '该类内容的 key 必须为 main', 400);
  }

  const errors = validatePayload(kind, key, payload);
  if (errors.length) {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, errors.slice(0, 6).join('；'), 400, {
      errors,
    });
  }

  getDb()
    .prepare(
      `INSERT INTO site_contents (kind, key, payload, updated_by)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(kind, key) DO UPDATE SET
         payload = excluded.payload,
         updated_by = excluded.updated_by`,
    )
    .run(kind, key, JSON.stringify(payload), actorId);

  return getContent(kind, key);
}

/**
 * 读取某 kind 的全部行（发布服务用）。
 * @param {string} kind
 * @returns {object[]}
 */
export function listContentRows(kind) {
  return getDb().prepare('SELECT * FROM site_contents WHERE kind = ? ORDER BY key ASC').all(kind);
}

export { DOC_KINDS, SECTION_KIND };
export default { getContent, listContents, saveContent, listContentRows };
