/**
 * 内置病种进展模板元数据与文件读取（无数据库依赖）。
 *
 * 用途：
 *  - 供 seed.js 首次初始化时把 7 个内置模板写入 record_progression_templates；
 *  - 供 recordProgressionService 在「表不存在 / 无数据」时做内置兜底（单元测试直接 import 也不抛错）。
 *
 * 说明：prompts/progressions/*.txt 是业务草稿（由 Lead 维护、管理员可在后台编辑 DB 副本），
 *       本文件只读文件、不修改内容；读取结果进程内缓存。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError, ErrorCode } from '../utils/errors.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PROGRESSION_DIR = path.join(__dirname, 'progressions');

/**
 * 内置病种字典（顺序即后台列表顺序）。
 * - sortNo：列表展示顺序（generic 固定靠后）；
 * - priority：自动匹配顺序（数值越小越优先）——帕金森、痴呆必须排在抑郁/焦虑等共病词之前。
 */
export const BUILTIN_PROGRESSION_TEMPLATES = Object.freeze([
  {
    key: 'schizophrenia',
    label: '精神分裂症',
    sortNo: 10,
    priority: 30,
    keywords: ['精神分裂症', '精神分裂', '分裂症'],
  },
  {
    key: 'bipolar',
    label: '双相情感障碍',
    sortNo: 20,
    priority: 40,
    keywords: ['双相情感障碍', '双相障碍', '双相', '躁狂发作', '轻躁狂', '躁狂相'],
  },
  {
    key: 'depression',
    label: '抑郁障碍',
    sortNo: 30,
    priority: 50,
    keywords: ['抑郁障碍', '抑郁症', '抑郁发作', '复发性抑郁', '抑郁状态', '抑郁'],
  },
  {
    key: 'anxiety',
    label: '焦虑障碍',
    sortNo: 40,
    priority: 60,
    keywords: ['焦虑障碍', '焦虑症', '广泛性焦虑', '惊恐障碍', '惊恐发作', '焦虑'],
  },
  {
    key: 'dementia',
    label: '痴呆',
    sortNo: 50,
    priority: 20,
    keywords: ['痴呆', '阿尔茨海默病', '阿尔茨海默', '血管性痴呆', '路易体痴呆', '额颞叶痴呆', '认知障碍'],
  },
  {
    key: 'parkinson',
    label: '帕金森病',
    sortNo: 60,
    priority: 10,
    keywords: ['帕金森病', '帕金森综合征', '帕金森', '震颤麻痹'],
  },
  {
    key: 'generic',
    label: '通用病程模板',
    sortNo: 900,
    priority: 999,
    keywords: [],
  },
]);

/** 内置 key 集合 */
export const BUILTIN_PROGRESSION_KEYS = Object.freeze(
  BUILTIN_PROGRESSION_TEMPLATES.map((t) => t.key),
);

const BUILTIN_BY_KEY = new Map(BUILTIN_PROGRESSION_TEMPLATES.map((t) => [t.key, t]));

/** 内置模板正文缓存：key → string */
const textCache = new Map();

/**
 * 是否为内置模板 key。
 * @param {string} key
 * @returns {boolean}
 */
export function isBuiltinKey(key) {
  return BUILTIN_BY_KEY.has(String(key || '').trim());
}

/**
 * 取内置模板元数据。
 * @param {string} key
 * @returns {{key:string,label:string,sortNo:number,priority:number,keywords:string[]}|null}
 */
export function getBuiltinMeta(key) {
  return BUILTIN_BY_KEY.get(String(key || '').trim()) || null;
}

/**
 * 读取内置病种进展参考全文（prompts/progressions/<key>.txt，只读）。
 * @param {string} key
 * @returns {string}
 */
export function readBuiltinPrompt(key) {
  const k = String(key || '').trim();
  if (textCache.has(k)) return textCache.get(k);
  const file = path.join(PROGRESSION_DIR, `${k}.txt`);
  if (!fs.existsSync(file)) {
    throw new AppError(ErrorCode.INTERNAL_ERROR, `内置病种进展模板文件不存在：${file}`, 500);
  }
  const text = fs.readFileSync(file, 'utf8').trim();
  textCache.set(k, text);
  return text;
}

/**
 * 全部内置模板的后台条目形态（无 DB 时的兜底数据）。
 * @returns {Array<{key:string,label:string,keywords:string[],prompt:string,builtin:boolean,enabled:boolean,updatedAt:null}>}
 */
export function builtinAdminItems() {
  return BUILTIN_PROGRESSION_TEMPLATES.map((t) => ({
    key: t.key,
    label: t.label,
    keywords: [...t.keywords],
    prompt: readBuiltinPrompt(t.key),
    builtin: true,
    enabled: true,
    updatedAt: null,
  }));
}

export default {
  BUILTIN_PROGRESSION_TEMPLATES,
  BUILTIN_PROGRESSION_KEYS,
  PROGRESSION_DIR,
  isBuiltinKey,
  getBuiltinMeta,
  readBuiltinPrompt,
  builtinAdminItems,
};
