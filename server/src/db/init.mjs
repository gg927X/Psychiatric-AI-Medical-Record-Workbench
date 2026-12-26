/**
 * 数据库初始化 CLI 入口。
 * 用法：npm run db:init（等价于 node src/db/init.mjs）
 * 作用：建表 + 写入初始账号，并打印数据库路径、表清单与账号状态。
 */
import { initDatabase } from './seed.js';
import { closeDb } from './connection.js';
import { config } from '../config/index.js';

try {
  const result = initDatabase();
  const expected = [
    'ai_analyses',
    'audit_logs',
    'lab_items',
    'lab_reports',
    'medical_records',
    'patients',
    'record_progression_templates',
    'user_settings',
    'users',
  ];
  const missing = expected.filter((t) => !result.tables.includes(t));

  console.log('[db:init] 数据库已就绪');
  console.log(`[db:init] 路径: ${result.dbPath}`);
  console.log(`[db:init] 表(${result.tables.length}): ${result.tables.join(', ')}`);
  console.log(
    `[db:init] 初始账号: ${result.admin.username} (${result.admin.created ? '新建成功' : '已存在，跳过'})`,
  );
  if (config.usingDefaultJwtSecret) {
    console.warn('[db:init] 警告: 未设置 JWT_SECRET，当前使用不安全的开发默认值，请在 server/.env 中配置。');
  }
  if (missing.length) {
    console.error(`[db:init] 错误: 缺少预期表 -> ${missing.join(', ')}`);
    closeDb();
    process.exit(1);
  }
  closeDb();
  process.exit(0);
} catch (err) {
  console.error('[db:init] 初始化失败:', err?.stack || err);
  closeDb();
  process.exit(1);
}
