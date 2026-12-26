/**
 * 系统公告服务。
 *
 * 职责：
 *   - listActive()：登录页 / 全局公告台读取「启用中」的公告（无需登录，仅返回展示所需字段）；
 *   - 管理员侧：列表 / 新建 / 修改 / 删除。
 *
 * 约定：
 *   - level 只有 info（普通通知）与 important（重要提醒）两值，非法值回落 info；
 *   - 排序：sort_order 升序（数值小的靠前）→ 同序按 id 倒序（新建的在上）；
 *   - 展示上限 MAX_ACTIVE 条，避免公告堆积把屏幕铺满；
 *   - 正文按纯文本存储与返回，前端只做文本渲染，**不使用 innerHTML**。
 */
import { getDb } from '../db/connection.js';
import { AppError, ErrorCode } from '../utils/errors.js';

/** 允许的公告级别 */
const LEVELS = ['info', 'important'];

/** 弹窗最多展示的启用公告条数 */
export const MAX_ACTIVE = 10;

/** 标题 / 正文长度上限（与前端表单计数一致，路由层 zod 也会再校验一次） */
export const TITLE_MAX = 60;
export const CONTENT_MAX = 2000;

/** 归一化级别：非法值回落 info */
function normalizeLevel(level) {
  return LEVELS.includes(level) ? level : 'info';
}

/**
 * 数据库行 → 公告对象（对外统一 camelCase）。
 * @param {object} row
 * @returns {object}
 */
function toAnnouncement(row) {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    level: normalizeLevel(row.level),
    enabled: Boolean(row.enabled),
    sortOrder: row.sort_order,
    createdBy: row.created_by ?? null,
    createdByName: row.created_by_name || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * 公开端点专用映射：登录页拿到的公告不需要作者等管理字段，
 * 不带 `createdBy` / `createdByName` 两个键（不是置空，而是完全不出现）。
 * @param {object} row
 * @returns {object}
 */
function toPublicAnnouncement(row) {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    level: normalizeLevel(row.level),
    enabled: Boolean(row.enabled),
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** 是否存在该公告，不存在抛 8001 */function requireRow(id) {
  const row = getDb().prepare('SELECT * FROM announcements WHERE id = ?').get(id);
  if (!row) throw new AppError(ErrorCode.ANNOUNCEMENT_NOT_FOUND, '公告不存在或已被删除', 404);
  return row;
}

/** 按 id 查询单条（含作者显示名） */
function selectById(id) {
  const row = getDb()
    .prepare(
      `SELECT a.*, u.display_name AS created_by_name
         FROM announcements a
         LEFT JOIN users u ON u.id = a.created_by
        WHERE a.id = ?`,
    )
    .get(id);
  return row ? toAnnouncement(row) : null;
}

export const announcementService = {
  /**
   * 登录页 / 公告台：仅返回启用中的公告，按展示顺序排好。
   * 不返回作者、创建时间等管理字段以外的敏感信息（本身也不敏感，但保持响应精简）。
   * @returns {object[]}
   */
  listActive() {
    const rows = getDb()
      .prepare(
        `SELECT id, title, content, level, enabled, sort_order, created_at, updated_at
           FROM announcements
          WHERE enabled = 1
          ORDER BY sort_order ASC, id DESC
          LIMIT ?`,
      )
      .all(MAX_ACTIVE);
    return rows.map(toPublicAnnouncement);
  },

  /**
   * 管理员列表：包含已停用的公告。
   * @returns {object[]}
   */
  list() {
    const rows = getDb()
      .prepare(
        `SELECT a.*, u.display_name AS created_by_name
           FROM announcements a
           LEFT JOIN users u ON u.id = a.created_by
          ORDER BY a.sort_order ASC, a.id DESC`,
      )
      .all();
    return rows.map(toAnnouncement);
  },

  /**
   * 新建公告。
   * @param {{ title:string, content:string, level?:string, enabled?:boolean, sortOrder?:number }} input
   * @param {number} userId 创建人
   * @returns {object}
   */
  create(input, userId) {
    const info = getDb()
      .prepare(
        `INSERT INTO announcements (title, content, level, enabled, sort_order, created_by)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        String(input.title).trim(),
        String(input.content).trim(),
        normalizeLevel(input.level),
        input.enabled === false ? 0 : 1,
        Number.isFinite(input.sortOrder) ? Number(input.sortOrder) : 0,
        userId ?? null,
      );
    return selectById(info.lastInsertRowid);
  },

  /**
   * 修改公告（局部更新：未提供的字段保持原值）。
   * @param {number} id
   * @param {object} patch
   * @returns {object}
   */
  update(id, patch) {
    const row = requireRow(id);

    const title = patch.title === undefined ? row.title : String(patch.title).trim();
    const content = patch.content === undefined ? row.content : String(patch.content).trim();
    const level = patch.level === undefined ? row.level : normalizeLevel(patch.level);
    // enabled 是唯一允许「改成 false」的字段，因此不能用 `||` 兜底
    let enabled = row.enabled;
    if (patch.enabled !== undefined) enabled = patch.enabled ? 1 : 0;
    const sortOrder =
      patch.sortOrder === undefined || !Number.isFinite(patch.sortOrder)
        ? row.sort_order
        : Number(patch.sortOrder);

    getDb()
      .prepare(
        `UPDATE announcements
            SET title = ?, content = ?, level = ?, enabled = ?, sort_order = ?
          WHERE id = ?`,
      )
      .run(title, content, level, enabled, sortOrder, id);

    return selectById(id);
  },

  /**
   * 删除公告。
   * @param {number} id
   */
  remove(id) {
    requireRow(id);
    getDb().prepare('DELETE FROM announcements WHERE id = ?').run(id);
  },
};

export default announcementService;
