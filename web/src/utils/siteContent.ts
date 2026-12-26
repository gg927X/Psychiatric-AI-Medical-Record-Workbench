/**
 * 站点内容载荷的「容错归一化」。
 *
 * 后端与前端并行开发，GET /contents/:kind 的 payload 在契约里是「与发布文件同构的 JSON」，
 * 但空数据、旧数据、手工改过的数据都可能不完整。页面不应因为一条脏数据整页崩掉：
 * 统一在这里转成编辑器能安全渲染的结构，异常条目直接丢弃或补默认值。
 */
import type { SiteNavItem, SiteSchedulePayload, SiteScheduleTab } from '../types';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

/** 导航载荷 → 列表（容忍 {items:[]} 或裸数组；item 字段缺失时补默认值） */
export function normalizeNavItems(payload: unknown): SiteNavItem[] {
  let raw: unknown[] = [];
  if (Array.isArray(payload)) {
    raw = payload;
  } else if (isRecord(payload) && Array.isArray(payload.items)) {
    raw = payload.items;
  }
  const items: SiteNavItem[] = [];
  raw.forEach((entry, index) => {
    if (!isRecord(entry)) return;
    const label = toText(entry.label).trim();
    if (!label) return;
    const item: SiteNavItem = {
      id: toText(entry.id).trim() || `nav-${index + 1}`,
      label,
    };
    const icon = toText(entry.icon).trim();
    if (icon) item.icon = icon;
    const url = toText(entry.url).trim();
    if (url) item.url = url;
    if (entry.default === true) item.default = true;
    items.push(item);
  });
  return items;
}

/** 滚动通知载荷 → 字符串数组（容忍 {messages:[]} 或裸数组；去空行） */
export function normalizeNoticeMessages(payload: unknown): string[] {
  let raw: unknown[] = [];
  if (Array.isArray(payload)) {
    raw = payload;
  } else if (isRecord(payload) && Array.isArray(payload.messages)) {
    raw = payload.messages;
  }
  return raw.map((entry) => toText(entry)).filter((text) => text.trim().length > 0);
}

/** 排班载荷 → {version, tabs}（容忍 {tabs:[]} 或裸数组；tab 字段缺失时补默认值） */
export function normalizeSchedule(payload: unknown): SiteSchedulePayload {
  // 线上 version 是缓存破坏标记，形如 '2026-11'；也兼容历史数字版本
  let version = '';
  let raw: unknown[] = [];
  if (Array.isArray(payload)) {
    raw = payload;
  } else if (isRecord(payload)) {
    const v = payload.version;
    if (typeof v === 'string') version = v.trim();
    else if (typeof v === 'number' && Number.isFinite(v)) version = String(v);
    if (Array.isArray(payload.tabs)) raw = payload.tabs;
  }
  const tabs: SiteScheduleTab[] = [];
  raw.forEach((entry, index) => {
    if (!isRecord(entry)) return;
    const title = toText(entry.title).trim();
    const src = toText(entry.src).trim();
    const id = toText(entry.id).trim() || `tab-${index + 1}`;
    if (!title && !src) return;
    tabs.push({ id, title, src });
  });
  return { version, tabs };
}

/** 解析分区 JSON 文本：返回 { ok, value?, error? }，供 JSON 编辑器实时校验 */
export function parseSectionJson(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (!trimmed) {
    return { ok: false, error: '内容不能为空（至少是一个 JSON 对象）' };
  }
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch (err) {
    return { ok: false, error: `JSON 格式错误：${(err as Error).message}` };
  }
  if (!isRecord(value)) {
    return { ok: false, error: '分区内容必须是一个 JSON 对象（{ ... }）' };
  }
  return { ok: true, value };
}
