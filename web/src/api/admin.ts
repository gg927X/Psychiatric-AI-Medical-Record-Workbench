/** 管理台接口封装（管理员专用；后端 requireAdmin，非管理员一律 1005） */
import { get } from './client';
import type { AdminOverview, AdminUsage } from '../types';

export const adminApi = {
  /** 管理台总览：账号 / 患者 / 病历 / 检验 / 影像 / 分析 / 公告的聚合统计 */
  overview(): Promise<AdminOverview> {
    return get<AdminOverview>('/admin/overview');
  },

  /** 分账号功能用量；days=0 表示累计 */
  usage(days = 0): Promise<AdminUsage> {
    return get<AdminUsage>('/admin/usage', { days });
  },
};

export default adminApi;
