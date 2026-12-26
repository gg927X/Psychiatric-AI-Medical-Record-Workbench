/**
 * 启动脚本共用工具。
 * 职责：端口占用探测、按端口查找进程、优雅/强制终止进程、SQLite WAL 侧车文件收尾。
 * 约束：仅使用 Node 内置模块，不引入任何新依赖；对含空格的路径健壮（路径均经 path 计算）。
 */
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
/** 项目根目录：scripts/lib → scripts → 项目根 */
export const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
export const SERVER_DIR = path.join(PROJECT_ROOT, 'server');
export const WEB_DIR = path.join(PROJECT_ROOT, 'web');
export const DATA_DIR = path.join(SERVER_DIR, 'data');
export const IS_WIN = process.platform === 'win32';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 构造 spawn 参数。
 * Windows 下 `.cmd` / `.bat`（如 npm）必须经 cmd.exe 执行——Node ≥18.20 出于 CVE-2024-27980
 * 已不允许直接 spawn 批处理。但使用 `shell: true` 会在携带 args 时触发 DEP0190 弃用告警
 * （"Passing args to a child process with shell option true"），故这里显式调用 cmd.exe，行为等价且无告警。
 * @param {string} cmd
 * @param {string[]} args
 * @param {boolean} useShell 是否需要一个「命令解释器」来解析 cmd（Windows 下为 npm 等 .cmd 所需）
 */
function spawnSpec(cmd, args, useShell) {
  if (useShell && IS_WIN) {
    const comspec = process.env.ComSpec || 'cmd.exe';
    return { file: comspec, argv: ['/d', '/s', '/c', cmd, ...args], opts: { windowsHide: true } };
  }
  return { file: cmd, argv: args, opts: {} };
}

/**
 * 以「命令解释器感知」的方式启动子进程并立即返回 ChildProcess（适用于需要自行接管 stdio 的场景）。
 * Windows 下自动经 cmd.exe 解析 npm 等 .cmd，且不产生 DEP0190 告警。
 * @param {string} cmd
 * @param {string[]} args
 * @param {import('node:child_process').SpawnOptions} [options]
 * @returns {import('node:child_process').ChildProcess}
 */
export function spawnCommand(cmd, args, options = {}) {
  const { file, argv, opts } = spawnSpec(cmd, args, IS_WIN);
  return spawn(file, argv, { env: process.env, ...options, ...opts });
}

/**
 * 执行命令并捕获输出。
 * @param {string} cmd 可执行文件
 * @param {string[]} args 参数数组
 * @param {string} [cwd] 工作目录（支持含空格）
 * @param {boolean} [useShell] 是否经命令解释器（Windows 下 npm 等 .cmd 需 true；node/netstat/taskkill 等 .exe 用 false）
 * @returns {Promise<{code:number|null, stdout:string, stderr:string, error?:Error}>}
 */
export function runCapture(cmd, args, cwd = PROJECT_ROOT, useShell = IS_WIN) {
  return new Promise((resolve) => {
    const { file, argv, opts } = spawnSpec(cmd, args, useShell);
    const child = spawn(file, argv, { cwd, env: process.env, ...opts });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d) => (stdout += d.toString()));
    child.stderr?.on('data', (d) => (stderr += d.toString()));
    child.on('error', (error) => resolve({ code: null, stdout, stderr, error }));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

/**
 * 以「继承 stdio」方式执行命令并等待结束（用于安装 / 初始化 / 构建等需要实时看输出的步骤）。
 * @returns {Promise<boolean>} 是否成功（exit code === 0）
 */
export function runInherit(cmd, args, cwd = PROJECT_ROOT, label = '命令') {
  return new Promise((resolve) => {
    const { file, argv, opts } = spawnSpec(cmd, args, IS_WIN);
    const child = spawn(file, argv, { cwd, stdio: 'inherit', env: process.env, ...opts });
    child.on('error', (err) => {
      console.error(`  ✗ ${label}失败：${err.message}`);
      resolve(false);
    });
    child.on('close', (code) => {
      if (code !== 0) {
        console.error(`  ✗ ${label}失败（退出码 ${code}）。`);
        resolve(false);
      } else {
        resolve(true);
      }
    });
  });
}

/** 以单个「监听形态」探测端口是否被占用 */
function probe(port, host) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', (err) => resolve(err && err.code === 'EADDRINUSE' ? 'inuse' : 'free'));
    srv.once('listening', () => srv.close(() => resolve('free')));
    if (host) srv.listen(port, host);
    else srv.listen(port); // 不带主机参数 = 绑定 ::（通配），与后端 app.listen(port) 形态一致
  });
}

/**
 * 判断端口是否已被占用。
 * 说明：后端为「通配监听」（netstat 实测同时出现 0.0.0.0:port 与 [::]:port）。
 * 在 Windows 上，当通配监听已存在时再 listen(port,'127.0.0.1') 仍会成功（SO_REUSEADDR 语义），
 * 因此仅探 127.0.0.1 会对本应用自身「失明」。这里改为依次以 ::（默认）、0.0.0.0、127.0.0.1
 * 三种形态探测，任一返回 EADDRINUSE 即判定为「已占用」。
 * @param {number} port
 * @returns {Promise<boolean>}
 */
export async function isPortInUse(port) {
  for (const host of [null, '0.0.0.0', '127.0.0.1']) {
    if ((await probe(port, host)) === 'inuse') return true;
  }
  return false;
}

/**
 * 查找占用指定端口的进程 PID 列表（Windows: netstat；类 Unix: lsof）。
 * @param {number} port
 * @returns {Promise<string[]>}
 */
export async function findPidsOnPort(port) {
  const pids = new Set();
  if (IS_WIN) {
    const { stdout } = await runCapture('netstat', ['-ano', '-p', 'tcp']);
    // 形如：  TCP    0.0.0.0:3001    0.0.0.0:0    LISTENING    12345
    for (const line of stdout.split(/\r?\n/)) {
      const m = line.match(/^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i);
      if (m && Number.parseInt(m[1], 10) === port) pids.add(m[2]);
    }
  } else {
    const { stdout } = await runCapture('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN']);
    for (const line of stdout.split(/\r?\n/)) {
      const pid = line.trim();
      if (pid) pids.add(pid);
    }
  }
  return [...pids];
}

/**
 * 进程是否存活（signal 0 探测；EPERM 表示存在但无权限）。
 * @param {number|string} pid
 * @returns {boolean}
 */
export function isAlive(pid) {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

/**
 * 终止单个进程：先「优雅」尝试（类 Unix 的 SIGTERM 可真正触发应用优雅关闭；
 * Windows 控制台进程对 SIGTERM/WM_CLOSE 不响应，此为最佳努力），超时后降级为强制终止。
 * @param {number|string} pid
 * @param {{graceMs?:number}} [opts]
 * @returns {Promise<'gone'|'graceful'|'forced'>}
 */
export async function terminatePid(pid, { graceMs = 4000 } = {}) {
  if (!isAlive(pid)) return 'gone';

  // 1) 优雅尝试（不带 /F 的 taskkill / SIGTERM）
  if (IS_WIN) {
    await runCapture('taskkill', ['/PID', String(pid), '/T']);
  } else {
    await runCapture('kill', ['-TERM', String(pid)]);
  }
  let deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return 'graceful';
    await sleep(200);
  }

  // 2) 降级强制终止
  if (IS_WIN) {
    await runCapture('taskkill', ['/PID', String(pid), '/T', '/F']);
  } else {
    await runCapture('kill', ['-KILL', String(pid)]);
  }
  deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) break;
    await sleep(150);
  }
  return 'forced';
}

/**
 * 解析当前实际使用的 SQLite 文件。
 * 与后端 `config.dbPath` 保持同一规则：相对路径按 `server/` 解析，默认 `server/data/app.db`。
 * 只清理「本次操作的那个库」的侧车文件——同一 data 目录下常并存临时库
 * （如测试用的 `_ui-check.db`），按目录扫描会把别人的 -wal 也算到自己头上，
 * 从而误报「WAL 清理未完成」。
 * @returns {string} 绝对路径
 */
export function resolveDbFile() {
  const raw = process.env.DB_PATH || './data/app.db';
  return path.isAbsolute(raw) ? raw : path.resolve(SERVER_DIR, raw);
}

/** 目标数据库是否存在 SQLite WAL 侧车文件（-wal / -shm） */
function hasSidecars() {
  const dbFile = resolveDbFile();
  return ['-wal', '-shm'].some((ext) => fs.existsSync(dbFile + ext));
}

/** 列出目标数据库残留的侧车文件（绝对路径，供停止脚本打印） */
export function listSidecars() {
  const dbFile = resolveDbFile();
  return ['-wal', '-shm'].map((ext) => dbFile + ext).filter((f) => fs.existsSync(f));
}

/**
 * 收尾：清理 SQLite WAL 侧车文件。
 * 当存在 -wal/-shm 时，复用「应用自身」的连接模块打开数据库，
 * 执行 `wal_checkpoint(TRUNCATE)` 将 WAL 落盘，再关闭连接（最后一个连接关闭时 SQLite 会移除 -wal/-shm）。
 * 该方式不会丢数据（WAL 中的已提交事务被落盘），且不改变 journal_mode。
 * @returns {Promise<{hadSidecars:boolean, cleaned:boolean}>}
 */
/**
 * 收尾：清理 SQLite WAL 侧车文件。
 * 当存在 -wal/-shm 时，复用「应用自身」的连接模块打开数据库，
 * 执行 `wal_checkpoint(TRUNCATE)` 将 WAL 落盘，再关闭连接（最后一个连接关闭时 SQLite 会移除 -wal/-shm）。
 * 该方式不会丢数据（WAL 中的已提交事务被落盘），且不改变 journal_mode。
 *
 * 重要：这里先做一次原生模块 ABI 适配。因为 checkpoint 子进程使用「当前进程的 Node」
 * （process.execPath），而停止脚本所用的 Node 可能与启动脚本不同（例如服务由 Node 24 启动、
 * 停止脚本却由 Node 22 执行）。若不先适配，子进程会因 ERR_DLOPEN_FAILED 无法落盘，
 * 导致 -wal/-shm 残留。把适配内聚在此处，任何调用方都不会遗漏。
 * @returns {Promise<{hadSidecars:boolean, cleaned:boolean, reason?:string}>}
 */
export async function checkpointDatabase() {
  const hadSidecars = hasSidecars();
  if (!hadSidecars) return { hadSidecars: false, cleaned: false };

  const native = await ensureNativeSqlite();
  if (!native.ok) {
    return { hadSidecars: true, cleaned: false, reason: `原生模块不可用（ABI ${native.abi}）` };
  }

  const script =
    "import('./src/db/connection.js').then((m)=>{const db=m.getDb();db.pragma('wal_checkpoint(TRUNCATE)');m.closeDb();})";
  const res = await runCapture(process.execPath, ['-e', script], SERVER_DIR, false);
  const cleaned = res.code === 0 && !hasSidecars();
  return cleaned
    ? { hadSidecars: true, cleaned: true }
    : { hadSidecars: true, cleaned: false, reason: (res.stderr || '').trim().split(/\r?\n/)[0] || '落盘未完成' };
}

/* ------------------------------------------------------------------ *
 * 原生模块（better-sqlite3）ABI 适配
 *
 * 背景：.node 原生二进制与 Node 的 ABI 号（process.versions.modules）强绑定，
 *   Node 20=115 / 22=127 / 24=137。换 Node 大版本后加载旧二进制必然
 *   ERR_DLOPEN_FAILED（"compiled against a different Node.js version"）。
 *   而 better-sqlite3 的 prebuild-install 不识别 http_proxy/HTTPS_PROXY，
 *   在代理网络下无法下载预编译包，会退化为 node-gyp 源码编译（需 VS Build Tools）。
 * 方案：项目内置官方预编译二进制（server/vendor/native/），启动时按当前 ABI 自动选配，
 *   全程离线、无需编译器、不改动任何查询代码。
 * ------------------------------------------------------------------ */

/** better-sqlite3 包目录 */
export const BS3_DIR = path.join(SERVER_DIR, 'node_modules', 'better-sqlite3');
/** better-sqlite3 原生二进制落地路径（bindings 默认查找位置） */
export const BS3_BINARY = path.join(BS3_DIR, 'build', 'Release', 'better_sqlite3.node');
/** 内置预编译二进制目录 */
export const VENDOR_NATIVE_DIR = path.join(SERVER_DIR, 'vendor', 'native');
/** ABI 适配标记：记录「已确认可用」的 ABI 与二进制指纹，命中则跳过子进程探测 */
const ABI_MARKER = path.join(path.dirname(BS3_BINARY), '.wb-native-abi.json');

/** 读取 ABI 标记 */
function readAbiMarker() {
  try {
    return JSON.parse(fs.readFileSync(ABI_MARKER, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * 标记是否仍然可信：ABI 相符，且二进制的大小与修改时间未被改动过。
 * 任何外部替换（如 npm install 重装）都会改变 mtime/size，从而让标记失效并触发重新探测。
 */
function abiMarkerMatches(abi) {
  const m = readAbiMarker();
  if (!m || String(m.abi) !== String(abi)) return false;
  try {
    const st = fs.statSync(BS3_BINARY);
    return st.size === m.size && Math.round(st.mtimeMs) === Math.round(m.mtimeMs);
  } catch {
    return false;
  }
}

/** 写入 ABI 标记（在确认二进制可用之后调用） */
function writeAbiMarker(abi) {
  try {
    const st = fs.statSync(BS3_BINARY);
    fs.writeFileSync(ABI_MARKER, JSON.stringify({ abi, size: st.size, mtimeMs: Math.round(st.mtimeMs) }));
  } catch {
    /* 标记写入失败不影响功能，仅退化为每次探测 */
  }
}

/**
 * 探测 better-sqlite3 能否在「当前 Node」下加载并完成一次真实读写。
 * 说明：必须在子进程中探测——ABI 不匹配时 require 会抛错，放在启动器进程内会污染自身。
 * 使用 `--input-type=commonjs`：server/package.json 为 "type":"module"，而 bindings 走 CJS require。
 * @returns {Promise<{ok:boolean, detail:string, abi:string}>}
 */
export async function probeNativeSqlite() {
  const script = [
    "const{createRequire}=require('node:module');",
    "const r=createRequire(process.cwd()+'/');",
    "const D=r('better-sqlite3');",
    "const db=new D(':memory:');",
    "db.pragma('journal_mode = WAL');",
    "db.exec('create table t(a integer)');",
    "db.prepare('insert into t values (?)').run(1);",
    "const n=db.prepare('select count(*) c from t').get().c;",
    "db.close();",
    "if(n!==1)throw new Error('unexpected count '+n);",
    "console.log('NATIVE_OK');",
  ].join('');
  const res = await runCapture(
    process.execPath,
    ['--input-type=commonjs', '-e', script],
    SERVER_DIR,
    false,
  );
  const detail = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
  return { ok: res.code === 0 && detail.includes('NATIVE_OK'), detail, abi: process.versions.modules };
}

/** 列出项目内置的预编译二进制所覆盖的 ABI 号 */
export function listVendoredAbis() {
  try {
    return fs
      .readdirSync(VENDOR_NATIVE_DIR)
      .map((f) => /^better_sqlite3-node-v(\d+)\.node$/.exec(f))
      .filter(Boolean)
      .map((m) => m[1])
      .sort((a, b) => Number(a) - Number(b));
  } catch {
    return [];
  }
}

/**
 * 确保 better-sqlite3 原生二进制与「当前 Node 的 ABI」匹配。
 * 顺序：① 命中 ABI 标记（廉价快路径，无子进程）→ 放行；
 *       ② 现有二进制直接可用 → 放行并写标记；
 *       ③ 用内置对应 ABI 二进制替换 → 复测；④ 回退 npm rebuild → 复测；⑤ 均失败则返回失败详情。
 * @param {{force?:boolean}} [opts] force 为真时跳过标记快路径
 * @returns {Promise<{ok:boolean, abi:string, nodeVer:string, action:string, reason?:string, detail?:string}>}
 */
export async function ensureNativeSqlite({ force = false } = {}) {
  const abi = process.versions.modules;
  const nodeVer = process.versions.node;
  const base = { abi, nodeVer, action: 'none' };

  if (!fs.existsSync(BS3_DIR)) return { ...base, ok: false, reason: 'package-missing' };

  // ① 快路径：已确认过且二进制未被改动
  if (!force && abiMarkerMatches(abi)) return { ...base, ok: true, action: 'cached' };

  // ② 现有二进制可用
  const cur = await probeNativeSqlite();
  if (cur.ok) {
    writeAbiMarker(abi);
    return { ...base, ok: true };
  }

  // ③ 用内置二进制按 ABI 替换
  const vendored = path.join(VENDOR_NATIVE_DIR, `better_sqlite3-node-v${abi}.node`);
  if (fs.existsSync(vendored)) {
    fs.mkdirSync(path.dirname(BS3_BINARY), { recursive: true });
    fs.copyFileSync(vendored, BS3_BINARY);
    const after = await probeNativeSqlite();
    if (after.ok) {
      writeAbiMarker(abi);
      return { ...base, ok: true, action: 'vendored' };
    }
    return { ...base, ok: false, reason: 'probe-failed-after-vendor', detail: after.detail };
  }

  // ④ 回退：npm rebuild（可能仍需网络/工具链）
  await runCapture('npm', ['rebuild', 'better-sqlite3'], SERVER_DIR);
  const rebuilt = await probeNativeSqlite();
  if (rebuilt.ok) {
    writeAbiMarker(abi);
    return { ...base, ok: true, action: 'npm-rebuild' };
  }

  return { ...base, ok: false, reason: 'no-matching-binary', detail: rebuilt.detail || cur.detail };
}
