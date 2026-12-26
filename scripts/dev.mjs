#!/usr/bin/env node
/**
 * 开发模式启动脚本。
 * 职责：并行启动后端（`server/` 的 `npm run dev`，端口 3001）
 *       与前端 Vite dev server（`web/` 的 `npm run dev`，端口 5173），
 *       为两者输出加前缀区分，Ctrl+C 时一起停止（优雅 → 强制），并清理 WAL 侧车文件。
 *
 * 说明：
 *   - 开发模式下前端由 Vite 提供（5173），`/api` 经 Vite 代理到后端 3001，
 *     不受后端静态托管影响。
 *   - 仅使用 Node 内置模块，不引入新依赖；对含空格的路径健壮。
 */
import { spawnCommand, SERVER_DIR, WEB_DIR, terminatePid, checkpointDatabase, ensureNativeSqlite } from './lib/lifecycle.mjs';

const BACKEND_PORT = Number.parseInt(process.env.PORT || '3001', 10);
const FRONTEND_PORT = 5173;

/** @type {import('node:child_process').ChildProcess[]} */
const children = [];
let shuttingDown = false;

/** 给子进程的每行输出加前缀后转发到父进程 stdout */
function pipeWithPrefix(child, prefix) {
  const forward = (stream, sink) => {
    let buffer = '';
    stream.on('data', (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) sink.write(`${prefix} ${line}\n`);
    });
    stream.on('end', () => {
      if (buffer) sink.write(`${prefix} ${buffer}\n`);
    });
  };
  forward(child.stdout, process.stdout);
  forward(child.stderr, process.stderr);
}

/** 优雅退出：停止两个子进程并清理 WAL 侧车文件 */
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n收到 ${signal}，正在停止前后端…`);
  for (const c of children) {
    if (c && c.exitCode === null) {
      try {
        await terminatePid(c.pid);
      } catch {
        /* 忽略 */
      }
    }
  }
  await checkpointDatabase();
  console.log('已停止，再见。');
  process.exit(0);
}

async function main() {
  console.log('============================================================');
  console.log('  AI病历生成与结果分析系统（精神科） · 开发模式');
  console.log(`  后端 http://localhost:${BACKEND_PORT}  |  前端 http://127.0.0.1:${FRONTEND_PORT}`);
  console.log('  提示：前端改代码即时热更新；Ctrl+C 一起停止。');
  console.log('============================================================');
  console.log(`  · Node.js v${process.versions.node}（ABI ${process.versions.modules}）`);

  // 原生模块 ABI 自检：换 Node 大版本后 .node 会 ERR_DLOPEN_FAILED，这里按 ABI 自动选配内置二进制
  const native = await ensureNativeSqlite();
  if (native.ok) {
    console.log(native.action === 'vendored' ? '  · 原生模块已按当前 Node 选用内置预编译二进制。' : '  · 原生模块（SQLite）加载正常。');
  } else {
    console.error(`  ⚠ 原生模块 better-sqlite3 无法在当前 Node（ABI ${native.abi}）下加载，后端将无法启动。`);
    console.error('    处理方式：改用 Node 22 / 24，或在联网环境执行 cd server && npm rebuild better-sqlite3。');
  }

  const backend = spawnCommand('npm', ['run', 'dev'], {
    cwd: SERVER_DIR,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const frontend = spawnCommand('npm', ['run', 'dev'], {
    cwd: WEB_DIR,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  children.push(backend, frontend);
  pipeWithPrefix(backend, '[后端]');
  pipeWithPrefix(frontend, '[前端]');

  const onExit = (name) => (code) => {
    if (!shuttingDown) {
      console.error(`\n✗ ${name}进程已退出（退出码 ${code}），正在停止另一个进程…`);
      void shutdown(`${name}退出`);
    }
  };
  backend.on('exit', onExit('后端'));
  frontend.on('exit', onExit('前端'));

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void main();
