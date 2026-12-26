#!/usr/bin/env node
/**
 * 后台启动入口（无窗口）。双击 `start-background.bat` 或 `node scripts/start-background.mjs [端口]`。
 *
 * 职责：把「怎么无窗口地起服务」收敛成一条命令，并按可靠性依次尝试：
 *   ① **VBS + wscript**（`launch-hidden.vbs`）：全程无任何窗口，首选；
 *   ② **node detached**（`launch-detached.mjs`）：组策略禁用 Windows Script Host、
 *      或安全软件拦截 wscript 时的备用通路。
 * 每一步都等健康检查通过再判定成功，避免「命令执行了但服务没起来」这种假成功。
 *
 * 已在本机运行时直接打印状态并退出 0（守护进程自身也有单实例保护，这里是更快的短路）。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { PROJECT_ROOT, isPortInUse, sleep } from './lib/lifecycle.mjs';

const PORT = Number.parseInt(process.argv[2] || process.env.PORT || '3001', 10);
const SCRIPTS = path.join(PROJECT_ROOT, 'scripts');
const LAUNCHER_VBS = path.join(SCRIPTS, 'launch-hidden.vbs');
const LAUNCHER_JS = path.join(SCRIPTS, 'launch-detached.mjs');
const LOG_DIR = path.join(PROJECT_ROOT, 'logs');

/** 探测健康接口（服务真的能应答才算起来） */
function healthOk(timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port: PORT, path: '/api/health', timeout: timeoutMs },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      },
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

/** 轮询等待服务可用 */
async function waitHealthy(ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await healthOk()) return true;
    await sleep(500);
  }
  return false;
}

/** 方式①：wscript 隐藏启动 */
function spawnViaWscript() {
  const wscript = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe');
  if (!fs.existsSync(wscript) || !fs.existsSync(LAUNCHER_VBS)) return false;
  try {
    const p = spawn(wscript, ['//nologo', LAUNCHER_VBS, String(PORT)], {
      cwd: PROJECT_ROOT,
      env: process.env,
      stdio: 'ignore',
      windowsHide: true,
    });
    p.unref();
    return true;
  } catch {
    return false;
  }
}

/** 方式②：node 脱离父进程启动 */
function spawnViaNode() {
  try {
    const p = spawn(process.execPath, [LAUNCHER_JS, String(PORT)], {
      cwd: PROJECT_ROOT,
      env: process.env,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    p.unref();
    return true;
  } catch {
    return false;
  }
}

async function main() {
  console.log('============================================================');
  console.log(`  后台启动（无窗口）· 端口 ${PORT}`);
  console.log('============================================================');

  if (await isPortInUse(PORT)) {
    if (await healthOk()) {
      console.log(`  · 端口 ${PORT} 已有本服务在运行，无需重复启动。`);
      console.log(`  · 访问地址：http://localhost:${PORT}`);
      return;
    }
    console.error(`  ✗ 端口 ${PORT} 被其它程序占用（健康检查不通），本服务无法在该端口启动。`);
    console.error('    请关闭占用程序，或换端口：start-background.bat 里把 3001 改成别的端口。');
    process.exitCode = 1;
    return;
  }

  console.log('  → 通过 wscript 隐藏启动…');
  if (spawnViaWscript() && (await waitHealthy(12000))) {
    console.log('  ✓ 服务已启动（无窗口）。');
    console.log(`  · 访问地址：http://localhost:${PORT}`);
    return;
  }

  console.log('  ⚠ wscript 通路未能拉起服务，改用 node 脱离进程启动…');
  if (spawnViaNode() && (await waitHealthy(12000))) {
    console.log('  ✓ 服务已启动（无窗口）。');
    console.log(`  · 访问地址：http://localhost:${PORT}`);
    return;
  }

  console.error('  ✗ 后台启动失败。请查看日志：');
  const d = new Date();
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  console.error(`    ${path.join(LOG_DIR, `server-${day}.log`)}`);
  console.error(`    ${path.join(LOG_DIR, 'launch-error.log')}`);
  console.error('  可先双击 start.bat 用可见窗口运行，屏幕上会直接显示报错原因。');
  process.exitCode = 1;
}

main().catch((err) => {
  console.error('启动异常：', err?.message || err);
  process.exitCode = 1;
});
