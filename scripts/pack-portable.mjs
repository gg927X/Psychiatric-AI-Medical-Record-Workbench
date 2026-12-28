/**
 * 可移植部署打包脚本（portable packaging）。
 *
 * 用途：把当前项目打成一个可移植的 zip（或 .tar.gz）包，方便迁移到另一台 Windows 服务器
 *       解压后开箱即用（首次双击 start.bat 自动装依赖→建库→构建前端→启动）。
 *
 * 关键点：
 *   - 仅使用 Node 内置模块（fs/path/os/zlib/child_process/net），不引入任何新依赖；
 *     压缩优先复用系统自带能力：PowerShell Compress-Archive → tar → 纯 Node zip。
 *   - 打包前自动收尾 SQLite WAL（复用 scripts/lib/lifecycle.mjs 的 checkpointDatabase），
 *     把 server/data/app.db 的 -wal/-shm 合并进主库，保证数据完整迁移。
 *   - 严格排除密钥与运行时产物：server/.env、node_modules/、logs/、.run/、uploads/、
 *     server/data/backup/、server/server/、*.db-wal/-shm、.qa-*、.git/ 等。
 *   - 全程幂等、健壮，路径统一经 path 计算，可正确处理含空格路径。
 *
 * 用法：
 *   node scripts/pack-portable.mjs [选项]
 * 选项：
 *   --with-docs         带上 docs/ 其余 *.md 文档（默认仅附带 DEPLOY-PORTABLE.md 部署说明）
 *   --with-tests        带上 server/tests/ 与 web/e2e/（默认排除）
 *   --offline           离线包：把 server/node_modules 一并打包（排除 playwright，约省 18MB），
 *                       目标机零联网、零 npm install 即可启动
 *   --with-node         同时内置当前 node.exe 到 runtime/（目标机连 Node 都不用装，约 +33MB 压缩后）
 *   --no-db             不打包 server/data/app.db（用于「全新库上线」，首次启动自动建库+种子账号）
 *   --update            升级包：只带服务端代码、部署脚本与已构建的 web/dist 页面产物
 *                       （= --no-db + 不带依赖/运行时，也不重复携带 tools/caddy 与 web/src、web/public 源码），
 *                       供服务器上的「部署管理器」覆盖升级，**永不触碰现场数据**
 *   --manifest          额外生成逐文件 SHA256SUMS.txt（校验单个文件，包内）
 *   --allow-running     跳过「端口占用检测 + WAL 收尾」（仅供测试，数据可能不完整）
 *   --out <dir>         输出目录（默认 dist-portable/，相对项目根）
 *   --backend <name>    强制指定压缩后端：auto | powershell | tar | nodezip（默认 auto）
 *   --help              显示帮助
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

import {
  PROJECT_ROOT,
  isPortInUse,
  checkpointDatabase,
  runCapture,
} from './lib/lifecycle.mjs';

/** 后端默认监听端口（与 server/.env 的 PORT 保持一致） */
const APP_PORT = Number(process.env.PORT || 3001);
/** 输出目录默认值（相对项目根） */
const OUT_DIR_DEFAULT = 'dist-portable';
/** 包文件名前缀 */
const PACK_PREFIX = 'psych-medrecord-portable';

/* ------------------------------------------------------------------ *
 * 参数解析
 * ------------------------------------------------------------------ */

function parseArgs(argv) {
  const opts = {
    withDocs: false,
    withTests: false,
    offline: false,
    withNode: false,
    noDb: false,
    update: false,
    manifest: false,
    allowRunning: false,
    outDir: OUT_DIR_DEFAULT,
    backend: 'auto',
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--with-docs') opts.withDocs = true;
    else if (a === '--with-tests') opts.withTests = true;
    else if (a === '--offline') opts.offline = true;
    else if (a === '--with-node') opts.withNode = true;
    else if (a === '--no-db') opts.noDb = true;
    else if (a === '--update') opts.update = true;
    else if (a === '--manifest') opts.manifest = true;
    else if (a === '--allow-running') opts.allowRunning = true;
    else if (a === '--out') {
      opts.outDir = argv[++i] || OUT_DIR_DEFAULT;
    } else if (a === '--backend') {
      opts.backend = argv[++i] || 'auto';
    } else if (a === '--help' || a === '-h') {
      opts.help = true;
    }
  }
  if (!['auto', 'powershell', 'tar', 'nodezip'].includes(opts.backend)) {
    opts.backend = 'auto';
  }
  // --update 是「只换代码」的最小包：必然不带库；与 --with-node/--offline 互斥
  if (opts.update) {
    opts.noDb = true;
    if (opts.withNode || opts.offline) {
      console.warn('  ! --update 与 --offline/--with-node 互斥，已忽略后两者（升级包不带依赖与运行时）。');
      opts.withNode = false;
      opts.offline = false;
    }
  }
  // --with-node 隐含需要运行时依赖，否则内置 node 没有 node_modules 可跑，失去意义
  if (opts.withNode) opts.offline = true;
  return opts;
}

function printHelp() {
  console.log(`用法：node scripts/pack-portable.mjs [选项]
  --with-docs         带上 docs/ 其余 *.md 文档（默认仅附带 DEPLOY-PORTABLE.md）
  --with-tests        带上 server/tests/ 与 web/e2e/（默认排除）
  --offline           离线包：打包 server/node_modules（排除 playwright），目标机零联网启动
  --with-node         内置当前 node.exe 到 runtime/（隐含 --offline，目标机无需装 Node）
  --no-db             不打包 server/data/app.db（全新库上线，首启自动建库）
  --update            升级包：只带服务端代码、部署脚本与 web/dist 产物（不含 Caddy、web/src、web/public），供服务器部署管理器覆盖升级
  --manifest          生成逐文件 SHA256SUMS.txt（包内）
  --allow-running     跳过端口占用检测与 WAL 收尾（仅供测试，数据可能不完整）
  --out <dir>         输出目录（默认 dist-portable/）
  --backend <name>    强制压缩后端：auto | powershell | tar | nodezip
  --help              显示本帮助`);
}

/* ------------------------------------------------------------------ *
 * 通用工具
 * ------------------------------------------------------------------ */

/** 时间戳：YYYYMMDD-HHmmss */
function timestamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
    `-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  );
}

/** 人类可读文件大小 */
function humanSize(bytes) {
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

/** 把字符串转成 PowerShell 单引号字面量（内部单引号翻倍转义） */
function psQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

/** 流式计算文件 SHA256（node.exe 这类大文件也不吃内存） */
function sha256File(p) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(p, 'r');
  const buf = Buffer.allocUnsafe(1024 * 1024);
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

/** 当前提交短哈希，用于包名标识版本；非 git 环境返回 nogit */
function gitShortHash() {
  try {
    return (
      execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
        cwd: PROJECT_ROOT,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
        .toString()
        .trim() || 'nogit'
    );
  } catch {
    return 'nogit';
  }
}

/** 打包模式标识（进包名，一眼看出能否离线跑 / 是不是升级包） */
function modeTagOf(opts) {
  if (opts.update) return 'update';
  if (opts.withNode) return 'offline-node';
  if (opts.offline) return 'offline';
  return 'net';
}

/**
 * 生成部署清单 deploy-manifest.json（放在包根）。
 * 服务器上的「部署管理器」读它判断包类型、是否需要保护数据库，不靠人工猜测。
 * @param {object} opts
 * @param {{rel:string,size:number}[]} files 已收集的文件（不含本清单本身）
 */
function buildManifest(opts, files) {
  const dbFile = path.join(PROJECT_ROOT, 'server', 'data', 'app.db');
  let pkgVersion = '0.0.0';
  try {
    pkgVersion = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8')).version || pkgVersion;
  } catch {
    /* ignore */
  }
  return {
    schemaVersion: 1,
    /** 更新包规范版本（docs/UPDATE-PACKAGE-SPEC.md） */
    updateSpecVersion: 1,
    target: 'aisite',
    product: 'psych-medrecord-assistant',
    /** update=只换代码；full=整包（可能含数据库/依赖/运行时） */
    packageType: opts.update ? 'update' : 'full',
    packageMode: modeTagOf(opts),
    version: pkgVersion,
    containsDatabase: Boolean(!opts.noDb && fs.existsSync(dbFile)),
    containsDeps: Boolean(opts.offline),
    containsRuntime: Boolean(opts.withNode),
    withTests: Boolean(opts.withTests),
    gitShort: gitShortHash(),
    builtAt: new Date().toISOString(),
    builtBy: {
      node: process.versions.node,
      abi: process.versions.modules,
      platform: process.platform,
    },
    sourceEntryCount: files.length,
    sourceTotalBytes: files.reduce((s, f) => s + f.size, 0),
    /** 部署器会跳过这些路径（患者数据 / 密钥 / 日志 / 备份），任何选项都不得绕过 */
    protectedPaths: ['server/.env', 'server/data/', 'server/uploads/', 'logs/', '.run/', '.deploy/'],
    /** 现场可能改过的院内接口配置：默认保留服务器版本，包内新版另存为 *.incoming */
    configKeepLocal: [
      'server/src/config/lab-page.http.json',
      'server/src/config/lab-page.selectors.json',
    ],
    notes: opts.update
      ? '升级包：不含数据库、依赖、Node 运行时，用于覆盖代码与页面产物。'
      : '完整包：可能含数据库/依赖/运行时，首次部署用；升级请用 --update 包。',
  };
}

/**
 * 更新包发布说明（RELEASE-NOTES.md）：
 * - 若仓库根已有 RELEASE-NOTES.md，随文件收集一起打进包；
 * - 否则生成一个带 git/生成时间的模板，避免升级包缺规范要求的发布说明。
 * @param {{update:boolean}} opts
 */
function buildReleaseNotesTemplate(opts) {
  let lastCommit = '';
  try {
    lastCommit = execFileSync('git', ['log', '-1', '--format=%h %s'], {
      cwd: PROJECT_ROOT,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim();
  } catch {
    lastCommit = 'nogit';
  }
  return `# 更新包发布说明

- 包类型：${opts.update ? 'AIsite 升级包（--update）' : '完整包'}
- 生成时间：${new Date().toISOString()}
- 提交：${lastCommit || 'nogit'}
- 规范：docs/UPDATE-PACKAGE-SPEC.md（updateSpecVersion=1）

## 主要变更

- （发布前请补充用户可感知的变更；建议按模块列点）

## 数据库/配置

- 无（升级包默认不包含数据库与 .env）

## 回滚

- 更新中心任务详情可回滚；或使用 .deploy/backups 下的备份。
`;
}


/* ------------------------------------------------------------------ *
 * 文件清单收集（相对项目根，统一使用 '/' 作为分隔符）
 * ------------------------------------------------------------------ */

/**
 * 目录是否应被整体跳过（连同其下所有内容）。
 * @param {string} rel 相对项目根的路径，分隔符已归一为 '/'
 * @param {{withDocs:boolean, withTests:boolean}} opts
 */
function shouldSkipDir(rel, opts) {
  const parts = rel.split('/');
  const name = parts[parts.length - 1];

  // 升级包只替换运行时需要的代码与构建产物：
  // - tools/caddy 是约 50MB 的独立代理可执行文件，不属于代码更新内容，现场已有 Caddy 不需要每次覆盖；
  // - web/src、web/public 是前端源码/静态源文件，运行时只需 web/dist；构建机打包时已包含编译产物。
  if (opts.update) {
    if (rel === 'tools/caddy') return true;
    if (rel === 'web/src' || rel === 'web/public') return true;
  }

  // server/node_modules：离线包需要完整遍历其子树（否则通用规则会把每个依赖包都跳过）。
  // 排除项仅限测试/验收专用的大包，以及 .bin/.cache 这类元数据目录。
  if (rel === 'server/node_modules' || rel.startsWith('server/node_modules/')) {
    if (!opts.offline) return true;
    if (name === 'playwright' || name === 'playwright-core' || name === '.cache') return true;
    if (name.startsWith('.')) return true;
    return false;
  }
  // 其余任意层级的 node_modules 一律排除
  if (parts.includes('node_modules')) return true;
  // 隐藏目录（.git/.run/.workbuddy/.idea/.vscode/.cache/.npm 等）一律排除
  if (name.startsWith('.')) return true;
  // 运行时产物
  if (name === 'logs') return true;
  if (name === 'uploads') return true;
  if (rel === 'server/data/backup') return true;
  // 嵌套的 QA 冻结库目录（含 _qa-frozen.db）
  if (rel === 'server/server') return true;
  // 本脚本的输出目录，避免二次打包
  if (rel === 'dist-portable') return true;
  // 一键启动包的 staging / zip 产物（含数百 MB 解压文件），不进入任何升级包
  if (rel === 'dist-oneclick') return true;
  // 根层级的 dist/build（注意：web/dist 不在其列，需保留）
  if ((rel === 'dist' || rel === 'build') && parts.length === 1) return true;
  // 探测脚本输出目录（可能含页面 DOM / 网络样本等敏感信息）
  if (rel === 'server/src/scripts/probe-output') return true;
  // 文档：截图目录始终排除；其余 docs 文件由 shouldSkipFile 按规则处理
  if (rel === 'docs/screenshots') return true;
  // 测试：默认排除，--with-tests 时保留
  if (rel === 'server/tests' && !opts.withTests) return true;
  if (rel === 'web/e2e' && !opts.withTests) return true;
  return false;
}

/**
 * 文件是否应被排除。
 * @param {string} rel 相对项目根的路径
 * @param {{withDocs:boolean, withTests:boolean}} opts
 */
function shouldSkipFile(rel, opts) {
  // 离线包内的第三方依赖原样保留：下面的排除规则针对的是项目自身的产物与密钥
  // （.log / .env / *.db），套用到 node_modules 会误删依赖自带的运行时文件。
  if (opts.offline && rel.startsWith('server/node_modules/')) return false;

  const name = rel.split('/').pop();
  // 真实密钥文件（.env.example 不受影响，名称不精确匹配 .env）
  if (name === '.env') return true;
  // QA 临时脚本
  if (name.startsWith('.qa-')) return true;
  // SQLite WAL/回滚侧车文件
  if (/\.db-(wal|shm|journal)$/i.test(name)) return true;
  // 其它 SQLite 库文件：仅保留 server/data/app.db（--no-db 时连它也不带，用于全新库上线）
  if (/\.(db|sqlite|sqlite3)$/i.test(name)) {
    if (rel === 'server/data/app.db') return Boolean(opts.noDb);
    return true;
  }
  // 日志文件
  if (/\.log$/i.test(name)) return true;
  // 文档：默认只保留 docs/DEPLOY-PORTABLE.md（目标机部署说明），其余需 --with-docs
  if (rel.startsWith('docs/') && !opts.withDocs && name !== 'DEPLOY-PORTABLE.md') {
    return true;
  }
  return false;
}

/**
 * 递归收集需要打包的文件。
 * @returns {{absPath:string, rel:string, size:number}[]}
 */
function collectFiles(opts) {
  const out = [];
  const walk = (dir, rel) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const ent of entries) {
      const abs = path.join(dir, ent.name);
      const childRel = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        if (shouldSkipDir(childRel, opts)) continue;
        walk(abs, childRel);
      } else if (ent.isFile()) {
        if (shouldSkipFile(childRel, opts)) continue;
        let size = 0;
        try {
          size = fs.statSync(abs).size;
        } catch {
          /* 读取失败则按 0 处理，后续 copy 时再报错 */
        }
        out.push({ absPath: abs, rel: childRel, size });
      }
    }
  };
  walk(PROJECT_ROOT, '');
  return out;
}

/* ------------------------------------------------------------------ *
 * 压缩后端
 * ------------------------------------------------------------------ */

/**
 * 把文件清单复制到 staging 目录（保持相对结构），供 PowerShell / tar 后端使用。
 */
function stageFiles(files, stagingDir) {
  for (const f of files) {
    const dest = path.join(stagingDir, ...f.rel.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(f.absPath, dest);
  }
}

/**
 * 方案 A：PowerShell 调用 .NET ZipFile.CreateFromDirectory（Windows 自带，零依赖）。
 * 通过 -EncodedCommand（base64 UTF-16LE）传脚本，彻底规避引号/空格问题。
 */
async function tryPowerShell(stagingDir, outPath) {
  if (process.platform !== 'win32') return false;
  const script = [
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    `$src = ${psQuote(stagingDir)}`,
    `$dst = ${psQuote(outPath)}`,
    'if (Test-Path -LiteralPath $dst) { Remove-Item -LiteralPath $dst -Force }',
    '[System.IO.Compression.ZipFile]::CreateFromDirectory($src, $dst, [System.IO.Compression.CompressionLevel]::Optimal, $false)',
  ].join('\n');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const res = await runCapture(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    PROJECT_ROOT,
    false,
  );
  if (res.code === 0 && fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
    return true;
  }
  if (res.code !== 0) {
    const tail = (res.stderr || res.stdout || '').trim().split(/\r?\n/).slice(-3).join(' / ');
    console.warn(`  ! PowerShell 压缩失败（${tail || '未知原因'}）`);
  }
  return false;
}

/**
 * 方案 B：tar（Windows 10+ 自带 bsdtar；类 Unix 自带 GNU tar/bsdtar）。
 * bsdtar 可直接产出 zip；GNU tar 退化为 .tar.gz。
 * @returns {Promise<{path:string, backend:string}|null>}
 */
async function tryTar(stagingDir, outZipPath) {
  const probe = await runCapture('tar', ['--version'], PROJECT_ROOT, false);
  if (probe.code !== 0) return null;
  const isBsd = /bsdtar|libarchive/i.test(`${probe.stdout}\n${probe.stderr}`);
  const top = fs.readdirSync(stagingDir).sort();

  if (isBsd) {
    const r = await runCapture(
      'tar',
      ['-a', '-c', '-f', outZipPath, '-C', stagingDir, ...top],
      PROJECT_ROOT,
      false,
    );
    if (r.code === 0 && fs.existsSync(outZipPath) && fs.statSync(outZipPath).size > 0) {
      return { path: outZipPath, backend: 'tar (bsdtar) -> .zip' };
    }
    const tail = (r.stderr || '').trim().split(/\r?\n/).slice(-3).join(' / ');
    console.warn(`  ! tar(zip) 失败（${tail || '未知原因'}）`);
  }

  const tarPath = outZipPath.replace(/\.zip$/i, '.tar');
  const tgz = outZipPath.replace(/\.zip$/i, '.tar.gz');
  // 先生成未压缩 tar（纯 tar 写出，不依赖外部 gzip），再用 Node zlib 压缩为 .tar.gz，
  // 规避 GNU tar 在 PATH 缺少 gzip 时（如 Git Bash 环境）的 "Broken pipe" 问题。
  // --force-local：避免 GNU tar 把 "C:/..." 中的冒号误判为远程主机；路径统一转正斜杠更稳。
  const toPosix = (p) => p.split(path.sep).join('/');
  const r2 = await runCapture(
    'tar',
    ['--force-local', '-cf', toPosix(tarPath), '-C', toPosix(stagingDir), ...top],
    PROJECT_ROOT,
    false,
  );
  if (r2.code === 0 && fs.existsSync(tarPath)) {
    const raw = fs.readFileSync(tarPath);
    fs.writeFileSync(tgz, zlib.gzipSync(raw, { level: 9 }));
    fs.rmSync(tarPath, { force: true });
    return { path: tgz, backend: 'tar -> .tar.gz' };
  }
  const tail = (r2.stderr || '').trim().split(/\r?\n/).slice(-3).join(' / ');
  console.warn(`  ! tar(gz) 失败（${tail || '未知原因'}）`);
  return null;
}

/* ---------------- 纯 Node 内置 zip 写入器（方案 C 兜底） ---------------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** 把 JS Date 转成 zip 需要的 DOS 时间/日期 */
function dosDateTime(mtime) {
  const d = new Date(mtime);
  const year = Math.max(d.getFullYear(), 1980);
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

/** 生成完整 zip 文件（local file header + central directory + EOCD） */
function writeNodeZip(files, outPath) {
  const u16 = (v) => {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16LE(v & 0xffff, 0);
    return b;
  };
  const u32 = (v) => {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32LE(v >>> 0, 0);
    return b;
  };

  const chunks = [];
  const central = [];
  let offset = 0;

  for (const f of files) {
    const data = fs.readFileSync(f.absPath);
    const nameBuf = Buffer.from(f.rel, 'utf8');
    const crc = crc32(data);
    let method = 8;
    let comp = zlib.deflateRawSync(data, { level: 9 });
    if (comp.length >= data.length) {
      method = 0;
      comp = data;
    }
    const { time, date } = dosDateTime(fs.statSync(f.absPath).mtime);

    const local = Buffer.concat([
      u32(0x04034b50), // local file header signature
      u16(20), // version needed to extract
      u16(0x0800), // general purpose flag：UTF-8 文件名
      u16(method),
      u16(time),
      u16(date),
      u32(crc),
      u32(comp.length),
      u32(data.length),
      u16(nameBuf.length),
      u16(0), // extra length
      nameBuf,
      comp,
    ]);
    chunks.push(local);

    const centralEntry = Buffer.concat([
      u32(0x02014b50), // central directory file header signature
      u16(0x0014), // version made by（20, DOS/FAT）
      u16(20), // version needed to extract
      u16(0x0800), // general purpose flag
      u16(method),
      u16(time),
      u16(date),
      u32(crc),
      u32(comp.length),
      u32(data.length),
      u16(nameBuf.length),
      u16(0), // extra length
      u16(0), // comment length
      u16(0), // disk number start
      u16(0), // internal file attributes
      u32(0), // external file attributes
      u32(offset), // relative offset of local header
      nameBuf,
    ]);
    central.push(centralEntry);
    offset += local.length;
  }

  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.concat([
    u32(0x06054b50), // end of central directory signature
    u16(0), // number of this disk
    u16(0), // disk with central directory
    u16(files.length),
    u16(files.length),
    u32(centralBuf.length),
    u32(offset),
    u16(0), // comment length
  ]);

  fs.writeFileSync(outPath, Buffer.concat([...chunks, centralBuf, eocd]));
}

/* ------------------------------------------------------------------ *
 * 压缩编排（按优先级回退）
 * ------------------------------------------------------------------ */

/**
 * @returns {Promise<{path:string, backend:string}>}
 */
async function compress(files, stagingDir, outZipPath, forcedBackend) {
  const backend = forcedBackend || 'auto';

  if (backend === 'powershell') {
    if (await tryPowerShell(stagingDir, outZipPath)) {
      return { path: outZipPath, backend: 'PowerShell Compress-Archive (.zip)' };
    }
    throw new Error('PowerShell 压缩失败，且未启用回退（--backend powershell）');
  }
  if (backend === 'tar') {
    const r = await tryTar(stagingDir, outZipPath);
    if (r) return r;
    throw new Error('tar 压缩失败，且未启用回退（--backend tar）');
  }
  if (backend === 'nodezip') {
    writeNodeZip(files, outZipPath);
    return { path: outZipPath, backend: 'Node 内置 zip (zlib deflate)' };
  }

  // auto：PowerShell → tar → 纯 Node
  if (process.platform === 'win32') {
    if (await tryPowerShell(stagingDir, outZipPath)) {
      return { path: outZipPath, backend: 'PowerShell Compress-Archive (.zip)' };
    }
    console.warn('  ! PowerShell 不可用或失败，回退到 tar ...');
  }
  const t = await tryTar(stagingDir, outZipPath);
  if (t) return t;
  console.warn('  ! tar 不可用或失败，回退到纯 Node 内置 zip ...');
  writeNodeZip(files, outZipPath);
  return { path: outZipPath, backend: 'Node 内置 zip (zlib deflate)' };
}

/* ------------------------------------------------------------------ *
 * 汇总打印
 * ------------------------------------------------------------------ */

function printSummary(files, opts, distExists) {
  const totalSize = files.reduce((s, f) => s + f.size, 0);
  console.log('');
  console.log('【包含内容】');
  console.log(`  - 根目录：package.json / package-lock.json / .env.example / .gitignore / LICENSE / README.md`);
  console.log('  - 启动脚本：start.bat / stop.bat / dev.bat / start-background.bat / install-autostart.bat / uninstall-autostart.bat');
  console.log('  - scripts/（全部 .mjs / .ps1 / .vbs 与 lib/）');
  console.log('  - server/：package.json / package-lock.json / .env.example / src/ / vendor/（内置 better-sqlite3 二进制）');
  if (opts.offline) {
    console.log('  - server/node_modules/（离线运行依赖，已排除 playwright/playwright-core，目标机无需 npm install）');
  } else {
    console.log('  - 不含 node_modules：目标机首次启动需联网执行 npm install');
  }
  if (opts.withNode) console.log('  - runtime/node.exe（内置 Node 运行时，目标机无需安装 Node.js）');
  if (opts.update) {
    console.log('  - 【升级包】只含服务端代码、部署脚本与 web/dist 页面产物；不含 server/data、node_modules、runtime/');
    console.log('  - 【升级包不含】tools/caddy（大型独立可执行文件）、web/src、web/public（源码/静态源文件）');
  } else if (opts.noDb) {
    console.log('  - 【不含】server/data/app.db（--no-db：目标机首次启动自动建库并创建 admin 账号）');
  } else {
    console.log('  - server/data/app.db（原机数据完整迁移）');
  }
  console.log('  - deploy-manifest.json（部署清单：包类型 / 是否含库 / 提交号，供部署管理器识别）');
  if (opts.manifest) console.log('  - SHA256SUMS.txt（逐文件校验清单）');
  if (opts.update) {
    console.log('  - web/：dist/ 构建产物（以及 package.json 等元数据；不含 src/、public/ 源码）');
  } else {
    console.log('  - web/：package.json / src/ / public/ / index.html / 构建配置');
  }
  if (distExists) console.log('  - web/dist/（已存在，一并打包，目标机可离线启动前端）');
  console.log('  - docs/DEPLOY-PORTABLE.md（目标机部署说明，始终附带）');
  if (opts.withDocs) console.log('  - docs/ 其余 *.md（--with-docs）');
  if (opts.withTests) console.log('  - server/tests/ 与 web/e2e/（--with-tests）');
  console.log(`  合计 ${files.length} 个条目，约 ${humanSize(totalSize)}（未压缩）。`);
  console.log('');
  console.log('【明确排除】');
  console.log('  - 所有 node_modules/（--offline 时只保留 server/node_modules）、logs/、.run/、uploads/');
  console.log('  - server/.env（真密钥）、server/data/backup/、server/server/（QA 冻结库）、server/src/scripts/probe-output/');
  console.log('  - *.db-wal / *.db-shm、.qa-* 文件、.git/');
  if (!opts.withDocs) console.log('  - docs/ 其余 *.md（如需全部文档加 --with-docs）');
  if (!opts.withTests) console.log('  - server/tests/、web/e2e/（如需测试加 --with-tests）');
}

function printDeploySteps(pkgPath, opts = {}) {
  const pkgName = path.basename(pkgPath);
  const offline = Boolean(opts.offline);
  console.log('');
  if (opts.update) {
    console.log('【升级包部署（推荐配合服务器上的部署管理器）】');
    console.log(`  1. 把 ${pkgName}（及同名 .sha256）复制到服务器（网盘中转即可，无需解压）。`);
    console.log('  2. 服务器上双击 deploy-manager.bat，浏览器里：选现有服务目录 → 上传本包 → 开始部署。');
    console.log('     部署器会自动：停服 → 备份数据库/.env → 覆盖代码 → 启动 → 健康检查（失败自动回滚）。');
    console.log('     server/data（患者数据/账号/API Key）、server/.env、uploads、logs 永远不会被改动。');
    console.log('  3. 无部署管理器时也可手工升级：停服 → 解压覆盖（不要覆盖 server/data 与 server/.env）→ 启动。');
    return;
  }
  console.log('【目标机部署步骤】');
  console.log(`  1. 将 ${pkgName}（及同名 .sha256）复制到目标 Windows 服务器并解压。`);
  if (offline) {
    console.log('     校验完整性（可选）：certutil -hashfile <包名> SHA256，与 .sha256 文件内容比对。');
  }
  console.log('  2. 复制 .env.example 为 server/.env，并填写：');
  console.log('       - JWT_SECRET：务必改为新的强随机串（不要沿用样例值）');
  console.log('       - DEEPSEEK_API_KEY：填写你自己的密钥');
  console.log('       - RIS_BASE_URL / LAB_PAGE_URL 等院内地址按新环境修改');
  if (opts.noDb) console.log('       - INIT_ADMIN_PASSWORD：首次建库使用，建好后请立即改密');
  if (offline) {
    console.log('  3. 双击 start.bat —— 无需联网、无需 npm（依赖与前端产物已随包携带）。');
    if (opts.withNode) {
      console.log('     包内已含 runtime\\node.exe，目标机无需安装 Node.js。');
    } else {
      console.log('     ⚠ 目标机需已安装 Node.js 22 或 24（ABI 127/137；Node 20 的 ABI 115 无内置二进制）。');
    }
  } else {
    console.log('  3. 双击 start.bat（首次自动装依赖 → 建库 → 构建前端 → 启动）——需目标机可联网访问 npm。');
  }
  console.log('  4. 浏览器访问 http://localhost:3001，用 server/.env 中设置的初始管理员账号和密码登录后立即改密。');
  console.log('  5. 后台运行：start-background.bat；开机自启（服务器建议）：');
  console.log('     管理员身份执行  install-autostart.bat --boot  （SYSTEM 身份、开机即起、无需登录）。');
  console.log('     停止服务：stop.bat。');
  console.log('');
  console.log('【日常小版本更新】推荐用「升级包 + 服务器部署管理器」（永不触碰现场数据）：');
  console.log('  开发机：node scripts/pack-portable.mjs --update --manifest');
  console.log('  服务器：双击 deploy-manager.bat → 选现有服务目录 → 上传升级包 → 一键部署');
  console.log('  （详见 docs/DEPLOY-PORTABLE.md 第 6 章；也可手工解压覆盖，但务必不要覆盖 server/data 与 server/.env）');
}

/* ------------------------------------------------------------------ *
 * 主流程
 * ------------------------------------------------------------------ */

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  console.log('===== 可移植部署打包 =====');
  console.log(`项目根目录：${PROJECT_ROOT}`);
  console.log(`输出目录（相对项目根）：${opts.outDir}`);
  console.log(`压缩后端：${opts.backend === 'auto' ? 'auto（PowerShell → tar → Node zip）' : opts.backend}`);
  console.log(
    `打包模式：${modeTagOf(opts)}` +
      (opts.update
        ? '（升级包：只带代码与页面产物，不含数据库/依赖/运行时，供部署管理器覆盖升级）'
        : opts.offline
          ? '（离线包：含运行依赖，目标机零联网、无需 npm install）'
          : '（联网包：目标机首次启动需 npm install）'),
  );

  // 离线包/升级包都依赖已构建的前端产物：目标机可能没有 npm，无法现场构建
  if ((opts.offline || opts.update) && !fs.existsSync(path.join(PROJECT_ROOT, 'web', 'dist', 'index.html'))) {
    console.error('');
    console.error('X 该模式要求前端产物已构建（web/dist/index.html 不存在）。');
    console.error('  请先执行：npm --prefix web run build');
    process.exitCode = 1;
    return;
  }
  // 离线包没有依赖就打不出可运行环境，提前拦住比目标机上失败更省事
  if (opts.offline && !fs.existsSync(path.join(PROJECT_ROOT, 'server', 'node_modules'))) {
    console.error('');
    console.error('X 离线包要求 server/node_modules 已安装（当前不存在）。');
    console.error('  请先执行：npm --prefix server install --ignore-scripts');
    process.exitCode = 1;
    return;
  }

  // 1) 端口占用检测：仅当包内要带数据库时才需要（服务运行中 WAL 无法安全收尾）。
  //    升级包（--no-db/--update）不碰数据库，服务在跑也能打包，避免不必要的停机。
  const needDb = !opts.noDb;
  if (needDb && !opts.allowRunning) {
    if (await isPortInUse(APP_PORT)) {
      console.error('');
      console.error(`X 端口 ${APP_PORT} 正被占用（后端服务可能正在运行）。`);
      console.error('  为避免打包出数据不完整的数据库，已中止打包。');
      console.error('  请先双击 stop.bat 停止服务，再重新执行：node scripts/pack-portable.mjs');
      console.error('  如确需在服务运行中打包（数据可能不完整，不推荐），可加 --allow-running。');
      process.exitCode = 1;
      return;
    }
  }

  // 2) 收尾 SQLite WAL：把 -wal/-shm 合并进 app.db 主库（同样只在带库时做）
  let checkpointNote = '';
  if (!needDb) {
    checkpointNote = '本次不打数据库（--no-db/--update），跳过端口检测与 WAL 收尾。';
  } else if (opts.allowRunning) {
    checkpointNote = '已跳过端口检测与 WAL 收尾（--allow-running，数据可能不完整）。';
  } else {
    const r = await checkpointDatabase();
    if (r.hadSidecars) {
      if (r.cleaned) {
        checkpointNote = '已收尾 SQLite WAL 侧车文件（-wal/-shm 已合并进 app.db）。';
      } else {
        console.error('');
        console.error(`X SQLite WAL 收尾失败：${r.reason || '未知原因'}`);
        console.error('  为避免打包出数据不完整的数据库，本次打包已中止。请先停止服务后重试。');
        process.exitCode = 1;
        return;
      }
    } else {
      checkpointNote = '未发现 WAL 侧车文件，跳过收尾。';
    }
  }
  console.log(`V ${checkpointNote}`);

  // 3) 收集文件
  const files = collectFiles(opts);
  if (files.length === 0) {
    console.error('X 未收集到任何可打包文件，请检查项目结构。');
    process.exitCode = 1;
    return;
  }

  // 3.1) --with-node：把「当前正在运行的 node.exe」放进 runtime/
  //      用 process.execPath 而不是写死 Program Files：内置运行时与原生模块 ABI 天然一致，
  //      目标机无论装没装 Node 都能跑，也不会因为系统 Node 版本不同而 ERR_DLOPEN_FAILED。
  if (opts.withNode) {
    const nodeSrc = process.execPath;
    if (!fs.existsSync(nodeSrc)) {
      console.error(`X 找不到当前 node.exe（${nodeSrc}），无法内置运行时。`);
      process.exitCode = 1;
      return;
    }
    files.push({ absPath: nodeSrc, rel: 'runtime/node.exe', size: fs.statSync(nodeSrc).size });
    console.log(`V 已内置运行时：${nodeSrc}（Node v${process.versions.node} / ABI ${process.versions.modules}）`);
  }

  // 3.1b) 更新包规范要求根目录带 RELEASE-NOTES.md；仓库根若已有则使用，
  //       否则生成带 git/生成时间的模板（发布前应补充主要变更）。
  let releaseNotesTmp = null;
  if (!files.some((f) => f.rel === 'RELEASE-NOTES.md')) {
    releaseNotesTmp = path.join(os.tmpdir(), `psych-release-notes-${Date.now()}.md`);
    fs.writeFileSync(releaseNotesTmp, buildReleaseNotesTemplate(opts), 'utf8');
    files.push({ absPath: releaseNotesTmp, rel: 'RELEASE-NOTES.md', size: fs.statSync(releaseNotesTmp).size });
    console.log('V 已生成 RELEASE-NOTES.md 模板（请在发布前补充主要变更）。');
  }

  // 3.2) 部署清单：始终生成（部署管理器靠它识别包类型与受保护路径）
  const manifestObj = buildManifest(opts, files);
  const manifestTmp = path.join(os.tmpdir(), `psych-deploy-manifest-${Date.now()}.json`);
  fs.writeFileSync(manifestTmp, `${JSON.stringify(manifestObj, null, 2)}\n`, 'utf8');
  files.push({
    absPath: manifestTmp,
    rel: 'deploy-manifest.json',
    size: fs.statSync(manifestTmp).size,
  });
  console.log(
    `V 已生成部署清单：类型 ${manifestObj.packageType} / 含数据库 ${manifestObj.containsDatabase ? '是' : '否'} / ` +
      `含依赖 ${manifestObj.containsDeps ? '是' : '否'} / 提交 ${manifestObj.gitShort}`,
  );

  // 3.3) --manifest：逐文件 SHA256（不含清单自身），用于核对单个文件是否损坏
  let manifestListTmp = null;
  if (opts.manifest) {
    manifestListTmp = path.join(os.tmpdir(), `psych-manifest-${Date.now()}.txt`);
    const lines = files.map((f) => `${sha256File(f.absPath)}  ${f.rel}`);
    fs.writeFileSync(manifestListTmp, `${lines.join('\n')}\n`, 'utf8');
    files.push({
      absPath: manifestListTmp,
      rel: 'SHA256SUMS.txt',
      size: fs.statSync(manifestListTmp).size,
    });
    console.log(`V 已生成逐文件校验清单（${lines.length} 项）。`);
  }

  const distExists = fs.existsSync(path.join(PROJECT_ROOT, 'web', 'dist'));
  const totalRaw = files.reduce((s, f) => s + f.size, 0);
  console.log(`V 已收集 ${files.length} 个条目（约 ${humanSize(totalRaw)}，含数据与源码）。`);

  // 4) 输出目录与文件名（包名带模式与提交号，便于识别与回滚）
  const outDirAbs = path.isAbsolute(opts.outDir)
    ? opts.outDir
    : path.join(PROJECT_ROOT, opts.outDir);
  fs.mkdirSync(outDirAbs, { recursive: true });
  const outZipPath = path.join(
    outDirAbs,
    `${PACK_PREFIX}-${modeTagOf(opts)}-${timestamp()}-${gitShortHash()}.zip`,
  );

  // 5) staging + 压缩 + 清理
  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'psych-pack-'));
  let result;
  try {
    stageFiles(files, stagingDir);
    result = await compress(files, stagingDir, outZipPath, opts.backend);
  } catch (err) {
    console.error(`X 打包失败：${err.message}`);
    process.exitCode = 1;
    return;
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    fs.rmSync(manifestTmp, { force: true });
    if (manifestListTmp) fs.rmSync(manifestListTmp, { force: true });
    if (releaseNotesTmp) fs.rmSync(releaseNotesTmp, { force: true });
  }

  // 6) 汇总输出
  const finalPath = result.path;
  let finalSize = 0;
  try {
    finalSize = fs.statSync(finalPath).size;
  } catch {
    finalSize = 0;
  }
  // 7) 整包 SHA256：网盘/中转拷贝后先核对，避免传坏了解压出一堆怪问题
  let pkgSha = '';
  try {
    pkgSha = sha256File(finalPath);
    fs.writeFileSync(`${finalPath}.sha256`, `${pkgSha}  ${path.basename(finalPath)}\n`, 'utf8');
  } catch {
    pkgSha = '';
  }

  printSummary(files, opts, distExists);
  console.log('');
  console.log('===== 打包完成 =====');
  console.log(`包路径：${finalPath}`);
  console.log(`包大小：${humanSize(finalSize)}`);
  console.log(`压缩后端：${result.backend}`);
  if (pkgSha) {
    console.log(`SHA256：${pkgSha}`);
    console.log(`校验文件：${path.basename(finalPath)}.sha256（与本包放在同一目录）`);
  }
  printDeploySteps(finalPath, opts);
}

main().catch((err) => {
  console.error('X 脚本执行异常：', err);
  process.exitCode = 1;
});
