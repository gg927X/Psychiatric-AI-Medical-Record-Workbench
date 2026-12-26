/**
 * 登录失败限流守卫（防爆破）。
 *
 * 职责：对「同一 IP + 同一用户名」的连续登录失败计数，达到上限后临时锁定，
 *       锁定期间即使密码正确也拒绝登录（防止无限次试错）。登录成功即清零。
 *
 * 实现：进程内 Map（单机单进程部署，无需持久化/分布式存储）。
 *       键格式 `ip|username小写`；条目含连续失败数、最近失败时间、锁定截止时间。
 *       服务重启（含测试两轮之间）状态自然清空，不影响正常运维。
 *
 * 失败窗口：与锁定时长一致（默认 15 分钟）——间隔超过窗口的旧失败不再累计，
 *           避免「三个月内累计输错 5 次」这种误伤。
 */
import { config } from '../config/index.js';
import { AppError, ErrorCode } from '../utils/errors.js';

/** @type {Map<string, { count: number, lastFailureAt: number, lockedUntil: number }>} */
const attempts = new Map();

/** Map 容量上限：超过后清理已过期条目，防止攻击者用大量随机用户名撑爆内存 */
const MAX_ENTRIES = 10000;

/** @returns {string} 规范化键 */
function keyOf(ip, username) {
  return `${String(ip || 'unknown')}|${String(username || '').trim().toLowerCase()}`;
}

/** 清理已失效条目（未锁定且超过一个失败窗口没有新失败） */
function purgeIfNeeded(now) {
  if (attempts.size <= MAX_ENTRIES) return;
  const windowMs = config.loginLockMs;
  for (const [k, rec] of attempts) {
    if (rec.lockedUntil < now && now - rec.lastFailureAt > windowMs) attempts.delete(k);
  }
}

export const loginGuard = {
  /**
   * 登录前检查：若已锁定则抛 1006（HTTP 429），data 携带剩余分钟数。
   * @param {string} ip 客户端地址
   * @param {string} username 登录用户名
   */
  assertNotLocked(ip, username) {
    const rec = attempts.get(keyOf(ip, username));
    // 未锁定时直接放行，**不删除条目**——失败计数要跨请求累计；
    // 条目过期衰减由 recordFailure 的窗口判断处理（超过一个窗口无新失败则从零计）。
    if (!rec || rec.lockedUntil <= Date.now()) return;
    const remainMin = Math.ceil((rec.lockedUntil - Date.now()) / 60000);
    throw new AppError(
      ErrorCode.LOGIN_RATE_LIMITED,
      `登录失败次数过多，该账号已被临时锁定，请约 ${remainMin} 分钟后再试`,
      429,
      { retryAfterMinutes: remainMin },
    );
  },

  /**
   * 记录一次登录失败。
   */
  recordFailure(ip, username) {
    const key = keyOf(ip, username);
    const now = Date.now();
    const windowMs = config.loginLockMs;
    purgeIfNeeded(now);
    const rec = attempts.get(key);
    if (!rec || now - rec.lastFailureAt > windowMs) {
      attempts.set(key, { count: 1, lastFailureAt: now, lockedUntil: 0 });
      return;
    }
    rec.count += 1;
    rec.lastFailureAt = now;
    if (rec.count >= config.loginMaxAttempts) {
      rec.lockedUntil = now + windowMs;
    }
  },

  /**
   * 登录成功：清零该键的失败记录。
   */
  reset(ip, username) {
    attempts.delete(keyOf(ip, username));
  },

  /** 仅测试/诊断用：当前条目数 */
  get size() {
    return attempts.size;
  },
};

export default loginGuard;
