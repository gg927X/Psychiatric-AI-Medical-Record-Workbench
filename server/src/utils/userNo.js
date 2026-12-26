/**
 * 用户编号（对外展示的「用户 ID」）规则。
 *
 * 背景：内部主键 `users.id` 是 AUTOINCREMENT，会随账号增删出现 1、2、3 这种短号，
 * 既不好念也不适合对外标识；而直接改主键会牵动 5 张外键表，迁移风险高。
 * 因此单独维护**业务编号** `users.user_no`：8 位纯数字。
 *
 * 取值规则：user_no = 10000000 + id。
 *   - 因为 users.id 是 AUTOINCREMENT（SQLite 保证单调递增且**不复用**已删除的 id），
 *     所以 user_no 天然不重号、不复用，无需额外维护计数器；
 *   - 存量账号按 id 一次性回填，id=1 → 10000001，与新建账号规则完全一致；
 *   - id 上限 89999999，保证结果恒为 8 位。
 */

/** 编号基数：user_no = USER_NO_BASE + users.id */
export const USER_NO_BASE = 10000000;

/** 允许的最大主键（保证 user_no 不超过 8 位） */
export const USER_NO_MAX_ID = 89999999;

/** 是否为合法的 8 位纯数字编号 */
export function isValidUserNo(value) {
  return typeof value === 'string' && /^\d{8}$/.test(value);
}

/**
 * 由内部主键推导 8 位用户编号。
 * @param {number} id users.id
 * @returns {string} 8 位数字字符串
 */
export function userNoForId(id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`非法用户主键，无法生成用户编号：${id}`);
  }
  if (n > USER_NO_MAX_ID) {
    throw new Error(`用户主键 ${n} 超出可编码范围（上限 ${USER_NO_MAX_ID}）`);
  }
  return String(USER_NO_BASE + n);
}

/**
 * 为指定账号写入编号（插入后调用；须与插入处于同一事务）。
 * @param {import('better-sqlite3').Database} db
 * @param {number} userId
 * @returns {string} 写入的 8 位编号
 */
export function assignUserNo(db, userId) {
  const no = userNoForId(userId);
  db.prepare('UPDATE users SET user_no = ? WHERE id = ?').run(no, Number(userId));
  return no;
}

/**
 * 为所有缺失编号的存量账号回填编号。
 * 幂等：已有编号的账号不会被改动。
 * @param {import('better-sqlite3').Database} db
 * @returns {{ backfilled: number }}
 */
export function backfillUserNo(db) {
  const rows = db
    .prepare("SELECT id FROM users WHERE user_no IS NULL OR TRIM(user_no) = '' ORDER BY id ASC")
    .all();
  if (rows.length === 0) return { backfilled: 0 };

  const update = db.prepare('UPDATE users SET user_no = ? WHERE id = ?');
  const run = db.transaction((list) => {
    for (const row of list) {
      update.run(userNoForId(row.id), row.id);
    }
  });
  run(rows);
  return { backfilled: rows.length };
}

export default {
  USER_NO_BASE,
  USER_NO_MAX_ID,
  isValidUserNo,
  userNoForId,
  assignUserNo,
  backfillUserNo,
};
