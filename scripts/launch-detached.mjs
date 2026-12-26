#!/usr/bin/env node
/**
 * 隐藏启动器（不依赖 Windows Script Host）。
 *
 *   node scripts/launch-detached.mjs [端口]     # 默认 3001
 *
 * 与 `launch-hidden.vbs` 的关系：
 *   - 常规情况用 VBS：`wscript.exe launch-hidden.vbs` 全程无任何窗口，最干净；
 *   - 但部分内网用组策略**禁用 Windows Script Host**（"没有文件扩展名 .vbs 的脚本引擎"），
 *     或安全软件拦截 wscript.exe，此时改用本脚本：
 *     它由 node 直接把自己再拉起一份「脱离父子关系」的守护进程（detached + windowsHide），
 *     然后立刻退出——调用者所在的控制台不会等待，也不会有第二个窗口。
 *
 * 注意：它本身是控制台程序，**第一次被双击/命令行调用时会有一个短暂的黑窗口**
 *      （脚本 100ms 内退出即消失）；开机自启请优先用 VBS + 计划任务，那条链路才真正全程无窗口。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from './lib/lifecycle.mjs';

const PORT = Number.parseInt(process.argv[2] || process.env.PORT || '3001', 10);
const LOG_DIR = path.join(PROJECT_ROOT, 'logs');
const DAEMON = path.join(PROJECT_ROOT, 'scripts', 'daemon.mjs');

/** 失败时落盘（脱离后的进程没有控制台可打印） */
function writeErr(msg) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(
      path.join(LOG_DIR, 'launch-error.log'),
      `${new Date().toISOString()}  [detached] ${msg}\n`,
      'utf8',
    );
  } catch {
    /* ignore */
  }
}

if (!fs.existsSync(DAEMON)) {
  writeErr(`找不到守护脚本：${DAEMON}`);
  console.error(`✗ 找不到守护脚本：${DAEMON}`);
  process.exit(1);
}

try {
  const child = spawn(process.execPath, [DAEMON, String(PORT)], {
    cwd: PROJECT_ROOT,
    env: process.env,
    // detached：子进程独立于当前控制台/进程组，父进程退出不会带走它
    detached: true,
    // 不继承任何 stdio，否则子进程仍挂在调用者的控制台上
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  console.log(`已在后台拉起守护进程（PID ${child.pid}，端口 ${PORT}），约 3~5 秒后可访问。`);
} catch (err) {
  writeErr(`启动失败：${err?.message || err}`);
  console.error(`✗ 启动失败：${err?.message || err}`);
  process.exit(1);
}
