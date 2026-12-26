/**
 * 统一后台 · 更新中心：AI站（本应用）更新支持。
 *
 * 职责：
 *  - 识别/校验「AI站升级包」（只接受 update 包，严禁现场数据库 / .env / node_modules / runtime / .deploy）；
 *  - 暂存升级包、写 job manifest；
 *  - 异步 worker 的参数/状态文件读写（worker 由 scripts/aisite-update-worker.mjs 实现）；
 *  - 状态恢复（reconcile）辅助：把 worker 写的最终状态转换成 DB 字段。
 *
 * 设计原则：
 *  - **自更新不能在本进程内 await**：接口只负责「停不掉的 worker」启动与立即返回；
 *  - 状态全部落盘到 `.deploy/aisite/jobs/<jobId>.status.json`，主进程重启后可恢复；
 *  - 本文件不直接操作 deploy_jobs 表（DB 读写集中在 deployService，避免循环依赖）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { config } from '../../config/index.js';
import { AppError, ErrorCode } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { formatDateTime, now } from '../../utils/datetime.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** 升级包根部的部署清单文件名（tools/deployer 打包产物） */
export const DEPLOY_MANIFEST_NAME = 'deploy-manifest.json';
/** AI站产品标识（deploy-manifest.json 的 product 字段） */
export const AISITE_PRODUCT_ID = 'psych-medrecord-assistant';

/** 严禁出现在 AI站升级包内的路径（完整包/现场数据/依赖） */
const FORBIDDEN_EXACT = new Set(['server/data/app.db', 'server/.env']);
const FORBIDDEN_PREFIX = ['server/data/', 'server/node_modules/', 'runtime/', '.deploy/'];

/** worker 脚本绝对路径 */
const WORKER_SCRIPT = path.resolve(__dirname, '..', '..', 'scripts', 'aisite-update-worker.mjs');

/** 终态集合 */
const FINAL_STATES = new Set(['success', 'failed', 'rolled_back']);

/** 时间戳 YYYYMMDD-HHmmss（与 deployService 保持独立，避免循环引用） */
function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** 写 JSON（先写临时文件再改名，避免半截文件） */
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

/** ISO/本地时间 → DB 使用的 'YYYY-MM-DD HH:mm:ss' */
function toDbTime(value) {
  if (!value) return now();
  const s = String(value);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) return s;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? now() : formatDateTime(d);
}

/** 进程是否仍存活（EPERM 视为存活） */
export function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

/* ============================ 目录与元信息 ============================ */

/** AI站更新工作根目录 */
export function aisiteDeployDir() {
  return config.aisiteDeployDir;
}

/** 升级包暂存根目录 */
export function incomingDir() {
  return path.join(config.aisiteDeployDir, 'incoming');
}

/** 某次上传的暂存目录 */
export function makeIncomingDir(hash) {
  return path.join(incomingDir(), `${stamp()}-${String(hash || '').slice(0, 8)}`);
}

/** 每个 job 的元数据（参数/状态/manifest）目录 */
export function jobsDir() {
  return path.join(config.aisiteDeployDir, 'jobs');
}

export function statusPathForJob(jobId) {
  return path.join(jobsDir(), `${Number(jobId)}.status.json`);
}

export function paramsPathForJob(jobId) {
  return path.join(jobsDir(), `${Number(jobId)}.params.json`);
}

export function manifestPathForJob(jobId) {
  return path.join(jobsDir(), `${Number(jobId)}.manifest.json`);
}

/**
 * 更新中心元信息（供 /api/site/deploy/meta 与前端展示）。
 * @returns {{enabled:boolean, root:string, deployDir:string, healthUrl:string, port:number, testMode:boolean}}
 */
export function getAisiteDeployMeta() {
  return {
    enabled: config.aisiteDeployEnabled,
    root: config.appRoot,
    deployDir: config.aisiteDeployDir,
    healthUrl: `http://127.0.0.1:${config.aisitePort}/api/health`,
    port: config.aisitePort,
    testMode: config.aisiteUpdateTestMode,
  };
}

/* ============================ 升级包校验 ============================ */

/**
 * 从 zip 中读取 deploy-manifest.json（不存在返回 null；strict 时解析失败抛 400）。
 * @param {{entries:Array<object>, read:Function}} zip
 * @param {{strict?:boolean}} [opts]
 * @returns {object|null}
 */
export function readDeployManifestFromZip(zip, { strict = false } = {}) {
  const entry = zip.entries.find((e) => !e.isDir && e.name === DEPLOY_MANIFEST_NAME);
  if (!entry) return null;
  try {
    return JSON.parse(zip.read(entry).toString('utf8'));
  } catch (err) {
    if (strict) {
      throw new AppError(
        ErrorCode.SITE_INVALID_PAYLOAD,
        `更新包内 ${DEPLOY_MANIFEST_NAME} 无法解析：${err.message}`,
        400,
      );
    }
    return null;
  }
}

/** 某条目是否属于「严禁写入」路径，返回原因或 null */
export function forbiddenAisiteEntryReason(rel) {
  const name = String(rel || '').replace(/\\/g, '/');
  if (FORBIDDEN_EXACT.has(name)) {
    return name === 'server/data/app.db' ? '包含现场数据库 server/data/app.db' : '包含现场环境配置 server/.env';
  }
  for (const prefix of FORBIDDEN_PREFIX) {
    if (name.startsWith(prefix)) return `包含受保护路径 ${prefix}`;
  }
  return null;
}

/**
 * 校验并整理 AI站升级包（只接受升级包，不允许覆盖现场数据/依赖）。
 * @param {{entries:Array<object>, read:Function}} zip
 * @param {object|null|undefined} manifest 已解析的 deploy-manifest.json；
 *        传 undefined 时由本函数自行从 zip 读取（便于单测/其他调用方）
 * @returns {{files:Array<{rel:string,size:number}>, packageType:string}}
 * @throws {AppError} 400（9004）
 */
export function inspectAisiteUpgradePackage(zip, manifest = undefined) {
  const manifestDoc = manifest === undefined ? readDeployManifestFromZip(zip) : manifest;
  const packageType = String(manifestDoc?.packageType || 'update');
  const problems = [];
  if (packageType === 'full') problems.push('manifest.packageType = full（完整包）');
  if (manifestDoc?.containsDatabase === true) problems.push('manifest.containsDatabase = true（含数据库）');

  const files = [];
  for (const entry of zip.entries) {
    if (entry.isDir || !entry.name) continue;
    const reason = forbiddenAisiteEntryReason(entry.name);
    if (reason) {
      problems.push(`${reason}（${entry.name}）`);
      continue;
    }
    files.push({ rel: entry.name, size: entry.size });
  }

  if (problems.length) {
    const head = problems.slice(0, 5).join('；');
    throw new AppError(
      ErrorCode.SITE_INVALID_PAYLOAD,
      `AI站更新只接受「升级包」（由 pack-portable.mjs --update 生成，不含现场数据与依赖）：${head}` +
        (problems.length > 5 ? ` 等 ${problems.length} 项` : ''),
      400,
    );
  }
  if (files.length === 0) {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, 'AI站升级包内没有可部署文件', 400);
  }
  return { files, packageType };
}

/* ============================ job manifest ============================ */

/** 写 job 级 manifest（上传/检测信息，重启用） */
export function writeJobManifest(jobId, manifest) {
  writeJsonAtomic(manifestPathForJob(jobId), manifest);
  return manifest;
}

/** 读 job 级 manifest（不存在返回 null） */
export function readJobManifest(jobId) {
  try {
    return JSON.parse(fs.readFileSync(manifestPathForJob(jobId), 'utf8'));
  } catch {
    return null;
  }
}

/* ============================ 状态文件 ============================ */

/** 读 worker 状态（不存在/损坏返回 null；兼容记事本写入的 UTF-8 BOM） */
export function readJobStatus(jobId) {
  try {
    const raw = fs.readFileSync(statusPathForJob(jobId), 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** 覆盖写 worker 状态（worker 与主进程共用） */
export function writeJobStatus(jobId, status) {
  const payload = { jobId: Number(jobId), updatedAt: new Date().toISOString(), ...status };
  writeJsonAtomic(statusPathForJob(jobId), payload);
  return payload;
}

/**
 * 把状态对象的日志数组/文本归一为可入库的文本。
 * @param {object} status
 * @returns {string}
 */
export function statusLogText(status) {
  if (!status) return '';
  if (Array.isArray(status.log)) return status.log.join('\n');
  if (typeof status.log === 'string') return status.log;
  return '';
}

/**
 * 由 worker 状态推导 DB 应更新成什么；running 且 worker 仍存活时返回 null（无需回写）。
 * @param {object|null} status
 * @returns {{state:string, logText:string, backupDir:string|null, finishedAt:string, reason:string}|null}
 */
export function deriveReconcileUpdate(status) {
  if (!status || !status.state) return null;
  let state = String(status.state);
  let reason = '';
  if (state === 'running') {
    // worker 已不在但状态没有收尾 → 判定失败（避免任务永远卡在 running）
    if (status.workerPid && !isPidAlive(status.workerPid)) {
      state = 'failed';
      reason = '更新 worker 已退出但未写入最终状态，请查看更新日志';
    } else {
      return null;
    }
  }
  if (!FINAL_STATES.has(state)) return null;
  return {
    state,
    logText: statusLogText(status),
    backupDir: status.backupDir ? String(status.backupDir) : null,
    finishedAt: toDbTime(status.finishedAt),
    reason,
  };
}

/* ============================ worker 启动 ============================ */

/** 测试模式：写一个 running 状态（不真正启动 worker） */
function writeTestModeRunning({ jobId, mode, packagePath, snapshot, backupDir }) {
  const status = writeJobStatus(jobId, {
    jobId: Number(jobId),
    mode,
    state: 'running',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    workerPid: null,
    testMode: true,
    appRoot: config.appRoot,
    port: config.aisitePort,
    packagePath,
    backupDir: backupDir || null,
    snapshot: snapshot || null,
    log: [`${now()} 测试模式（AISITE_UPDATE_TEST_MODE=1）：已标记 running，未真正启动自更新 worker`],
  });
  logger.warn(`[更新中心] AI站更新 job #${jobId} 处于测试模式，未真正启动 worker（不会重启服务）`);
  return status;
}

/**
 * 启动一次 AI站异步更新/回滚 worker（立即返回，不等待重启）。
 * @param {object} p
 * @param {number} p.jobId
 * @param {'deploy'|'rollback'} p.mode
 * @param {string} p.packagePath
 * @param {{dir:string,count:number,bytes:number}|null} [p.snapshot] 回滚用
 * @param {string|null} [p.backupDir] 回滚用
 * @returns {{workerPid:number|null, testMode:boolean, statusPath:string}}
 */
export function startAisiteOperation({ jobId, mode = 'deploy', packagePath, snapshot = null, backupDir = null }) {
  if (!config.aisiteDeployEnabled) {
    throw new AppError(ErrorCode.SITE_DISABLED, 'AI站更新未启用（AISITE_DEPLOY_ENABLED=0）', 503);
  }
  const id = Number(jobId);
  const jobs = jobsDir();
  fs.mkdirSync(jobs, { recursive: true });
  const statusPath = statusPathForJob(id);

  if (config.aisiteUpdateTestMode) {
    writeTestModeRunning({ jobId: id, mode, packagePath, snapshot, backupDir });
    return { workerPid: null, testMode: true, statusPath };
  }

  const paramsPath = paramsPathForJob(id);
  const params = {
    jobId: id,
    mode,
    appRoot: config.appRoot,
    port: config.aisitePort,
    appPid: process.pid,
    packagePath,
    statusPath,
    snapshot: snapshot || null,
    backupDir: backupDir || null,
    testMode: false,
    createdAt: new Date().toISOString(),
  };
  writeJsonAtomic(paramsPath, params);
  // 先写一个 running 状态，避免前端在 worker 启动前读到旧状态
  writeJobStatus(id, {
    jobId: id,
    mode,
    state: 'running',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    workerPid: null,
    appRoot: config.appRoot,
    port: config.aisitePort,
    packagePath,
    backupDir: backupDir || null,
    snapshot: snapshot || null,
    log: [`${now()} 已写入 worker 参数，等待自更新进程接管…`],
  });

  let child;
  try {
    child = spawn(process.execPath, [WORKER_SCRIPT, paramsPath, '--launch-detached'], {
      cwd: config.appRoot,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, AISITE_UPDATE_WORKER: '1' },
    });
  } catch (err) {
    // spawn 同步失败要把状态收尾，避免任务卡在 running
    writeJobStatus(id, {
      jobId: id,
      mode,
      state: 'failed',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      error: `启动更新 worker 失败：${err.message}`,
      log: [`${now()} 启动更新 worker 失败：${err.message}`],
    });
    throw new AppError(
      ErrorCode.SITE_PUBLISH_FAILED,
      `启动更新 worker 失败：${err.message}`,
      500,
    );
  }
  // spawn 的异步错误（如权限/资源不足）也要落状态，否则任务永远 running
  child.on('error', (err) => {
    logger.error(`[更新中心] AI站 job #${id} worker 启动异常：${err.message}`);
    try {
      writeJobStatus(id, {
        jobId: id,
        mode,
        state: 'failed',
        finishedAt: new Date().toISOString(),
        error: `启动更新 worker 失败：${err.message}`,
        log: [`${now()} 启动更新 worker 失败：${err.message}`],
      });
    } catch {
      /* ignore */
    }
  });
  child.unref();
  const workerPid = child.pid ? Number(child.pid) : null;
  logger.info(`[更新中心] AI站 job #${id} ${mode} worker 已启动（PID ${workerPid || '未知'}）`);
  return { workerPid, testMode: false, statusPath };
}

export default {
  DEPLOY_MANIFEST_NAME,
  AISITE_PRODUCT_ID,
  getAisiteDeployMeta,
  aisiteDeployDir,
  incomingDir,
  makeIncomingDir,
  jobsDir,
  statusPathForJob,
  paramsPathForJob,
  manifestPathForJob,
  readDeployManifestFromZip,
  forbiddenAisiteEntryReason,
  inspectAisiteUpgradePackage,
  writeJobManifest,
  readJobManifest,
  readJobStatus,
  writeJobStatus,
  statusLogText,
  deriveReconcileUpdate,
  startAisiteOperation,
  isPidAlive,
};
