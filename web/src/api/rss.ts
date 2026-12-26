/** RSS / Atom 订阅接口封装 */
import { del, get, post, put, upload } from './client';
import type { RssAdminSource, RssItem, RssOpmlImportResult, RssUserSource } from '../types';

export interface RssSourceInput {
  name: string;
  url: string;
  category?: string;
  enabled?: boolean;
  sortOrder?: number;
}

export const rssApi = {
  sources(): Promise<RssUserSource[]> {
    return get<RssUserSource[]>('/rss/sources');
  },

  setSubscriptions(sourceIds: number[]): Promise<RssUserSource[]> {
    return put<RssUserSource[]>('/rss/subscriptions', { sourceIds });
  },

  items(params: { sourceIds?: number[]; unread?: boolean; favorite?: boolean; category?: string } = {}): Promise<RssItem[]> {
    return get<RssItem[]>('/rss/items', {
      sourceIds: (params.sourceIds || []).join(','),
      unread: params.unread ? 1 : 0,
      favorite: params.favorite ? 1 : 0,
      category: params.category || '',
    });
  },

  markRead(id: number, read = true): Promise<null> {
    return post<null>(`/rss/items/${id}/read`, { read });
  },

  setFavorite(id: number, favorite: boolean): Promise<null> {
    return post<null>(`/rss/items/${id}/favorite`, { favorite });
  },

  adminSources(): Promise<RssAdminSource[]> {
    return get<RssAdminSource[]>('/rss/admin/sources');
  },

  createSource(input: RssSourceInput): Promise<RssAdminSource> {
    return post<RssAdminSource>('/rss/admin/sources', input);
  },

  updateSource(id: number, input: Partial<RssSourceInput>): Promise<RssAdminSource> {
    return put<RssAdminSource>(`/rss/admin/sources/${id}`, input);
  },

  removeSource(id: number): Promise<null> {
    return del<null>(`/rss/admin/sources/${id}`);
  },

  refreshAll(): Promise<unknown> {
    return post<unknown>('/rss/admin/refresh', {});
  },

  importOpml(file: File): Promise<RssOpmlImportResult> {
    const formData = new FormData();
    formData.append('file', file);
    return upload<RssOpmlImportResult>('/rss/admin/opml', formData);
  },
};
