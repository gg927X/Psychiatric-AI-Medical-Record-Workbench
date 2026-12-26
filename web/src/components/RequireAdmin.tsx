/**
 * 管理员路由守卫。
 *
 * 用途：把「管理页面只对管理员展示」从**导航隐藏**提升为**路由拦截**。
 *   - 侧栏不渲染入口 → 普通用户看不到（UI 层）；
 *   - 直接手输 /admin、/users、/announcements → 在这里被弹回患者列表（路由层）；
 *   - 直接打 /api/admin/*、/api/users/* → 后端 requireAdmin 返回 1005（数据层）。
 *
 * 三层缺一不可：只做导航隐藏，地址栏一敲就进去了。
 * 注意：本组件只插在受保护布局（AppLayout）内部，进入时登录态已就绪，
 *   `user === null` 不会走到这里（外层已跳登录页）。
 */
import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuthStore } from '../store/authStore';

export default function RequireAdmin({ children }: { children: ReactNode }) {
  const user = useAuthStore((s) => s.user);
  const location = useLocation();

  // 非管理员（含登录态刚失效、角色缺失）一律不渲染管理页面内容，
  // 避免「闪一下再跳走」把账号列表、公告草稿暴露在屏幕上一瞬。
  if (user?.role !== 'admin') {
    return <Navigate to="/patients" replace state={{ deniedFrom: location.pathname }} />;
  }

  return <>{children}</>;
}
