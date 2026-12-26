#!/usr/bin/env node
/**
 * 一键停止脚本。
 * 职责：结束后台守护进程（若有）→ 兜底结束占用后端端口（默认 3001）的进程 →
 *       清理 SQLite WAL 侧车文件 → 打印中文结果。
 *
 * 为什么先停守护：开机自启后服务由 `scripts/daemon.mjs` 看护，
 * 直接 taskkill 掉 node 子进程会被守护立刻重启（表现为「stop.bat 停不掉」）。
 * 因此这里先写 `.run/stop` 信号文件请守护**优雅退出**（它会正常终止后端并落盘 WAL），
 * 超时才降级强杀整棵进程树。
 * 说明：Windows 下用 `netstat -ano` 找 PID，先尝试优雅终止（taskkill /T，不带 /F），
 *       超时后降级强制终止（/T /F）；类 Unix 下优先 SIGTERM。停止后显式触发一次 WAL checkpoint，
 *       确保 server/data/ 下不残留 app.db-wal / app.db-shm（不丢数据）。
 */
import {
  findPidsOnPort,
  terminatePid,
  checkpointDatabase,
  listSidecars,
  sleep,
  isAlive,
  PROJECT_ROOT,
} from './lib/lifecycle.mjs';
import fs from 'node:fs';
import path from 'node:path';

const PORT = Number.parseInt(process.env.PORT || '3001', 10);

const RUN_DIR = path.join(PROJECT_ROOT, '.run');
/** 与 daemon.mjs 一致：按端口区分，避免停 A 实例时把 B 实例一起停掉 */
const DAEMON_PID_FILE = path.join(RUN_DIR, `daemon-${PORT}.pid`);
const DAEMON_STOP_FILE = path.join(RUN_DIR, `stop-${PORT}`);
/** 旧版本（不区分端口）的文件名，停止时顺手清掉 */
const LEGACY_RUN_FILES = [path.join(RUN_DIR, 'daemon.pid'), path.join(RUN_DIR, 'stop')];

/** 读取守护进程 PID（文件不存在 / 进程已退出 → null） */
function readDaemonPid() {
  try {
    const pid = Number.parseInt(fs.readFileSync(DAEMON_PID_FILE, 'utf8').trim(), 10);
    if (!Number.isFinite(pid) || pid <= 0) return null;
    return isAlive(pid) ? pid : null;
  } catch {
    return null;
  }
}

/** 清理 .run 下本端口的信号与 PID 文件（并顺手清掉旧版全局文件名） */
function clearRunFiles() {
  for (const f of [DAEMON_STOP_FILE, DAEMON_PID_FILE, ...LEGACY_RUN_FILES]) {
    try {
      fs.rmSync(f, { force: true });
    } catch {
      /* ignore */
    }
  }
}

/**
 * 停止后台守护进程（若在运行）。
 * @returns {Promise<boolean>} 是否确实停掉了一个守护进程
 */
async function stopDaemon() {
  const pid = readDaemonPid();
  if (!pid) {
    clearRunFiles();
    return false;
  }

  console.log(`检测到后台守护进程（PID ${pid}），正在请求优雅停止…`);
  try {
    fs.mkdirSync(RUN_DIR, { recursive: true });
    fs.writeFileSync(DAEMON_STOP_FILE, `${new Date().toISOString()}\n`, 'utf8');
  } catch (err) {
    console.log(`  ⚠ 写入停止信号失败（${err?.message || err}），将直接终止进程。`);
  }

  // 守候：守护进程会在 500ms 内发现信号，随后停后端 + WAL 收尾，通常 1~3 秒
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) {
      console.log('  ✓ 守护进程已退出（后端正常停止，SQLite WAL 已收尾）。');
      clearRunFiles();
      return true;
    }
    await sleep(300);
  }

  console.log('  · 优雅停止超时，改为强制终止整棵进程树…');
  const how = await terminatePid(pid);
  console.log(`  ✓ 守护进程已${how === 'forced' ? '强制' : ''}停止（PID ${pid}）。`);
  clearRunFiles();
  return true;
}

/** 列出目标数据库残留的 WAL 侧车文件名 */
function sidecarFiles() {
  return listSidecars().map((p) => path.basename(p));
}

async function main() {
  console.log('============================================================');
  console.log('  AI病历生成与结果分析系统（精神科） · 一键停止');
  console.log('============================================================');

  // 1) 先停后台守护（开机自启形态）；否则它会把被 kill 的后端重新拉起来
  const daemonStopped = await stopDaemon();

  // 2) 兜底：仍占用端口的进程（如手工 start.bat 启动的实例、或守护被强杀后的遗留子进程）
  const pids = await findPidsOnPort(PORT);

  if (pids.length === 0) {
    if (daemonStopped) {
      console.log(`端口 ${PORT} 已释放。`);
    } else {
      console.log(`未发现占用端口 ${PORT} 的进程（应用可能未在运行）。`);
    }
  } else {
    console.log(`检测到端口 ${PORT} 被以下进程占用：${pids.join(', ')}`);
    for (const pid of pids) {
      const how = await terminatePid(pid);
      const label = how === 'graceful' ? '已优雅停止' : how === 'gone' ? '已不存在' : '已停止';
      console.log(`  ✓ ${label}进程 PID ${pid}`);
    }
    // 端口释放确认
    await sleep(300);
  }

  // 收尾：清理 WAL 侧车文件（强杀或异常退出可能遗留 -wal/-shm）
  const { hadSidecars, cleaned, reason } = await checkpointDatabase();
  if (hadSidecars) {
    if (cleaned) {
      console.log('  ✓ 已清理 SQLite WAL 侧车文件（无 -wal/-shm 残留）。');
    } else {
      console.log(`  ⚠ WAL 侧车文件清理未完成：${reason || '原因未知'}。`);
      console.log(`    可手动检查并删除 ${listSidecars().map((p) => path.basename(p)).join(' / ')}（不影响已落盘数据）。`);
    }
  }

  const left = sidecarFiles();
  if (left.length === 0) {
    console.log(`\n完成：端口 ${PORT} 已释放，数据目录无 WAL 残留。`);
  } else {
    console.log(`\n完成：端口 ${PORT} 已释放，但数据目录仍有残留：${left.join(', ')}`);
  }
}

main().catch((err) => {
  console.error('停止过程发生异常：', err && err.message ? err.message : err);
  process.exit(1);
});
