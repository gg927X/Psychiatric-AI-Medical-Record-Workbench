/**
 * 站点内容载荷校验。
 *
 * 目标：只拦会把主页版式搞坏 / 带危险链接的输入，不做过度限制。
 * 全部返回「错误信息数组」，空数组 = 通过；路由层统一转 9004。
 */

const MAX_NAV_ITEMS = 30;
const MAX_NOTICES = 30;
const MAX_SECTION_BYTES = 200 * 1024;

/** 站内相对路径 / http(s) / 锚点：允许的去向 */
function isSafeUrl(value) {
  const v = String(value || '').trim();
  if (!v) return false;
  if (v.startsWith('/') || v.startsWith('./') || v.startsWith('../') || v.startsWith('#')) return true;
  return /^https?:\/\//i.test(v);
}

function isSafeIcon(value) {
  const v = String(value || '').trim();
  if (!v) return true;
  return v.startsWith('/') || v.startsWith('http://') || v.startsWith('https://');
}

/**
 * 导航配置：{ version?, items:[{id,label,icon?,url?,default?}] }
 * @param {*} payload
 * @returns {string[]}
 */
export function validateNavPayload(payload) {
  const errors = [];
  if (!payload || typeof payload !== 'object') return ['导航配置必须是对象'];
  const items = payload.items;
  if (!Array.isArray(items)) return ['items 必须是数组'];
  if (items.length === 0) return ['items 不能为空'];
  if (items.length > MAX_NAV_ITEMS) errors.push(`导航项最多 ${MAX_NAV_ITEMS} 个`);
  const seen = new Set();
  let defaults = 0;
  items.forEach((item, i) => {
    const where = `items[${i}]`;
    if (!item || typeof item !== 'object') {
      errors.push(`${where} 必须是对象`);
      return;
    }
    const id = String(item.id || '').trim();
    const label = String(item.label || '').trim();
    if (!/^[A-Za-z0-9_-]{1,16}$/.test(id)) errors.push(`${where}.id 非法（1-16 位字母数字下划线短横线）`);
    if (seen.has(id)) errors.push(`${where}.id 重复：${id}`);
    seen.add(id);
    if (!label) errors.push(`${where}.label 不能为空`);
    if (label.length > 20) errors.push(`${where}.label 最多 20 字`);
    if (item.icon && !isSafeIcon(item.icon)) errors.push(`${where}.icon 必须是站内路径或 http(s)`);
    if (item.url && !isSafeUrl(item.url)) errors.push(`${where}.url 必须是站内路径或 http(s)`);
    if (item.default === true) defaults += 1;
  });
  if (defaults > 1) errors.push('最多只能有一个默认打开的导航项');
  return errors;
}

/**
 * 滚动通知：{ version?, messages:[string] }
 * @param {*} payload
 * @returns {string[]}
 */
export function validateNoticesPayload(payload) {
  const errors = [];
  if (!payload || typeof payload !== 'object') return ['通知配置必须是对象'];
  const messages = payload.messages;
  if (!Array.isArray(messages)) return ['messages 必须是数组'];
  if (messages.length > MAX_NOTICES) errors.push(`通知条数最多 ${MAX_NOTICES} 条`);
  messages.forEach((m, i) => {
    if (typeof m !== 'string' || !m.trim()) errors.push(`messages[${i}] 必须是非空字符串`);
    else if (m.length > 300) errors.push(`messages[${i}] 最多 300 字`);
  });
  return errors;
}

/**
 * 排班：{ version, tabs:[{id,title,src}] }
 * @param {*} payload
 * @returns {string[]}
 */
export function validateSchedulePayload(payload) {
  const errors = [];
  if (!payload || typeof payload !== 'object') return ['排班配置必须是对象'];
  const tabs = payload.tabs;
  if (!Array.isArray(tabs) || tabs.length === 0) return ['tabs 必须是非空数组'];
  if (tabs.length > 8) errors.push('排班图最多 8 张');
  const seen = new Set();
  tabs.forEach((tab, i) => {
    const where = `tabs[${i}]`;
    const id = String((tab && tab.id) || '').trim();
    if (!/^[A-Za-z0-9_-]{1,16}$/.test(id)) errors.push(`${where}.id 非法`);
    if (seen.has(id)) errors.push(`${where}.id 重复：${id}`);
    seen.add(id);
    if (!String((tab && tab.title) || '').trim()) errors.push(`${where}.title 不能为空`);
    const src = String((tab && tab.src) || '').trim();
    if (!src.startsWith('/') || src.includes('..')) errors.push(`${where}.src 必须是站内绝对路径（以 / 开头）`);
  });
  if (!String(payload.version || '').trim()) errors.push('version 不能为空（换排班图后必须改，用于破缓存）');
  return errors;
}

/** 允许在后台编辑内容的分区（B12 排班走 schedule，B14 无内容） */
export const EDITABLE_SECTIONS = ['B0', 'B1', 'B2', 'B7', 'B8', 'B10', 'B13'];

/** 分区类型期望值（用于防呆，避免把一个分区的结构存到另一个 id） */
const SECTION_TYPES = {
  B0: 'guides',
  B1: 'standard',
  B2: 'standard',
  B7: 'standard',
  B8: 'iframe',
  B10: 'composite',
  B13: 'empty',
};

/**
 * 分区内容：与 content.js 的 SECTIONS[id] 同构（整对象替换）。
 * @param {string} key
 * @param {*} payload
 * @returns {string[]}
 */
export function validateSectionPayload(key, payload) {
  const errors = [];
  if (!EDITABLE_SECTIONS.includes(key)) return [`不支持编辑的分区：${key}`];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return ['分区内容必须是对象'];
  const text = JSON.stringify(payload);
  if (Buffer.byteLength(text, 'utf8') > MAX_SECTION_BYTES) errors.push('分区内容过大（> 200KB）');
  const expected = SECTION_TYPES[key];
  if (expected && payload.type && payload.type !== expected) {
    errors.push(`分区 ${key} 的 type 应为 ${expected}，当前为 ${payload.type}`);
  }
  if (key === 'B8' && !String(payload.src || '').trim()) errors.push('B8 必须提供 iframe 地址 src');
  if (key === 'B13' && payload.type !== 'empty') errors.push('B13 必须是 empty 类型');
  // 拒绝脚本注入（分区内容最终会 innerHTML 到主页）
  if (/<script[\s>]/i.test(text) || /\son\w+\s*=/i.test(text) || /javascript\s*:/i.test(text)) {
    errors.push('分区内容包含脚本/事件属性，已拒绝（请移除 script、on* 事件与 javascript: 链接）');
  }
  return errors;
}

export default {
  validateNavPayload,
  validateNoticesPayload,
  validateSchedulePayload,
  validateSectionPayload,
  EDITABLE_SECTIONS,
};
