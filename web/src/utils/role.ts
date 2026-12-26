/**
 * 角色与登录落地页的集中判断。
 *
 * 背景：新增 editor（内容编辑）后，「登录后去哪」「能不能进站点管理」「能不能进临床业务」
 * 这三处在 LoginPage / App / AppLayout / 守卫组件里都要用，集中一份避免各处口径漂移。
 */
import type { UserRole } from '../types';

/** 是否是站点管理角色（admin 或 editor） */
export function isSiteRole(role?: UserRole | null): boolean {
  return role === 'admin' || role === 'editor';
}

/** 是否管理员 */
export function isAdminRole(role?: UserRole | null): boolean {
  return role === 'admin';
}

/**
 * 登录后的默认落地页：
 *  - editor → /site/content（内容中心）
 *  - admin / user → /patients（不变）
 */
export function homePathForRole(role?: UserRole | null): string {
  return role === 'editor' ? '/site/content' : '/patients';
}
