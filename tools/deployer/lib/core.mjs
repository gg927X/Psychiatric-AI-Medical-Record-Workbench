/**
 * 部署核心逻辑（零依赖，仅 Node 内置模块）。
 *
 * 设计原则（医疗数据场景，宁保守不激进）：
 *   1. **患者数据与密钥永不被覆盖**：server/data/、server/.env、uploads/、logs/、.deploy/
 *      属于硬保护路径，任何选项都无法绕过（唯一例外见 importDatabase，需显式开启且先备份）。
 *   2. **先停服、再备份、后才动文件**：全程可回滚。
 *   3. **现场配置默认保留**：server/src/config/lab-page.*.json 这类院内接口配置可能被现场改过，
 *      默认保留目标机版本，包内新版本另存为 *.incoming 供人工比对。
 *   4. **失败自动回滚**：部署后健康检查不通过，自动还原被覆盖的文件与数据库。
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';

/* ------------------------------------------------------------------ *
 * 常量
 * ------------------------------------------------------------------ */

/** 硬保护文件：任何情况下不写入、不删除 */
const HARD_PROTECTED_FILES = new Set([
  'server/.env',
  // 院内检验页适配配置：现场可能按内网页面改过，升级不覆盖，也不生成 .incoming，
  // 避免更新时多一次额外写入（该写入曾出现在自更新 fast-fail 的调用栈附近）。
  'server/src/config/lab-page.http.json',
  'server/src/config/lab-page.selectors.json',
]);

/** 硬保护目录：整个子树不写入、不删除 */
const HARD_PROTECTED_DIRS = [
  'server/data',
  'server/uploads',
  'logs',
  '.run',
  '.deploy',
  '.git',
  '.workbuddy',
];

/** 现场配置：默认保留目标机版本，包内新版本落为 *.incoming */
const KEEP_LOCAL_CONFIG = new Set([
  'server/src/config/lab-page.http.json',
  'server/src/config/lab-page.selectors.json',
]);

/** 允许清理陈旧文件的目录前缀（cleanStale 选项开启时生效） */
const CLEAN_PREFIXES = ['web/dist/', 'server/src/', 'web/src/', 'scripts/'];

/** 部署器自身的工作目录名（在目标目录内，始终跳过） */
const DEPLOY_DIR = '.deploy';

/* ------------------------------------------------------------------ *
 * 小工具
 * ------------------------------------------------------------------ */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 人类可读大小 */
export function humanSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let i = -1;
  do {
    v /= 1024;
    i += 1;
  } while (v >= 1024 && i < units.length - 1);
  return `${v.toFixed(2)} ${units[i]}`;
}

/** 时间戳 YYYYMMDD-HHmmss */
export function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** 是否为受保护路径 */
function isProtected(rel) {
  if (HARD_PROTECTED_FILES.has(rel)) return true;
  return HARD_PROTECTED_DIRS.some((d) => rel === d || rel.startsWith(`${d}/`));
}

/** 相对路径 → 绝对路径（并防御性校验没有越出目标目录） */
function joinTarget(target, rel) {
  const abs = path.join(target, ...rel.split('/'));
  const normTarget = path.resolve(target) + path.sep;
  if (!path.resolve(abs).startsWith(normTarget) && path.resolve(abs) !== path.resolve(target)) {
    throw new Error(`非法路径（越出目标目录）：${rel}`);
  }
  return abs;
}

/** 原子写文件：先写 .deploytmp 再替换，避免断电/崩溃留下半截文件 */
function writeFileAtomic(dest, data) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.deploytmp`;
  fs.writeFileSync(tmp, data);
  try {
    fs.rmSync(dest, { force: true });
    fs.renameSync(tmp, dest);
  } catch {
    // rename 失败（杀毒软件占用等）时退化为直接覆盖
    fs.copyFileSync(tmp, dest);
    fs.rmSync(tmp, { force: true });
  }
}

/** 读 server/.env 里的单个变量（不存在返回空串） */
export function readEnvValue(envPath, key) {
  try {
    const text = fs.readFileSync(envPath, 'utf8');
    const m = text.match(new RegExp(`^\\s*${key}\\s*=\\s*(.*)$`, 'm'));
    if (!m) return '';
    return m[1].trim().replace(/^["']|["']$/g, '');
  } catch {
    return '';
  }
}

/** 目标目录里配置的应用端口（读 server/.env 的 PORT，默认 3001） */
export function resolveAppPort(dir) {
  const v = Number.parseInt(readEnvValue(path.join(dir, 'server', '.env'), 'PORT'), 10);
  return Number.isFinite(v) && v > 0 ? v : 3001;
}

/* ------------------------------------------------------------------ *
 * 进程与端口
 * ------------------------------------------------------------------ */

/**
 * 探测端口是否已有服务在监听。
 * 注意不能用「试着 listen」的方式：Windows 上 SO_REUSEADDR 会让它误判为空闲。
 */
export function isPortListening(port, host = '127.0.0.1', timeoutMs = 1200) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(v);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

/** 执行外部命令并收集输出 */
function runCommand(cmd, args, timeoutMs = 20000) {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    let child;
    try {
      child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) {
      resolve({ ok: false, code: null, out: String(err && err.message) });
      return;
    }
    const finish = (r) => {
      if (!done) {
        done = true;
        resolve(r);
      }
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      finish({ ok: false, code: null, out: `${out}\n(命令超时)` });
    }, timeoutMs);
    child.stdout.on('data', (d) => (out += d.toString()));
    child.stderr.on('data', (d) => (out += d.toString()));
    child.on('error', (err) => {
      clearTimeout(timer);
      finish({ ok: false, code: null, out: `${out}\n${err.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish({ ok: code === 0, code, out });
    });
  });
}

/** 用 Node 跑目标目录里的脚本（优先用目标自带的 runtime/node.exe，保证 ABI 一致） */
async function runNodeScript(target, scriptRel, args, timeoutMs, extraEnv = {}) {
  const script = path.join(target, ...scriptRel.split('/'));
  if (!fs.existsSync(script)) return { ok: false, out: `缺少脚本：${scriptRel}` };
  const runtime = path.join(target, 'runtime', 'node.exe');
  const nodeExe = fs.existsSync(runtime) ? runtime : process.execPath;
  return runCommandWith(nodeExe, [script, ...args], target, timeoutMs, extraEnv);
}

/** 带 env 与 cwd 的命令执行（内部用） */
function runCommandWith(cmd, args, cwd, timeoutMs, extraEnv) {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    let child;
    try {
      child = spawn(cmd, args, {
        cwd,
        env: { ...process.env, ...extraEnv },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      resolve({ ok: false, code: null, out: String(err && err.message) });
      return;
    }
    const finish = (r) => {
      if (!done) {
        done = true;
        resolve(r);
      }
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      finish({ ok: false, code: null, out: `${out}\n(命令超时)` });
    }, timeoutMs);
    child.stdout.on('data', (d) => (out += d.toString()));
    child.stderr.on('data', (d) => (out += d.toString()));
    child.on('error', (err) => {
      clearTimeout(timer);
      finish({ ok: false, code: null, out: `${out}\n${err.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish({ ok: code === 0, code, out });
    });
  });
}

/** 兜底：按端口找 PID 并结束（没有 scripts/stop.mjs 的情况下使用） */
async function killByPort(port) {
  const pids = [];
  if (process.platform === 'win32') {
    const r = await runCommand('netstat', ['-ano', '-p', 'tcp']);
    for (const line of r.out.split(/\r?\n/)) {
      const m = line.match(/^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i);
      if (m && Number.parseInt(m[1], 10) === port) pids.push(m[2]);
    }
    for (const pid of pids) await runCommand('taskkill', ['/PID', pid, '/T', '/F'], 10000);
  } else {
    const r = await runCommand('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN']);
    for (const pid of r.out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
      await runCommand('kill', ['-KILL', pid], 10000);
    }
  }
  return pids;
}

/**
 * 停止目标服务：优先用目标目录自带的 scripts/stop.mjs（它会收尾 WAL），
 * 失败再按端口强杀兜底。返回端口是否最终已释放。
 */
export async function stopService(target, port, log = () => {}) {
  if (!(await isPortListening(port))) return { ok: true, alreadyStopped: true };

  const hasStop = fs.existsSync(path.join(target, 'scripts', 'stop.mjs'));
  if (hasStop) {
    log('info', `正在停止服务（scripts/stop.mjs，端口 ${port}）…`);
    const r = await runNodeScript(target, 'scripts/stop.mjs', [], 90000, { PORT: String(port) });
    if (r.out) {
      for (const line of r.out.split(/\r?\n/).filter(Boolean).slice(-6)) log('muted', `  ${line}`);
    }
    // stop.mjs 自己会等端口释放，这里再确认一次
    for (let i = 0; i < 30; i += 1) {
      if (!(await isPortListening(port))) return { ok: true };
      await sleep(500);
    }
    log('warn', 'stop.mjs 执行后端口仍被占用，改用按端口强制结束。');
  } else {
    log('warn', `目标目录没有 scripts/stop.mjs，直接按端口 ${port} 结束进程。`);
  }

  const pids = await killByPort(port);
  if (pids.length) {
    log('warn', `已按端口 ${port} 强制结束进程：${pids.join(', ')}（请确认不是无关程序）`);
  }
  for (let i = 0; i < 20; i += 1) {
    if (!(await isPortListening(port))) {
      return { ok: true, killed: pids };
    }
    await sleep(400);
  }
  return { ok: false, killed: pids, reason: `端口 ${port} 仍被占用` };
}

/** 探测 /api/health（部署成功的唯一判据） */
export function probeHealth(port, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/api/health', timeout: timeoutMs },
      (res) => {
        let body = '';
        res.on('data', (d) => (body += d.toString()));
        res.on('end', () => {
          res.resume();
          try {
            const json = JSON.parse(body);
            resolve({ ok: res.statusCode === 200 && json && json.code === 0, statusCode: res.statusCode });
          } catch {
            resolve({ ok: false, statusCode: res.statusCode });
          }
        });
      },
    );
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false });
    });
    req.on('error', () => resolve({ ok: false }));
  });
}

/** 等待服务健康（最多 timeoutMs） */
export async function waitHealthy(port, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = await probeHealth(port);
    if (r.ok) return true;
    await sleep(800);
  }
  return false;
}

/**
 * 启动目标服务（后台无窗口方式，复用目标目录的 start-background.mjs）。
 * 该脚本自己会等健康检查通过再退出，所以这里只需等它退出并复核一次。
 */
export async function startService(target, port, log = () => {}) {
  const hasScript = fs.existsSync(path.join(target, 'scripts', 'start-background.mjs'));
  if (!hasScript) return { ok: false, reason: '缺少 scripts/start-background.mjs，请手工启动' };

  log('info', `正在启动服务（端口 ${port}）…`);
  const runtime = path.join(target, 'runtime', 'node.exe');
  const nodeExe = fs.existsSync(runtime) ? runtime : process.execPath;
  const r = await runCommandWith(
    nodeExe,
    [path.join(target, 'scripts', 'start-background.mjs'), String(port)],
    target,
    120000,
    { PORT: String(port) },
  );
  if (r.out) {
    for (const line of r.out.split(/\r?\n/).filter(Boolean).slice(-8)) log('muted', `  ${line}`);
  }
  if (await waitHealthy(port, 30000)) return { ok: true };
  return { ok: false, reason: '启动后健康检查未通过', out: r.out };
}

/* ------------------------------------------------------------------ *
 * 目标目录检测
 * ------------------------------------------------------------------ */

/** 列出已有备份（新的在前） */
export function listBackups(target) {
  const dir = path.join(target, DEPLOY_DIR, 'backups');
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

/** 目录占用体积（用于展示备份大小） */
function dirSize(dir) {
  let total = 0;
  const walk = (d) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      try {
        if (e.isDirectory()) walk(p);
        else total += fs.statSync(p).size;
      } catch {
        /* ignore */
      }
    }
  };
  walk(dir);
  return total;
}

/**
 * 检测目标目录状态，供 UI 展示。
 * @param {string} input 用户填写的路径
 */
export function inspectTarget(input) {
  const dir = path.resolve(String(input || '').trim() || '.');
  const exists = fs.existsSync(dir);
  const isApp = exists && fs.existsSync(path.join(dir, 'server', 'src', 'index.js'));
  const hasEnv = exists && fs.existsSync(path.join(dir, 'server', '.env'));
  const port = exists ? resolveAppPort(dir) : 3001;

  let db = null;
  try {
    const st = fs.statSync(path.join(dir, 'server', 'data', 'app.db'));
    db = { size: st.size, mtime: st.mtime.toISOString() };
  } catch {
    /* 无数据库 */
  }

  let installed = null;
  try {
    installed = JSON.parse(fs.readFileSync(path.join(dir, 'deploy-manifest.json'), 'utf8'));
  } catch {
    /* 老版本没有清单 */
  }

  const backups = listBackups(dir);
  let backupBytes = 0;
  if (backups.length) backupBytes = dirSize(path.join(dir, DEPLOY_DIR, 'backups'));

  let freeBytes = null;
  try {
    const s = fs.statfsSync(exists ? dir : path.dirname(dir));
    freeBytes = Number(s.bavail) * Number(s.bsize);
  } catch {
    /* 平台不支持 */
  }

  return {
    dir,
    exists,
    isApp,
    hasEnv,
    port,
    db,
    installed,
    runtimeNode: exists && fs.existsSync(path.join(dir, 'runtime', 'node.exe')),
    hasScripts: exists && fs.existsSync(path.join(dir, 'scripts', 'stop.mjs')),
    backups: backups.slice(0, 10),
    backupCount: backups.length,
    backupBytes,
    freeBytes,
  };
}

/* ------------------------------------------------------------------ *
 * 备份
 * ------------------------------------------------------------------ */

/**
 * 在临时副本上校验备份数据库的一致性（PRAGMA integrity_check）。
 * 绝不直接打开备份文件，避免校验动作修改备份或引入锁。
 * 优先使用目标机 server/node_modules 中的 better-sqlite3；
 * 若当前 Node 的 ABI 不匹配或模块不可用，再尝试 Node 内置 node:sqlite（Node 22.5+）。
 *
 * @param {string} backupDir 备份目录（含 app.db 及可能的 -wal/-shm）
 * @param {string} target 目标部署目录（用于解析 better-sqlite3）
 * @returns {{status:'ok'|'failed'|'unavailable', message:string}}
 */
export function checkBackupIntegrity(backupDir, target) {
  const srcDb = path.join(backupDir, 'app.db');
  if (!fs.existsSync(srcDb)) {
    return { status: 'unavailable', message: '备份中没有 app.db' };
  }

  let tmpDir = null;
  try {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aisite-dbcheck-'));
    for (const name of ['app.db', 'app.db-wal', 'app.db-shm']) {
      const src = path.join(backupDir, name);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(tmpDir, name));
    }
    const tmpDb = path.join(tmpDir, 'app.db');

    // 1) 目标机自带 better-sqlite3（与运行服务同一份原生模块）
    let primaryError = null;
    try {
      const req = createRequire(path.join(target, 'server', 'package.json'));
      const Database = req('better-sqlite3');
      const db = new Database(tmpDb, { fileMustExist: true });
      try {
        const rows = db.pragma('integrity_check');
        const messages = rows.map((row) => String(row.integrity_check ?? Object.values(row)[0] ?? ''));
        const ok = messages.length === 1 && messages[0] === 'ok';
        return {
          status: ok ? 'ok' : 'failed',
          message: ok ? 'ok' : messages.slice(0, 8).join('; ') || 'integrity_check 未通过',
        };
      } finally {
        try {
          db.close();
        } catch {
          /* ignore */
        }
      }
    } catch (err) {
      primaryError = err;
    }

    // 2) 后备：Node 内置 node:sqlite（子进程运行，避免 ABI 冲突且不污染当前进程）
    try {
      const script = [
        "import { DatabaseSync } from 'node:sqlite';",
        'const db = new DatabaseSync(process.argv[1]);',
        "const rows = db.prepare('PRAGMA integrity_check').all();",
        'console.log(JSON.stringify(rows));',
        'db.close();',
      ].join(' ');
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', script, tmpDb], {
        encoding: 'utf8',
        timeout: 30000,
        windowsHide: true,
      });
      if (r.status === 0) {
        try {
          const rows = JSON.parse(String(r.stdout || '').trim().split(/\r?\n/).pop() || '[]');
          const messages = rows.map((row) => String(row.integrity_check ?? Object.values(row)[0] ?? ''));
          const ok = messages.length === 1 && messages[0] === 'ok';
          return {
            status: ok ? 'ok' : 'failed',
            message: ok ? 'ok' : messages.slice(0, 8).join('; ') || 'integrity_check 未通过',
          };
        } catch (parseErr) {
          return { status: 'unavailable', message: `node:sqlite 输出无法解析：${parseErr.message}` };
        }
      }
      const errLines = String(r.stderr || r.error?.message || '')
        .trim()
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(
          (line) =>
            line &&
            !line.startsWith('at ') &&
            !line.startsWith('^') &&
            !/^(import|const|let|var|console\.|db\.)/.test(line),
        );
      const errText =
        errLines.find((line) => /SqliteError|SQLITE_|integrity_check|not a database|malformed/i.test(line)) ||
        errLines.find((line) => /Error:|ERR_/i.test(line)) ||
        errLines.slice(-1)[0] ||
        '';
      if (/Cannot find module 'node:sqlite'|ERR_UNKNOWN_BUILTIN_MODULE|No such built-in module/i.test(errText)) {
        return {
          status: 'unavailable',
          message: `better-sqlite3 不可用（${(primaryError && primaryError.message) || primaryError}），当前 Node 也不支持 node:sqlite`,
        };
      }
      const primarySqliteError =
        primaryError &&
        /SqliteError|SQLITE_|not a database|malformed/i.test(String(primaryError.message || '')) &&
        !/Cannot find module|ERR_DLOPEN|bindings/i.test(String(primaryError.message || ''));
      return {
        status: 'failed',
        message:
          (primarySqliteError && String(primaryError.message).split(/\r?\n/)[0]) ||
          errText ||
          (primaryError && primaryError.message) ||
          `node:sqlite 退出码 ${r.status}`,
      };
    } catch (fallbackErr) {
      return {
        status: 'unavailable',
        message: `better-sqlite3 不可用（${(primaryError && primaryError.message) || primaryError}）；node:sqlite 亦失败：${fallbackErr.message}`,
      };
    }
  } catch (err) {
    return { status: 'unavailable', message: (err && err.message) || String(err) };
  } finally {
    if (tmpDir) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * 备份运行时数据（数据库三件套 + .env + 旧部署清单）。
 * 不做 WAL checkpoint，直接连 -wal/-shm 一起复制——SQLite 本身就能靠三件套恢复，
 * 比「先打开数据库再 checkpoint」更不容易出错（也不需要原生模块）。
 */
export function backupRuntime(target, meta, log = () => {}) {
  const ts = stamp();
  const dir = path.join(target, DEPLOY_DIR, 'backups', ts);
  fs.mkdirSync(dir, { recursive: true });

  const files = [];
  const dataDir = path.join(target, 'server', 'data');
  for (const name of ['app.db', 'app.db-wal', 'app.db-shm']) {
    const src = path.join(dataDir, name);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(dir, name));
      files.push({ name, size: fs.statSync(src).size });
    }
  }
  for (const name of ['.env']) {
    const src = path.join(target, 'server', name);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(dir, name));
      files.push({ name: `server/${name}`, size: fs.statSync(src).size });
    }
  }
  const oldManifest = path.join(target, 'deploy-manifest.json');
  if (fs.existsSync(oldManifest)) {
    fs.copyFileSync(oldManifest, path.join(dir, 'deploy-manifest.json'));
    files.push({ name: 'deploy-manifest.json', size: fs.statSync(oldManifest).size });
  }

  // 备份完成后立刻在临时副本上校验一致性：若备份本身已损坏，必须第一时间告警，
  // 不能再把它当作回滚底线（1.1.20 故障的核心教训）。
  let integrity = { status: 'unavailable', message: '未备份到数据库文件' };
  if (fs.existsSync(path.join(dir, 'app.db'))) {
    integrity = checkBackupIntegrity(dir, target);
    if (integrity.status === 'ok') {
      log('ok', '数据库备份一致性校验通过（integrity_check=ok）');
    } else if (integrity.status === 'failed') {
      log('warn', `数据库备份一致性校验未通过：${integrity.message}。请勿将此备份作为回滚底线！`);
    } else {
      log('warn', `数据库备份一致性校验无法执行：${integrity.message}。请人工检查备份完整性。`);
    }
  }

  const metaFull = { ...meta, createdAt: new Date().toISOString(), files, integrity };
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(metaFull, null, 2), 'utf8');

  if (files.length === 0) {
    log('warn', '目标目录没有数据库/配置文件可备份（可能是首次部署）。');
  } else {
    log('ok', `已备份运行时数据 → ${path.relative(target, dir)}（${files.length} 个文件）`);
  }
  return { dir, ts, files, bytes: files.reduce((s, f) => s + f.size, 0), integrity };
}

/** 只保留最近 N 份备份，其余删除 */
export function pruneBackups(target, keep = 5, log = () => {}) {
  const all = listBackups(target);
  const drop = all.slice(Math.max(1, keep));
  for (const name of drop) {
    try {
      fs.rmSync(path.join(target, DEPLOY_DIR, 'backups', name), { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
  if (drop.length) log('info', `已清理 ${drop.length} 份过期备份（保留最近 ${keep} 份）。`);
  return drop;
}

/* ------------------------------------------------------------------ *
 * 部署计划与执行
 * ------------------------------------------------------------------ */

/**
 * 生成部署计划（不写盘）。
 * @param {{entries:Array<object>, read:Function}} zip openZip() 的返回值
 * @param {string} target 目标目录
 * @param {{overwriteConfig?:boolean, importDatabase?:boolean}} options
 */
export function buildPlan(zip, target, options = {}) {
  const plan = {
    write: [],
    identical: [],
    protected: [],
    configKeep: [],
    created: [],
    dbImport: [],
    bytes: 0,
  };

  for (const e of zip.entries) {
    if (e.isDir || !e.name) continue;
    const rel = e.name;

    // 数据库：默认绝不写入；只有显式 importDatabase 才放行单文件
    if (rel === 'server/data/app.db') {
      if (options.importDatabase) {
        plan.dbImport.push(rel);
        plan.write.push({ ...e, rel, existedBefore: fs.existsSync(joinTarget(target, rel)) });
        plan.created.push(rel);
      } else {
        plan.protected.push(rel);
      }
      continue;
    }

    if (isProtected(rel)) {
      plan.protected.push(rel);
      continue;
    }

    const dest = joinTarget(target, rel);
    let st = null;
    try {
      st = fs.statSync(dest);
    } catch {
      /* 不存在 */
    }
    const existed = Boolean(st && st.isFile());

    if (KEEP_LOCAL_CONFIG.has(rel) && existed && !options.overwriteConfig) {
      plan.configKeep.push(rel);
      continue;
    }
    if (existed && st.size === e.size) {
      // 体积相同 ≠ 内容相同（常见于只改了几个字），必须逐字节比对，
      // 否则会出现「部署成功但代码没更新」这种最坏情况。
      let same = false;
      try {
        same = fs.readFileSync(dest).equals(zip.read(e));
      } catch {
        same = false;
      }
      if (same) {
        plan.identical.push(rel);
        continue;
      }
    }

    plan.write.push({ ...e, rel, existedBefore: existed });
    plan.bytes += e.size;
    if (!existed) plan.created.push(rel);
  }

  return plan;
}

/**
 * 执行部署计划：解压写盘。被占用的文件单独记录，不中断整体流程。
 *
 * 写入顺序：先代码/前端产物，最后写版本元数据（package.json / build-info.json /
 * deploy-manifest.json / RELEASE-NOTES 等）。这样即使进程在写入中途异常终止，
 * 也尽量保持“旧代码 + 旧版本号”一致，避免出现现场曾出现的“旧代码 + 新版本号”。
 * @returns {{written:number, skippedBusy:Array<{rel:string,reason:string}>, incoming:string[]}}
 */
export function applyPlan(zip, plan, target, log = () => {}) {
  let written = 0;
  const skippedBusy = [];
  const incoming = [];

  // 元数据最后写：版本号只会在运行文件写完后才变，降低中途崩溃造成版本错乱的概率。
  const META_LAST = new Set([
    'package.json',
    'package-lock.json',
    'build-info.json',
    'deploy-manifest.json',
    'RELEASE-NOTES.md',
    'SHA256SUMS.txt',
    'README.md',
    'LICENSE',
    '.gitignore',
  ]);
  const priority = (rel) => {
    if (META_LAST.has(rel) || rel.startsWith('server/package') || rel.startsWith('web/package')) return 100;
    if (rel.startsWith('deploy/')) return 90;
    return 0;
  };
  const items = [...plan.write].sort((a, b) => priority(a.rel) - priority(b.rel));

  for (const item of items) {
    const dest = joinTarget(target, item.rel);
    try {
      const data = zip.read(item);
      writeFileAtomic(dest, data);
      written += 1;
    } catch (err) {
      const reason = err && err.code ? `${err.code}` : String((err && err.message) || err);
      skippedBusy.push({ rel: item.rel, reason });
      log('warn', `跳过 ${item.rel}（${reason}）`);
    }
  }

  // 现场配置：保留现有版本，包内新版本另存 *.incoming
  const byName = new Map(zip.entries.map((e) => [e.name, e]));
  for (const rel of plan.configKeep) {
    const e = byName.get(rel);
    if (!e) continue;
    const dest = joinTarget(target, rel);
    try {
      const data = zip.read(e);
      let same = false;
      try {
        same = fs.readFileSync(dest).equals(data);
      } catch {
        same = false;
      }
      if (same) continue;
      fs.writeFileSync(`${dest}.incoming`, data);
      incoming.push(`${rel}.incoming`);
    } catch (err) {
      log('warn', `写入 ${rel}.incoming 失败：${(err && err.message) || err}`);
    }
  }

  return { written, skippedBusy, incoming };
}

/**
 * 清理陈旧文件（可选）：仅在白名单目录内，删除「目标存在但包内没有」的文件。
 * 默认关闭——误删现场自定义文件的风险大于收益。
 */
export function cleanStale(target, keepSet, log = () => {}) {
  const removed = [];
  const walk = (relDir) => {
    let entries;
    try {
      entries = fs.readdirSync(path.join(target, ...relDir.split('/')), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const rel = `${relDir}${e.name}`;
      if (e.name.startsWith('.')) continue; // 跳过隐藏文件/目录
      if (e.isDirectory()) {
        walk(`${rel}/`);
        continue;
      }
      if (!keepSet.has(rel)) {
        try {
          fs.rmSync(path.join(target, ...rel.split('/')), { force: true });
          removed.push(rel);
        } catch {
          /* ignore */
        }
      }
    }
  };
  for (const prefix of CLEAN_PREFIXES) {
    // 只清理包内确实包含该目录的陈旧文件。升级包已不再携带 web/src 源码，
    // 若目标机保留了源码目录，不应因为「包内没有」而被整目录删除。
    const hasPrefix = Array.from(keepSet).some((rel) => rel.startsWith(prefix));
    if (!hasPrefix) continue;
    walk(prefix);
  }
  if (removed.length) log('info', `已清理 ${removed.length} 个陈旧文件（包内已不存在）。`);
  return removed;
}

/* ------------------------------------------------------------------ *
 * 快照与回滚
 * ------------------------------------------------------------------ */

/**
 * 部署前快照：把「即将被覆盖的已存在文件」复制一份，用于健康检查失败时回滚。
 * 体积最大的 node_modules 不快照（那部分升级包本来也不带）。
 */
export function takeSnapshot(target, plan, ts, log = () => {}) {
  const dir = path.join(target, DEPLOY_DIR, 'snapshots', ts, 'files');
  let bytes = 0;
  let count = 0;
  for (const item of plan.write) {
    if (!item.existedBefore) continue;
    if (item.rel.includes('node_modules/')) continue;
    const src = joinTarget(target, item.rel);
    const dest = path.join(dir, ...item.rel.split('/'));
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
      bytes += item.size;
      count += 1;
    } catch {
      /* 单个文件失败不影响整体 */
    }
  }
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.writeFileSync(
    path.join(path.dirname(dir), 'meta.json'),
    JSON.stringify({ ts, createdAt: new Date().toISOString(), count, bytes, created: plan.created }, null, 2),
    'utf8',
  );
  if (count) log('info', `已创建回滚快照（${count} 个文件，${humanSize(bytes)}）。`);
  return { dir, count, bytes };
}

/** 只保留最近 N 份快照 */
export function pruneSnapshots(target, keep = 3) {
  const dir = path.join(target, DEPLOY_DIR, 'snapshots');
  let all = [];
  try {
    all = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort()
      .reverse();
  } catch {
    return;
  }
  for (const name of all.slice(Math.max(1, keep))) {
    try {
      fs.rmSync(path.join(dir, name), { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

/**
 * 回滚：还原快照文件 + 删除本次新增的文件 + 还原数据库与 .env 备份。
 * 任何一步失败都记录日志但不中断，尽量把能恢复的都恢复。
 */
export function rollback(target, snapshot, backupDir, log = () => {}) {
  const problems = [];
  // 1) 还原被覆盖的文件
  if (snapshot && snapshot.count) {
    const walk = (dir, rel) => {
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const childRel = rel ? `${rel}/${e.name}` : e.name;
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) {
          walk(abs, childRel);
          continue;
        }
        try {
          writeFileAtomic(joinTarget(target, childRel), fs.readFileSync(abs));
        } catch (err) {
          problems.push(`还原 ${childRel} 失败：${(err && err.message) || err}`);
        }
      }
    };
    walk(snapshot.dir, '');
    log('info', `已还原 ${snapshot.count} 个被覆盖的文件。`);
  }

  // 2) 删除本次新增的文件（避免新旧混杂）
  let meta = null;
  try {
    meta = JSON.parse(fs.readFileSync(path.join(path.dirname(snapshot.dir), 'meta.json'), 'utf8'));
  } catch {
    /* 无 meta */
  }
  if (meta && Array.isArray(meta.created)) {
    for (const rel of meta.created) {
      if (isProtected(rel)) continue;
      try {
        fs.rmSync(joinTarget(target, rel), { force: true });
      } catch {
        /* ignore */
      }
    }
  }

  // 3) 还原数据库与 .env
  if (backupDir) {
    const dataDir = path.join(target, 'server', 'data');
    // 先清掉目标目录里本次升级/失败启动留下的 WAL 侧车，再还原备份。
    // 旧 -wal/-shm 与新 app.db 错配会让数据库直接 malformed（1.1.20 故障教训）。
    for (const name of ['app.db-wal', 'app.db-shm']) {
      try {
        fs.rmSync(path.join(dataDir, name), { force: true });
      } catch (err) {
        problems.push(`清理残留 ${name} 失败：${(err && err.message) || err}`);
      }
    }
    for (const name of ['app.db', 'app.db-wal', 'app.db-shm']) {
      const src = path.join(backupDir, name);
      if (!fs.existsSync(src)) continue;
      try {
        fs.mkdirSync(dataDir, { recursive: true });
        fs.copyFileSync(src, path.join(dataDir, name));
      } catch (err) {
        problems.push(`还原 ${name} 失败：${(err && err.message) || err}`);
      }
    }
    const envSrc = path.join(backupDir, '.env');
    if (fs.existsSync(envSrc)) {
      try {
        fs.copyFileSync(envSrc, path.join(target, 'server', '.env'));
      } catch (err) {
        problems.push(`还原 .env 失败：${(err && err.message) || err}`);
      }
    }
    log('info', '已还原数据库与环境配置备份。');
  }

  for (const p of problems) log('warn', p);
  return { ok: problems.length === 0, problems };
}

/* ------------------------------------------------------------------ *
 * 编排：一次完整部署
 * ------------------------------------------------------------------ */

/**
 * 执行一次部署。
 * @param {object} p
 * @param {{entries:Array<object>, read:Function}} p.zip openZip() 的返回值
 * @param {object|null} p.manifest 包内 deploy-manifest.json（老包可能为 null）
 * @param {string} p.packageName 包文件名（仅用于记录）
 * @param {string} p.targetDir 目标目录
 * @param {object} p.options 见 deployer.mjs 的默认值
 * @param {(level:string, msg:string)=>void} p.log 日志回调
 */
export async function runDeploy({ zip, manifest, packageName, targetDir, options, log }) {
  const target = path.resolve(targetDir);
  const steps = [];
  const step = (key, label) => {
    const s = { key, label, status: 'running', detail: '' };
    steps.push(s);
    log('step', label);
    return {
      done(detail = '') {
        s.status = 'ok';
        s.detail = detail;
      },
      fail(detail = '') {
        s.status = 'fail';
        s.detail = detail;
      },
      warn(detail = '') {
        s.status = 'warn';
        s.detail = detail;
      },
    };
  };

  const result = {
    ok: false,
    steps,
    stats: null,
    backup: null,
    backupDir: null,
    snapshot: null,
    rollback: null,
    error: null,
    port: null,
    target,
  };
  let backupDir = null;
  let snapshot = null;
  let stoppedBefore = false;

  // ---------- 0. 预检 ----------
  const s0 = step('precheck', '预检目标目录与部署包');
  try {
    fs.mkdirSync(target, { recursive: true });
    const isApp = fs.existsSync(path.join(target, 'server', 'src', 'index.js'));
    if (!isApp) log('warn', '目标目录尚无 server/src/index.js，按「首次部署」处理。');
    if (manifest && manifest.containsDatabase && !options.importDatabase) {
      log('warn', '包内含数据库，但未勾选「导入包内数据库」——已跳过，服务器现有数据保持不变。');
    }
    s0.done(isApp ? '识别为已安装实例' : '识别为新目录');
  } catch (err) {
    s0.fail((err && err.message) || String(err));
    result.error = s0.detail;
    return result;
  }

  // 端口：更新中心 worker 会显式传入当前实例端口（测试/多实例场景 .env 里可能不是实际端口）
  const optPort = Number(options && options.port);
  const port = Number.isFinite(optPort) && optPort > 0 ? optPort : resolveAppPort(target);
  result.port = port;
  log('info', `目标端口：${port}（${Number.isFinite(optPort) && optPort > 0 ? '调用方指定' : '读自 server/.env，缺省 3001'}）`);

  // ---------- 1. 停止服务 ----------
  const s1 = step('stop', '停止现有服务');
  if (options.assumeStopped) {
    // 调用方（更新中心 worker）已自行停服：跳过重复停服，但仍按「已停过」处理，
    // 保证后续失败路径会自动把服务重新拉起来。
    stoppedBefore = true;
    s1.done('调用方已停止服务（assumeStopped，跳过重复停服）');
  } else {
    try {
      const wasRunning = await isPortListening(port);
      if (!wasRunning) {
        s1.done('服务未在运行，跳过');
      } else {
        const r = await stopService(target, port, log);
        if (!r.ok) throw new Error(r.reason || '停止失败');
        stoppedBefore = true;
        s1.done(`端口 ${port} 已释放`);
      }
    } catch (err) {
      s1.fail((err && err.message) || String(err));
      result.error = `停止服务失败：${s1.detail}。为避免数据损坏，已中止部署。`;
      return result;
    }
  }

  // ---------- 2. 备份 ----------
  const s2 = step('backup', '备份数据库与环境配置');
  try {
    if (options.backup === false) {
      s2.warn('已按设置跳过备份');
    } else {
      const b = backupRuntime(target, { packageName, target }, log);
      backupDir = b.dir;
      result.backupDir = b.dir;
      result.backup = { dir: b.dir, ts: b.ts, files: b.files, bytes: b.bytes };
      s2.done(b.files.length ? `${b.files.length} 个文件，${humanSize(b.bytes)}` : '无可备份内容');
    }
  } catch (err) {
    s2.fail((err && err.message) || String(err));
    result.error = `备份失败：${s2.detail}。已中止部署（不会在无备份的情况下动数据）。`;
    // 之前停掉的服再拉起来，别把现场留在停机状态
    if (stoppedBefore && options.restart !== false) await startService(target, port, log);
    return result;
  }

  // ---------- 3. 计划 ----------
  const s3 = step('plan', '计算文件变更');
  let plan;
  try {
    plan = buildPlan(zip, target, options);
    const parts = [];
    if (plan.write.length) parts.push(`更新 ${plan.write.length}`);
    if (plan.identical.length) parts.push(`未变 ${plan.identical.length}`);
    if (plan.configKeep.length) parts.push(`保留现场配置 ${plan.configKeep.length}`);
    if (plan.protected.length) parts.push(`跳过受保护 ${plan.protected.length}`);
    if (plan.created.length) parts.push(`新增 ${plan.created.length}`);
    s3.done(parts.join('，'));
    log(
      'info',
      `计划写入 ${humanSize(plan.bytes)}；受保护跳过：${plan.protected.slice(0, 8).join(', ') || '无'}` +
        (plan.protected.length > 8 ? ` 等 ${plan.protected.length} 项` : ''),
    );
  } catch (err) {
    s3.fail((err && err.message) || String(err));
    result.error = `生成部署计划失败：${s3.detail}`;
    if (stoppedBefore && options.restart !== false) await startService(target, port, log);
    return result;
  }

  // ---------- 4. 快照 ----------
  const ts = stamp();
  const s4 = step('snapshot', '创建回滚快照');
  try {
    snapshot = takeSnapshot(target, plan, ts, log);
    result.snapshot = snapshot;
    if (!snapshot.count) s4.done('无需回滚的文件（全部为新增）');
    else s4.done(`${snapshot.count} 个文件，${humanSize(snapshot.bytes)}`);
  } catch (err) {
    s4.warn(`快照失败（${(err && err.message) || err}），继续部署但回滚能力受限`);
  }

  // ---------- 5. 写入 ----------
  const s5 = step('apply', '写入新版本文件');
  let applied;
  try {
    applied = applyPlan(zip, plan, target, log);
    if (applied.skippedBusy.length) {
      s5.warn(
        `写入 ${applied.written} 个文件，${applied.skippedBusy.length} 个被占用跳过（${applied.skippedBusy
          .map((x) => x.rel)
          .slice(0, 3)
          .join(', ')}）`,
      );
    } else {
      s5.done(`写入 ${applied.written} 个文件，${humanSize(plan.bytes)}`);
    }
    if (applied.incoming.length) {
      log('info', `现场配置已保留，包内新版本另存为：${applied.incoming.join('、')}`);
    }
  } catch (err) {
    s5.fail((err && err.message) || String(err));
    result.error = `写入失败：${s5.detail}，正在回滚…`;
    log('error', '写入阶段出错，开始回滚。');
    result.rollback = rollback(target, snapshot, backupDir, log);
    if (options.restart !== false && stoppedBefore) await startService(target, port, log);
    return result;
  }

  // ---------- 6. 清理陈旧（可选） ----------
  if (options.cleanStale) {
    const s6 = step('clean', '清理陈旧文件');
    try {
      const keep = new Set(zip.entries.filter((e) => !e.isDir).map((e) => e.name));
      const removed = cleanStale(target, keep, log);
      s6.done(`清理 ${removed.length} 个文件`);
    } catch (err) {
      s6.warn((err && err.message) || String(err));
    }
  }

  result.stats = {
    written: applied.written,
    created: plan.created.length,
    unchanged: plan.identical.length,
    protectedSkipped: plan.protected.length,
    configKept: plan.configKeep.length,
    busySkipped: applied.skippedBusy.length,
    backupBytes: result.backup ? result.backup.bytes : 0,
  };

  // ---------- 7. 启动 ----------
  if (options.restart === false) {
    step('start', '启动服务').warn('已按设置跳过启动');
    result.ok = true;
    log('ok', '部署完成（未启动服务，请手工启动后验证）。');
    return result;
  }

  const s7 = step('start', '启动服务');
  const started = await startService(target, port, log);
  if (!started.ok) {
    s7.fail(started.reason || '启动失败');
    log('error', '启动失败，开始回滚。');
    result.rollback = rollback(target, snapshot, backupDir, log);
    // 回滚后尝试用旧版本再起来
    const restored = await startService(target, port, log);
    result.ok = false;
    result.error = restored.ok
      ? '新版本启动失败，已回滚到上一版本并恢复服务。'
      : '新版本启动失败，已回滚文件，但服务未能重新启动，请手工检查日志。';
    return result;
  }
  s7.done(`http://127.0.0.1:${port} 健康检查通过`);

  // ---------- 8. 收尾 ----------
  try {
    pruneBackups(target, options.keepBackups || 5, log);
    pruneSnapshots(target, 3);
  } catch {
    /* ignore */
  }

  fs.writeFileSync(
    path.join(target, DEPLOY_DIR, 'last-deploy.json'),
    JSON.stringify(
      {
        at: new Date().toISOString(),
        package: packageName,
        manifest: manifest || null,
        stats: result.stats,
        backupDir,
      },
      null,
      2,
    ),
    'utf8',
  );

  result.ok = true;
  log('ok', `部署完成：${packageName} → ${target}`);
  return result;
}
