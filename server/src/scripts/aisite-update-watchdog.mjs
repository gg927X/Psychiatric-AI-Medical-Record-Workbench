#!/usr/bin/env node
/**
 * AI 站更新 watchdog：worker 异常消失（含 Windows fast-fail 0xC0000409）时兜底拉起服务。
 *
 * 为什么需要独立进程：
 *   worker 在执行“停服 → 写文件 → 启动”的过程中，如果自身崩溃，服务会停在停止状态；
 *   这个 watchdog 由 launcher 以 detached 方式启动，不随 worker 崩溃而退出，
 *   检测到 worker 已死且端口未恢复时，调用部署核心的 startService 重新拉起应用。
 *
 * 启动：
 *   node server/src/scripts/aisite-update-watchdog.mjs <params.json> <workerPid>
 * 退出：
 *   worker 结束后服务已健康 → 退出；worker 结束但端口异常 → 尝试启动服务后退出。
 */
import fs from 'node:fs';
import path from 'node:path';
import { isPortListening, startService } from '../../../tools/deployer/lib/core.mjs';
import { probeHealth } from '../../../tools/deployer/lib/core.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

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

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function writeJsonAtomic(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    /* ignore */
  }
}

const paramsPath = process.argv[2];
const workerPid = Number(process.argv[3]) || 0;
if (!paramsPath) process.exit(2);

const params = readJson(paramsPath);
if (!params || !params.appRoot || !params.port) process.exit(2);

const appRoot = String(params.appRoot);
const port = Number(params.port);
const logDir = path.join(appRoot, 'logs');
const logFile = path.join(logDir, `aisite-update-watchdog-${new Date().toISOString().slice(0, 10)}.log`);
fs.mkdirSync(logDir, { recursive: true });
const log = (msg) => {
  try {
    fs.appendFileSync(logFile, `${stamp()} ${msg}\n`, 'utf8');
  } catch {
    /* ignore */
  }
};

log(`watchdog 启动：worker PID ${workerPid || '未知'}，端口 ${port}`);

// 1) 等 worker 进程结束（成功、失败、fast-fail 都会结束；worker 正常会重启服务）
while (isAlive(workerPid)) await sleep(1000);

log('worker 已退出，检查服务状态…');

// 2) worker 已退出：给它留出正常启动/健康检查的时间；仍不可用则兜底启动
let started = false;
for (let i = 0; i < 15; i += 1) {
  if (await probeHealth(port, 1000)) {
    log('服务健康，worker 正常完成，watchdog 退出');
    process.exit(0);
  }
  await sleep(1000);
}

log('服务未恢复，开始兜底启动…');
try {
  const r = await startService(appRoot, port, (level, msg) => log(`[${level}] ${msg}`));
  started = Boolean(r && r.ok);
  log(started ? '兜底启动成功，服务已恢复' : `兜底启动失败：${r && r.reason ? r.reason : '未知原因'}`);
} catch (err) {
  log(`兜底启动异常：${err && err.message ? err.message : err}`);
}

// 3) 把“worker 异常终止 + watchdog 已尝试恢复”写进状态文件（不覆盖已有成功状态）
const status = readJson(params.statusPath);
if (status && status.state === 'running') {
  const logLines = Array.isArray(status.log) ? status.log.slice(-100) : [];
  logLines.push(`${stamp()} [watchdog] worker 异常终止；${started ? '服务已由 watchdog 兜底重启' : '服务兜底启动失败'}，请检查更新日志`);
  writeJsonAtomic(params.statusPath, {
    ...status,
    state: 'failed',
    finishedAt: new Date().toISOString(),
    error: started
      ? '更新 worker 异常终止；服务已由 watchdog 兜底重启，本次更新视为失败，请核对版本后重新部署'
      : '更新 worker 异常终止，且 watchdog 未能重启服务，请立即人工介入',
    watchdog: { recovered: started, checkedAt: new Date().toISOString(), logFile },
    log: logLines,
  });
}

process.exit(0);
