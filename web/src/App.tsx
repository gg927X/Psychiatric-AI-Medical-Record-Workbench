import { useEffect } from 'react';
import { Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import Box from '@mui/material/Box';
import CircularProgress from '@mui/material/CircularProgress';
import { useAuthStore } from './store/authStore';
import { setKeyMissingHandler, setUnauthorizedHandler } from './api/client';
import AppLayout from './components/AppLayout';
import ConsoleParticles from './components/ConsoleParticles';
import LoginPage from './pages/LoginPage';
import RegisterPage from './pages/RegisterPage';
import PatientListPage from './pages/PatientListPage';
import PatientDetailPage from './pages/PatientDetailPage';
import ChatPage from './pages/ChatPage';
import RssReaderPage from './pages/RssReaderPage';
import RssSourcesPage from './pages/RssSourcesPage';
import SelectPatientPage from './pages/SelectPatientPage';
import RecordGeneratePage from './pages/RecordGeneratePage';
import LabAnalysisPage from './pages/LabAnalysisPage';
import ComprehensiveAnalysisPage from './pages/ComprehensiveAnalysisPage';import TrendComparePage from './pages/TrendComparePage';
import ImagingReportPage from './pages/ImagingReportPage';
import SettingsPage from './pages/SettingsPage';
import UpdateHistoryPage from './pages/UpdateHistoryPage';
import UsersPage from './pages/UsersPage';
import UsageStatsPage from './pages/UsageStatsPage';
import AnnouncementsPage from './pages/AnnouncementsPage';
import AdminConsolePage from './pages/AdminConsolePage';
import DiseasePromptsPage from './pages/DiseasePromptsPage';
import SiteContentPage from './pages/SiteContentPage';
import SiteNotesPage from './pages/SiteNotesPage';
import SiteFeedbackPage from './pages/SiteFeedbackPage';
import SiteReleasesPage from './pages/SiteReleasesPage';
import SiteAssetsPage from './pages/SiteAssetsPage';
import SiteStatusPage from './pages/SiteStatusPage';
import SiteDeployPage from './pages/SiteDeployPage';
import SubmitNotePage from './pages/SubmitNotePage';
import RequireAdmin from './components/RequireAdmin';
import RequireClinical from './components/RequireClinical';
import RequireSiteEditor from './components/RequireSiteEditor';
import AnnouncementPopup from './components/AnnouncementPopup';
import ApiKeyMissingDialog from './components/ApiKeyMissingDialog';
import AiStatusDialog from './components/AiStatusDialog';
import { useApiKeyStore } from './store/apiKeyStore';
import { homePathForRole } from './utils/role';

/** 全屏加载（初始探测登录态） */
function FullPageLoading() {
  return (
    <Box sx={{ height: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <CircularProgress />
    </Box>
  );
}

/**
 * 首页落地：按角色分流。
 *  - editor（内容编辑）→ /site/content（内容中心）
 *  - admin / user      → /patients（不变）
 */
function HomeRedirect() {
  const user = useAuthStore((s) => s.user);
  return <Navigate to={homePathForRole(user?.role)} replace />;
}

/** /patients/:id/analysis 是检验检测分析入口，默认进入检验分析子页 */
function AnalysisEntryRedirect() {
  const { id } = useParams();
  return <Navigate to={`/patients/${id}/labs`} replace />;
}

export default function App() {
  const navigate = useNavigate();
  const { user, initialized, hydrate, clear } = useAuthStore();

  // 首次挂载：探测登录态
  useEffect(() => {
    hydrate();
  }, [hydrate]);

  // 注册「未登录」处理器：清登录态并跳登录页
  // 例外：登录页 / 注册页本身就是公开页，未登录是正常状态。
  // 若在公开页也跳转，直接打开 /register 的人会被弹回 /login（注册入口形同虚设），
  // 所以这里只在「非公开页」时跳转。
  useEffect(() => {
    setUnauthorizedHandler(() => {
      clear();
      const current = window.location.pathname;
      if (current !== '/login' && current !== '/register') {
        navigate('/login', { replace: true });
      }
    });
  }, [clear, navigate]);

  // 注册「未配置 API Key」处理器：任何页面点 AI 生成按钮命中 6001 时，弹出统一提示
  // （只取 action 引用，引用稳定；不要把 open 之类的状态取进来，否则 effect 会反复重注册）
  const openApiKeyDialog = useApiKeyStore((s) => s.openDialog);
  useEffect(() => {
    setKeyMissingHandler(() => openApiKeyDialog());
    return () => setKeyMissingHandler(null);
  }, [openApiKeyDialog]);

  if (!initialized) return <FullPageLoading />;

  return (
    <>
      {/* 全站黑金主题 + 主站金色粒子背景（临床/后台/登录统一） */}
      <ConsoleParticles active />
      <Routes>
        <Route
          path="/login"
          element={user ? <Navigate to={homePathForRole(user.role)} replace /> : <LoginPage />}
        />
        {/* 自助注册：公开页面；已登录用户不再需要注册页，直接进自己的首页 */}
        <Route
          path="/register"
          element={user ? <Navigate to={homePathForRole(user.role)} replace /> : <RegisterPage />}
        />

        {/* 受保护区域：未登录一律跳登录页 */}
        <Route element={user ? <AppLayout /> : <Navigate to="/login" replace />}>
          <Route path="/" element={<HomeRedirect />} />

          {/*
           * 提示投稿（任何登录角色，含 role=user 与 editor）：
           * 不属临床业务（普通账号也能用），也不属站点管理（editor 之外不该进 /site/*），
           * 因此直接挂在受保护布局下；权限只到「登录」为止（后端 siteSubmit.routes.js 仅要求 auth）。
           */}
          <Route path="/submit-note" element={<SubmitNotePage />} />

          {/*
           * 临床业务区（admin | user）：
           * editor 只负责站点内容，直接手输 /patients、/settings 等会被 RequireClinical
           * 统一弹回 /site/content（设计文档第 2 节要求）。
           */}
          <Route element={<RequireClinical />}>
            <Route path="/patients" element={<PatientListPage />} />
            <Route path="/patients/:id" element={<PatientDetailPage />} />
            <Route path="/chat" element={<ChatPage />} />
            <Route path="/rss" element={<RssReaderPage />} />
            {/* 侧栏直达入口：先选患者，再进入对应子页面（避免只能从「小眼睛」进入） */}
            <Route path="/record" element={<SelectPatientPage mode="record" />} />
            <Route path="/labs" element={<SelectPatientPage mode="labs" />} />
            <Route path="/imaging" element={<SelectPatientPage mode="imaging" />} />
            <Route path="/analysis" element={<SelectPatientPage mode="analysis" />} />
            <Route path="/patients/:id/record" element={<RecordGeneratePage />} />
            <Route path="/patients/:id/labs" element={<LabAnalysisPage />} />
            <Route path="/patients/:id/analysis" element={<AnalysisEntryRedirect />} />
            <Route path="/patients/:id/comprehensive" element={<ComprehensiveAnalysisPage />} />
            <Route path="/patients/:id/trend" element={<TrendComparePage />} />
            {/* 检查分析（影像报告）：与检验分析并列的一级栏目（深链可直接访问） */}
            <Route path="/patients/:id/imaging" element={<ImagingReportPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/settings/updates" element={<UpdateHistoryPage />} />
            {/*
             * 管理区（仅管理员）：四条路由统一由 RequireAdmin 守卫。
             * 侧栏隐藏入口只是 UI 层，直接手输 /admin、/users、/announcements、/admin/disease-prompts
             * 会被弹回患者列表；后端接口另有 requireAdmin（非管理员 1005），三层共同兜住。
             */}
            <Route
              path="/admin"
              element={
                <RequireAdmin>
                  <AdminConsolePage />
                </RequireAdmin>
              }
            />
            <Route
              path="/admin/disease-prompts"
              element={
                <RequireAdmin>
                  <DiseasePromptsPage />
                </RequireAdmin>
              }
            />
            <Route
              path="/users"
              element={
                <RequireAdmin>
                  <UsersPage />
                </RequireAdmin>
              }
            />
            <Route
              path="/admin/usage"
              element={
                <RequireAdmin>
                  <UsageStatsPage />
                </RequireAdmin>
              }
            />
            <Route
              path="/admin/rss"
              element={
                <RequireAdmin>
                  <RssSourcesPage />
                </RequireAdmin>
              }
            />
            <Route
              path="/announcements"
              element={
                <RequireAdmin>
                  <AnnouncementsPage />
                </RequireAdmin>
              }
            />
          </Route>

          {/*
           * 站点管理区（admin | editor）：RequireSiteEditor 守卫，普通用户手输地址会被弹回患者列表。
           * 后端 /api/site/* 另有 requireSiteAccess（1005）兜底。
           */}
          <Route element={<RequireSiteEditor />}>
            <Route path="/site/content" element={<SiteContentPage />} />
            <Route path="/site/notes" element={<SiteNotesPage />} />
            {/*
             * 留言反馈：回复/标记/删除均属管理员操作（后端 requireAdmin）。
             * RequireSiteEditor 允许 admin|editor 进 /site/*，这里再用 RequireAdmin 拦掉 editor
             * （侧栏与 SiteSubNav 也对该角色隐藏入口）。
             */}
            <Route
              path="/site/feedback"
              element={
                <RequireAdmin>
                  <SiteFeedbackPage />
                </RequireAdmin>
              }
            />
            <Route path="/site/releases" element={<SiteReleasesPage />} />
            <Route path="/site/assets" element={<SiteAssetsPage />} />
            <Route path="/site/status" element={<SiteStatusPage />} />
            {/*
             * 更新中心：站点更新包上传/部署/回滚，属高风险操作，仅管理员。
             * RequireSiteEditor 已允许 admin|editor 进入 /site/*，这里再用 RequireAdmin
             * 拦掉 editor（侧栏与 SiteSubNav 也对该角色隐藏入口，后端 requireAdmin 兜底）。
             */}
            <Route
              path="/site/deploy"
              element={
                <RequireAdmin>
                  <SiteDeployPage />
                </RequireAdmin>
              }
            />
          </Route>
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>

      {/*
       * 全局公告台 / AI 状态弹窗：editor 不允许访问公告与 AI 状态接口（后端 1005），
       * 因此对 editor 不挂载，避免一进后台就弹一串「无权限」错误提示。
       */}
      {user?.role !== 'editor' ? (
        <>
          <AnnouncementPopup />
          <AiStatusDialog />
        </>
      ) : null}

      {/* 全局「未配置 API Key」提示：任一页面的 AI 生成按钮都会触发（editor 不涉及 AI 功能） */}
      <ApiKeyMissingDialog />
    </>
  );
}
