#!/usr/bin/env node
/**
 * 后台守护进程（无窗口常驻）。
 *
 * 为什么需要它（而不是直接跑 `node src/index.js`）：
 *   1) **单实例**：开机自启 + 用户可能又手工点一次，端口占用时直接退出，不会出现两个实例抢库；
 *   2) **崩溃自愈**：后端异常退出后按退避重启（连续崩溃则降为 5 分钟一次慢重启），
 *      避免一次数据库瞬断就让服务永久不可用；
 *   3) **日志落文件**：无窗口运行时没有控制台可看，输出必须写进 `logs/server-YYYY-MM-DD.log`；
 *   4) **优雅停止**：无控制台的进程收不到 Ctrl+C，因此改为轮询 `.run/stop` 信号文件，
 *      收到后先正常终止后端子进程、再清理 SQLite WAL，最后才退出（强杀会丢最后一批写入）。
 *
 * 启动方式：
 *   - 推荐：`wscript scripts/launch-hidden.vbs [端口]`（VBS 以隐藏窗口拉起本进程，全程无任何窗口）；
 *   - 排错：`node scripts/daemon.mjs [端口]`（在当前终端前台运行，日志同时打印到屏幕）。
 * 停止方式：
 *   - `node scripts/stop.mjs`（双击 stop.bat），会先写信号文件请求优雅退出，超时再强杀。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  PROJECT_ROOT,
  SERVER_DIR,
  sleep,
  isPortInUse,
  isAlive,
  terminatePid,
  checkpointDatabase,
} from './lib/lifecycle.mjs';

const PORT = Number.parseInt(process.argv[2] || process.env.PORT || '3001', 10);
const ACCESS_URL = `http://localhost:${PORT}`;

const LOG_DIR = path.join(PROJECT_ROOT, 'logs');
const RUN_DIR = path.join(PROJECT_ROOT, '.run');
/**
 * PID 文件与停止信号**按端口区分**。
 * 曾经用全局的 `.run/daemon.pid` / `.run/stop`：同时跑两个实例时（例如正式实例 3001
 * 一直开着，又临时起一个 3041 做验收），停 3041 会把 `.run/stop` 写下去，
 * 3001 的守护进程也读到了同一个文件，于是正式实例一起被停掉。
 * 端口是实例的唯一标识，文件名带上它即可互不干扰。
 */
const PID_FILE = path.join(RUN_DIR, `daemon-${PORT}.pid`);
const STOP_FILE = path.join(RUN_DIR, `stop-${PORT}`);

/** 日志保留天数 */
const LOG_KEEP_DAYS = 30;
/** 子进程意外退出后的重启退避（毫秒），用尽后降为慢重启 */
const RESTART_DELAYS = [1000, 3000, 8000, 20000, 60000];
/** 慢重启间隔 */
const SLOW_RETRY_MS = 5 * 60 * 1000;

/** @type {import('node:child_process').ChildProcess | null} */
let child = null;
let stopping = false;
let logDate = '';

const pad = (n) => String(n).padStart(2, '0');

/** 本地日期（用于日志文件按天切分） */
function todayStr(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 本地时间戳（日志行前缀用，便于和服务器日志对齐） */
function stamp(d = new Date()) {
  return `${todayStr(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/**
 * 写日志。
 *
 * 用 `appendFileSync` 而不是 WriteStream：守护进程可能在任何时刻被 `process.exit()`
 * 或系统强制结束，WriteStream 里还在缓冲区的内容会直接丢掉（排障时表现为「日志是空的、
 * 进程却已经退了」）。这里同步落盘，宁可多一次 syscall 也不丢线索。
 */
function log(text) {
  const day = todayStr();
  if (day !== logDate) {
    logDate = day;
    pruneLogs(); // 跨天时顺带清理过期日志
  }
  try {
    fs.appendFileSync(path.join(LOG_DIR, `server-${day}.log`), text, 'utf8');
  } catch {
    /* 磁盘不可写时不要因为写日志把服务搞挂 */
  }
  // 前台运行时同时也打印（后台运行时 stdout 无人接收，忽略 EPIPE）
  try {
    if (process.stdout.isTTY) process.stdout.write(text);
  } catch {
    /* ignore */
  }
}

/** 守护自身的事件日志 */
function dlog(msg) {
  log(`[daemon ${stamp()}] ${msg}\n`);
}

/**
 * 探测本机健康接口：用来区分「端口是服务自己在占」还是「被别的程序占」。
 * @returns {Promise<boolean>}
 */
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

/** 清理过期日志，避免长期运行把磁盘写满 */
function pruneLogs() {
  try {
    const cutoff = Date.now() - LOG_KEEP_DAYS * 24 * 60 * 60 * 1000;
    for (const f of fs.readdirSync(LOG_DIR)) {
      if (!/^server-\d{4}-\d{2}-\d{2}\.log$/.test(f)) continue;
      const p = path.join(LOG_DIR, f);
      const st = fs.statSync(p);
      if (st.mtimeMs < cutoff) fs.rmSync(p, { force: true });
    }
  } catch {
    /* 清理失败不影响启动 */
  }
}

/** 写入/删除守护 PID 文件（stop.mjs 依赖它找到守护进程） */
function writePidFile() {
  try {
    fs.mkdirSync(RUN_DIR, { recursive: true });
    fs.writeFileSync(PID_FILE, `${process.pid}\n`, 'utf8');
  } catch (err) {
    dlog(`写 PID 文件失败：${err?.message || err}`);
  }
}

/** 读取 PID 文件中的守护进程 PID（无效/不存在返回 null） */
function readDaemonPid() {
  try {
    const n = Number.parseInt(fs.readFileSync(PID_FILE, 'utf8').trim(), 10);
    return Number.isInteger(n) && n > 0 && n !== process.pid ? n : null;
  } catch {
    return null;
  }
}

/** 收尾退出：停子进程 → 落盘 WAL → 清信号文件 */
async function shutdown(reason, code = 0) {
  if (stopping) return;
  stopping = true;
  dlog(`开始停止（${reason}）…`);

  if (child && child.exitCode === null) {
    const how = await terminatePid(child.pid);
    dlog(`后端已停止（${how === 'graceful' ? '优雅退出' : how === 'gone' ? '已不存在' : '强制终止'}）`);
  }

  const { hadSidecars, cleaned, reason: walReason } = await checkpointDatabase();
  if (hadSidecars) {
    dlog(
      `SQLite WAL 收尾：${cleaned ? '已清理' : `未完成（${walReason || '原因未知'}，可手动删除 -wal/-shm）`}`,
    );
  }

  try {
    fs.rmSync(PID_FILE, { force: true });
    fs.rmSync(STOP_FILE, { force: true });
  } catch {
    /* ignore */
  }

  dlog('守护进程已退出');
  process.exit(code);
}

/** 拉一次后端子进程，返回其退出码（正常退出/异常退出都返回） */
function runChildOnce() {
  return new Promise((resolve) => {
    child = spawn(process.execPath, ['--import', './src/db/nativePreload.mjs', 'src/index.js'], {
      cwd: SERVER_DIR,
      env: { ...process.env, PORT: String(PORT) },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const startedAt = Date.now();
    child.stdout.on('data', (d) => log(d.toString()));
    child.stderr.on('data', (d) => log(d.toString()));

    child.on('error', (err) => {
      dlog(`后端进程启动失败：${err?.message || err}`);
      resolve({ code: -1, startedAt });
    });
    child.on('exit', (code, signal) => {
      resolve({ code: code === null ? -1 : code, signal, startedAt });
    });
  });
}

/** 主流程 */
async function main() {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.mkdirSync(RUN_DIR, { recursive: true });
  pruneLogs();

  dlog(`守护启动（PID ${process.pid}，端口 ${PORT}，Node ${process.versions.node}）`);

  // 单实例保护之一：PID 文件中的守护进程仍存活时直接退出。
  // 仅靠端口判断存在漏洞：后端起不来（如数据库损坏）时端口为空，每次重试都会
  // 新起一个守护进程，多个实例同时重试同一坏库会放大损坏面。
  const runningDaemonPid = readDaemonPid();
  if (runningDaemonPid && isAlive(runningDaemonPid)) {
    dlog(`检测到已有守护进程运行中（PID ${runningDaemonPid}），本次不再启动。`);
    process.exit(0);
  }

  // 单实例：端口已被占用说明服务已在运行（可能是上次的实例，也可能是手工启动的）
  if (await isPortInUse(PORT)) {
    if (await healthOk()) {
      dlog(`端口 ${PORT} 已有本服务在运行，本次不再启动。访问 ${ACCESS_URL}`);
      // 不覆盖已有的 PID 文件（那是另一个守护的）
      process.exit(0);
    }
    // 端口被占用但健康检查不通：多半是别的程序占着，或上一次进程残留的半死连接。
    // 这种情况必须说清楚，否则用户只会看到「已在运行」却打不开页面。
    dlog(
      `端口 ${PORT} 被占用但健康检查不通，可能被其它程序占用或存在残留连接。` +
        `请换端口启动：node scripts/daemon.mjs 3002`,
    );
    process.exit(1);
  }

  // 上一次运行可能残留停止信号，必须先清掉，否则本次会立刻退出。
  // 注意：这一步必须放在单实例检查之后，避免新启动的守护进程误删正在停止旧实例的信号。
  try {
    fs.rmSync(STOP_FILE, { force: true });
  } catch {
    /* ignore */
  }

  writePidFile();

  // 停止信号轮询：无控制台进程收不到 Ctrl+C，改用文件信号
  const stopTimer = setInterval(() => {
    if (!stopping && fs.existsSync(STOP_FILE)) void shutdown('收到停止信号');
  }, 500);
  stopTimer.unref?.();

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('uncaughtException', (err) => {
    dlog(`未捕获异常：${err?.stack || err}`);
  });

  dlog('启动后端…');
  let attempt = 0;
  while (!stopping) {
    const { code, startedAt } = await runChildOnce();
    if (stopping) break;

    const uptime = Date.now() - startedAt;
    dlog(`后端进程退出（code=${code}，运行 ${Math.round(uptime / 1000)} 秒）`);

    // 运行超过 2 分钟算「稳定过」，重启计数归零
    if (uptime > 120000) attempt = 0;

    const delay = attempt < RESTART_DELAYS.length ? RESTART_DELAYS[attempt] : SLOW_RETRY_MS;
    attempt += 1;
    dlog(`${Math.round(delay / 1000)} 秒后重启（第 ${attempt} 次）`);
    await sleep(delay);
  }

  clearInterval(stopTimer);
  await shutdown('主循环结束');
}

main().catch(async (err) => {
  dlog(`守护进程异常：${err?.stack || err}`);
  await shutdown('异常', 1);
});
