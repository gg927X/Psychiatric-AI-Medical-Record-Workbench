/**
 * 生成构建信息（AIsite/build-info.json）：
 *  - version：取根 package.json 的 version（发布前用 npm version / 手工改均可）；
 *  - gitSha：当前 Git 短哈希，打包机/开发机都可追溯；无 Git 时 unknown；
 *  - buildTime：本次构建时间（ISO）。
 *
 * 前端 Vite build 与后端运行时都读这一份文件，避免前后端版本显示不一致。
 * 该文件是构建产物，不提交到仓库（见 .gitignore）。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'build-info.json');

function readPkg() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  } catch {
    return { name: 'psych-medrecord-assistant', version: '0.0.0' };
  }
}

function gitSha() {
  if (process.env.APP_GIT_SHA) return String(process.env.APP_GIT_SHA).trim();
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'unknown';
  }
}

const pkg = readPkg();
const info = {
  name: pkg.name || 'psych-medrecord-assistant',
  version: process.env.APP_VERSION || pkg.version || '0.0.0',
  gitSha: gitSha(),
  buildTime: process.env.APP_BUILD_TIME || new Date().toISOString(),
};

if (process.argv.includes('--show')) {
  console.log(JSON.stringify(info, null, 2));
} else {
  fs.writeFileSync(OUT, `${JSON.stringify(info, null, 2)}\n`, 'utf8');
  console.log(`build-info.json：v${info.version} · ${info.gitSha} · ${info.buildTime}`);
}
