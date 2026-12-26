#!/usr/bin/env node
/**
 * 部署管理器（服务器端，零依赖）。
 *
 * 场景：开发机打好升级包 → 网盘中转 → 服务器上双击 deploy-manager.bat →
 *       浏览器里选现有服务目录、上传包、勾选参数、点「开始部署」。
 *
 * 安全边界：
 *   - 默认只监听 127.0.0.1（在服务器本机操作）；要局域网访问必须显式 --host 且必须给 --token。
 *   - 部署动作全部在 core.mjs 里做「保护路径 / 备份 / 快照 / 回滚」，本文件只负责调度与展示。
 *
 * 用法：
 *   node tools/deployer/deployer.mjs [选项]
 *     --port <n>      监听端口（默认 3999）
 *     --host <ip>     监听地址（默认 127.0.0.1；非本机地址必须同时给 --token）
 *     --token <str>   访问口令（配置后所有 /api 请求需带 X-Deploy-Token）
 *     --target <dir>  预填的目标应用目录
 *     --no-open       不自动打开浏览器
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { openZip } from './lib/unzip.mjs';
import {
  inspectTarget,
  runDeploy,
  startService,
  stopService,
  isPortListening,
  listBackups,
  humanSize,
} from './lib/core.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_FILE = path.join(__dirname, 'public', 'index.html');
/** 上传的包放系统临时目录，重启部署器即失效（需要时重新上传，避免堆积陈旧包） */
const PKG_DIR = path.join(os.tmpdir(), 'psy-deployer', 'packages');
/** 上传体积上限：500MB（本项目最大包约 50MB，留足余量） */
const MAX_UPLOAD = 500 * 1024 * 1024;
/** 保留的作业记录数 */
const MAX_JOBS = 30;

/* ------------------------------------------------------------------ *
 * 参数
 * ------------------------------------------------------------------ */

function parseArgs(argv) {
  const opts = { port: 3999, host: '127.0.0.1', token: '', target: '', open: true };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--port') opts.port = Number.parseInt(argv[++i], 10) || opts.port;
    else if (a === '--host') opts.host = argv[++i] || opts.host;
    else if (a === '--token') opts.token = argv[++i] || '';
    else if (a === '--target') opts.target = argv[++i] || '';
    else if (a === '--no-open') opts.open = false;
    else if (a === '--help' || a === '-h') opts.help = true;
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const isLoopback = ['127.0.0.1', 'localhost', '::1'].includes(opts.host);
if (opts.help) {
  console.log(`用法：node tools/deployer/deployer.mjs [选项]
  --port <n>      监听端口（默认 3999）
  --host <ip>     监听地址（默认 127.0.0.1；非本机地址必须同时给 --token）
  --token <str>   访问口令（配置后所有 /api 请求需带 X-Deploy-Token）
  --target <dir>  预填的目标应用目录
  --no-open       不自动打开浏览器`);
  process.exit(0);
}
if (!isLoopback && !opts.token) {
  console.error('X 监听非本机地址时必须指定 --token（部署器可直接改文件，不能裸奔）。');
  process.exit(1);
}

fs.mkdirSync(PKG_DIR, { recursive: true });

/* ------------------------------------------------------------------ *
 * 作业（部署任务）管理
 * ------------------------------------------------------------------ */

/** @type {Map<string, any>} */
const jobs = new Map();

function createJob() {
  const id = `${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
  const job = {
    id,
    status: 'running',
    createdAt: new Date().toISOString(),
    finishedAt: null,
    logs: [],
    steps: [],
    result: null,
    error: null,
  };
  jobs.set(id, job);
  // 只保留最近 N 个作业，防止长时间运行内存增长
  if (jobs.size > MAX_JOBS) {
    const oldest = [...jobs.keys()].slice(0, jobs.size - MAX_JOBS);
    for (const k of oldest) jobs.delete(k);
  }
  return job;
}

/** 给作业追加一行日志 */
function jobLog(job, level, msg) {
  const line = { t: Date.now(), level, msg: String(msg) };
  job.logs.push(line);
  // 同步到进程控制台，方便无浏览器时排查
  const prefix = level === 'error' ? 'X' : level === 'warn' ? '!' : level === 'step' ? '>' : ' ';
  console.log(`${prefix} [${job.id}] ${msg}`);
}

/* ------------------------------------------------------------------ *
 * HTTP 工具
 * ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

/** 读取请求体（带大小上限） */
function readBody(req, limit = MAX_UPLOAD) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error(`请求体超过上限（${humanSize(limit)}）`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/* ------------------------------------------------------------------ *
 * 业务处理
 * ------------------------------------------------------------------ */

/** 读取包：解析 zip，抽 deploy-manifest.json（老包可能没有） */
function analyzePackage(buf) {
  const zip = openZip(buf);
  const fileEntries = zip.entries.filter((e) => !e.isDir);
  let manifest = null;
  const mf = zip.entries.find((e) => e.name === 'deploy-manifest.json');
  if (mf) {
    try {
      manifest = JSON.parse(zip.read(mf).toString('utf8'));
    } catch {
      manifest = null;
    }
  }
  const hasDb = fileEntries.some((e) => e.name === 'server/data/app.db');
  const hasNodeModules = fileEntries.some((e) => e.name.startsWith('server/node_modules/'));
  const hasRuntime = fileEntries.some((e) => e.name === 'runtime/node.exe');
  const hasIndex = fileEntries.some((e) => e.name === 'server/src/index.js');
  const hasDist = fileEntries.some((e) => e.name === 'web/dist/index.html');
  const totalBytes = fileEntries.reduce((s, e) => s + e.size, 0);
  return {
    zip,
    manifest,
    summary: {
      entryCount: fileEntries.length,
      totalBytes,
      containsDatabase: hasDb,
      containsDeps: hasNodeModules,
      containsRuntime: hasRuntime,
      hasServerCode: hasIndex,
      hasWebDist: hasDist,
    },
  };
}

/** 目录浏览（服务器上选路径用） */
function browse(input) {
  const dirs = [];
  let parent = null;
  const p = String(input || '').trim();

  if (!p) {
    if (process.platform === 'win32') {
      for (let c = 65; c <= 90; c += 1) {
        const d = `${String.fromCharCode(c)}:\\`;
        try {
          if (fs.existsSync(d)) dirs.push({ name: d, path: d, isApp: false, isDrive: true });
        } catch {
          /* ignore */
        }
      }
    } else {
      dirs.push({ name: '/', path: '/', isApp: false, isDrive: true });
    }
    return { path: '', parent: null, dirs };
  }

  const abs = path.resolve(p);
  const up = path.dirname(abs);
  parent = up === abs ? '' : up;

  let entries = [];
  try {
    entries = fs.readdirSync(abs, { withFileTypes: true });
  } catch (err) {
    return { path: abs, parent, dirs: [], error: `无法读取目录：${err.code || err.message}` };
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (e.name.startsWith('.')) continue;
    const child = path.join(abs, e.name);
    let isApp = false;
    try {
      isApp = fs.existsSync(path.join(child, 'server', 'src', 'index.js'));
    } catch {
      isApp = false;
    }
    dirs.push({ name: e.name, path: child, isApp, isDrive: false });
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  return { path: abs, parent, dirs };
}

/* ------------------------------------------------------------------ *
 * 路由
 * ------------------------------------------------------------------ */

async function handle(req, res, url) {
  const route = `${req.method} ${url.pathname}`;

  // 口令校验（本机访问且未配置口令时跳过）
  if (opts.token && url.pathname.startsWith('/api/')) {
    const got = String(req.headers['x-deploy-token'] || '');
    if (got !== opts.token) {
      sendJson(res, 401, { ok: false, error: '访问口令不正确' });
      return;
    }
  }

  if (route === 'GET /favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (route === 'GET /' || route === 'GET /index.html') {
    let html = '';
    try {
      html = fs.readFileSync(UI_FILE, 'utf8');
    } catch (err) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(`界面文件缺失：${UI_FILE}`);
      return;
    }
    res.writeHead(200, {
      'content-type': MIME['.html'],
      'cache-control': 'no-cache',
    });
    res.end(html);
    return;
  }

  if (route === 'GET /api/info') {
    sendJson(res, 200, {
      ok: true,
      data: {
        node: process.versions.node,
        abi: process.versions.modules,
        platform: process.platform,
        arch: process.arch,
        pid: process.pid,
        host: opts.host,
        port: opts.port,
        defaultTarget: opts.target,
        hostname: os.hostname(),
        startedAt: STARTED_AT,
        needsToken: Boolean(opts.token),
      },
    });
    return;
  }

  if (route === 'POST /api/inspect') {
    const body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
    const info = inspectTarget(body.path);
    const listening = await isPortListening(info.port);
    sendJson(res, 200, { ok: true, data: { ...info, listening } });
    return;
  }

  if (route === 'GET /api/browse') {
    sendJson(res, 200, { ok: true, data: browse(url.searchParams.get('path')) });
    return;
  }

  if (route === 'POST /api/upload') {
    const nameRaw = String(req.headers['x-file-name'] || 'package.zip');
    const name = decodeURIComponent(nameRaw);
    const buf = await readBody(req);
    if (!buf.length) {
      sendJson(res, 400, { ok: false, error: '上传内容为空' });
      return;
    }
    let analyzed;
    try {
      analyzed = analyzePackage(buf);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: `包解析失败：${err.message}` });
      return;
    }
    const id = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const file = path.join(PKG_DIR, `${id}.zip`);
    fs.writeFileSync(file, buf);
    const meta = {
      id,
      name,
      size: buf.length,
      sha256: sha256(buf),
      uploadedAt: new Date().toISOString(),
      manifest: analyzed.manifest,
      summary: analyzed.summary,
    };
    fs.writeFileSync(path.join(PKG_DIR, `${id}.json`), JSON.stringify(meta, null, 2), 'utf8');
    sendJson(res, 200, { ok: true, data: meta });
    return;
  }

  if (route === 'POST /api/deploy') {
    // 同一时间只允许一个部署作业：两个包同时写入同一个目录必然互相踩
    const busy = [...jobs.values()].find((j) => j.status === 'running');
    if (busy) {
      sendJson(res, 409, { ok: false, error: `已有部署作业在进行中（${busy.targetDir}），请等待其结束` });
      return;
    }
    const body = JSON.parse((await readBody(req, 256 * 1024)).toString('utf8') || '{}');
    const pkgFile = path.join(PKG_DIR, `${body.packageId}.zip`);
    const metaFile = path.join(PKG_DIR, `${body.packageId}.json`);
    if (!fs.existsSync(pkgFile) || !fs.existsSync(metaFile)) {
      sendJson(res, 400, { ok: false, error: '包不存在或已被清理，请重新上传' });
      return;
    }
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    const targetDir = String(body.targetDir || '').trim();
    if (!targetDir) {
      sendJson(res, 400, { ok: false, error: '请先选择目标服务目录' });
      return;
    }

    const options = {
      backup: body.options?.backup !== false,
      restart: body.options?.restart !== false,
      cleanStale: body.options?.cleanStale === true,
      overwriteConfig: body.options?.overwriteConfig === true,
      importDatabase: body.options?.importDatabase === true,
      keepBackups: Math.min(50, Math.max(1, Number(body.options?.keepBackups) || 5)),
    };

    // 医疗数据防线：导入数据库必须输入 OVERWRITE 确认
    if (options.importDatabase && String(body.confirmText || '') !== 'OVERWRITE') {
      sendJson(res, 400, { ok: false, error: '导入包内数据库需要输入 OVERWRITE 确认' });
      return;
    }

    const job = createJob();
    job.targetDir = targetDir;
    job.packageName = meta.name;
    sendJson(res, 200, { ok: true, data: { jobId: job.id } });

    // 后台跑，前端轮询
    (async () => {
      try {
        jobLog(job, 'info', `部署包：${meta.name}（${humanSize(meta.size)}，sha256 ${meta.sha256.slice(0, 12)}…）`);
        jobLog(job, 'info', `目标目录：${path.resolve(targetDir)}`);
        const buf = fs.readFileSync(pkgFile);
        const { zip, manifest } = analyzePackage(buf);
        const result = await runDeploy({
          zip,
          manifest: manifest || meta.manifest || null,
          packageName: meta.name,
          targetDir,
          options,
          log: (level, msg) => jobLog(job, level, msg),
        });
        job.steps = result.steps;
        job.result = {
          ok: result.ok,
          stats: result.stats,
          backup: result.backup,
          rollback: result.rollback,
          error: result.error,
        };
        job.status = result.ok ? 'success' : 'failed';
        job.error = result.ok ? null : result.error;
        job.finishedAt = new Date().toISOString();
        jobLog(job, result.ok ? 'ok' : 'error', result.ok ? '部署成功。' : `部署失败：${result.error || '未知原因'}`);
      } catch (err) {
        job.status = 'failed';
        job.error = (err && err.message) || String(err);
        job.finishedAt = new Date().toISOString();
        jobLog(job, 'error', `部署异常：${job.error}`);
      }
    })();
    return;
  }

  if (route === 'GET /api/job') {
    const job = jobs.get(String(url.searchParams.get('id') || ''));
    if (!job) {
      sendJson(res, 404, { ok: false, error: '作业不存在（部署器可能已重启）' });
      return;
    }
    const since = Math.max(0, Number.parseInt(url.searchParams.get('since') || '0', 10) || 0);
    sendJson(res, 200, {
      ok: true,
      data: {
        id: job.id,
        status: job.status,
        steps: job.steps,
        logs: job.logs.slice(since),
        total: job.logs.length,
        result: job.result,
        error: job.error,
        finishedAt: job.finishedAt,
      },
    });
    return;
  }

  if (route === 'POST /api/service') {
    const body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
    const dir = path.resolve(String(body.targetDir || '').trim());
    if (!fs.existsSync(dir)) {
      sendJson(res, 400, { ok: false, error: '目标目录不存在' });
      return;
    }
    const info = inspectTarget(dir);
    const action = body.action;
    if (action === 'status') {
      sendJson(res, 200, { ok: true, data: { port: info.port, listening: await isPortListening(info.port) } });
      return;
    }
    if (action === 'stop') {
      const r = await stopService(dir, info.port, () => {});
      sendJson(res, 200, { ok: r.ok, data: { port: info.port }, error: r.ok ? null : r.reason });
      return;
    }
    if (action === 'start') {
      const r = await startService(dir, info.port, () => {});
      sendJson(res, 200, { ok: r.ok, data: { port: info.port }, error: r.ok ? null : r.reason });
      return;
    }
    sendJson(res, 400, { ok: false, error: '未知操作' });
    return;
  }

  if (route === 'GET /api/backups') {
    const dir = path.resolve(String(url.searchParams.get('target') || '').trim());
    sendJson(res, 200, { ok: true, data: { backups: listBackups(dir) } });
    return;
  }

  sendJson(res, 404, { ok: false, error: '接口不存在' });
}

/* ------------------------------------------------------------------ *
 * 启动
 * ------------------------------------------------------------------ */

const STARTED_AT = new Date().toISOString();

const server = http.createServer((req, res) => {
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    sendJson(res, 400, { ok: false, error: '非法请求' });
    return;
  }
  handle(req, res, url).catch((err) => {
    console.error('请求处理异常：', err);
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: (err && err.message) || String(err) });
    else res.end();
  });
});

server.listen(opts.port, opts.host, () => {
  const shownHost = isLoopback ? 'localhost' : opts.host;
  const url = `http://${shownHost}:${opts.port}`;
  console.log('');
  console.log('============================================================');
  console.log('  部署管理器 · 服务器端');
  console.log('============================================================');
  console.log(`  界面地址：${url}`);
  console.log(`  监听地址：${opts.host}:${opts.port}`);
  console.log(`  运行环境：Node v${process.versions.node}（ABI ${process.versions.modules}）· ${process.platform}`);
  if (opts.token) console.log('  访问口令：已启用（界面里需填写）');
  else if (!isLoopback) console.log('  ⚠ 已监听非本机地址但未设口令，任何人都能操作部署——请确认网络环境可信。');
  if (opts.target) console.log(`  默认目标：${opts.target}`);
  console.log('');
  console.log('  提示：部署器关闭后服务不受影响；它只负责改文件与重启服务。');
  console.log('  按 Ctrl+C 退出。');
  console.log('============================================================');

  if (opts.open) {
    try {
      const cmd = process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open';
      const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
      const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
    } catch {
      /* 无 GUI 环境忽略 */
    }
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`X 端口 ${opts.port} 已被占用。请用 --port 换一个端口，或关闭占用程序。`);
  } else {
    console.error('X 部署器启动失败：', err.message);
  }
  process.exit(1);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    console.log('\n部署管理器已退出。');
    process.exit(0);
  });
}
