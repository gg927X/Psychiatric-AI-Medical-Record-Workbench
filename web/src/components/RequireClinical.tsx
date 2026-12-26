/**
 * 临床业务路由守卫（admin | user 可进）。
 *
 * 背景：新增 editor 角色后，editor 只能进「站点管理」。设计文档要求
 * 「editor 访问临床路由一律跳 /site/content」——只靠侧栏隐藏不够，
 * 地址栏直接输入 /patients、/settings 也必须被拦回。
 *
 * 用法（布局路由）：
 *   <Route element={<RequireClinical />}> …临床路由… </Route>
 */
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuthStore } from '../store/authStore';

export default function RequireClinical() {
  const user = useAuthStore((s) => s.user);
  const location = useLocation();

  if (user?.role === 'editor') {
    return <Navigate to="/site/content" replace state={{ deniedFrom: location.pathname }} />;
  }

  return <Outlet />;
}
