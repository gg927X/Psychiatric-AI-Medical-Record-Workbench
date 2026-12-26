/** 系统公告接口封装 */
import { del, get, patch, post } from './client';
import type { Announcement, AnnouncementInput } from '../types';

export const announcementsApi = {
  /** 启用中的公告（公开接口，登录页也会调用） */
  active(): Promise<Announcement[]> {
    return get<Announcement[]>('/announcements/active');
  },

  /** 全部公告（管理员） */
  list(): Promise<Announcement[]> {
    return get<Announcement[]>('/announcements');
  },

  /** 新建公告（管理员） */
  create(payload: AnnouncementInput): Promise<Announcement> {
    return post<Announcement>('/announcements', payload);
  },

  /** 修改公告（管理员，局部更新） */
  update(id: number, payload: AnnouncementInput): Promise<Announcement> {
    return patch<Announcement>(`/announcements/${id}`, payload);
  },

  /** 删除公告（管理员） */
  remove(id: number): Promise<null> {
    return del<null>(`/announcements/${id}`);
  },
};

/** 管理员改动公告后广播，让挂载在根部的公告台立即刷新 */
export const ANNOUNCEMENTS_CHANGED_EVENT = 'psy:announcements-changed';

/** 顶栏公告胶囊请求打开公告台 */
export const ANNOUNCEMENTS_OPEN_EVENT = 'psy:announcements-open';

export function broadcastAnnouncementsChanged(): void {
  try {
    window.dispatchEvent(new Event(ANNOUNCEMENTS_CHANGED_EVENT));
  } catch {
    /* ignore */
  }
}

/** 请求打开公告台（由顶栏公告按钮调用） */
export function requestOpenAnnouncements(): void {
  try {
    window.dispatchEvent(new Event(ANNOUNCEMENTS_OPEN_EVENT));
  } catch {
    /* ignore */
  }
}
