/**
 * 站点资源服务：图片 / PDF / 视频 / 表格的列目录、上传替换、删除。
 *
 * 安全边界（硬约束）：
 *   - 只允许写白名单目录（assets/img、assets/images、assets/cursors、content、media、downloads）；
 *   - 只允许白名单扩展名（不允许 html/js/css 等可执行/可注入类型）；
 *   - 路径必须落在 SITE_ROOT 内（realpath 前缀校验），拒绝 .. / 绝对路径；
 *   - 覆盖前自动备份到 SITE_BACKUP_DIR；每次写入落 site_assets 审计。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../../config/index.js';
import { getDb } from '../../db/connection.js';
import { AppError, ErrorCode } from '../../utils/errors.js';
import { now } from '../../utils/datetime.js';

/** 允许上传/删除的目录（相对 SITE_ROOT，posix 风格） */
const ALLOWED_DIRS = ['assets/img', 'assets/images', 'assets/cursors', 'content', 'media', 'downloads'];

/** 允许的扩展名 */
const ALLOWED_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.ico', '.bmp',
  '.pdf', '.mp4', '.webm', '.vtt', '.txt', '.csv',
  '.xlsx', '.xls', '.docx', '.doc', '.pptx', '.ppt', '.zip',
]);

/** 本地时间戳 */
function localStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** 备份目录（资源替换） */
function makeBackupDir() {
  const base = path.join(config.siteBackupDir, `${localStamp()}-assets`);
  let dir = base;
  let i = 1;
  while (fs.existsSync(dir)) {
    dir = `${base}-${i}`;
    i += 1;
  }
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** 归一化相对路径：统一 /、去掉前导 ./，拒绝 .. 与绝对路径 */
function normalizeRel(input) {
  const raw = String(input || '').replace(/\\/g, '/').trim();
  if (!raw) throw new AppError(ErrorCode.SITE_INVALID_PAYLOAD, '路径不能为空', 400);
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) {
    throw new AppError(ErrorCode.SITE_PATH_FORBIDDEN, '不允许绝对路径', 403);
  }
  const parts = raw.split('/').filter((p) => p && p !== '.');
  if (parts.some((p) => p === '..')) {
    throw new AppError(ErrorCode.SITE_PATH_FORBIDDEN, '路径不允许包含 ..', 403);
  }
  return parts.join('/');
}

/** 相对路径是否在白名单目录内 */
function assertDirAllowed(rel) {
  const ok = ALLOWED_DIRS.some((dir) => rel === dir || rel.startsWith(`${dir}/`));
  if (!ok) {
    throw new AppError(
      ErrorCode.SITE_PATH_FORBIDDEN,
      `只允许操作这些目录：${ALLOWED_DIRS.join('、')}`,
      403,
    );
  }
}

/** 相对路径 → 绝对路径（必须落在 SITE_ROOT 内） */
function resolveInsideRoot(rel) {
  const root = path.resolve(config.siteRoot);
  const abs = path.resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    throw new AppError(ErrorCode.SITE_PATH_FORBIDDEN, '路径越界', 403);
  }
  return abs;
}

/** 列出目录 */
export function listAssets(dirInput) {
  const rel = normalizeRel(dirInput || 'assets/images');
  assertDirAllowed(rel);
  const abs = resolveInsideRoot(rel);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
    throw new AppError(ErrorCode.SITE_CONTENT_NOT_FOUND, `目录不存在：${rel}`, 404);
  }
  const entries = fs.readdirSync(abs, { withFileTypes: true }).slice(0, 1000);
  const dirs = [];
  const files = [];
  for (const entry of entries) {
    const childRel = `${rel}/${entry.name}`;
    const childAbs = path.join(abs, entry.name);
    let stat;
    try {
      stat = fs.statSync(childAbs);
    } catch {
      continue;
    }
    if (entry.isDirectory()) {
      dirs.push({ name: entry.name, path: childRel });
    } else if (entry.isFile()) {
      files.push({
        name: entry.name,
        path: childRel,
        url: `/${childRel.split('/').map(encodeURIComponent).join('/')}`,
        size: stat.size,
        mtime: stat.mtime.toISOString(),
        ext: path.extname(entry.name).toLowerCase(),
      });
    }
  }
  return { dir: rel, dirs, files, allowedDirs: ALLOWED_DIRS };
}

/** 校验上传文件名与扩展名 */
function normalizeUploadName(originalName) {
  const base = path.basename(String(originalName || '')).replace(/[\u0000-\u001f]/g, '');
  if (!base) throw new AppError(ErrorCode.SITE_UPLOAD_REJECTED, '文件名为空', 400);
  const ext = path.extname(base).toLowerCase();
  if (!ALLOWED_EXT.has(ext)) {
    throw new AppError(
      ErrorCode.SITE_UPLOAD_REJECTED,
      `不支持的扩展名 ${ext || '(无)'}（允许：${Array.from(ALLOWED_EXT).join(' ')}）`,
      400,
    );
  }
  if (base.length > 120) throw new AppError(ErrorCode.SITE_UPLOAD_REJECTED, '文件名过长', 400);
  return base;
}

/** 备份既有文件 */
function backupExisting(rel, abs) {
  if (!fs.existsSync(abs)) return '';
  const dir = makeBackupDir();
  const target = path.join(dir, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(abs, target);
  return target;
}

/**
 * 上传/替换一个文件。
 * @param {{ dir?:string, relPath?:string, originalName:string, buffer:Buffer, actorId:number }} input
 * @returns {{ path:string, url:string, size:number, sha256:string, backupPath:string }}
 */
export function uploadAsset({ dir, relPath, originalName, buffer, actorId }) {
  if (!buffer || !buffer.length) {
    throw new AppError(ErrorCode.SITE_UPLOAD_REJECTED, '文件为空', 400);
  }
  if (buffer.length > config.siteUploadMaxBytes) {
    throw new AppError(ErrorCode.SITE_UPLOAD_REJECTED, '文件超过大小上限', 400);
  }
  const name = normalizeUploadName(originalName);
  let rel;
  if (relPath) {
    rel = normalizeRel(relPath);
  } else {
    const dirRel = normalizeRel(dir || 'assets/images');
    rel = `${dirRel}/${name}`;
  }
  assertDirAllowed(rel);
  const abs = resolveInsideRoot(rel);
  const backupPath = backupExisting(rel, abs);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, buffer);
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  getDb()
    .prepare(
      'INSERT INTO site_assets (rel_path, sha256, size, backup_path, actor_id) VALUES (?, ?, ?, ?, ?)',
    )
    .run(rel, sha256, buffer.length, backupPath, actorId || null);
  const url = `/${rel.split('/').map(encodeURIComponent).join('/')}`;
  return { path: rel, url, size: buffer.length, sha256, backupPath };
}

/**
 * 删除一个资源（先备份）。
 * @param {string} relPath
 * @param {number} actorId
 */
export function deleteAsset(relPath, actorId) {
  const rel = normalizeRel(relPath);
  assertDirAllowed(rel);
  const abs = resolveInsideRoot(rel);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    throw new AppError(ErrorCode.SITE_CONTENT_NOT_FOUND, `文件不存在：${rel}`, 404);
  }
  const backupPath = backupExisting(rel, abs);
  fs.unlinkSync(abs);
  getDb()
    .prepare(
      'INSERT INTO site_assets (rel_path, sha256, size, backup_path, actor_id) VALUES (?, ?, ?, ?, ?)',
    )
    .run(rel, 'deleted', 0, backupPath, actorId || null);
  return { ok: true, path: rel, backupPath };
}

/** 最近上传记录（状态页用） */
export function recentAssets(limit = 20) {
  return getDb()
    .prepare(
      `SELECT a.*, u.display_name AS actor_display, u.username AS actor_name
         FROM site_assets a LEFT JOIN users u ON u.id = a.actor_id
        ORDER BY a.id DESC LIMIT ?`,
    )
    .all(Math.min(Math.max(Number(limit) || 20, 1), 100))
    .map((r) => ({
      path: r.rel_path,
      size: r.size,
      actor: r.actor_display || r.actor_name || '',
      backupPath: r.backup_path || '',
      createdAt: r.created_at,
    }));
}

export { ALLOWED_DIRS, ALLOWED_EXT };
export default { listAssets, uploadAsset, deleteAsset, recentAssets };
