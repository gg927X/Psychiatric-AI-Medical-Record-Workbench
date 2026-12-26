/**
 * 用户管理服务（管理员专用）。
 * 职责：账号的查询 / 新建 / 编辑 / 删除；所有对外对象绝不包含 password_hash 或明文 API Key。
 * 护栏（服务层强制，不依赖路由）：
 *   - 不能删除当前登录账号（自己）；
 *   - 不能删除或降级最后一个管理员；
 *   - 用户名重复抛 1003。
 * 约定：密码哈希使用 bcryptjs，加盐轮数与 db/seed.js 保持一致（SALT_ROUNDS = 10）。
 */
import bcrypt from 'bcryptjs';
import { getDb } from '../db/connection.js';
import { config } from '../config/index.js';
import { AppError, ErrorCode } from '../utils/errors.js';
import { assignUserNo } from '../utils/userNo.js';

/** bcrypt 加盐轮数（与 seed.js / authService.js 一致） */
const SALT_ROUNDS = 10;

/** 仅允许的角色值 */
const ROLES = ['admin', 'editor', 'user'];

/** 归一化角色（非法值回退为普通用户） */
function normalizeRole(role) {
  return ROLES.includes(role) ? role : 'user';
}

/**
 * 数据库行 → 对外用户对象（含 hasApiKey 布尔，绝不含密码哈希或明文 Key）。
 * @param {{ id:number, user_no:string, username:string, display_name:string, role:string, created_at:string, updated_at:string, has_api_key:number|boolean }} row
 * @returns {object}
 */
function toManagedUser(row) {
  return {
    id: row.id,
    // 对外展示的「用户ID」：8 位纯数字业务编号（与内部主键 id 区分开）
    userNo: row.user_no || '',
    username: row.username,
    displayName: row.display_name || '',
    role: row.role || 'user',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    // SQLite 布尔表达式返回 0/1，统一转布尔；仅暴露「是否已配置」，绝不回传 Key 本身
    hasApiKey: Boolean(row.has_api_key),
  };
}

/** 查询单个用户的对外对象（LEFT JOIN 取 hasApiKey），不存在返回 null */
function selectManagedById(id) {
  const row = getDb()
    .prepare(
      `SELECT u.id, u.user_no, u.username, u.display_name, u.role, u.created_at, u.updated_at,
              (s.deepseek_api_key IS NOT NULL AND TRIM(s.deepseek_api_key) <> '') AS has_api_key
         FROM users u
         LEFT JOIN user_settings s ON s.user_id = u.id
        WHERE u.id = ?`,
    )
    .get(id);
  return row ? toManagedUser(row) : null;
}

export const userService = {
  /**
   * 按 id 查询原始用户行（内部使用，含 password_hash；仅供服务端逻辑判断）。
   * @param {number} id
   * @returns {object|null}
   */
  findById(id) {
    return getDb().prepare('SELECT * FROM users WHERE id = ?').get(id) || null;
  },

  /**
   * 按用户名查询原始用户行（内部使用，含 password_hash）。
   * @param {string} username
   * @returns {object|null}
   */
  findByUsername(username) {
    return getDb().prepare('SELECT * FROM users WHERE username = ?').get(String(username)) || null;
  },

  /**
   * 当前管理员账号数量。
   * @returns {number}
   */
  countAdmins() {
    return getDb().prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'admin'").get().c;
  },

  /**
   * 用户列表（按 id 升序），对外安全字段。
   * @returns {object[]}
   */
  list() {
    return getDb()
      .prepare(
        `SELECT u.id, u.user_no, u.username, u.display_name, u.role, u.created_at, u.updated_at,
                (s.deepseek_api_key IS NOT NULL AND TRIM(s.deepseek_api_key) <> '') AS has_api_key
           FROM users u
           LEFT JOIN user_settings s ON s.user_id = u.id
          ORDER BY u.id ASC`,
      )
      .all()
      .map(toManagedUser);
  },

  /**
   * 获取单个用户的对外对象。
   * @param {number} id
   * @returns {object|null}
   */
  getManaged(id) {
    return selectManagedById(id);
  },

  /**
   * 新建账号（bcrypt 哈希 + 同步创建 user_settings 默认行）。
   * @param {{ username:string, password:string, displayName?:string, role?:string }} dto
   * @returns {object} 新建用户的对外对象
   */
  create({ username, password, displayName = '', role = 'user' }) {
    const db = getDb();
    const uname = String(username).trim();

    const dup = db.prepare('SELECT id FROM users WHERE username = ?').get(uname);
    if (dup) {
      throw new AppError(ErrorCode.USERNAME_TAKEN, `用户名「${uname}」已被占用`, 409);
    }

    const passwordHash = bcrypt.hashSync(String(password), SALT_ROUNDS);

    const tx = db.transaction(() => {
      // 先插入拿到自增主键，再由主键推导 8 位编号（同一事务内完成，外部看不到中间态）
      const info = db
        .prepare('INSERT INTO users (username, password_hash, display_name, role) VALUES (?, ?, ?, ?)')
        .run(uname, passwordHash, String(displayName || '').trim(), normalizeRole(role));
      const userId = Number(info.lastInsertRowid);
      assignUserNo(db, userId);
      // 同步创建用户配置默认行（与 seed.ensureSettingsRow 行为一致）
      db.prepare('INSERT INTO user_settings (user_id, model_name, gen_params) VALUES (?, ?, ?)').run(
        userId,
        config.deepseekDefaultModel,
        '{}',
      );
      return userId;
    });

    const userId = tx();
    return selectManagedById(userId);
  },

  /**
   * 更新账号（displayName / role / password，均为可选，仅更新提供的字段）。
   * 护栏：不能降级最后一个管理员。
   * @param {number} id 目标用户
   * @param {{ displayName?:string, role?:string, password?:string }} patch
   * @returns {object} 更新后的对外对象
   */
  update(id, patch = {}) {
    const db = getDb();
    const targetId = Number(id);
    const existing = this.findById(targetId);
    if (!existing) {
      throw new AppError(ErrorCode.USER_NOT_FOUND, '用户不存在', 404);
    }

    const fields = [];
    const params = [];

    if (patch.displayName !== undefined) {
      fields.push('display_name = ?');
      params.push(String(patch.displayName || '').trim());
    }

    if (patch.role !== undefined) {
      const nextRole = normalizeRole(patch.role);
      // 不能把最后一个管理员降级为普通用户
      if (existing.role === 'admin' && nextRole !== 'admin' && this.countAdmins() <= 1) {
        throw new AppError(ErrorCode.FORBIDDEN, '不能降级最后一个管理员账号', 403);
      }
      fields.push('role = ?');
      params.push(nextRole);
    }

    if (patch.password !== undefined && patch.password !== null && String(patch.password) !== '') {
      fields.push('password_hash = ?');
      params.push(bcrypt.hashSync(String(patch.password), SALT_ROUNDS));
      // 令牌版本 +1：使该账号已签发的所有 JWT 立即失效（改密踢下线）
      fields.push('token_version = token_version + 1');
    }

    if (fields.length === 0) {
      return selectManagedById(targetId);
    }

    params.push(targetId);
    db.prepare(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`).run(...params);
    return selectManagedById(targetId);
  },

  /**
   * 删除账号（级联删除其 user_settings / 患者等，由外键 ON DELETE CASCADE 处理）。
   * 护栏：不能删除自己；不能删除最后一个管理员。
   * @param {number} id 目标用户
   * @param {number} [actorId] 当前登录用户 id（用于「不能删自己」判断）
   */
  remove(id, actorId = null) {
    const targetId = Number(id);
    const existing = this.findById(targetId);
    if (!existing) {
      throw new AppError(ErrorCode.USER_NOT_FOUND, '用户不存在', 404);
    }

    if (actorId !== null && actorId !== undefined && Number(actorId) === targetId) {
      throw new AppError(ErrorCode.FORBIDDEN, '不能删除当前登录的账号', 403);
    }

    if (existing.role === 'admin' && this.countAdmins() <= 1) {
      throw new AppError(ErrorCode.FORBIDDEN, '不能删除最后一个管理员账号', 403);
    }

    getDb().prepare('DELETE FROM users WHERE id = ?').run(targetId);
  },
};

export default userService;
