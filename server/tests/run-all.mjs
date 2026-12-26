/**
 * QA 测试一键运行器（自包含）。
 * 职责：
 *   1) 用独立测试库 server/data/qa-test.db 初始化（不影响开发库 app.db）；
 *   2) 分别以 LLM_MOCK=0 与 LLM_MOCK=1 启动后端，各跑一轮测试套件（正向 + 负向覆盖）；
 *   3) 汇总 exit code 并清理测试库。
 *
 * 端口纪律（QA 缺陷 R2-1 的修复，直接决定「0 失败」是否可复现）：
 *   * 启动前必须确认 PORT 空闲，否则 **fail fast 退出**，绝不 kill 占用者（可能是用户正在用的正式实例）；
 *   * 健康检查必须绑定「本次启动的子进程」，子进程一退出立即报错，不再等；
 *   * 停止必须闭环到「进程已退出 + 端口已释放」，任何一步失败都抛错，
 *     因为静默继续会连接到残留实例 + 已被删除的测试库上，产出看似成功的假结果。
 *
 * 用法：node server/tests/run-all.mjs   （在项目根目录或 server/ 下均可）
 * 退出码：0 = 全部通过；非 0 = 存在失败（含端口被占用等环境问题）。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureNativeSqlite } from '../../scripts/lib/lifecycle.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(__dirname, '..');
const TESTS_DIR = __dirname;
const QA_DB = path.resolve(SERVER_ROOT, 'data', 'qa-test.db');
/** 更新中心测试用一次性目录（主站根 / AI站更新工作目录），每轮运行前后清理 */
const QA_SITE_ROOT = path.resolve(SERVER_ROOT, 'data', 'qa-site-root');
const QA_AISITE_DEPLOY_DIR = path.resolve(SERVER_ROOT, 'data', 'qa-aisite-deploy');
const PORT = process.env.PORT || '3001';
const PORT_NUM = Number.parseInt(PORT, 10) || 3001;
/** AI 服务状态订阅的本地 stub 端口：必须与 tests/ai-status.test.mjs 中的 FEED_PORT 一致 */
const AI_STATUS_STUB_PORT = 3097;
const HOST = '127.0.0.1';
const BASE = `http://${HOST}:${PORT}`;
/** 仅用于一次性 QA 数据库的测试管理员密码；不用于任何真实部署 */
const TEST_ADMIN_PASSWORD = 'qa-test-password';

/** 端口被占用时的统一退出文案（fail fast，不做任何清理动作） */
const BUSY_MSG =
  `端口 ${PORT} 被占用，无法保证测试连到本次启动的实例。` +
  '请先停止该进程（node scripts/stop.mjs 或关闭其它测试）后重跑。';

/** 等待若干毫秒 */
function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * 探测端口是否空闲（TCP 探测，不用 HTTP —— HTTP 探测会被残留实例的 200 骗过）。
 * @param {number} port
 * @param {number} timeoutMs 单次连接超时
 * @returns {Promise<boolean>} true = 无人监听，可安全启动
 */
function isPortFree(port = PORT_NUM, timeoutMs = 1000) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    /** @param {boolean} free */
    const finish = (free) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(free);
    };
    socket.setTimeout(timeoutMs);
    // 连上了 → 有人在监听
    socket.once('connect', () => finish(false));
    // 超时 → 不敢断定空闲，保守视为占用
    socket.once('timeout', () => finish(false));
    socket.once('error', (err) => {
      // 唯一能证明「没人监听」的错误：连接被拒绝
      finish(err && err.code === 'ECONNREFUSED');
    });
    socket.connect(port, HOST);
  });
}

/**
 * 轮询等待端口释放。
 * @param {number} port
 * @param {number} timeoutMs
 * @returns {Promise<boolean>} true = 已释放；false = 超时仍被占用
 */
async function waitPortFree(port = PORT_NUM, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await isPortFree(port)) return true;
    if (Date.now() >= deadline) return false;
    await sleep(100);
  }
}

/** 端口仍被占用则直接退出（fail fast，不 kill 占用者） */
async function assertPortFreeOrExit() {
  const free = await waitPortFree(PORT_NUM, 8000);
  if (free) return;
  console.error(`[qa] ${BUSY_MSG}`);
  process.exit(1);
}

/**
 * 等待子进程退出。
 * @param {import('node:child_process').ChildProcess} child
 * @param {number} timeoutMs
 * @returns {Promise<boolean>} true = 已退出
 */
function waitExit(child, timeoutMs) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (exited) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(exited);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once('exit', () => finish(true));
  });
}

/**
 * 等待后端健康检查通过。
 * 与旧实现的区别：绑定本次启动的子进程 —— 子进程已退出立刻报错，避免连上残留实例。
 * @param {import('node:child_process').ChildProcess} child
 * @param {number} timeoutMs
 * @returns {Promise<boolean>}
 */
async function waitHealthy(child, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `[qa] 本次启动的后端进程已退出（exitCode=${child.exitCode}, signal=${child.signalCode}），健康检查中止。`,
      );
    }
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return true;
    } catch {
      /* 尚未就绪 */
    }
    await sleep(300);
  }
  return false;
}

/**
 * 启动后端（启动前断言端口空闲）。
 * @param {boolean} mock
 * @returns {Promise<import('node:child_process').ChildProcess>}
 */
async function startServer(mock) {
  // 关键：先确保端口干净，否则新进程 EADDRINUSE 秒崩、健康检查却可能连到残留实例
  await assertPortFreeOrExit();
  const child = spawn(process.execPath, ['src/index.js'], {
    cwd: SERVER_ROOT,
    env: {
      ...process.env,
      DB_PATH: './data/qa-test.db',
      PORT,
      INIT_ADMIN_USER: 'admin',
      INIT_ADMIN_PASSWORD: TEST_ADMIN_PASSWORD,
      LLM_MOCK: mock ? '1' : '0',
      // 更新中心：主站根与 AI站更新目录都指向 QA 一次性目录；
      // AISITE_UPDATE_TEST_MODE=1 让「AI站 apply」只标记 running、绝不真正重启测试服务。
      SITE_ROOT: './data/qa-site-root',
      SITE_DEPLOY_ENABLED: '1',
      AISITE_DEPLOY_ENABLED: '1',
      AISITE_DEPLOY_DIR: './data/qa-aisite-deploy',
      AISITE_UPDATE_TEST_MODE: '1',
      AISITE_PORT: PORT,
      // 测试期缩短检验拉取超时并关闭重试，避免真实页面不可达时长时间等待
      LAB_QUERY_TIMEOUT_MS: '8000',
      LAB_QUERY_RETRY: '0',
      // 影像（RIS）：指向不可达地址，保证 5101 可稳定断言，且绝不触碰真实院内网
      RIS_BASE_URL: 'http://127.0.0.1:9',
      RIS_QUERY_TIMEOUT_MS: '2000',
      // AI 服务状态：指向测试内的本地 stub（tests/ai-status.test.mjs），
      // 绝不访问真实 status.deepseek.com —— 否则断言会随官方当前状态时绿时红，且依赖外网
      AI_STATUS_FEED_URL: `http://127.0.0.1:${AI_STATUS_STUB_PORT}/feed.atom`,
      AI_STATUS_TIMEOUT_MS: '1500',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => process.stdout.write(`[server:${mock ? 'mock' : 'real'}] ${d}`));
  child.stderr.on('data', (d) => process.stderr.write(`[server:${mock ? 'mock' : 'real'}] ${d}`));
  return child;
}

/**
 * 停止后端：SIGTERM → 等 exit → SIGKILL → 等 exit → 等端口释放。
 * 任一环失败都抛错 —— 静默 resolve 正是 R2-1 端口污染的来源。
 * @param {import('node:child_process').ChildProcess} child
 * @param {string} label 日志用的标签
 */
async function stopServer(child, label = '后端') {
  if (!child) return;
  const alreadyGone = child.exitCode !== null || child.signalCode !== null;
  if (!alreadyGone) {
    child.kill('SIGTERM');
    const graceful = await waitExit(child, 6000);
    if (!graceful) {
      try {
        child.kill('SIGKILL');
      } catch {
        /* 进程可能刚好自己退出 */
      }
      const killed = await waitExit(child, 4000);
      if (!killed) {
        throw new Error(`[qa] ${label} 无法停止（SIGKILL 后仍未退出），端口 ${PORT} 状态不可信。`);
      }
    }
  }
  const free = await waitPortFree(PORT_NUM, 8000);
  if (!free) {
    throw new Error(
      `[qa] ${label} 已退出，但端口 ${PORT} 仍被占用（可能有残留实例）。请执行 node scripts/stop.mjs 后重跑。`,
    );
  }
}

/** 初始化测试库（建表 + 种子 admin） */
function initDb() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['src/db/init.mjs'], {
      cwd: SERVER_ROOT,
      env: {
        ...process.env,
        DB_PATH: './data/qa-test.db',
        INIT_ADMIN_USER: 'admin',
        INIT_ADMIN_PASSWORD: TEST_ADMIN_PASSWORD,
      },
      stdio: 'inherit',
    });
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`db:init 失败 code=${code}`))));
  });
}

/** 运行测试套件（串行） */
function runTests(mock) {
  return new Promise((resolve) => {
    const files = fs
      .readdirSync(TESTS_DIR)
      .filter((f) => f.endsWith('.test.mjs'))
      .sort()
      .map((f) => path.join('tests', f));
    const child = spawn(
      process.execPath,
      ['--test', '--test-concurrency=1', '--test-reporter=spec', ...files],
      {
        cwd: SERVER_ROOT,
        env: {
          ...process.env,
          QA_BASE_URL: BASE,
          QA_DB_PATH: './data/qa-test.db',
          QA_LLM_MOCK: mock ? '1' : '0',
          QA_ADMIN_USERNAME: 'admin',
          QA_ADMIN_PASSWORD: TEST_ADMIN_PASSWORD,
        },
        stdio: 'inherit',
      },
    );
    child.on('exit', (code) => resolve(code ?? 1));
  });
}

/** 清理更新中心一次性目录（主站根 / AI站更新目录） */
function cleanDeployDirs() {
  for (const dir of [QA_SITE_ROOT, QA_AISITE_DEPLOY_DIR]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

async function main() {
  // 原生模块 ABI 适配：运行器自身与后续所有子进程（init.mjs / src/index.js）都用
  // process.execPath，因此这里适配一次即可让整条链路安全（否则换 Node 版本后必 DLOPEN 失败）。
  const native = await ensureNativeSqlite();
  if (!native.ok) {
    console.error(
      `[qa] better-sqlite3 无法在当前 Node.js 下加载（Node v${native.nodeVer} / ABI ${native.abi}）。`,
    );
    if (native.detail) {
      for (const line of String(native.detail).split(/\r?\n/).slice(0, 5)) console.error(`[qa] ${line}`);
    }
    process.exit(1);
  }
  if (native.action === 'vendored') {
    console.log(`[qa] 已按当前 Node（ABI ${native.abi}）选用内置预编译二进制。`);
  }

  // 一开始就检查端口，避免白跑一轮才在启动阶段失败（也不要去删任何人的库）
  await assertPortFreeOrExit();

  // 清理旧测试库与更新中心一次性目录
  for (const f of [QA_DB, `${QA_DB}-wal`, `${QA_DB}-shm`]) {
    try {
      fs.rmSync(f, { force: true });
    } catch {
      /* ignore */
    }
  }
  cleanDeployDirs();

  console.log('[qa] 初始化测试库...');
  await initDb();

  let failed = false;
  for (const mock of [false, true]) {
    const label = `LLM_MOCK=${mock ? 1 : 0}`;
    console.log(`\n[qa] ===== 运行测试套件 ${label} =====`);
    // startServer 内部已断言端口空闲，占用则直接 process.exit(1)（不 kill 占用者）
    const server = await startServer(mock);
    try {
      const healthy = await waitHealthy(server);
      if (!healthy) {
        console.error('[qa] 后端启动失败（健康检查超时）');
        failed = true;
        continue;
      }
      const code = await runTests(mock);
      if (code !== 0) failed = true;
      console.log(`[qa] ${label} 退出码=${code}`);
    } finally {
      // 两轮之间必须走完整的 stop → 端口释放 → 下一轮 start 序列，不得省略
      await stopServer(server, `${label} 后端`);
    }
  }

  // 清理测试库与更新中心一次性目录
  for (const f of [QA_DB, `${QA_DB}-wal`, `${QA_DB}-shm`]) {
    try {
      fs.rmSync(f, { force: true });
    } catch {
      /* ignore */
    }
  }
  cleanDeployDirs();

  console.log(`\n[qa] 总体结果：${failed ? '存在失败项（见上）' : '全部通过'}`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error('[qa] 运行器异常：', err);
  process.exit(1);
});
