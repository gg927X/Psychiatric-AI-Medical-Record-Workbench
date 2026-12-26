/**
 * Prompt 模板加载与构建器。
 * 职责：从 prompts/*.txt 加载 system+user 模板，渲染 {{变量}}，并按三层优先级覆盖：
 *      用户级 templateOverride（最高）> 全局管理员 system_prompts > 内置默认模板。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError, ErrorCode } from '../utils/errors.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROMPTS_DIR = __dirname;

/** 支持的模板 key → 文件名 */
const TEMPLATE_FILES = {
  'medical-record': 'medical-record.txt',
  'present-illness-rewrite': 'present-illness-rewrite.txt',
  'lab-interpret': 'lab-interpret.txt',
  'lab-summary': 'lab-summary.txt',
  'comprehensive-summary': 'comprehensive-summary.txt',
  'lab-trend': 'lab-trend.txt',
  'imaging-interpret': 'imaging-interpret.txt',
  'imaging-summary': 'imaging-summary.txt',
};

/** 模板缓存：key → { system, user, version } */
const cache = new Map();

/**
 * 解析模板文件（按 [SYS] / [USER] 分段；# version: 行提供版本号）。
 * @param {string} raw
 * @param {string} key
 * @returns {{ system: string, user: string, version: string }}
 */
function parseTemplateFile(raw, key) {
  const versionMatch = raw.match(/^\s*#\s*version\s*:\s*(.+)$/m);
  const version = versionMatch ? versionMatch[1].trim() : 'v1';

  const sections = {};
  const regex = /\[(SYS|USER)\]([\s\S]*?)(?=\n\[(?:SYS|USER)\]|$)/gi;
  let match = regex.exec(raw);
  while (match) {
    sections[match[1].toUpperCase()] = match[2].trim();
    match = regex.exec(raw);
  }

  if (!sections.SYS || !sections.USER) {
    throw new AppError(
      ErrorCode.INTERNAL_ERROR,
      `提示词模板 ${key} 格式错误：缺少 [SYS] 或 [USER] 段`,
      500,
    );
  }
  return { system: sections.SYS, user: sections.USER, version };
}

/**
 * 加载模板（带缓存）。
 * @param {string} key
 * @returns {{ system: string, user: string, version: string }}
 */
function loadTemplate(key) {
  if (cache.has(key)) return cache.get(key);
  const file = TEMPLATE_FILES[key];
  if (!file) {
    throw new AppError(ErrorCode.INTERNAL_ERROR, `未知的提示词模板类型：${key}`, 500);
  }
  const fullPath = path.join(PROMPTS_DIR, file);
  if (!fs.existsSync(fullPath)) {
    throw new AppError(ErrorCode.INTERNAL_ERROR, `提示词模板文件不存在：${fullPath}`, 500);
  }
  const parsed = parseTemplateFile(fs.readFileSync(fullPath, 'utf8'), key);
  cache.set(key, parsed);
  return parsed;
}

/**
 * 渲染 {{变量}} 占位符。缺失变量渲染为空字符串。
 * @param {string} template
 * @param {Record<string, unknown>} vars
 * @returns {string}
 */
function render(template, vars) {
  return template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, name) => {
    const value = vars[name];
    if (value === undefined || value === null) return '';
    return typeof value === 'string' ? value : JSON.stringify(value);
  });
}

/**
 * 从 override 中挑选适用于当前 key 的覆盖内容。
 * 支持两种形态：① 直接 {system,user}；② 以模板 key 为键的映射 { 'medical-record': {system,user} }。
 * @param {object} override
 * @param {string} key
 * @returns {{ system?: string, user?: string }|null}
 */
function pickOverride(override, key) {
  if (!override || typeof override !== 'object') return null;
  const byKey = override[key];
  if (byKey && typeof byKey === 'object') return byKey;
  if (typeof override.system === 'string' || typeof override.user === 'string') return override;
  return null;
}

/**
 * 获取某 key 的内置默认模板（供管理员「恢复默认 / 对照」展示）。
 * @param {string} key
 * @returns {{ system: string, user: string, version: string }}
 */
export function getBuiltin(key) {
  const base = loadTemplate(key);
  return { system: base.system, user: base.user, version: base.version };
}

/**
 * 构建提示词。
 * @param {'medical-record'|'present-illness-rewrite'|'lab-interpret'|'lab-summary'|'comprehensive-summary'|'lab-trend'|'imaging-interpret'|'imaging-summary'} key 模板类型
 * @param {Record<string, unknown>} [vars] 模板变量
 * @param {object} [override] 用户覆盖（gen_params.templateOverride，最高优先级）
 * @param {{system?:string, user?:string}|null} [globalOverride] 全局管理员覆盖（system_prompts，第二优先级）
 * @returns {{ system: string, user: string, templateVersion: string }}
 */
export function build(key, vars = {}, override = {}, globalOverride = null) {
  const base = loadTemplate(key);
  let { system, user, version } = base;
  let marker = '';

  // 第二层：全局管理员提示词（逐段覆盖，未覆盖段回落内置默认）
  if (globalOverride && typeof globalOverride === 'object') {
    const gsys = typeof globalOverride.system === 'string' ? globalOverride.system.trim() : '';
    const gusr = typeof globalOverride.user === 'string' ? globalOverride.user.trim() : '';
    let applied = false;
    if (gsys) {
      system = gsys;
      applied = true;
    }
    if (gusr) {
      user = gusr;
      applied = true;
    }
    if (applied) marker = '+global';
  }

  // 第一层（最高）：用户级 templateOverride，命中即盖过 global
  const ov = pickOverride(override, key);
  if (ov) {
    if (typeof ov.system === 'string' && ov.system.trim()) system = ov.system;
    if (typeof ov.user === 'string' && ov.user.trim()) user = ov.user;
    marker = '+user';
  }

  version = marker ? `${version}${marker}` : version;
  return {
    system: render(system, vars),
    user: render(user, vars),
    templateVersion: version,
  };
}

/** 清空模板缓存（测试用） */
export function clearPromptCache() {
  cache.clear();
}

export default { build, getBuiltin, clearPromptCache };
