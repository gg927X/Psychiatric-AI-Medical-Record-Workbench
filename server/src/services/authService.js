/**
 * 认证服务。
 * 职责：密码哈希/比对、登录校验、自助注册、JWT 签发与验证、用户查询。
 */
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { getDb } from '../db/connection.js';
import { config } from '../config/index.js';
import { AppError, ErrorCode } from '../utils/errors.js';
import { userService } from './userService.js';

/** bcrypt 加盐轮数 */
const SALT_ROUNDS = 10;

/** 数据库行 → 对外用户对象 */
function toPublicUser(row) {
  return {
    id: row.id,
    // 对外展示的「用户ID」：8 位纯数字业务编号
    userNo: row.user_no || '',
    username: row.username,
    displayName: row.display_name || '',
    role: row.role || 'user',
  };
}

export const authService = {
  /** 生成密码哈希 */
  hashPassword(plain) {
    return bcrypt.hashSync(String(plain), SALT_ROUNDS);
  },

  /** 校验明文密码与哈希是否匹配 */
  verifyPassword(plain, hash) {
    if (!hash) return false;
    return bcrypt.compareSync(String(plain), hash);
  },

  /** 按用户名查询用户行（含 password_hash） */
  findByUsername(username) {
    return getDb().prepare('SELECT * FROM users WHERE username = ?').get(username);
  },

  /** 按 id 查询用户行 */
  findById(id) {
    return getDb().prepare('SELECT * FROM users WHERE id = ?').get(id);
  },

  /** 获取对外用户对象，不存在则抛 1002 */
  getUser(userId) {
    const row = this.findById(userId);
    if (!row) throw new AppError(ErrorCode.UNAUTHORIZED, '用户不存在或登录态失效', 401);
    return toPublicUser(row);
  },

  /** 签发 JWT（tv = 令牌版本，改密后 +1 使旧令牌全部失效） */
  signToken(user) {
    return jwt.sign(
      {
        id: user.id,
        userNo: user.userNo || '',
        username: user.username,
        displayName: user.displayName,
        role: user.role || 'user',
        tv: user.tokenVersion ?? user.tv ?? 0,
      },
      config.jwtSecret,
      { expiresIn: config.jwtExpiresIn },
    );
  },

  /** 验证 JWT，失败统一抛 1002 */
  verifyToken(token) {
    try {
      const payload = jwt.verify(token, config.jwtSecret);
      return {
        id: payload.id,
        userNo: payload.userNo || '',
        username: payload.username,
        displayName: payload.displayName,
        role: payload.role || 'user',
        // 老令牌没有 tv 字段，按 0 处理（与列默认值一致，自然兼容）
        tv: typeof payload.tv === 'number' ? payload.tv : 0,
      };
    } catch {
      throw new AppError(ErrorCode.UNAUTHORIZED, '未登录或登录态失效', 401);
    }
  },

  /**
   * 登录：校验账号密码，成功返回用户与 token。
   * @returns {{ user: object, token: string }}
   */
  login(username, password) {
    const row = this.findByUsername(username);
    if (!row || !this.verifyPassword(password, row.password_hash)) {
      throw new AppError(ErrorCode.INVALID_CREDENTIALS, '账号或密码错误', 401);
    }
    // 携带 token_version 进令牌，auth 中间件会与库内实时值比对
    const user = toPublicUser(row);
    return { user, token: this.signToken({ ...user, tokenVersion: row.token_version || 0 }) };
  },

  /**
   * 自助注册：创建普通账号并直接签发登录态（注册即登录）。
   *
   * 护栏：
   *   - 角色恒定 `user`。注册接口**不接受** role 字段（传入也会被 zod 丢弃），
   *     绝不能通过注册拿到管理员权限；
   *   - 用户名重复走 userService 的 1003；
   *   - 账号编号（user_no）与 user_settings 默认行由 userService.create 统一处理，
   *     不在这里另写一份，避免与管理员建号行为分叉。
   * @param {{ username:string, password:string, displayName?:string }} dto
   * @returns {{ user: object, token: string }}
   */
  register({ username, password, displayName = '' }) {
    const created = userService.create({ username, password, displayName, role: 'user' });
    const user = {
      id: created.id,
      userNo: created.userNo || '',
      username: created.username,
      displayName: created.displayName || '',
      role: created.role || 'user',
    };
    return { user, token: this.signToken(user) };
  },
};

export default authService;
