#!/usr/bin/env node
/**
 * 一键启动脚本（日常使用 · 生产运行形态：单进程 + 单端口 3001）。
 *
 * 职责：
 *   1) 环境自检：Node 版本（建议 ≥18）、npm 可用性；
 *   2) 首次运行自动准备（幂等，已完成的步骤跳过）：
 *        根依赖 → 后端依赖 → 前端依赖 → 数据库 → 前端产物（web/dist）；
 *   3) 端口检查（与后端「通配监听」形态一致）：3001 被占用时给出明确中文提示、非 0 退出，绝不盲启动；
 *   4) 启动后端，并存「绑定本次子进程」的健康门禁等待就绪（子进程一旦退出/出错立即失败并打印其输出）；
 *   5) 自动打开浏览器 http://localhost:3001；
 *   6) 打印中文运行信息（访问地址 / 默认账号 / 停止方式）；
 *   7) 未配置 DeepSeek API Key 时给出友好提示；
 *   8) Ctrl+C 优雅退出（优雅 → 强制），并清理 SQLite WAL 侧车文件。
 *
 * 说明：
 *   - 本脚本以「生产运行形态」启动（用 web/dist 静态产物、单进程单端口），
 *     但**不修改 NODE_ENV**：auth 路由在 NODE_ENV=production 时会把登录 Cookie 标记为
 *     Secure，而本地走的是 http://localhost，会导致浏览器丢弃 Cookie、无法登录。
 *   - 全程不引入任何新依赖；对「路径含空格」健壮（路径均由脚本位置推导为绝对路径）。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  PROJECT_ROOT,
  SERVER_DIR,
  sleep,
  runCapture,
  runInherit,
  isPortInUse,
  terminatePid,
  checkpointDatabase,
  ensureNativeSqlite,
  listVendoredAbis,
} from './lib/lifecycle.mjs';

const WEB_DIR = path.join(PROJECT_ROOT, 'web');
const PORT = Number.parseInt(process.env.PORT || '3001', 10);
const ACCESS_URL = `http://localhost:${PORT}`;
const HEALTH_URL = `${ACCESS_URL}/api/health`;

/** 关键路径 */
const ROOT_NODE_MODULES = path.join(PROJECT_ROOT, 'node_modules');
const SERVER_NODE_MODULES = path.join(SERVER_DIR, 'node_modules');
const WEB_NODE_MODULES = path.join(WEB_DIR, 'node_modules');
const DB_FILE = path.join(SERVER_DIR, 'data', 'app.db');
const WEB_INDEX_HTML = path.join(WEB_DIR, 'dist', 'index.html');

/** @type {import('node:child_process').ChildProcess | null} */
let backendChild = null;
/** 本次后端子进程是否已退出 */
let backendExited = false;
/** 本次后端子进程 spawn 是否出错 */
let backendError = null;
/** 是否已捕获到本次子进程打印的「后端服务已启动」标记 */
let backendStarted = false;
/** 子进程输出尾部缓冲（用于失败时回显关键错误，如 EADDRINUSE） */
let backendLogBuffer = '';
/** npm 是否可用：离线部署包（纯 node.exe 运行时）里可能没有 npm，此时只能依赖包内已有产物 */
let npmAvailable = false;
let shuttingDown = false;

const exists = (p) => fs.existsSync(p);
const say = (msg = '') => console.log(msg);
const step = (msg) => console.log(`\n▶ ${msg}`);

/** 追加子进程输出到尾部缓冲（限制大小） */
function appendLog(chunk) {
  backendLogBuffer += chunk;
  if (backendLogBuffer.length > 20000) backendLogBuffer = backendLogBuffer.slice(-16000);
  if (!backendStarted && backendLogBuffer.includes('后端服务已启动')) backendStarted = true;
}

/** 环境自检：Node 版本、npm 可用性、原生模块 ABI 适配 */
async function checkEnvironment() {
  step('环境自检');

  const nodeVer = process.versions.node;
  const major = Number.parseInt(nodeVer.split('.')[0], 10);
  say(`  · Node.js 版本：v${nodeVer}（ABI ${process.versions.modules}）`);
  if (Number.isFinite(major) && major < 20) {
    console.warn('  ⚠ 检测到 Node.js 版本低于 20：原生数据库模块仅提供 Node 20 以上版本；建议升级到 Node 22 或 24。');
  }

  const npm = await runCapture('npm', ['--version']);
  const npmVer = (npm.stdout || '').trim();
  npmAvailable = Boolean(!npm.error && npmVer);

  if (npmAvailable) {
    say(`  · npm 版本：${npmVer}`);
  } else {
    // 离线部署包（依赖与前端产物已随包携带）不需要 npm；只有真的缺依赖时才必须
    const depsReady = exists(SERVER_NODE_MODULES) && exists(WEB_INDEX_HTML);
    if (!depsReady) {
      console.error('  ✗ 未检测到 npm，且运行依赖/前端产物不完整，无法自动准备运行环境。');
      console.error('    处理方式（任选其一）：');
      console.error('      · 安装完整版 Node.js（含 npm）后重新启动；');
      console.error('      · 或在开发机重新打「离线部署包」：node scripts/pack-portable.mjs --offline --with-node');
      return false;
    }
    say('  · 未检测到 npm（离线部署包）：依赖与前端产物已随包携带，跳过所有 npm 步骤。');
  }

  return checkNativeModule();
}

/**
 * 原生模块（better-sqlite3）ABI 自检与自动适配。
 * 这一步必须「每次启动都执行」：node_modules 存在并不代表原生二进制与当前 Node 匹配——
 * 换 Node 大版本后加载旧 .node 会直接 ERR_DLOPEN_FAILED。
 * @returns {Promise<boolean>} 是否可继续启动
 */
async function checkNativeModule() {
  const abi = process.versions.modules;

  if (!exists(SERVER_NODE_MODULES)) {
    say('  · 后端依赖尚未安装，稍后安装时一并处理原生模块。');
    return true;
  }

  const res = await ensureNativeSqlite();
  if (res.ok) {
    if (res.action === 'vendored') {
      say(`  · 原生模块已按当前 Node（ABI ${abi}）选用内置预编译二进制。`);
    } else if (res.action === 'npm-rebuild') {
      say('  · 原生模块已通过 npm rebuild 完成适配。');
    } else {
      say('  · 原生模块（SQLite）加载正常。');
    }
    return true;
  }

  const vendored = listVendoredAbis();
  console.error(`  ✗ 原生模块 better-sqlite3 无法在当前 Node.js 下加载（Node v${res.nodeVer} / ABI ${abi}）。`);
  if (res.detail) {
    for (const line of res.detail.split(/\r?\n/).slice(0, 6)) console.error(`      ${line}`);
  }
  console.error('  原因：原生二进制与 Node 的 ABI 版本强绑定，且当前环境无法自动取得匹配版本。');
  console.error('  处理方式（任选其一）：');
  if (vendored.length) {
    console.error(`    · 改用本程序已内置预编译二进制的 Node 版本：ABI ${vendored.join(' / ')}（推荐 Node 22 或 24）；`);
  }
  console.error('    · 或安装 Node.js 22 LTS 后重新运行本脚本（最省事）；');
  console.error('    · 或在可联网、具备编译工具链的环境执行：cd server && npm rebuild better-sqlite3');
  return false;
}

/**
 * 后端依赖刚装完（--ignore-scripts）后，补齐 better-sqlite3 原生二进制。
 * @returns {Promise<boolean>}
 */
async function installNativeModule() {
  const res = await ensureNativeSqlite();
  if (res.ok) {
    say(
      res.action === 'vendored'
        ? `  · 已按当前 Node（ABI ${res.abi}）放置内置预编译二进制。`
        : '  · 原生模块（SQLite）加载正常。',
    );
    return true;
  }
  return checkNativeModule();
}

/** 首次运行准备（幂等），任一步失败返回 false */
async function prepare() {
  // 1) 根依赖（仅 concurrently 等开发工具，非运行必需；跳过 postinstall 以免依赖链式脚本）
  if (!exists(ROOT_NODE_MODULES)) {
    if (!npmAvailable) {
      // 离线部署包里没有 npm，也没有根依赖：根依赖只服务于 dev 脚本，不影响运行
      say('· 根目录依赖缺失（离线包正常情况），且它只用于开发脚本，跳过。');
    } else {
      step('正在安装根目录依赖…');
      say('  提示：根目录依赖仅含开发工具（如并发启动），不影响应用运行。');
      if (!(await runInherit('npm', ['install', '--ignore-scripts'], PROJECT_ROOT, '根目录依赖安装'))) {
        console.error('  可从以下方向排查：① 网络是否可访问 npm registry；② 是否需要配置代理/镜像源；③ 磁盘权限。');
        return false;
      }
    }
  } else {
    say('· 根目录依赖已就绪，跳过安装。');
  }

  // 2) 后端依赖
  //    必须带 --ignore-scripts：better-sqlite3 的安装脚本会尝试下载预编译包，
  //    而 prebuild-install 不识别 http_proxy/HTTPS_PROXY，代理网络下必然失败并退化为
  //    node-gyp 源码编译（需 VS Build Tools），导致整个 npm install 失败。
  //    因此这里跳过脚本，随后用项目内置的预编译二进制按当前 ABI 补齐（见 ensureNativeSqlite）。
  if (!exists(SERVER_NODE_MODULES)) {
    if (!npmAvailable) {
      console.error('  ✗ 后端依赖缺失（server/node_modules），且当前环境没有 npm，无法自动安装。');
      console.error('    请使用带依赖的离线部署包：node scripts/pack-portable.mjs --offline --with-node');
      return false;
    }
    step('正在安装后端依赖（首次约需 1~2 分钟）…');
    say('  提示：若长时间无响应，可能是网络问题，可尝试切换 npm 镜像源后重试。');
    if (!(await runInherit('npm', ['install', '--ignore-scripts'], SERVER_DIR, '后端依赖安装'))) {
      console.error('  可从以下方向排查：① 网络是否可访问 npm registry；② 是否需要配置代理/镜像源；③ 磁盘权限。');
      return false;
    }
    if (!(await installNativeModule())) return false;
  } else {
    say('· 后端依赖已就绪，跳过安装。');
  }

  // 3) 前端依赖
  //    关键：只要 web/dist 已存在，前端就不需要重装依赖（运行期不读 node_modules）。
  //    离线部署包正是靠这一点跳过整段 npm install。
  if (exists(WEB_INDEX_HTML)) {
    say('· 前端产物已就绪，跳过前端依赖安装与构建。');
  } else if (!exists(WEB_NODE_MODULES)) {
    if (!npmAvailable) {
      console.error('  ✗ 前端产物（web/dist）缺失，且当前环境没有 npm，无法安装依赖并构建。');
      console.error('    请在开发机执行 npm --prefix web run build 后重新打离线包。');
      return false;
    }
    step('正在安装前端依赖（首次约需 1~2 分钟）…');
    if (!(await runInherit('npm', ['install'], WEB_DIR, '前端依赖安装'))) {
      console.error('  可从以下方向排查：① 网络是否可访问 npm registry；② 是否需要配置代理/镜像源；③ 磁盘权限。');
      return false;
    }
  } else {
    say('· 前端依赖已就绪，跳过安装。');
  }

  // 4) 数据库（建表 + 种子账号）
  if (!exists(DB_FILE)) {
    step('正在初始化数据库…');
    // 有 npm 走 npm script；离线包（无 npm）直接用当前 node 跑同一入口，行为完全一致
    const initOk = npmAvailable
      ? await runInherit('npm', ['run', 'db:init'], PROJECT_ROOT, '数据库初始化')
      : await runInherit(
          process.execPath,
          ['--import', './src/db/nativePreload.mjs', 'src/db/init.mjs'],
          SERVER_DIR,
          '数据库初始化',
        );
    if (!initOk) {
      console.error('  可从以下方向排查：① 是否缺少写权限（server/data/）；② better-sqlite3 是否安装成功。');
      return false;
    }
  } else {
    say('· 数据库已就绪，跳过初始化。');
  }

  // 5) 前端产物（web/dist）——上面若已就绪会走 skip 分支，这里只处理「有依赖但没产物」
  if (!exists(WEB_INDEX_HTML)) {
    if (!npmAvailable) {
      console.error('  ✗ 前端产物（web/dist）缺失，且当前环境没有 npm，无法构建。');
      return false;
    }
    step('正在构建前端（首次约需 1~2 分钟）…');
    if (!(await runInherit('npm', ['run', 'build'], WEB_DIR, '前端构建'))) {
      console.error('  可从以下方向排查：① 前端依赖是否完整；② 是否有 TypeScript 类型错误。');
      return false;
    }
  }

  return true;
}

/**
 * 等待后端就绪（健康门禁**绑定本次拉起的子进程**）：
 *   - 子进程已退出 / spawn 出错 → 立即失败；
 *   - 必须同时满足「/api/health 返回 code=0」且「捕获到本次子进程打印的『后端服务已启动』」，
 *     以免把「其他实例/其他服务」的应答误判为自己的成功。
 * @returns {Promise<{ok:boolean, reason?:string}>}
 */
async function waitHealthy(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (backendError) return { ok: false, reason: 'error' };
    if (backendExited || (backendChild && backendChild.exitCode !== null)) return { ok: false, reason: 'exited' };
    try {
      const res = await fetch(HEALTH_URL);
      if (res.ok) {
        const body = await res.json();
        if (body && body.code === 0 && backendStarted) return { ok: true };
      }
    } catch {
      /* 尚未就绪，继续等待 */
    }
    await sleep(300);
  }
  return { ok: false, reason: 'timeout' };
}

/** 打印子进程输出尾部（失败时用于回显 EADDRINUSE 等关键信息） */
function printBackendTail(lines = 15) {
  const tail = backendLogBuffer.trim().split(/\r?\n/).slice(-lines).join('\n');
  if (tail) console.error('— 后端进程输出（尾部）—\n' + tail);
}

/** 打开系统默认浏览器（失败仅提示，不阻断） */
function openBrowser(url) {
  try {
    const cmd =
      process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    // spawn 失败（如无 GUI 的服务器上找不到 cmd）是异步 error 事件，try/catch 抓不到；
    // 不挂监听会变成未捕获异常，直接把整个服务进程带崩。这里静默忽略。
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/**
 * 是否已配置 DeepSeek API Key：优先读进程环境变量，其次读 server/.env。
 * @returns {boolean}
 */
function hasDeepseekKey() {
  const envKey = process.env.DEEPSEEK_API_KEY;
  if (envKey && String(envKey).trim()) return true;
  try {
    const envPath = path.join(SERVER_DIR, '.env');
    if (!exists(envPath)) return false;
    const text = fs.readFileSync(envPath, 'utf8');
    const m = text.match(/^\s*DEEPSEEK_API_KEY\s*=\s*(.+)\s*$/m);
    return Boolean(m && m[1].trim() && m[1].trim() !== '');
  } catch {
    return false;
  }
}

/** 优雅退出：先优雅、后强制结束后端进程，并清理 WAL 侧车文件 */
async function shutdown(signal, code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  say(`\n收到 ${signal}，正在停止服务…`);
  if (backendChild && backendChild.exitCode === null && !backendError) {
    const how = await terminatePid(backendChild.pid);
    if (how === 'graceful') say('  · 后端已优雅退出。');
    else if (how === 'forced') say('  · 后端已停止（强制终止，数据不入库风险已通过 WAL 落盘收尾规避）。');
  }
  const { hadSidecars, cleaned } = await checkpointDatabase();
  if (hadSidecars && cleaned) say('  · 已清理 SQLite WAL 侧车文件。');
  say('服务已停止，再见。');
  process.exit(code);
}

/** 主流程 */
async function main() {
  console.log('============================================================');
  console.log('  AI病历生成与结果分析系统（精神科） · 一键启动');
  console.log('  （单进程 · 单端口 · 前端产物由后端静态托管）');
  console.log('============================================================');

  // 尽早挂载退出处理，保证 Ctrl+C 能停止子进程并收尾
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  if (!(await checkEnvironment())) process.exit(1);
  if (!(await prepare())) {
    console.error('\n准备阶段失败，已中止启动。请根据上方提示处理后重试。');
    process.exit(1);
  }

  step('检查端口占用');
  if (await isPortInUse(PORT)) {
    console.error(`  ✗ 检测到 ${PORT} 端口已被占用，可能应用已在运行；本脚本未启动新的后端进程，以避免端口冲突。`);
    console.error('  处理方式：');
    console.error(`    · 若应用已在运行，请直接访问 ${ACCESS_URL}；`);
    console.error('    · 如需重启，请先双击 stop.bat（或运行 node scripts/stop.mjs）停止占用进程后，再重新运行本脚本。');
    process.exit(1);
  }
  say(`  · 端口 ${PORT} 可用。`);

  step('启动后端服务');
  // 以管道捕获子进程输出：既可实时转发，又能在失败时回显关键错误（如 EADDRINUSE）
  backendChild = spawn(process.execPath, ['src/index.js'], {
    cwd: SERVER_DIR,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  backendChild.stdout.on('data', (d) => {
    const s = d.toString();
    process.stdout.write(s);
    appendLog(s);
  });
  backendChild.stderr.on('data', (d) => {
    const s = d.toString();
    process.stderr.write(s);
    appendLog(s);
  });
  backendChild.on('error', (err) => {
    backendError = err;
  });
  backendChild.on('exit', (code) => {
    backendExited = true;
    if (!shuttingDown) {
      console.error(`\n✗ 后端进程意外退出（退出码 ${code}）。`);
      printBackendTail();
      process.exit(code === null ? 1 : code);
    }
  });

  say('  · 正在等待服务就绪…');
  const ready = await waitHealthy(30000);
  if (!ready.ok) {
    if (ready.reason === 'exited' || ready.reason === 'error') {
      console.error('\n✗ 后端进程启动失败（进程已退出）。');
      printBackendTail();
    } else {
      console.error('\n✗ 等待服务就绪超时。可从以下方向排查：');
      console.error('  ① 查看上方后端日志是否有报错；② 数据库是否可写；③ 端口是否被其它程序抢占。');
    }
    await shutdown('启动失败', 1);
    return;
  }

  // 打开浏览器
  const opened = openBrowser(ACCESS_URL);

  console.log('\n============================================================');
  console.log('  启动成功！应用已在运行');
  console.log('============================================================');
  console.log(`  访问地址：${ACCESS_URL}`);
  console.log('  初始账号：server/.env 中的 INIT_ADMIN_USER（密码为 INIT_ADMIN_PASSWORD 设置值，请登录后尽快修改）');
  console.log('  停止方式：关闭本窗口，或按 Ctrl+C；也可双击 stop.bat');
  console.log('============================================================');

  if (!opened) {
    say('（未能自动打开浏览器，请手动在浏览器中访问上面的地址）');
  }
  if (!hasDeepseekKey()) {
    say('\n提示：未检测到 DeepSeek API Key（已检查环境变量与 server/.env）。');
    say('  · 可先以 Mock 模式体验完整流程：设置环境变量 LLM_MOCK=1 后重新启动；');
    say('  · 或登录后在「设置」页填写 API Key，即可使用真实 AI 生成/解读。');
  }
}

main().catch((err) => {
  console.error('\n✗ 启动过程发生异常：', err && err.message ? err.message : err);
  process.exit(1);
});
