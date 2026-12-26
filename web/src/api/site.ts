/**
 * 统一后台「站点管理」接口封装（契约：docs/CONSOLE-DESIGN.md 第 5.1~5.4 节）。
 *
 * 说明：
 *  - 全部走 `client`（/api 基址、Cookie 鉴权、{code,message,data} 统一解包与错误 toast）；
 *  - 后端与前端并行开发，个别「列表型」返回可能是数组、也可能包一层 {items}/{list}，
 *    这里统一用 asList() 归一化，后端定稿后不用改页面；
 *  - 权限：admin|editor 可进（RequireSiteEditor 路由守卫 + 后端 requireSiteAccess 双保险），
 *    提示审核 / 删除 / 资源删除等管理员专属能力由后端 requireAdmin 再拦一层。
 */
import { del, get, post, put, upload } from './client';
import type { AxiosProgressEvent } from 'axios';
import type {
  SiteAssetUploadResult,
  SiteAssetsResponse,
  SiteContentDetail,
  SiteContentKind,
  SiteContentSummary,
  SiteContentsResponse,
  SiteDeployJob,
  SiteDeployJobDetail,
  SiteDeployMeta,
  SiteFeedbackListResponse,
  SiteFeedbackStatus,
  SiteMeta,
  SiteNoteDetail,
  SiteNoteHistoryItem,
  SiteNoteColor,
  SiteNoteReviewItem,
  SiteNoteSavePayload,
  SiteNotesList,
  SiteNoteTrashItem,
  SitePublishResult,
  SiteRelease,
  SiteStatus,
} from '../types';

/** 分区内容的合法 key（B12 排班走 schedule，B14 无内容；后端会随 /contents 一起返回） */
export const SITE_SECTION_KEYS = ['B0', 'B1', 'B2', 'B7', 'B8', 'B10', 'B13'] as const;

/** 资源目录白名单（与后端 assetService.ALLOWED_DIRS 保持一致） */
export const SITE_ASSET_DIRS = [
  'assets/img',
  'assets/images',
  'assets/cursors',
  'content',
  'media',
  'downloads',
] as const;

/**
 * 把「数组」或「{items:[]} / {list:[]}」统一成数组。
 * 契约只写了 data 的形状（部分接口未细化），这样后端两种风格都能用。
 */
function asList<T>(data: unknown): T[] {
  if (Array.isArray(data)) return data as T[];
  if (data && typeof data === 'object') {
    const obj = data as { items?: unknown; list?: unknown };
    if (Array.isArray(obj.items)) return obj.items as T[];
    if (Array.isArray(obj.list)) return obj.list as T[];
  }
  return [];
}

/** 站点内容（5.1） */
export const siteContentApi = {
  /** 站点根路径 / 备份目录 / 计数 / 最近发布 */
  meta(): Promise<SiteMeta> {
    return get<SiteMeta>('/site/meta');
  },

  /** 内容清单（编辑态摘要）+ 可编辑分区 key 列表 */
  contents(): Promise<SiteContentsResponse> {
    return get<SiteContentsResponse | SiteContentSummary[]>('/site/contents').then((data) => {
      if (Array.isArray(data)) return { items: data };
      return {
        items: Array.isArray(data?.items) ? data.items : [],
        sections: Array.isArray(data?.sections) ? data.sections : undefined,
      };
    });
  },

  /** 单类内容详情；section 必须带 key（B0/B1/…） */
  content<T = unknown>(kind: SiteContentKind, key?: string): Promise<SiteContentDetail<T>> {
    const params = key ? { key } : undefined;
    return get<SiteContentDetail<T>>(`/site/contents/${kind}`, params);
  },

  /** 保存编辑态（不发布） */
  saveContent(kind: SiteContentKind, payload: unknown, opts?: { key?: string; note?: string }): Promise<unknown> {
    return put<unknown>(`/site/contents/${kind}`, {
      payload,
      key: opts?.key,
      note: opts?.note,
    });
  },

  /**
   * 发布单类。
   * 注意：后端的发布文件名按「聚合类别」命名——section → sections（一次性发布全部分区），
   * 因此这里把 section 映射成 sections，避免 /contents/section/publish 报「未知内容类型」。
   * 分区发布不接收 key（后端一次性发布全部分区）。
   */
  publishContent(kind: SiteContentKind): Promise<SitePublishResult> {
    const publishKind = kind === 'section' ? 'sections' : kind;
    return post<SitePublishResult>(`/site/contents/${publishKind}/publish`, {});
  },

  /** 发布全部 / 指定 kinds */
  publish(kinds?: string[]): Promise<SitePublishResult> {
    return post<SitePublishResult>('/site/publish', kinds && kinds.length > 0 ? { kinds } : {});
  },

  /** 发布记录 */
  releases(limit = 50): Promise<SiteRelease[]> {
    return get<unknown>('/site/releases', { limit }).then((data) => asList<SiteRelease>(data));
  },

  /** 回滚到某次发布之前 */
  rollback(id: number): Promise<SitePublishResult> {
    return post<SitePublishResult>(`/site/releases/${id}/rollback`, {});
  },
};

/** 提示条目（5.2） */
export const siteNotesApi = {
  /** 已发布 + 我的草稿 + 待审计数 */
  list(): Promise<SiteNotesList> {
    return get<Partial<SiteNotesList> | null>('/site/notes').then((data) => ({
      published: Array.isArray(data?.published) ? data.published : [],
      myDrafts: Array.isArray(data?.myDrafts) ? data.myDrafts : [],
      pendingCount: typeof data?.pendingCount === 'number' ? data.pendingCount : 0,
    }));
  },

  /** 单条提示（含我的草稿） */
  detail(key: string): Promise<SiteNoteDetail> {
    return get<SiteNoteDetail>(`/site/notes/${encodeURIComponent(key)}`);
  },

  /** 保存草稿；submit=true 时同时提交审核 */
  save(key: string, payload: SiteNoteSavePayload): Promise<unknown> {
    return put<unknown>(`/site/notes/${encodeURIComponent(key)}`, payload);
  },

  /** 撤回自己的待审草稿 */
  withdraw(key: string): Promise<unknown> {
    return post<unknown>(`/site/notes/${encodeURIComponent(key)}/withdraw`, {});
  },

  /** 待审列表（管理员） */
  review(): Promise<SiteNoteReviewItem[]> {
    return get<unknown>('/site/notes/review').then((data) => asList<SiteNoteReviewItem>(data));
  },

  /** 通过审核并发布（管理员；允许同时改标题/正文） */
  approve(
    id: number,
    payload?: { title?: string; html?: string; buttons?: import('../types').SiteNoteButton[]; note?: string },
  ): Promise<unknown> {
    return post<unknown>(`/site/notes/review/${id}/approve`, payload ?? {});
  },

  /** 驳回（管理员） */
  reject(id: number, reason: string): Promise<unknown> {
    return post<unknown>(`/site/notes/review/${id}/reject`, { reason });
  },

  /** 直接发布（管理员，新建或覆盖） */
  publish(
    key: string,
    payload: { title: string; html: string; buttons?: import('../types').SiteNoteButton[] },
  ): Promise<unknown> {
    return post<unknown>(`/site/notes/${encodeURIComponent(key)}/publish`, payload);
  },

  /** 删除并发布（管理员） */
  remove(key: string): Promise<unknown> {
    return del<unknown>(`/site/notes/${encodeURIComponent(key)}`);
  },

  /** 排序（管理员） */
  reorder(keys: string[]): Promise<unknown> {
    return post<unknown>('/site/notes/reorder', { keys });
  },

  /** 调整已发布提示标题胶囊颜色（管理员，立即发布） */
  setColor(key: string, color: SiteNoteColor): Promise<unknown> {
    return post<unknown>(`/site/notes/${encodeURIComponent(key)}/color`, { color });
  },

  /** 留痕（管理员） */
  history(key: string): Promise<SiteNoteHistoryItem[]> {
    return get<unknown>(`/site/notes/history/${encodeURIComponent(key)}`).then((data) =>
      asList<SiteNoteHistoryItem>(data),
    );
  },

  /** 回收站列表（管理员；已删除提示的快照） */
  trash(): Promise<SiteNoteTrashItem[]> {
    return get<unknown>('/site/notes/trash').then((data) => asList<SiteNoteTrashItem>(data));
  },

  /** 从回收站还原（管理员；还原后会重新发布 notes.json） */
  restoreTrash(id: number): Promise<unknown> {
    return post<unknown>(`/site/notes/trash/${id}/restore`, {});
  },

  /** 彻底删除回收站条目（管理员；不可恢复） */
  purgeTrash(id: number): Promise<unknown> {
    return del<unknown>(`/site/notes/trash/${id}`);
  },
};

/** 留言反馈（管理员；公开提交走 /api/public/feedback，主页留言板消费） */
export const siteFeedbackApi = {
  /** 列表 + 各状态计数；status 传空串表示全部 */
  list(status?: SiteFeedbackStatus | ''): Promise<SiteFeedbackListResponse> {
    return get<SiteFeedbackListResponse | null>(
      '/site/feedback',
      status ? { status } : undefined,
    ).then((data) => ({
      items: Array.isArray(data?.items) ? data.items : [],
      counts:
        data && typeof data.counts === 'object' && data.counts !== null
          ? data.counts
          : {},
    }));
  },

  /** 回复（回复内容非空时自动标记 done；传空串 = 清除回复，状态不变） */
  reply(id: number, reply: string): Promise<unknown> {
    return post<unknown>(`/site/feedback/${id}/reply`, { reply });
  },

  /** 标记状态：new | done | hidden */
  setStatus(id: number, status: SiteFeedbackStatus): Promise<unknown> {
    return post<unknown>(`/site/feedback/${id}/status`, { status });
  },

  /** 删除留言 */
  remove(id: number): Promise<unknown> {
    return del<unknown>(`/site/feedback/${id}`);
  },
};

/** 页面资源（5.3，Phase 1.5） */
export const siteAssetsApi = {
  /** 目录清单（dir 需在白名单内） */
  list(dir: string): Promise<SiteAssetsResponse> {
    return get<SiteAssetsResponse>('/site/assets', { dir });
  },

  /**
   * 上传/覆盖（multipart：file、dir、relPath 可选）。
   * onProgress 报告 0~100 的上传百分比（大视频上传时给进度条用）。
   */
  upload(formData: FormData, onProgress?: (percent: number) => void): Promise<SiteAssetUploadResult> {
    return upload<SiteAssetUploadResult>(
      '/site/assets/upload',
      formData,
      onProgress
        ? {
            onUploadProgress: (event: AxiosProgressEvent) => {
              const total = typeof event.total === 'number' ? event.total : 0;
              onProgress(total > 0 ? Math.min(100, Math.round((event.loaded / total) * 100)) : 0);
            },
          }
        : undefined,
    );
  },

  /** 删除（管理员） */
  remove(relPath: string): Promise<unknown> {
    return del<unknown>(`/site/assets?path=${encodeURIComponent(relPath)}`);
  },
};

/** 运行状态（5.4） */
export const siteStatusApi = {
  status(): Promise<SiteStatus> {
    return get<SiteStatus>('/site/status');
  },
};

/**
 * 更新中心（5.5，仅管理员）。
 *
 * 流程：上传（仅暂存，不动站点）→ 部署（校验/备份/写入/健康检查，失败自动回滚）→ 回滚。
 * 上传用 multipart（file、target、note），Content-Type 由 upload() 交给浏览器补 boundary。
 *
 * 双目标（后端识别 / 部署）：
 *  - target='auto'（默认）由后端按 zip 内容自动识别主站（site）或 AI站（aisite）；
 *  - 主站静态文件部署后无需重启；AI站为完整应用更新，部署/回滚会停服重启服务，
 *    apply/rollback 返回 status='running' 且请求可能因重启断连（预期行为，用 silentError 避免红色报错 toast）。
 */
export const siteDeployApi = {
  /** 开关 / 部署目标 / 体积上限 / 受保护路径 / 健康检查地址 / AI站元信息 */
  meta(): Promise<SiteDeployMeta> {
    return get<SiteDeployMeta>('/site/deploy/meta');
  },

  /** 任务列表（默认最近 50 条） */
  jobs(limit = 50): Promise<SiteDeployJob[]> {
    return get<unknown>('/site/deploy/jobs', { limit }).then((data) => asList<SiteDeployJob>(data));
  },

  /**
   * 任务详情（文件清单 / 跳过路径 / 包信息 / 日志）。
   * silentError=true 用于 AI站重启期间的轮询：接口暂时不可达属预期，不弹全局错误 toast。
   */
  job(id: number, options?: { silentError?: boolean }): Promise<SiteDeployJobDetail> {
    return get<SiteDeployJobDetail>(
      `/site/deploy/jobs/${id}`,
      undefined,
      options && options.silentError ? { silentError: true } : undefined,
    );
  },

  /** 上传更新包（multipart：file、target=auto|site|aisite、note）；onProgress 报告 0~100 的上传百分比 */
  upload(formData: FormData, onProgress?: (percent: number) => void): Promise<SiteDeployJobDetail> {
    return upload<SiteDeployJobDetail>(
      '/site/deploy/upload',
      formData,
      onProgress
        ? {
            onUploadProgress: (event: AxiosProgressEvent) => {
              const total = typeof event.total === 'number' ? event.total : 0;
              onProgress(total > 0 ? Math.min(100, Math.round((event.loaded / total) * 100)) : 0);
            },
          }
        : undefined,
    );
  },

  /**
   * 部署。主站同步执行（失败时后端已自动回滚并抛 500 code=9003，message 含回滚结论）；
   * AI站返回 status='running' 并异步重启服务，需轮询 job 直到 success/failed/rolled_back。
   * options.silentError=true：服务重启导致请求断连时不弹全局错误 toast（由调用方给友好提示）。
   */
  apply(id: number, options?: { silentError?: boolean }): Promise<SiteDeployJobDetail> {
    return post<SiteDeployJobDetail>(
      `/site/deploy/jobs/${id}/apply`,
      {},
      options && options.silentError ? { silentError: true } : undefined,
    );
  },

  /** 回滚到部署前（仅 status=success 可回滚）；AI站回滚同样异步 running + 重启服务 */
  rollback(id: number, options?: { silentError?: boolean }): Promise<SiteDeployJobDetail> {
    return post<SiteDeployJobDetail>(
      `/site/deploy/jobs/${id}/rollback`,
      {},
      options && options.silentError ? { silentError: true } : undefined,
    );
  },
};

export const siteApi = {
  ...siteContentApi,
  notes: siteNotesApi,
  feedback: siteFeedbackApi,
  assets: siteAssetsApi,
  status: siteStatusApi.status,
  deploy: siteDeployApi,
};

export default siteApi;
