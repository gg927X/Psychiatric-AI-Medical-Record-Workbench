/**
 * 重置管理员密码（用于一键启动包中旧数据库忘记密码的情况）。
 * 用法（在 app\server 下）：
 *   ..\runtime\node.exe src\scripts\reset-admin-password.mjs <新密码>
 * 只改 users.password_hash 并 token_version+1（踢掉旧会话），不动其它数据。
 */
import bcrypt from 'bcryptjs';
import { getDb } from '../db/connection.js';

const password = process.argv[2] || '';
if (!password) {
  console.error('[reset] 用法：node src/scripts/reset-admin-password.mjs <新密码>');
  process.exit(2);
}
if (Buffer.byteLength(password, 'utf8') > 72) {
  console.error('[reset] 密码过长（bcrypt 最多 72 字节）');
  process.exit(2);
}

const db = getDb();
const row = db.prepare("SELECT id, username FROM users WHERE username = 'admin'").get();
if (!row) {
  console.error('[reset] 未找到 admin 账号');
  process.exit(3);
}
db.prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?').run(
  bcrypt.hashSync(password, 10),
  row.id,
);
console.log(`[reset] admin 密码已重置（id=${row.id}），旧登录会话已失效。`);
