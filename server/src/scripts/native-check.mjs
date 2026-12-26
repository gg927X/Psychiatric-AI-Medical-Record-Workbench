/**
 * SQLite 原生模块自检 / 适配（`npm run native:check`）。
 *
 * 用途：SQLite 的原生模块（better-sqlite3）二进制与 Node 的 ABI 号强绑定，
 *   换 Node 大版本后原二进制无法加载（ERR_DLOPEN_FAILED）。本命令会：
 *     1) 打印当前 Node 版本与 ABI；
 *     2) 探测现有二进制是否可用；
 *     3) 不可用时用项目内置的对应 ABI 预编译二进制自动替换；
 *     4) 打印最终结论与业务层真实读写验证结果。
 *
 * 该命令只做「适配 + 报告」，不改动任何业务代码与数据。
 */
import { ensureNativeSqlite, probeNativeSqlite, listVendoredAbis } from '../../../scripts/lib/lifecycle.mjs';

const abi = process.versions.modules;
console.log('============================================================');
console.log('  SQLite 原生模块自检');
console.log('============================================================');
console.log(`  · Node.js 版本：v${process.versions.node}`);
console.log(`  · 当前 ABI（NODE_MODULE_VERSION）：${abi}`);
console.log(`  · 项目内置预编译二进制覆盖的 ABI：${listVendoredAbis().join(', ') || '(无)'}`);
console.log('');

console.log('▶ 检查并适配原生模块…');
const res = await ensureNativeSqlite({ force: true });
if (!res.ok) {
  console.error(`  ✗ 适配失败（原因：${res.reason}）。`);
  if (res.detail) {
    console.error('  — 原始输出 —');
    for (const line of String(res.detail).split(/\r?\n/).slice(0, 10)) console.error(`    ${line}`);
  }
  console.error('');
  console.error('  处理方式：');
  console.error('    ① 推荐改用 Node 22 或 Node 24（项目内置这两个 ABI 的二进制）；');
  console.error('    ② 或在可联网环境执行：npm --prefix server rebuild better-sqlite3');
  process.exit(1);
}

const actionText = {
  cached: '命中缓存（二进制未变动，跳过子进程探测）',
  none: '现有二进制直接可用，无需替换',
  vendored: '已按当前 ABI 选用项目内置预编译二进制',
  'npm-rebuild': '已通过 npm rebuild 重新编译',
}[res.action] ?? res.action;
console.log(`  ✓ ${actionText}`);
console.log('');

console.log('▶ 业务层真实读写验证…');
const probe = await probeNativeSqlite();
if (probe.ok) {
  console.log('  ✓ 建表 / 写入 / 查询 / pragma(WAL) 全部通过。');
  console.log('');
  console.log('结论：当前 Node 可正常运行本应用。');
  process.exit(0);
}
console.error('  ✗ 读写验证失败。');
if (probe.detail) {
  for (const line of String(probe.detail).split(/\r?\n/).slice(0, 10)) console.error(`    ${line}`);
}
process.exit(1);
