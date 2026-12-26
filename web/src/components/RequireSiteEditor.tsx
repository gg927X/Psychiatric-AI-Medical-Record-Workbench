/**
 * 站点管理路由守卫（admin | editor 可进）。
 *
 * 与 RequireAdmin 同样是三层权限中的「路由层」：
 *   - 侧栏按角色隐藏「站点管理」组（UI 层）；
 *   - 直接手输 /site/content 等地址 → 普通 user 在这里被弹回患者列表；
 *   - 直接打 /api/site/* → 后端 requireSiteAccess 返回 1005（数据层）。
 *
 * 用法：既可作为布局路由 `<Route element={<RequireSiteEditor />}>` 包住一组子路由，
 * 也可直接包页面 `<RequireSiteEditor><SiteContentPage /></RequireSiteEditor>`。
 */
import type { ReactNode } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuthStore } from '../store/authStore';
import { isSiteRole } from '../utils/role';

export default function RequireSiteEditor({ children }: { children?: ReactNode }) {
  const user = useAuthStore((s) => s.user);
  const location = useLocation();

  // 未登录由外层受保护布局处理；这里只判断角色。角色缺失/普通用户一律不渲染内容，
  // 避免「闪一下再跳走」把站点编辑态暴露在屏幕上一瞬。
  if (!isSiteRole(user?.role)) {
    return <Navigate to="/patients" replace state={{ deniedFrom: location.pathname }} />;
  }

  return children ? <>{children}</> : <Outlet />;
}
