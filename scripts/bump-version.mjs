/**
 * 版本号维护脚本：统一修改根 / server / web 三处 package.json 与锁文件根版本。
 *
 * 用法：
 *   node scripts/bump-version.mjs patch     # 1.0.0 -> 1.0.1
 *   node scripts/bump-version.mjs minor     # 1.0.0 -> 1.1.0
 *   node scripts/bump-version.mjs major     # 1.0.0 -> 2.0.0
 *   node scripts/bump-version.mjs 1.2.3     # 指定版本
 *
 * 改完后重新 `npm run build`，前端/后端/登录页/运行状态会自动显示新版本。
 * 注意：真正发版时还应补充 RELEASE-NOTES.md，再打更新包。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, data) {
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function nextVersion(current, arg) {
  if (/^\d+\.\d+\.\d+$/.test(arg)) return arg;
  const m = String(current).match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) throw new Error(`当前版本无法解析：${current}`);
  let [, major, minor, patch] = m.map(Number);
  if (arg === 'major') return `${major + 1}.0.0`;
  if (arg === 'minor') return `${major}.${minor + 1}.0`;
  if (arg === 'patch') return `${major}.${minor}.${patch + 1}`;
  throw new Error('参数只支持 patch / minor / major / 1.2.3');
}

const arg = process.argv[2] || '';
if (!arg) {
  const pkg = readJson(path.join(ROOT, 'package.json'));
  console.log(`当前版本：${pkg.version}`);
  console.log('用法：node scripts/bump-version.mjs patch|minor|major|1.2.3');
  process.exit(0);
}

const rootPkg = readJson(path.join(ROOT, 'package.json'));
const version = nextVersion(rootPkg.version, arg);
const targets = [
  path.join(ROOT, 'package.json'),
  path.join(ROOT, 'server', 'package.json'),
  path.join(ROOT, 'web', 'package.json'),
];
for (const file of targets) {
  if (!fs.existsSync(file)) continue;
  const pkg = readJson(file);
  pkg.version = version;
  writeJson(file, pkg);
}

// 锁文件里的根版本也同步，避免 npm ci 看到 package/lock 版本不一致
for (const file of [
  path.join(ROOT, 'package-lock.json'),
  path.join(ROOT, 'server', 'package-lock.json'),
  path.join(ROOT, 'web', 'package-lock.json'),
]) {
  if (!fs.existsSync(file)) continue;
  const lock = readJson(file);
  lock.version = version;
  if (lock.packages && lock.packages['']) lock.packages[''].version = version;
  writeJson(file, lock);
}

console.log(`版本已更新：${rootPkg.version} → ${version}`);
console.log('下一步：补充 RELEASE-NOTES.md，然后 npm run build');
