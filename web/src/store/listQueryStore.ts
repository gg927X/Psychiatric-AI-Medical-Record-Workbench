/**
 * 列表查询条件（关键词 / 页码 / 每页条数）的跨页面持久化状态。
 *
 * 为什么需要：患者列表与「选择患者」两个页面的翻页控件都在**页面组件内部**，
 * 「查看详情」是路由跳转，列表页会被卸载，组件内的 useState 随之重置。
 * 于是用户在列表里选了「每页 20 条」、翻到第 3 页，看完详情退回来又变回「每页 10 条、第 1 页」，
 * 只能重新设置一遍——这正是用户反馈的问题。
 *
 * 解决方式：把查询条件提到 store 并写入 localStorage，
 * 既扛得住「进详情再退回」的路由来回，也扛得住刷新页面 / 重开浏览器。
 * 每页条数属于长期偏好，没有理由每次进来都回到 10。
 */
import { useCallback } from 'react';
import { create } from 'zustand';

/** 「每页条数」可选项，与 TablePagination 的 rowsPerPageOptions 共用一份，避免两处漂移 */
export const PAGE_SIZE_OPTIONS = [15, 20, 50];

/** 默认每页条数 */
export const DEFAULT_PAGE_SIZE = 15;

export interface ListQuery {
  /** 输入框里的关键词（尚未提交） */
  keyword: string;
  /** 已提交、真正参与查询的关键词 */
  searchTerm: string;
  /** 页码（MUI 语义，0 起） */
  page: number;
  /** 每页条数 */
  size: number;
}

/** 需要记住查询条件的列表：患者管理 / 选择患者（病历生成、检验分析共用） */
export type ListKey = 'patients' | 'patientPicker';

const STORAGE_KEY = 'psy.listQuery';

const DEFAULT_QUERY: ListQuery = {
  keyword: '',
  searchTerm: '',
  page: 0,
  size: DEFAULT_PAGE_SIZE,
};

/** 规范化：脏数据（手改 localStorage、旧版本字段缺失、size 不在可选项里）一律回落到默认值 */
function normalize(raw: unknown): ListQuery {
  const q = (raw || {}) as Partial<ListQuery>;
  const rawSize = Number(q.size);
  const rawPage = Number(q.page);
  return {
    keyword: typeof q.keyword === 'string' ? q.keyword : '',
    searchTerm: typeof q.searchTerm === 'string' ? q.searchTerm : '',
    page: Number.isFinite(rawPage) && rawPage > 0 ? Math.trunc(rawPage) : 0,
    size: PAGE_SIZE_OPTIONS.includes(rawSize) ? rawSize : DEFAULT_PAGE_SIZE,
  };
}

/** 读取全部列表的查询条件（容错：隐私模式 / 存储被禁用时返回空表） */
function load(): Record<string, ListQuery> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, ListQuery> = {};
    for (const [key, value] of Object.entries(parsed)) out[key] = normalize(value);
    return out;
  } catch {
    return {};
  }
}

/** 落盘（失败时退化为仅内存状态，不影响主流程） */
function persist(lists: Record<string, ListQuery>) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(lists));
  } catch {
    /* ignore */
  }
}

interface ListsState {
  lists: Record<string, ListQuery>;
  /** 合并更新某个列表的查询条件（会落盘） */
  patch: (key: ListKey, next: Partial<ListQuery>) => void;
  /** 把某个列表恢复为默认（关键词清空、回到第 1 页、每页 10 条） */
  reset: (key: ListKey) => void;
}

export const useListQueryStore = create<ListsState>((set) => ({
  lists: load(),

  patch: (key, next) =>
    set((state) => {
      const current = state.lists[key] ?? DEFAULT_QUERY;
      const merged = { ...state.lists, [key]: normalize({ ...current, ...next }) };
      persist(merged);
      return { lists: merged };
    }),

  reset: (key) =>
    set((state) => {
      const merged = { ...state.lists, [key]: DEFAULT_QUERY };
      persist(merged);
      return { lists: merged };
    }),
}));

/**
 * 读取某个列表的查询条件。
 * @returns `[query, update]`，`update` 只传要改的字段（其余保持不变并落盘）
 */
export function useListQuery(key: ListKey): readonly [ListQuery, (next: Partial<ListQuery>) => void] {
  const query = useListQueryStore((s) => s.lists[key] ?? DEFAULT_QUERY);
  const patch = useListQueryStore((s) => s.patch);
  const update = useCallback((next: Partial<ListQuery>) => patch(key, next), [key, patch]);
  return [query, update] as const;
}

export default useListQueryStore;
