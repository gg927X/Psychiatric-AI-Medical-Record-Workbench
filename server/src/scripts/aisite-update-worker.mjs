#!/usr/bin/env node
/**
 * AI站自更新 worker（脱离被更新进程运行）。
 *
 * 为什么必须独立进程：更新中心接口所在的进程就是 AI站自身，应用新代码前必须先停掉它，
 * 因此「停服 → 备份 → 写文件 → 启动 → 健康检查 → 失败回滚」只能交给一个比它活得久的进程。
 *
 * 启动链（避免被守护进程的 taskkill /T 连带杀掉）：
 *   后端进程 spawn 本脚本（--launch-detached，作为 launcher，瞬间退出）
 *     → launcher 再 detached spawn 真正的 worker（无 --launch-detached，父进程已退出、成为孤儿）
 *   这样守护进程按进程树停止后端时，真正的 worker 已不在该进程树内。
 *
 * 用法：
 *   node server/src/scripts/aisite-update-worker.mjs <params.json>               # 真正执行
 *   node server/src/scripts/aisite-update-worker.mjs <params.json> --launch-detached  # 二次脱离后退出
 *
 * params.json 字段：jobId, mode('deploy'|'rollback'), appRoot, port, appPid, packagePath,
 *                    statusPath, snapshot|null, backupDir|null
 *
 * 可测试性：导出 runWorker / stopCurrentApp，测试可直接在临时目录调用（失败路径不触碰真实服务）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { openZip } from '../../../tools/deployer/lib/unzip.mjs';
import {
  isPortListening,
  rollback as coreRollback,
  runDeploy,
  startService,
  stopService,
} from '../../../tools/deployer/lib/core.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKER_SCRIPT = path.join(__dirname, 'aisite-update-worker.mjs');
const WATCHDOG_SCRIPT = path.join(__dirname, 'aisite-update-watchdog.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 本地时间戳（日志行） */
function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 进程是否存活 */
function isAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

/** 原子写 JSON */
function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch {
    fs.copyFileSync(tmp, file);
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
  }
}

/** 读取参数文件（兼容被记事本/计划任务写入的 UTF-8 BOM） */
function readParams(paramsPath) {
  const raw = fs.readFileSync(paramsPath, 'utf8').replace(/^\uFEFF/, '');
  const params = JSON.parse(raw);
  if (!params || !params.jobId || !params.statusPath) {
    throw new Error('worker 参数不完整（缺少 jobId/statusPath）');
  }
  return params;
}

/** 从 zip 读取 deploy-manifest.json（不存在/损坏返回 null） */
function readManifest(zip) {
  const entry = zip.entries.find((e) => !e.isDir && e.name === 'deploy-manifest.json');
  if (!entry) return null;
  try {
    return JSON.parse(zip.read(entry).toString('utf8'));
  } catch {
    return null;
  }
}

/** 读 pid 文件 */
function readPid(file) {
  try {
    const n = Number.parseInt(fs.readFileSync(file, 'utf8').trim(), 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

/**
 * 等待端口释放。
 * @param {number} port
 * @param {number} timeoutMs
 * @returns {Promise<boolean>}
 */
async function waitPortFree(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (!(await isPortListening(port))) return true;
    if (Date.now() >= deadline) return false;
    await sleep(300);
  }
}

/** 数据库 WAL 侧车是否仍存在（守护进程退出前会先做 checkpoint 并删除它们） */
function hasDbSidecars(appRoot) {
  const dataDir = path.join(appRoot, 'server', 'data');
  return ['app.db-wal', 'app.db-shm'].some((name) => fs.existsSync(path.join(dataDir, name)));
}

/**
 * 等待服务真正停干净：端口释放 ≠ 停服完成。
 * 守护进程在释放端口后还要执行 SQLite WAL checkpoint（通常约 1 秒），
 * 此前窗口内备份数据库会得到 app.db 与 -wal/-shm 不一致的中间态。
 * 因此这里同时等待：端口空闲 + 守护进程退出 + WAL 侧车消失，最多 timeoutMs；
 * 超时只告警，不阻断后续流程（由备份一致性校验兜底）。
 *
 * @param {{appRoot:string, port:number, daemonPid?:number, timeoutMs?:number, log?:Function}} p
 * @returns {Promise<boolean>} 是否在超时前等到干净状态
 */
export async function waitStoppedClean({
  appRoot,
  port,
  daemonPid = 0,
  timeoutMs = 60000,
  log = () => {},
}) {
  const targetPort = Number(port);
  const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
  for (;;) {
    const portFree = !(await isPortListening(targetPort));
    const daemonGone = !(daemonPid && isAlive(daemonPid));
    const sidecarsGone = !hasDbSidecars(appRoot);
    if (portFree && daemonGone && sidecarsGone) return true;
    if (Date.now() >= deadline) {
      const pending = [];
      if (!portFree) pending.push(`端口 ${targetPort} 仍被占用`);
      if (!daemonGone) pending.push(`守护进程 PID ${daemonPid} 尚未退出`);
      if (!sidecarsGone) pending.push('app.db-wal / app.db-shm 尚未完成收尾');
      log(
        'warn',
        `等待服务完全停止超时（${Math.round(Math.max(0, Number(timeoutMs) || 0) / 1000)}s）：${pending.join('、') || '状态不明'}；继续执行，请关注备份一致性校验结果。`,
      );
      return false;
    }
    await sleep(200);
  }
}

/**
 * 清理停止信号文件。
 * 说明：worker 直接写 .run/stop-<port> 让守护进程优雅退出后，该文件不会自动删除；
 * 若紧接着 startService 拉起新守护，新守护会立刻读到旧信号又退出（表现为「更新成功但服务没起来」）。
 * 因此在停服成功之后、启动新服务之前必须清掉。
 */
function clearStopSignal(appRoot, port) {
  try {
    // 用 unlinkSync 而不是 fs.rmSync：部分安全删除实现会让 rmSync 静默无效，
    // 导致旧 stop 信号残留、新守护进程一启动就退出。
    fs.unlinkSync(path.join(appRoot, '.run', `stop-${Number(port)}`));
  } catch (err) {
    if (err && err.code !== 'ENOENT') {
      /* 清理失败不阻断部署，但会在日志中看到 */
    }
  }
}

/**
 * 停止当前正在运行的 AI站服务。
 * 优先走守护进程优雅停止（写 .run/stop-<port>）；没有守护则直接结束 appPid；
 * 最后兜底 core.stopService（含 scripts/stop.mjs 与按端口强杀）。
 * @param {{appRoot:string, port:number, appPid:number, log:Function}} p
 * @returns {Promise<{ok:boolean, reason?:string, via?:string}>}
 */
export async function stopCurrentApp({ appRoot, port, appPid, log = () => {} }) {
  const runDir = path.join(appRoot, '.run');
  const daemonPidFile = path.join(runDir, `daemon-${port}.pid`);
  const stopFile = path.join(runDir, `stop-${port}`);
  const targetPort = Number(port);
  const daemonPid = readPid(daemonPidFile);

  const stillRunning = async () => (await isPortListening(targetPort)) || isAlive(appPid);

  if (!(await stillRunning())) {
    // 端口已释放但守护进程可能仍在做 WAL 收尾；此时也必须等待干净后再备份。
    if ((daemonPid && isAlive(daemonPid)) || hasDbSidecars(appRoot)) {
      log('info', '端口已释放，等待守护进程退出并完成 SQLite WAL 收尾…');
      await waitStoppedClean({ appRoot, port: targetPort, daemonPid, timeoutMs: 60000, log });
    }
    clearStopSignal(appRoot, targetPort);
    log('info', '当前服务已停止，跳过停服步骤。');
    return { ok: true, via: 'already-stopped' };
  }

  // 1) 守护进程形态：写停止信号，让守护优雅结束后端（并做 WAL 收尾）
  if (daemonPid && isAlive(daemonPid)) {
    log('info', `检测到后台守护进程 PID ${daemonPid}，写 .run/stop-${targetPort} 请求优雅停止…`);
    try {
      fs.mkdirSync(runDir, { recursive: true });
      fs.writeFileSync(stopFile, `${new Date().toISOString()}\n`, 'utf8');
    } catch (err) {
      log('warn', `写停止信号失败：${err.message}`);
    }
    if (await waitPortFree(targetPort, 120000)) {
      // 端口释放后守护进程还要 checkpoint；继续等 daemon 退出 + 侧车消失再备份。
      log('info', '端口已释放，等待守护进程退出并完成 SQLite WAL 收尾…');
      const cleaned = await waitStoppedClean({
        appRoot,
        port: targetPort,
        daemonPid,
        timeoutMs: 60000,
        log,
      });
      clearStopSignal(appRoot, targetPort);
      log(
        cleaned ? 'ok' : 'warn',
        cleaned
          ? '守护进程已停止服务，端口已释放，SQLite WAL 收尾完成。'
          : '守护进程已停止服务，端口已释放，但 WAL 收尾未在预期时间内完成。',
      );
      return { ok: true, via: 'daemon-signal', clean: cleaned };
    }
    log('warn', '守护进程停止超时，改为直接结束进程。');
  }

  // 2) 无守护 / 守护超时：直接终止当前服务进程
  if (isAlive(appPid)) {
    log('info', `直接终止当前服务进程 PID ${appPid}…`);
    try {
      process.kill(appPid, 'SIGTERM');
    } catch (err) {
      log('warn', `终止 PID ${appPid} 失败：${err.message}`);
    }
    if (await waitPortFree(targetPort, 60000)) {
      clearStopSignal(appRoot, targetPort);
      log('ok', '当前服务进程已停止，端口已释放。');
      return { ok: true, via: 'pid' };
    }
  }

  // 3) 兜底：复用部署核心的 stopService（stop.mjs + 按端口强杀）
  log('warn', '端口仍被占用，使用部署核心 stopService 兜底…');
  const r = await stopService(appRoot, targetPort, log);
  clearStopSignal(appRoot, targetPort);
  if (!r.ok) return { ok: false, reason: r.reason || `端口 ${targetPort} 仍被占用` };
  log('ok', '兜底停服成功，端口已释放。');
  return { ok: true, via: 'core-stop' };
}

/**
 * 执行 worker 主流程（导出便于单测；失败路径不触碰真实服务）。
 * @param {string} paramsPath
 * @returns {Promise<object>} 最终状态
 */
export async function runWorker(paramsPath) {
  const params = readParams(paramsPath);
  const { jobId, mode = 'deploy', appRoot } = params;
  const statusPath = params.statusPath;
  const port = Number(params.port) || 3001;
  const appPid = Number(params.appPid) || 0;
  const startedAt = new Date().toISOString();

  /** 日志：同时写状态文件（每行都落盘，主进程重启后能看到中断前的进度） */
  const logLines = [];
  const writeStatus = (patch = {}) => {
    const payload = {
      jobId: Number(jobId),
      mode,
      state: patch.state || 'running',
      startedAt,
      finishedAt: patch.finishedAt || null,
      workerPid: process.pid,
      appPid,
      appRoot,
      port,
      packagePath: params.packagePath || null,
      backupDir: patch.backupDir !== undefined ? patch.backupDir : params.backupDir || null,
      snapshot: patch.snapshot !== undefined ? patch.snapshot : params.snapshot || null,
      stats: patch.stats || null,
      error: patch.error || null,
      declaredState: patch.declaredState || null,
      log: logLines,
    };
    writeJsonAtomic(statusPath, payload);
    return payload;
  };
  const log = (level, msg) => {
    const line = `${stamp()} [${level}] ${msg}`;
    logLines.push(line);
    try {
      process.stdout.write(`${line}\n`);
    } catch {
      /* 无控制台时忽略 */
    }
    try {
      writeStatus({ state: 'running' });
    } catch {
      /* 状态写失败不阻断部署 */
    }
  };

  let finalState = 'failed';
  let finalError = null;
  let stopped = false;
  let restored = false;

  log('info', `AI站更新 worker 启动（job #${jobId}，mode=${mode}，PID ${process.pid}，端口 ${port}）`);

  try {
    if (mode === 'rollback') {
      // 回滚只需要参数里的 snapshot/backupDir 与包路径无关
      if (!params.snapshot || !params.backupDir) {
        throw new Error('回滚参数缺失（snapshot/backupDir），无法回滚');
      }
      log('info', '开始停止当前服务并回滚…');
      const stop = await stopCurrentApp({ appRoot, port, appPid, log });
      if (!stop.ok) throw new Error(`停止服务失败：${stop.reason}`);
      stopped = true;

      const rb = coreRollback(appRoot, params.snapshot, params.backupDir, log);
      log(rb.ok ? 'ok' : 'warn', `文件回滚${rb.ok ? '完成' : '存在未恢复项（见上）'}`);
      const started = await startService(appRoot, port, log);
      if (!started.ok) throw new Error(`回滚后启动失败：${started.reason || '健康检查未通过'}`);
      restored = true;
      finalState = 'rolled_back';
      finalError = null;
      log('ok', '回滚完成，服务已恢复（/api/health 通过）。');
      return writeStatus({ state: finalState, finishedAt: new Date().toISOString(), error: finalError, backupDir: params.backupDir, snapshot: params.snapshot });
    }

    // ---------- 常规升级 ----------
    // 1) 先解析校验升级包（失败时不碰运行中的服务）
    const packagePath = String(params.packagePath || '');
    if (!packagePath || !fs.existsSync(packagePath)) {
      throw new Error(`升级包不存在：${packagePath}`);
    }
    const buffer = fs.readFileSync(packagePath);
    let zip;
    try {
      zip = openZip(buffer);
    } catch (err) {
      throw new Error(`升级包无法解析：${err.message}`);
    }
    const manifest = readManifest(zip);
    if (manifest && manifest.product && manifest.product !== 'psych-medrecord-assistant') {
      throw new Error(`升级包 product=${manifest.product}，不是 AI站升级包`);
    }
    log('info', `升级包解析成功（${zip.entries.filter((e) => !e.isDir).length} 个文件）`);

    // 2) 停止当前服务（守护进程形态写信号；否则结束 appPid）
    log('info', '开始停止当前服务…');
    const stop = await stopCurrentApp({ appRoot, port, appPid, log });
    if (!stop.ok) throw new Error(`停止服务失败：${stop.reason}`);
    stopped = true;
    log('ok', '当前服务已停止，开始部署新版本（assumeStopped）。');

    // 3) 备份 → 计划 → 快照 → 写入 → 启动 → 健康检查（失败自动回滚）
    const result = await runDeploy({
      zip,
      manifest,
      packageName: path.basename(packagePath),
      targetDir: appRoot,
      options: {
        assumeStopped: true,
        port,
        restart: true,
        backup: true,
        importDatabase: false,
        overwriteConfig: false,
        cleanStale: false,
        keepBackups: 5,
      },
      log,
    });

    if (result.backupDir) writeStatus({ state: 'running', backupDir: result.backupDir, snapshot: result.snapshot, stats: result.stats });
    if (!result.ok) throw new Error(result.error || '部署失败（已自动回滚）');

    finalState = 'success';
    log('ok', `部署成功：新版本已启动并通过健康检查（端口 ${port}）。`);
    const finalStatus = writeStatus({
      state: finalState,
      finishedAt: new Date().toISOString(),
      backupDir: result.backupDir || null,
      snapshot: result.snapshot || null,
      stats: result.stats || null,
      error: null,
    });
    return finalStatus;
  } catch (err) {
    finalError = (err && err.message) || String(err);
    log('error', `更新失败：${finalError}`);
    // 停服之后若服务没起来，尽力恢复旧版本（runDeploy 内部通常已尝试启动）
    if (stopped && !restored) {
      try {
        if (!(await isPortListening(port))) {
          log('warn', '检测到服务未启动，尝试再次启动旧版本…');
          const s = await startService(appRoot, port, log);
          if (s.ok) {
            restored = true;
            log('ok', '旧版本服务已重新启动。');
          } else {
            log('error', `服务未能启动：${s.reason || '未知原因'}，请手工检查。`);
          }
        } else {
          restored = true;
        }
      } catch (startErr) {
        log('error', `启动恢复异常：${startErr.message}`);
      }
    }
    if (mode === 'rollback') finalState = 'failed';
    const failedStatus = writeStatus({
      state: 'failed',
      finishedAt: new Date().toISOString(),
      backupDir: params.backupDir || null,
      snapshot: params.snapshot || null,
      error: finalError,
    });
    return failedStatus;
  }
}

/** launcher 模式：再 detached spawn 一个真正的 worker 后立即退出（避免被父进程进程树连带终止） */
function launchDetached(paramsPath) {
  const params = readParams(paramsPath);
  const appRoot = String(params.appRoot || path.resolve(__dirname, '../../..'));
  const logDir = path.join(appRoot, 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const day = new Date().toISOString().slice(0, 10);
  const workerLog = path.join(logDir, `worker-${day}.log`);
  const crashDir = path.join(logDir, 'crashes');
  fs.mkdirSync(crashDir, { recursive: true });

  const workerOut = fs.openSync(workerLog, 'a');
  let watchdogOut = null;
  try {
    const child = spawn(
      process.execPath,
      [
        '--report-on-fatalerror',
        `--report-directory=${crashDir}`,
        WORKER_SCRIPT,
        paramsPath,
      ],
      {
        detached: true,
        stdio: ['ignore', workerOut, workerOut],
        windowsHide: true,
        env: process.env,
        cwd: path.dirname(WORKER_SCRIPT),
      },
    );

    // 独立 watchdog：worker 因 fast-fail/异常消失时，由它负责把服务重新拉起。
    try {
      const watchdogLog = path.join(logDir, `watchdog-${day}.log`);
      watchdogOut = fs.openSync(watchdogLog, 'a');
      const watchdog = spawn(
        process.execPath,
        [WATCHDOG_SCRIPT, paramsPath, String(child.pid || 0)],
        {
          detached: true,
          stdio: ['ignore', watchdogOut, watchdogOut],
          windowsHide: true,
          env: process.env,
          cwd: path.dirname(WATCHDOG_SCRIPT),
        },
      );
      watchdog.on('error', (err) => {
        try {
          fs.appendFileSync(watchdogLog, `${stamp()} [error] watchdog 启动失败：${err.message}\n`, 'utf8');
        } catch {
          /* ignore */
        }
      });
      watchdog.unref();
    } catch (err) {
      try {
        fs.appendFileSync(workerLog, `${stamp()} [warn] watchdog 启动异常：${err.message}\n`, 'utf8');
      } catch {
        /* ignore */
      }
    }

    // 启动失败（权限/资源）时落 failed 状态，避免任务永远 running
    child.on('error', (err) => {
      try {
        writeJsonAtomic(params.statusPath, {
          jobId: Number(params.jobId),
          mode: params.mode || 'deploy',
          state: 'failed',
          finishedAt: new Date().toISOString(),
          error: `启动更新 worker 失败：${err.message}`,
          log: [`${stamp()} [error] 启动更新 worker 失败：${err.message}`],
        });
      } catch {
        /* ignore */
      }
      process.exit(1);
    });
    child.unref();
    return child.pid;
  } finally {
    try {
      fs.closeSync(workerOut);
      if (watchdogOut !== null) fs.closeSync(watchdogOut);
    } catch {
      /* ignore */
    }
  }
}

/** 是否作为脚本直接运行 */
const isMain =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  const paramsPath = process.argv[2];
  const launchOnly = process.argv.includes('--launch-detached');
  if (!paramsPath) {
    console.error('用法：node aisite-update-worker.mjs <params.json> [--launch-detached]');
    process.exit(1);
  }
  if (launchOnly) {
    try {
      launchDetached(paramsPath);
    } catch (err) {
      console.error(`启动更新 worker 失败：${err.message}`);
      process.exit(1);
    }
    // 留一个事件循环 tick，让 spawn 的异步 error 有机会落状态后再退出
    setTimeout(() => process.exit(0), 200);
  } else {
    // 正常 worker：把未捕获异常也落到状态文件/日志，避免“进程没了但任务永远 running”
    const failFromCrash = (err) => {
      try {
        const params = readParams(paramsPath);
        writeJsonAtomic(params.statusPath, {
          jobId: Number(params.jobId),
          mode: params.mode || 'deploy',
          state: 'failed',
          finishedAt: new Date().toISOString(),
          workerPid: process.pid,
          error: (err && err.message) || String(err),
          log: [`${stamp()} [error] worker 未捕获异常：${(err && err.stack) || err}`],
        });
      } catch {
        /* ignore */
      }
      try {
        process.stderr.write(`[worker] fatal: ${(err && err.stack) || err}\n`);
      } catch {
        /* ignore */
      }
      process.exit(1);
    };
    process.on('uncaughtException', failFromCrash);
    process.on('unhandledRejection', failFromCrash);

    runWorker(paramsPath)
      .then(() => process.exit(0))
      .catch((err) => {
        // 最后兜底：把失败写进状态文件（runWorker 正常路径已写）
        try {
          const params = readParams(paramsPath);
          writeJsonAtomic(params.statusPath, {
            jobId: Number(params.jobId),
            mode: params.mode || 'deploy',
            state: 'failed',
            finishedAt: new Date().toISOString(),
            workerPid: process.pid,
            error: (err && err.message) || String(err),
            log: [`${stamp()} [error] worker 异常退出：${(err && err.stack) || err}`],
          });
        } catch {
          /* ignore */
        }
        process.exit(1);
      });
  }
}

export default { runWorker, stopCurrentApp, waitStoppedClean };
