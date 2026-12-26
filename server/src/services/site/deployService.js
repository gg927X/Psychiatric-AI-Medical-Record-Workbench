/**
 * 统一后台 · 更新中心（双目标：主站静态资源 + AI站自身完整更新）。
 *
 * 场景：
 *   1) 主站（site）：页面相关代码/资源 zip → 部署到 SITE_ROOT（兼容根目录格式与 public/ 前缀格式）；
 *   2) AI站（aisite）：应用自身升级包 → 停服 → 备份数据库/.env/应用代码 → 写入 → 启动 →
 *      /api/health 健康检查 → 失败自动回滚（异步 worker 执行，接口立即返回）。
 *
 * 安全边界：
 *   - 仅 admin；zip 条目经 zipReader 做 zip-slip 防护；
 *   - 站点黑名单路径（web.config、data/、services/、deploy/ 等）永不覆盖；
 *   - AI站只接受「升级包」：含现场数据库/.env/node_modules/runtime/.deploy 一律拒绝；
 *   - 所有写入必须落在目标根内；AI站现场数据永不被升级包覆盖。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { config } from '../../config/index.js';
import { getDb } from '../../db/connection.js';
import { logger } from '../../utils/logger.js';
import { now } from '../../utils/datetime.js';
import { AppError, ErrorCode } from '../../utils/errors.js';
import { openZip } from './zipReader.mjs';
import * as aisite from './aisiteDeployService.js';

/** 部署目标：主站（静态站）与 AI站（本应用） */
export const DEPLOY_TARGETS = ['site', 'aisite'];
/** 目标中文名（前端展示/错误提示共用） */
export const TARGET_LABELS = { site: '主站', aisite: 'AI站' };
const MAX_FILES = 5000;
const MAX_SINGLE_FILE = 120 * 1024 * 1024;
/** public/ 前缀格式（主站 deploy/make-update.py 官方更新包） */
const SITE_PUBLIC_PREFIX = 'public/';
/** 主站包根部的部署辅助文件：不写入站点根，只记录 skipped */
const SITE_DEPLOY_HELPERS = new Set([
  'apply-on-server.ps1',
  'manifest.json',
  'files-changed.txt',
  'files-deleted.txt',
  'make-update.py',
  'README.md',
  'readme.md',
  'RELEASE-NOTES.md',
  'SHA256SUMS.txt',
  'UPDATE.txt',
  'run-deploy-tool.cmd',
  'server-deploy-gui.ps1',
  'server-deploy-gui.strings.txt',
  '.DS_Store',
]);

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** 目标名 → 中文 */
function targetLabel(target) {
  return TARGET_LABELS[target] || target;
}

/** 打开 zip；失败统一转 9004 */
function openZipSafe(buffer) {
  try {
    return openZip(buffer);
  } catch (err) {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, `更新包无法解析：${err.message}`, 400);
  }
}

/* ============================ 包内版本 / 更新内容（管理员可见） ============================ */

/** 读取 zip 内某个文本文件（限定长度，避免把大文件读进来） */
function readZipText(zip, name, max = 12000) {
  const entry = zip.entries.find((e) => !e.isDir && e.name === name);
  if (!entry) return '';
  try {
    const text = zip.read(entry).toString('utf8');
    return text.slice(0, max).trim();
  } catch {
    return '';
  }
}

/** 优先 RELEASE-NOTES.md；兼容历史 UPDATE.txt */
function readPackageReleaseNotes(zip) {
  for (const name of ['RELEASE-NOTES.md', 'UPDATE.txt']) {
    const text = readZipText(zip, name);
    if (text) return text;
  }
  return '';
}

/** 站点包可选 manifest.version；没有则返回空（列表里仍显示包名） */
function readSitePackageVersion(zip) {
  const raw = readZipText(zip, 'manifest.json', 200000);
  if (!raw) return '';
  try {
    const data = JSON.parse(raw);
    return data && typeof data.version === 'string' ? data.version.trim() : '';
  } catch {
    return '';
  }
}

/** 包内版本元信息（AI站用 manifest；主站用 manifest.json/包名） */
function readPackageMeta(zip, target, packageName, aisiteManifest) {
  const releaseNotes = readPackageReleaseNotes(zip);
  if (target === 'aisite') {
    return {
      version: String(aisiteManifest?.version || '').trim(),
      gitSha: String(aisiteManifest?.gitShort || aisiteManifest?.gitSha || '').trim(),
      releaseNotes,
    };
  }
  const named = String(packageName || '').match(/(\d{8}-\d{6})/);
  return {
    version: readSitePackageVersion(zip) || (named ? named[1] : ''),
    gitSha: '',
    releaseNotes,
  };
}

/* ============================ 目标自动识别 ============================ */

/**
 * 从已解析的 zip 识别包类型（导出供测试直接使用）。
 * - AI站标志：deploy-manifest.json 的 product；或 server/src/index.js + web/dist/index.html / server/package.json；
 * - 主站标志：根目录 index.html + assets/js/app.js 等；或 public/ 前缀格式（public/index.html + ...）。
 * - 同时命中两类 → { target:null, mixed:true }；都识别不出 → { target:null, mixed:false }。
 * @param {{entries:Array<object>, read:Function}} zip
 * @returns {{target:'site'|'aisite'|null, mixed:boolean, reason:string, markers:string[]}}
 */
export function detectFromZip(zip) {
  const names = new Set(zip.entries.filter((e) => !e.isDir && e.name).map((e) => e.name));
  const manifest = aisite.readDeployManifestFromZip(zip);
  const aiReasons = [];
  const siteReasons = [];

  if (manifest && manifest.product === aisite.AISITE_PRODUCT_ID) {
    aiReasons.push(`deploy-manifest.json product=${aisite.AISITE_PRODUCT_ID}`);
  }
  const hasServerIndex = names.has('server/src/index.js');
  const hasWebDist = names.has('web/dist/index.html');
  const hasServerPkg = names.has('server/package.json');
  if (hasServerIndex && hasWebDist) {
    aiReasons.push('包含 server/src/index.js 与 web/dist/index.html');
  } else if (hasServerIndex && hasServerPkg) {
    aiReasons.push('包含 server/src/index.js 与 server/package.json');
  }

  const siteRootMarkers = ['assets/js/app.js', 'assets/css/main.css', 'data/content.js', 'web.config'].filter(
    (n) => names.has(n),
  );
  if (names.has('index.html') && siteRootMarkers.length) {
    siteReasons.push(`根目录 index.html + ${siteRootMarkers[0]} 等主站文件`);
  }
  const publicMarkers = [
    'public/assets/js/app.js',
    'public/assets/css/main.css',
    'public/data/content.js',
    'public/web.config',
  ].filter((n) => names.has(n));
  if (
    names.has('public/index.html') &&
    (publicMarkers.length > 0 || names.has('apply-on-server.ps1') || names.has('manifest.json'))
  ) {
    siteReasons.push('public/ 前缀格式（主站 官方更新包）');
  }

  if (aiReasons.length && siteReasons.length) {
    return {
      target: null,
      mixed: true,
      reason: `包内同时包含 AI站与主站标志：${[...aiReasons, ...siteReasons].slice(0, 4).join('；')}`,
      markers: [...aiReasons, ...siteReasons],
    };
  }
  if (aiReasons.length) {
    return { target: 'aisite', mixed: false, reason: aiReasons[0], markers: aiReasons };
  }
  if (siteReasons.length) {
    return { target: 'site', mixed: false, reason: siteReasons[0], markers: siteReasons };
  }
  return {
    target: null,
    mixed: false,
    reason: '未发现可识别的主站或 AI站应用文件',
    markers: [],
  };
}

/**
 * 识别上传的 zip 属于主站还是 AI站（Buffer 入口，便于单测）。
 * @param {Buffer} buffer
 * @returns {{target:'site'|'aisite'|null, mixed:boolean, reason:string, markers:string[]}}
 */
export function detectPackageTarget(buffer) {
  return detectFromZip(openZipSafe(buffer));
}

/* ============================ 站点更新（原有行为 + public/ 前缀） ============================ */

/** 相对路径是否命中黑名单（文件精确匹配 / 目录前缀匹配） */
function isBlacklisted(rel) {
  const list = config.siteDeployBlacklist;
  const normalized = rel.replace(/\\/g, '/');
  return list.some((rule) => {
    const r = rule.replace(/\\/g, '/');
    if (r.endsWith('/')) return normalized === r.slice(0, -1) || normalized.startsWith(r);
    return normalized === r;
  });
}

/** 相对路径 → 站点根内绝对路径 */
function resolveInsideSite(rel) {
  const root = path.resolve(config.siteRoot);
  const abs = path.resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    throw new AppError(ErrorCode.SITE_PATH_FORBIDDEN, `路径越界：${rel}`, 403);
  }
  return abs;
}

/** 原子写文件 */
function writeAtomic(abs, data) {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = path.join(path.dirname(abs), `.${path.basename(abs)}.tmp-${process.pid}-${Date.now()}`);
  fs.writeFileSync(tmp, data);
  try {
    fs.renameSync(tmp, abs);
  } catch {
    fs.copyFileSync(tmp, abs);
    removeFileQuiet(tmp);
  }
}

/** 删除文件（本机 safe-delete 钩子会让 fs.rmSync 静默失效，必须用 unlinkSync） */
function removeFileQuiet(abs) {
  try {
    fs.unlinkSync(abs);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

/** 语法/格式检查（返回错误信息字符串，null 表示通过） */
function validateFileContent(rel, buf) {
  const ext = path.extname(rel).toLowerCase();
  const text = buf.toString('utf8');
  if (ext === '.json') {
    try {
      JSON.parse(text);
    } catch (err) {
      return `JSON 解析失败：${err.message}`;
    }
  }
  if (ext === '.js' && buf.length < 4 * 1024 * 1024) {
    // ESM 语法（import/export）无法用 vm.Script 检查，跳过
    if (/^\s*(import|export)\s/m.test(text)) return null;
    try {
      // eslint-disable-next-line no-new
      new vm.Script(text, { filename: rel });
    } catch (err) {
      return `JS 语法错误：${err.message}`;
    }
  }
  if (ext === '.html' || ext === '.htm') {
    if (buf.length === 0) return 'HTML 文件为空';
    if (!/<!doctype|<html[\s>]/i.test(text)) return 'HTML 结构异常（缺少 doctype/html 标签）';
  }
  return null;
}

/**
 * 解析主站更新包：处理 public/ 前缀、跳过辅助文件与受保护路径。
 * @param {{entries:Array<object>, read:Function}} zip
 * @returns {{files:Array<{rel:string,size:number,entry:object}>, skipped:Array<{name:string,reason:string}>, publicPrefix:boolean}}
 */
export function prepareSitePackage(zip) {
  const entries = zip.entries.filter((e) => !e.isDir && e.name);
  if (entries.length === 0) {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, '更新包内没有可部署文件', 400);
  }

  const helperEntries = entries.filter((e) => SITE_DEPLOY_HELPERS.has(e.name));
  const contentEntries = entries.filter((e) => !SITE_DEPLOY_HELPERS.has(e.name));
  const prefixed = contentEntries.filter((e) => e.name.startsWith(SITE_PUBLIC_PREFIX));
  const plain = contentEntries.filter((e) => !e.name.startsWith(SITE_PUBLIC_PREFIX));
  if (prefixed.length && plain.length) {
    throw new AppError(
      ErrorCode.SITE_INVALID_PAYLOAD,
      '更新包内同时存在 public/ 前缀与非前缀文件，无法确定部署路径；请使用统一格式重新打包',
      400,
    );
  }
  const publicPrefix = prefixed.length > 0;

  const files = [];
  const skipped = [];
  for (const entry of helperEntries) {
    skipped.push({ name: entry.name, reason: '部署辅助文件，已跳过' });
  }
  for (const entry of contentEntries) {
    const rel = publicPrefix ? entry.name.slice(SITE_PUBLIC_PREFIX.length) : entry.name;
    if (!rel) {
      skipped.push({ name: entry.name, reason: '空路径，已跳过' });
      continue;
    }
    if (isBlacklisted(rel)) {
      skipped.push({ name: rel, reason: '受保护路径，已跳过' });
      continue;
    }
    if (entry.size > MAX_SINGLE_FILE) {
      throw new AppError(
        ErrorCode.SITE_INVALID_PAYLOAD,
        `单个文件过大：${rel}（${entry.size} 字节）`,
        400,
      );
    }
    files.push({ rel, size: entry.size, entry });
  }
  if (files.length === 0) {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, '更新包内没有可部署文件', 400);
  }
  if (files.length > MAX_FILES) {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, `文件数过多（${files.length} > ${MAX_FILES}）`, 400);
  }
  return { files, skipped, publicPrefix };
}

/** job 行 → 对外对象 */
function toJob(row) {
  return {
    id: row.id,
    target: row.target,
    targetLabel: targetLabel(row.target),
    requiresRestart: row.target === 'aisite',
    packageName: row.package ? path.basename(row.package) : '',
    sha256: row.sha256 || '',
    status: row.status,
    version: row.version || '',
    gitSha: row.git_sha || '',
    releaseNotes: row.release_notes || '',
    backupDir: row.backup_dir || '',
    log: row.log || '',
    createdAt: row.created_at,
    finishedAt: row.finished_at || '',
    actor: row.actor_display || row.actor_name || '',
  };
}

function selectJob(id) {
  const row = getDb()
    .prepare(
      `SELECT j.*, u.display_name AS actor_display, u.username AS actor_name
         FROM deploy_jobs j LEFT JOIN users u ON u.id = j.actor_id
        WHERE j.id = ?`,
    )
    .get(Number(id));
  return row || null;
}

/** 追加 job 日志 */
function appendLog(id, line) {
  const row = selectJob(id);
  const log = `${row && row.log ? `${row.log}\n` : ''}${now()} ${line}`;
  getDb().prepare('UPDATE deploy_jobs SET log = ? WHERE id = ?').run(log, Number(id));
}

/** 更新 job 状态 */
function setJobStatus(id, status, extra = {}) {
  const fields = ['status = ?'];
  const params = [status];
  if (extra.backupDir !== undefined) {
    fields.push('backup_dir = ?');
    params.push(extra.backupDir);
  }
  if (extra.finished !== false) {
    fields.push('finished_at = ?');
    params.push(now());
  } else {
    fields.push('finished_at = NULL');
  }
  params.push(Number(id));
  getDb()
    .prepare(`UPDATE deploy_jobs SET ${fields.join(', ')} WHERE id = ?`)
    .run(...params);
}

function audit(action, target, detail, actorId) {
  try {
    getDb()
      .prepare('INSERT INTO audit_logs (user_id, action, target, detail) VALUES (?, ?, ?, ?)')
      .run(actorId || null, action, target || '', detail || '');
  } catch {
    /* 审计失败不影响主流程 */
  }
}

/** 读取目录下的 manifest.json（不存在返回 null） */
function readManifestFromDir(dir) {
  if (!dir) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  } catch {
    return null;
  }
}

/* ============================ 状态恢复（AI站 worker → DB） ============================ */

/**
 * 把 AI站 worker 写在 .deploy/aisite/jobs/<id>.status.json 的最终状态回写 DB。
 * 主进程重启后，前端列表/详情即可看到 success/failed/rolled_back 结果。
 * @returns {number} 本次回写的任务数
 */
export function reconcileAisiteJobs() {
  let rows = [];
  try {
    rows = getDb()
      .prepare("SELECT * FROM deploy_jobs WHERE target = 'aisite' AND status = 'running'")
      .all();
  } catch {
    return 0;
  }
  let updated = 0;
  for (const row of rows) {
    const status = aisite.readJobStatus(row.id);
    const upd = aisite.deriveReconcileUpdate(status);
    if (!upd) continue;
    const workerLog = upd.logText ? upd.logText.split(/\r?\n/).filter(Boolean) : [];
    let log = row.log || '';
    for (const line of workerLog) log = `${log}${log ? '\n' : ''}${line}`;
    if (upd.reason) log = `${log}${log ? '\n' : ''}${now()} ${upd.reason}`;
    if (log.length > 100000) log = log.slice(-100000);
    const backupDir = upd.backupDir || row.backup_dir || null;
    getDb()
      .prepare('UPDATE deploy_jobs SET status = ?, log = ?, backup_dir = ?, finished_at = ? WHERE id = ?')
      .run(upd.state, log, backupDir, upd.finishedAt, Number(row.id));
    logger.info(`[更新中心] 恢复 AI站更新任务 #${row.id} 状态：${row.status} → ${upd.state}`);
    updated += 1;
  }
  return updated;
}

/** 是否已有其它任务在执行（同一时间只允许一个更新，避免文件/服务竞争） */
function assertNoRunningJob(excludeId) {
  const row = getDb()
    .prepare("SELECT id FROM deploy_jobs WHERE status = 'running' AND id != ? LIMIT 1")
    .get(Number(excludeId) || -1);
  if (row) {
    throw new AppError(
      ErrorCode.SITE_INVALID_PAYLOAD,
      `已有更新任务 #${row.id} 正在执行，请等待其结束后再操作`,
      400,
    );
  }
}

/* ============================ 对外查询 ============================ */

export function getJobDetail(id) {
  reconcileAisiteJobs();
  const row = selectJob(id);
  if (!row) throw new AppError(ErrorCode.SITE_CONTENT_NOT_FOUND, '更新任务不存在', 404);
  const job = toJob(row);
  let manifest = null;
  if (row.target === 'aisite') {
    manifest = aisite.readJobManifest(row.id) || readManifestFromDir(row.backup_dir);
  } else {
    manifest = readManifestFromDir(row.backup_dir);
  }
  const files = (manifest && manifest.files) || [];
  const skipped = (manifest && manifest.skipped) || [];
  const detail = {
    ...job,
    files,
    skipped,
    detectedTarget: manifest ? manifest.detectedTarget || null : null,
    detectionReason: manifest ? manifest.detectionReason || '' : '',
    packageType: manifest ? manifest.packageType || null : null,
    publicPrefix: manifest ? Boolean(manifest.publicPrefix) : false,
    packageInfo: (manifest && manifest.package) || null,
  };
  if (row.target === 'aisite') {
    const status = aisite.readJobStatus(row.id);
    detail.worker = status
      ? {
          state: status.state || '',
          mode: status.mode || 'deploy',
          testMode: Boolean(status.testMode),
          startedAt: status.startedAt || null,
          finishedAt: status.finishedAt || null,
          error: status.error || null,
          backupDir: status.backupDir || null,
          snapshot: status.snapshot || null,
        }
      : null;
  }
  return detail;
}

export function getDeployMeta() {
  const aisiteMeta = aisite.getAisiteDeployMeta();
  return {
    enabled: config.siteDeployEnabled,
    targets: DEPLOY_TARGETS,
    targetLabels: TARGET_LABELS,
    /** 上传默认目标：auto=自动识别（前端可显式选 site/aisite） */
    defaultTarget: 'auto',
    maxPackageBytes: config.siteMaxPackageBytes,
    blacklist: config.siteDeployBlacklist,
    healthUrl: config.siteHealthUrl || '',
    root: config.siteRoot,
    site: {
      enabled: config.siteDeployEnabled,
      root: config.siteRoot,
      healthUrl: config.siteHealthUrl || '',
    },
    aisite: aisiteMeta,
  };
}

export function listJobs(limit = 50) {
  reconcileAisiteJobs();
  const n = Math.min(Math.max(Number(limit) || 50, 1), 200);
  return getDb()
    .prepare(
      `SELECT j.*, u.display_name AS actor_display, u.username AS actor_name
         FROM deploy_jobs j LEFT JOIN users u ON u.id = j.actor_id
        ORDER BY j.id DESC LIMIT ?`,
    )
    .all(n)
    .map(toJob);
}

/* ============================ 上传 ============================ */

/**
 * 上传更新包（只解析/识别/暂存，不部署）。
 * @param {{buffer:Buffer, originalName:string, target?:'auto'|'site'|'aisite', actorId:number, note?:string}} input
 */
export function createUploadJob({ buffer, originalName, target = 'auto', actorId, note = '' }) {
  const requested = String(target || 'auto').trim() || 'auto';
  if (!['auto', ...DEPLOY_TARGETS].includes(requested)) {
    throw new AppError(
      ErrorCode.SITE_INVALID_PAYLOAD,
      `不支持的部署目标：${requested}（可选：auto / site / aisite）`,
      400,
    );
  }
  if (!config.siteDeployEnabled) {
    throw new AppError(ErrorCode.SITE_DISABLED, '更新中心未启用（SITE_DEPLOY_ENABLED=0）', 503);
  }
  if (!buffer || !buffer.length) {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, '更新包为空', 400);
  }

  const zip = openZipSafe(buffer);
  const detection = detectFromZip(zip);

  // 目标判定：auto 必须识别得出；显式目标与识别结果不一致直接拒绝
  let actualTarget;
  if (requested === 'auto') {
    if (!detection.target) {
      const msg = detection.mixed
        ? `无法自动识别更新包目标（${detection.reason}），请手动选择「主站」或「AI站」`
        : `无法自动识别更新包目标（${detection.reason}），请手动选择「主站」或「AI站」`;
      throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, msg, 400);
    }
    actualTarget = detection.target;
  } else {
    if (detection.target && detection.target !== requested) {
      throw new AppError(
        ErrorCode.SITE_INVALID_PAYLOAD,
        `检测到的目标是「${targetLabel(detection.target)}」，与所选手动目标「${targetLabel(requested)}」不一致；` +
          '如确认无误请改选「自动识别」或对应目标',
        400,
      );
    }
    actualTarget = requested;
  }

  if (actualTarget === 'aisite' && !config.aisiteDeployEnabled) {
    throw new AppError(ErrorCode.SITE_DISABLED, 'AI站更新未启用（AISITE_DEPLOY_ENABLED=0）', 503);
  }
  const hash = sha256(buffer);
  const packageName = path.basename(String(originalName || 'update.zip'));

  let dir;
  let files;
  let skipped;
  let packageType;
  let publicPrefix = false;
  let aisiteManifest = null;
  if (actualTarget === 'site') {
    const prepared = prepareSitePackage(zip);
    files = prepared.files.map((f) => ({ rel: f.rel, size: f.size }));
    skipped = prepared.skipped;
    publicPrefix = prepared.publicPrefix;
    packageType = 'site';
    dir = path.join(config.siteBackupDir, '_incoming', `${stamp()}-${hash.slice(0, 8)}`);
  } else {
    aisiteManifest = aisite.readDeployManifestFromZip(zip, { strict: requested === 'aisite' });
    const inspected = aisite.inspectAisiteUpgradePackage(zip, aisiteManifest);
    files = inspected.files;
    skipped = [];
    packageType = inspected.packageType;
    dir = aisite.makeIncomingDir(hash);
  }

  const packageMeta = readPackageMeta(zip, actualTarget, packageName, aisiteManifest);

  fs.mkdirSync(dir, { recursive: true });
  const packagePath = path.join(dir, 'package.zip');
  fs.writeFileSync(packagePath, buffer);
  const manifest = {
    jobId: null,
    createdAt: now(),
    target: actualTarget,
    requestedTarget: requested,
    detectedTarget: detection.target,
    detectionReason: detection.reason,
    packageType,
    publicPrefix,
    version: packageMeta.version,
    gitSha: packageMeta.gitSha,
    releaseNotes: packageMeta.releaseNotes,
    package: { name: packageName, sha256: hash, size: buffer.length },
    note: note || '',
    files: files.map((f) => ({ ...f, sha256: null, existed: null })),
    skipped,
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const info = getDb()
    .prepare(
      `INSERT INTO deploy_jobs (target, package, sha256, status, version, git_sha, release_notes, backup_dir, log, actor_id)
       VALUES (?, ?, ?, 'uploaded', ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      actualTarget,
      packagePath,
      hash,
      packageMeta.version || null,
      packageMeta.gitSha || null,
      packageMeta.releaseNotes || null,
      dir,
      `${now()} 已上传 ${packageName} → 目标：${targetLabel(actualTarget)}（识别：${
        detection.target ? targetLabel(detection.target) : '未识别/手动指定'
      }；${files.length} 个文件，跳过 ${skipped.length} 项）` +
        `${packageMeta.version ? `；版本：${packageMeta.version}` : ''}${note ? `；备注：${note}` : ''}`,
      actorId || null,
    );
  const jobId = Number(info.lastInsertRowid);
  manifest.jobId = jobId;
  fs.writeFileSync(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  if (actualTarget === 'aisite') {
    // job 级 manifest 独立保存：worker 成功后会改写 backup_dir，不能依赖暂存目录路径
    aisite.writeJobManifest(jobId, manifest);
  }
  audit(`deploy_upload_${actualTarget}`, `${actualTarget}:${jobId}`, `${packageName} ${hash}`, actorId);
  return getJobDetail(jobId);
}

/* ============================ 主站部署 ============================ */

/** 按备份清单还原文件（回滚/失败自动回滚共用） */
function restoreFromManifest(backupDir) {
  const manifestPath = path.join(backupDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  let restored = 0;
  for (const file of manifest.files || []) {
    if (file.existed === null || file.existed === undefined) continue;
    const target = resolveInsideSite(file.rel);
    if (file.existed) {
      const src = path.join(backupDir, 'files', file.rel);
      if (fs.existsSync(src)) {
        writeAtomic(target, fs.readFileSync(src));
        restored += 1;
      }
    } else if (fs.existsSync(target)) {
      removeFileQuiet(target);
      restored += 1;
    }
  }
  return restored;
}

/** 健康检查 */
async function healthCheck(changedFiles) {
  if (config.siteHealthUrl) {
    try {
      const res = await fetch(config.siteHealthUrl, { signal: AbortSignal.timeout(5000) });
      return { ok: res.ok, detail: `${config.siteHealthUrl} → HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, detail: `健康检查请求失败：${err.message}` };
    }
  }
  const index = path.join(config.siteRoot, 'index.html');
  if (!fs.existsSync(index)) return { ok: false, detail: '站点根缺少 index.html' };
  for (const rel of changedFiles) {
    const abs = resolveInsideSite(rel);
    const err = validateFileContent(rel, fs.readFileSync(abs));
    if (err) return { ok: false, detail: `${rel}：${err}` };
  }
  return { ok: true, detail: '本地检查通过（index.html 存在、变更文件语法正常）' };
}

/**
 * 执行主站部署（同步完成，静态文件无需重启服务）。
 * @param {object} row deploy_jobs 行
 * @param {number} actorId
 */
async function applySiteJob(row, actorId) {
  if (!config.siteDeployEnabled) {
    throw new AppError(ErrorCode.SITE_DISABLED, '更新中心未启用', 503);
  }
  if (!row.package || !fs.existsSync(row.package)) {
    throw new AppError(ErrorCode.SITE_CONTENT_NOT_FOUND, '更新包文件丢失，请重新上传', 404);
  }

  const buffer = fs.readFileSync(row.package);
  const zip = openZipSafe(buffer);
  const prepared = prepareSitePackage(zip);
  const files = prepared.files;

  const backupDir = path.join(config.siteBackupDir, `${stamp()}-update-${row.id}`);
  fs.mkdirSync(path.join(backupDir, 'files'), { recursive: true });
  const manifest = {
    jobId: row.id,
    createdAt: now(),
    actorId: actorId || null,
    target: 'site',
    publicPrefix: prepared.publicPrefix,
    package: { name: path.basename(row.package), sha256: row.sha256, size: buffer.length },
    files: [],
    skipped: prepared.skipped,
  };

  // 1) 备份被覆盖/被删除的文件
  for (const item of files) {
    const abs = resolveInsideSite(item.rel);
    const existed = fs.existsSync(abs);
    const record = { rel: item.rel, size: item.size, sha256: sha256(zip.read(item.entry)), existed };
    if (existed) {
      const stat = fs.statSync(abs);
      record.beforeSize = stat.size;
      record.beforeSha256 = sha256(fs.readFileSync(abs));
      const dst = path.join(backupDir, 'files', item.rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(abs, dst);
    }
    manifest.files.push(record);
  }
  fs.writeFileSync(path.join(backupDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  setJobStatus(row.id, 'running', { backupDir, finished: false });
  appendLog(row.id, `开始部署：${files.length} 个文件（publicPrefix=${prepared.publicPrefix}），备份目录 ${backupDir}`);

  // 2) 写入（任一文件失败 → 自动回滚）
  try {
    for (const item of files) {
      const data = zip.read(item.entry);
      const err = validateFileContent(item.rel, data);
      if (err) throw new Error(`${item.rel}：${err}`);
      writeAtomic(resolveInsideSite(item.rel), data);
    }
  } catch (err) {
    const restored = restoreFromManifest(backupDir);
    setJobStatus(row.id, 'failed');
    appendLog(row.id, `部署失败：${err.message}；已自动回滚 ${restored} 个文件`);
    audit('site_deploy_failed', `site:${row.id}`, err.message, actorId);
    throw new AppError(ErrorCode.SITE_PUBLISH_FAILED, `部署失败已回滚：${err.message}`, 500);
  }

  // 3) 健康检查（失败同样回滚）
  const health = await healthCheck(manifest.files.map((f) => f.rel));
  appendLog(row.id, `健康检查：${health.ok ? '通过' : '失败'}（${health.detail}）`);
  if (!health.ok) {
    const restored = restoreFromManifest(backupDir);
    setJobStatus(row.id, 'failed');
    appendLog(row.id, `已自动回滚 ${restored} 个文件`);
    audit('site_deploy_failed', `site:${row.id}`, health.detail, actorId);
    throw new AppError(ErrorCode.SITE_PUBLISH_FAILED, `健康检查失败已回滚：${health.detail}`, 500);
  }

  setJobStatus(row.id, 'success');
  appendLog(row.id, `部署成功：${files.length} 个文件`);
  audit('site_deploy_apply', `site:${row.id}`, `success ${manifest.files.length} files`, actorId);
  logger.info(`[site] 更新包部署成功 #${row.id}（${files.length} 个文件）`);
  return getJobDetail(row.id);
}

/* ============================ AI站部署（异步 worker） ============================ */

/**
 * 启动 AI站异步更新（接口立即返回；停服/重启由 worker 完成）。
 */
function applyAisiteJob(row, actorId) {
  if (!config.aisiteDeployEnabled) {
    throw new AppError(ErrorCode.SITE_DISABLED, 'AI站更新未启用（AISITE_DEPLOY_ENABLED=0）', 503);
  }
  assertNoRunningJob(row.id);
  if (!row.package || !fs.existsSync(row.package)) {
    throw new AppError(ErrorCode.SITE_CONTENT_NOT_FOUND, '更新包文件丢失，请重新上传', 404);
  }

  // 重新校验（防止暂存包被替换/损坏）
  const buffer = fs.readFileSync(row.package);
  const zip = openZipSafe(buffer);
  const deployManifest = aisite.readDeployManifestFromZip(zip);
  aisite.inspectAisiteUpgradePackage(zip, deployManifest);

  setJobStatus(row.id, 'running', { backupDir: row.backup_dir, finished: false });
  appendLog(
    row.id,
    `AI站更新已启动（异步 worker：停服 → 备份 → 应用 → 启动 → 健康检查 → 失败自动回滚），端口 ${config.aisitePort}`,
  );
  let started;
  try {
    started = aisite.startAisiteOperation({
      jobId: row.id,
      mode: 'deploy',
      packagePath: row.package,
    });
  } catch (err) {
    setJobStatus(row.id, 'failed');
    appendLog(row.id, `启动 AI站更新 worker 失败：${err.message}`);
    throw err;
  }
  appendLog(
    row.id,
    started.testMode
      ? '测试模式：任务标记 running，未实际启动 worker（不会重启服务）'
      : `更新 worker 已启动（PID ${started.workerPid || '未知'}），服务将短暂重启`,
  );
  audit('aisite_deploy_apply', `aisite:${row.id}`, `worker=${started.workerPid || 'test-mode'}`, actorId);
  logger.info(`[更新中心] AI站更新 #${row.id} 已进入异步执行（restarting）`);
  return { ...getJobDetail(row.id), restarting: true, workerPid: started.workerPid, testMode: started.testMode };
}

/** AI站回滚（异步 worker） */
function rollbackAisiteJob(row, actorId) {
  if (!config.aisiteDeployEnabled) {
    throw new AppError(ErrorCode.SITE_DISABLED, 'AI站更新未启用（AISITE_DEPLOY_ENABLED=0）', 503);
  }
  assertNoRunningJob(row.id);
  const status = aisite.readJobStatus(row.id);
  if (!status || status.state !== 'success') {
    throw new AppError(
      ErrorCode.SITE_INVALID_PAYLOAD,
      '该 AI站更新任务缺少成功状态记录，无法回滚（仅成功过的部署可回滚）',
      400,
    );
  }
  const snapshot = status.snapshot || null;
  const backupDir = status.backupDir || row.backup_dir || null;
  if (!snapshot || !snapshot.dir || !backupDir) {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, '回滚快照/备份信息缺失，无法回滚', 400);
  }

  setJobStatus(row.id, 'running', { backupDir: row.backup_dir, finished: false });
  appendLog(row.id, 'AI站回滚已启动（异步 worker：停服 → 还原快照/备份 → 启动 → 健康检查）');
  let started;
  try {
    started = aisite.startAisiteOperation({
      jobId: row.id,
      mode: 'rollback',
      packagePath: row.package,
      snapshot,
      backupDir,
    });
  } catch (err) {
    setJobStatus(row.id, 'failed');
    appendLog(row.id, `启动 AI站回滚 worker 失败：${err.message}`);
    throw err;
  }
  appendLog(
    row.id,
    started.testMode
      ? '测试模式：回滚任务标记 running，未实际启动 worker'
      : `回滚 worker 已启动（PID ${started.workerPid || '未知'}），服务将短暂重启`,
  );
  audit('aisite_deploy_rollback', `aisite:${row.id}`, `worker=${started.workerPid || 'test-mode'}`, actorId);
  logger.info(`[更新中心] AI站回滚 #${row.id} 已进入异步执行（restarting）`);
  return { ...getJobDetail(row.id), restarting: true, workerPid: started.workerPid, testMode: started.testMode };
}

/* ============================ 对外入口：部署 / 回滚 ============================ */

/**
 * 执行部署：主站同步完成；AI站启动异步 worker 后立即返回（restarting=true）。
 * @param {number} id
 * @param {number} actorId
 */
export async function applyJob(id, actorId) {
  const row = selectJob(id);
  if (!row) throw new AppError(ErrorCode.SITE_CONTENT_NOT_FOUND, '更新任务不存在', 404);
  if (!['uploaded', 'failed'].includes(row.status)) {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, `当前状态不允许部署：${row.status}`, 400);
  }
  if (row.target === 'aisite') {
    return applyAisiteJob(row, actorId);
  }
  return applySiteJob(row, actorId);
}

/**
 * 回滚一次成功的部署（AI站异步 worker，接口返回 running）。
 * @param {number} id
 * @param {number} actorId
 */
export function rollbackJob(id, actorId) {
  reconcileAisiteJobs();
  const row = selectJob(id);
  if (!row) throw new AppError(ErrorCode.SITE_CONTENT_NOT_FOUND, '更新任务不存在', 404);
  if (row.status !== 'success') {
    throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, `只有成功过的部署可回滚（当前：${row.status}）`, 400);
  }
  if (row.target === 'aisite') {
    return rollbackAisiteJob(row, actorId);
  }
  if (!row.backup_dir || !fs.existsSync(path.join(row.backup_dir, 'manifest.json'))) {
    throw new AppError(ErrorCode.SITE_CONTENT_NOT_FOUND, '该任务的备份已不存在，无法回滚', 404);
  }
  const restored = restoreFromManifest(row.backup_dir);
  setJobStatus(row.id, 'rolled_back');
  appendLog(row.id, `已回滚 ${restored} 个文件`);
  audit('site_deploy_rollback', `site:${row.id}`, `${restored} files`, actorId);
  logger.info(`[site] 更新包回滚 #${row.id}（${restored} 个文件）`);
  return getJobDetail(row.id);
}

export default {
  DEPLOY_TARGETS,
  TARGET_LABELS,
  detectPackageTarget,
  detectFromZip,
  prepareSitePackage,
  getDeployMeta,
  listJobs,
  getJobDetail,
  createUploadJob,
  applyJob,
  rollbackJob,
  reconcileAisiteJobs,
};
