/**
 * 原生模块 ABI 预载（供 `node --import ./src/db/nativePreload.mjs <entry>` 使用）。
 *
 * 为什么必须是「预载」而不是在入口文件里 await：
 *   `src/db/connection.js` 顶层是静态导入 `import Database from 'better-sqlite3'`，
 *   ESM 会在模块求值阶段立即加载该原生模块；而静态导入先于模块体执行，
 *   因此入口文件里再 `await ensureNativeSqlite()` 已经太晚——此时 DLOPEN 已经失败。
 *   `--import` 保证本模块先于整个应用模块图求值，从而在加载原生模块之前完成 ABI 适配。
 *
 * 行为：适配成功则完全静默（不污染 npm 脚本输出）；失败则打印可操作中文提示并退出码 1。
 */
import { ensureNativeSqlite } from '../../../scripts/lib/lifecycle.mjs';

const res = await ensureNativeSqlite();

if (!res.ok) {
  console.error(`[native] better-sqlite3 无法在当前 Node.js 下加载（Node v${res.nodeVer} / ABI ${res.abi}）。`);
  if (res.detail) {
    for (const line of String(res.detail).split(/\r?\n/).slice(0, 5)) console.error(`[native] ${line}`);
  }
  console.error('[native] 处理方式：改用 Node 22 / 24（本程序内置这两个版本的预编译二进制），');
  console.error('[native]           或在联网环境执行：npm rebuild better-sqlite3');
  process.exit(1);
}
