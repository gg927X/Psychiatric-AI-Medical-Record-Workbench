/**
 * 应用版本信息（前后端共用构建信息 AIsite/build-info.json）。
 *
 * 来源优先级：
 *  1) 环境变量 APP_VERSION / APP_GIT_SHA / APP_BUILD_TIME（容器/CI 可注入）；
 *  2) 项目根 build-info.json（web build / scripts/build-info.mjs 生成）；
 *  3) package.json version + git rev-parse 兜底。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../config/index.js';
import { getDb } from '../db/connection.js';

const BUILD_INFO_PATH = path.join(PROJECT_ROOT, 'build-info.json');

function readPackage() {
  try {
    return JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
  } catch {
    return { name: 'psych-medrecord-assistant', version: '0.0.0' };
  }
}

function readBuildInfo() {
  try {
    return JSON.parse(fs.readFileSync(BUILD_INFO_PATH, 'utf8'));
  } catch {
    return null;
  }
}

function gitSha() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: PROJECT_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

const pkg = readPackage();
const built = readBuildInfo();

export const APP_INFO = Object.freeze({
  name: pkg.name || 'psych-medrecord-assistant',
  version: String(process.env.APP_VERSION || built?.version || pkg.version || '0.0.0'),
  gitSha: String(process.env.APP_GIT_SHA || built?.gitSha || gitSha() || 'unknown'),
  buildTime: String(process.env.APP_BUILD_TIME || built?.buildTime || ''),
  node: process.version,
});

/** 当前数据库 schema 版本（启动时由 db/schemaVersion.js 写入 PRAGMA user_version） */
export function getSchemaVersion() {
  try {
    const v = getDb().pragma('user_version', { simple: true });
    return Number(v) || 0;
  } catch {
    return 0;
  }
}

/** 健康检查/运行状态/版本接口共用 */
export function getAppInfo() {
  return { ...APP_INFO, schemaVersion: getSchemaVersion() };
}

export default getAppInfo;
