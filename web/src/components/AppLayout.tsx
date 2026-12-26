/**
 * 应用布局：顶栏（用户名/退出）+ 侧栏导航 + 免责条 + 内容区。
 *
 * 布局要点：顶栏为 position="fixed"，其高度 = Toolbar（56/64px）+ 免责条高度。
 * 免责条文案较长，**在窄屏下会折行**；且它可被关闭，关闭前后高度不同。
 * 因此顶栏高度不是常量，这里用 ResizeObserver 实测顶栏实际高度，并把同一高度
 * 同时用于「侧栏顶部占位」与「内容区顶部占位」，避免导航项或页面内容被固定顶栏遮挡。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import type { SxProps, Theme } from '@mui/material/styles';
import AppBar from '@mui/material/AppBar';
import Avatar from '@mui/material/Avatar';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Toolbar from '@mui/material/Toolbar';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import MenuIcon from '@mui/icons-material/Menu';
import HomeOutlinedIcon from '@mui/icons-material/HomeOutlined';
import PeopleIcon from '@mui/icons-material/People';
import BarChartIcon from '@mui/icons-material/BarChart';
import SettingsIcon from '@mui/icons-material/Settings';
import ManageAccountsIcon from '@mui/icons-material/ManageAccounts';
import SpaceDashboardIcon from '@mui/icons-material/SpaceDashboard';
import CampaignIcon from '@mui/icons-material/Campaign';
import ArticleIcon from '@mui/icons-material/Article';
import FeedbackOutlinedIcon from '@mui/icons-material/FeedbackOutlined';
import StickyNote2Icon from '@mui/icons-material/StickyNote2';
import HistoryIcon from '@mui/icons-material/History';
import ChatBubbleOutlineIcon from '@mui/icons-material/ChatBubbleOutline';
import RssFeedIcon from '@mui/icons-material/RssFeed';
import PermMediaIcon from '@mui/icons-material/PermMedia';
import SpeedIcon from '@mui/icons-material/Speed';
import SystemUpdateAltIcon from '@mui/icons-material/SystemUpdateAlt';
import MedicalInformationIcon from '@mui/icons-material/MedicalInformation';
import LogoutIcon from '@mui/icons-material/Logout';
import LocalHospitalIcon from '@mui/icons-material/LocalHospital';
import HelpOutlineIcon from '@mui/icons-material/HelpOutline';
import { useAuthStore } from '../store/authStore';
import { usePatientStore } from '../store/patientStore';
import { patientsApi } from '../api/patients';
import { settingsApi } from '../api/settings';
import { notify } from '../api/notify';
import DisclaimerBar from './DisclaimerBar';
import OnboardingGuideDialog from './OnboardingGuideDialog';
import AnnouncementBadge from './AnnouncementBadge';
import AiStatusBadge from './AiStatusBadge';
import AiBalanceBadge from './AiBalanceBadge';
import { versionLabel } from '../buildInfo';

const DRAWER_WIDTH = 180;

/** 主站导航页地址：后台在 8081，主站在 80；同端口部署时回退当前 origin。 */
function publicNavigationUrl(): string {
  const protocol = window.location.protocol || 'http:';
  const host = window.location.hostname || 'localhost';
  const port = window.location.port;
  return port && port !== '80' ? `${protocol}//${host}/` : `${window.location.origin}/`;
}

/** 顶栏高度兜底值（md 断点 Toolbar 64px + 单行免责条约 36px），仅用于首次测量前的占位 */
const HEADER_FALLBACK = 100;

/**
 * 侧栏导航项。
 *
 * `group` 三组：
 *   - main  ：临床业务（患者/病历/检验/影像/设置）—— editor **不可见**；
 *             例外：「提示投稿」是任何登录账号都可用的入口，editor 也显示（everyone）。
 *   - admin ：管理中心 / 用户管理 / 公告管理 —— 仅 admin；
 *   - site  ：站点管理（内容中心/提示管理/留言反馈/发布记录/页面资源/运行状态）—— admin | editor；
 *             其中「留言反馈」「更新中心」仅 admin（留言回复与更新包部署，属高风险操作）。
 *
 * `isActive` 显式判断而非简单前缀匹配，原因：
 *   - 病历生成 / 检验分析的真实路由是 `/patients/:id/record`、`/patients/:id/labs`，
 *     若沿用 startsWith('/patients') 会让「患者管理」同时高亮，且点进子页面后入口显得没被选中；
 *   - 因此按「叶子路径」归属：`/patients`、`/patients/:id` 归患者管理，
 *     `.../record` 归病历生成，`.../labs`、`.../trend` 归检验分析，
 *     `.../imaging` 归检查分析。
 *   保证任意时刻恰好一项高亮。
 *
 * 「检验分析 / 检查分析」为什么是两个并列的一级栏目（**用户决策，不要再合并回一个栏目**）：
 *   - 「趋势对比」仍是「检验分析」的子视图（它读的是同一患者同一批检验报告、同一批指标，
 *     共用一条 Tab 就地切换才顺，见 `components/LabSubNav.tsx`）；
 *   - 但「影像报告」已按用户要求从「检查检验」的内部第三个子 Tab **提升为独立的一级栏目
 *     「检查分析」**——用户在侧栏就能一眼看到影像入口，不必先进检验分析再切 Tab。
 *   两者共用同一条患者动线（先选患者 → 再看结论），但**互不从属**：各自有独立的
 *   一级入口、独立的「选择患者」中转页（`/labs`、`/imaging`）。
 */
interface NavEntry {
  group: 'main' | 'admin' | 'site';
  label: string;
  to: string;
  icon: ReactNode;
  /** hover 专属色（rgb 三元组）：每栏一种，见 NavItemButton */
  tint: string;
  isActive: (p: string) => boolean;
  /** true = 仅管理员可见（editor 不显示，如「留言反馈」「更新中心」） */
  adminOnly?: boolean;
  /** true = 即使是 editor 也在主导航显示（如「提示投稿」：任何登录账号都可投稿） */
  everyone?: boolean;
}

const NAV_ITEMS: NavEntry[] = [
  {
    group: 'main',
    label: '患者管理',
    to: '/patients',
    icon: <PeopleIcon fontSize="small" />,
    /** hover 专属色（rgb 三元组）：每栏一种，见 NavItemButton */
    tint: '96,165,250',
    isActive: (p: string) => p === '/patients' || /^\/patients\/\d+$/.test(p),
  },
  {
    group: 'main',
    label: '聊天',
    to: '/chat',
    icon: <ChatBubbleOutlineIcon fontSize="small" />,
    tint: '167,139,250',
    isActive: (p: string) => p.startsWith('/chat'),
  },
  {
    group: 'main',
    label: '资讯订阅',
    to: '/rss',
    icon: <RssFeedIcon fontSize="small" />,
    tint: '251,191,36',
    isActive: (p: string) => p.startsWith('/rss'),
  },
  {
    group: 'main',
    label: '系统设置',
    to: '/settings',
    icon: <SettingsIcon fontSize="small" />,
    tint: '34,211,238',
    isActive: (p: string) => p === '/settings',
  },
  {
    group: 'main',
    label: '更新历史',
    to: '/settings/updates',
    icon: <HistoryIcon fontSize="small" />,
    tint: '216,180,106',
    isActive: (p: string) => p.startsWith('/settings/updates'),
  },
  {
    // 提示投稿入口已移到主站「提示&指南」页右侧按钮，后台侧栏不再展示。
    group: 'admin',
    label: '管理中心',
    to: '/admin',
    icon: <SpaceDashboardIcon fontSize="small" />,
    tint: '56,189,248',
    isActive: (p: string) => p === '/admin',
  },
  {
    group: 'admin',
    label: '用户管理',
    to: '/users',
    icon: <ManageAccountsIcon fontSize="small" />,
    tint: '244,114,182',
    isActive: (p: string) => p.startsWith('/users'),
  },
  {
    group: 'admin',
    label: '账号用量',
    to: '/admin/usage',
    icon: <BarChartIcon fontSize="small" />,
    tint: '34,211,238',
    isActive: (p: string) => p.startsWith('/admin/usage'),
  },
  {
    group: 'admin',
    label: 'RSS 订阅源',
    to: '/admin/rss',
    icon: <RssFeedIcon fontSize="small" />,
    tint: '251,191,36',
    isActive: (p: string) => p.startsWith('/admin/rss'),
  },
  {
    group: 'admin',
    label: '公告管理',
    to: '/announcements',
    icon: <CampaignIcon fontSize="small" />,
    tint: '251,146,60',
    isActive: (p: string) => p.startsWith('/announcements'),
  },
  {
    // 病种管理：病种模板 + 全局提示词（管理员维护）
    group: 'admin',
    label: '病种管理',
    to: '/admin/disease-prompts',
    icon: <MedicalInformationIcon fontSize="small" />,
    tint: '167,139,250',
    isActive: (p: string) => p.startsWith('/admin/disease-prompts'),
  },
  {
    // 站点管理组：统一后台（AIsite）接管院内导航站的内容维护。
    group: 'site',
    label: '内容中心',
    to: '/site/content',
    icon: <ArticleIcon fontSize="small" />,
    tint: '96,165,250',
    isActive: (p: string) => p === '/site/content',
  },
  {
    group: 'site',
    label: '提示管理',
    to: '/site/notes',
    icon: <StickyNote2Icon fontSize="small" />,
    tint: '52,211,153',
    isActive: (p: string) => p.startsWith('/site/notes'),
  },
  {
    // 留言反馈：回复 / 标记 / 删除，仅管理员（adminOnly）
    group: 'site',
    label: '留言反馈',
    to: '/site/feedback',
    icon: <FeedbackOutlinedIcon fontSize="small" />,
    tint: '248,113,113',
    adminOnly: true,
    isActive: (p: string) => p.startsWith('/site/feedback'),
  },
  {
    group: 'site',
    label: '发布记录',
    to: '/site/releases',
    icon: <HistoryIcon fontSize="small" />,
    tint: '251,191,36',
    isActive: (p: string) => p.startsWith('/site/releases'),
  },
  {
    group: 'site',
    label: '页面资源',
    to: '/site/assets',
    icon: <PermMediaIcon fontSize="small" />,
    tint: '167,139,250',
    isActive: (p: string) => p.startsWith('/site/assets'),
  },
  {
    group: 'site',
    label: '运行状态',
    to: '/site/status',
    icon: <SpeedIcon fontSize="small" />,
    tint: '34,211,238',
    isActive: (p: string) => p.startsWith('/site/status'),
  },
  {
    // 更新中心：上传站点更新包（zip）→ 部署 → 失败自动回滚；仅管理员可见（adminOnly）
    group: 'site',
    label: '更新中心',
    to: '/site/deploy',
    icon: <SystemUpdateAltIcon fontSize="small" />,
    tint: '244,114,182',
    adminOnly: true,
    isActive: (p: string) => p.startsWith('/site/deploy'),
  },
];

/**
 * 侧栏导航项的样式（对应主站 main.css 的 `.nav-item`）：
 *  - **常态完全透明**：无底色、无描边，只有图标 + 文字，导航区呈现为一列朴素条目；
 *  - **hover 浮出该项专属颜色的玻璃**（每栏一种色相）+ 主站同款斜向扫光 + 右移 3px；
 *  - **选中态固定用全站强调色（品牌蓝）**，不叠加各项彩色——否则「当前在哪一栏」会出现两套语义。
 *
 * 选择器写成 `&.MuiListItemButton-root…`（多一个类名）是为了稳胜主题里
 * `MuiListItemButton` 的通用悬停样式：检验/影像页的「报告列表」也在用这个组件，
 * 那份通用样式要保留，不能靠插入顺序赌胜负。
 */
function navItemSx(navTint: string): SxProps<Theme> {
  /** 选中态强调色：全站黑金主题，统一用暖金 */
  const accent = '216,180,106';
  const iconIdle = 'rgba(240,220,170,0.78)';
  return {
    '&.MuiListItemButton-root': {
      position: 'relative',
      overflow: 'hidden',
      borderRadius: '10px',
      marginBottom: '4px',
      color: 'rgba(255,255,255,0.72)',
      background: 'transparent',
      boxShadow: 'none',
      textShadow: '0 1px 3px rgba(0,0,0,0.55)',
      transition:
        'background-color .25s ease, box-shadow .25s ease, color .25s ease, transform .25s ease',
      /* 内部斜向高光条：静止时完全移出可视区（否则会在透明条目上留下一条淡淡的高光，
         看起来像有个半透明底块，与「常态完全透明」的要求冲突），hover 时从左扫到右 */
      '&::before': {
        content: '""',
        position: 'absolute',
        top: '-20%',
        left: '-100%',
        width: '60%',
        height: '140%',
        background:
          'linear-gradient(100deg, transparent 0%, rgba(255,255,255,0.05) 45%, rgba(255,255,255,0.14) 50%, rgba(255,255,255,0.05) 55%, transparent 100%)',
        transform: 'rotate(10deg)',
        transition: 'left .7s ease',
        pointerEvents: 'none',
      },
      '& .MuiListItemIcon-root': {
        color: iconIdle,
        transition: 'color .25s ease',
      },
      '&:hover': {
        background: `rgba(${navTint},0.20)`,
        color: '#ffffff',
        transform: 'translateX(3px)',
        boxShadow: `inset 0 1px 0 rgba(255,255,255,0.30), inset 0 0 0 1px rgba(${navTint},0.55), 0 6px 16px -10px rgba(${navTint},0.9)`,
      },
      '&:hover::before': { left: '100%' },
      '&:hover .MuiListItemIcon-root': { color: `rgb(${navTint})` },
      /* 选中态：后台暖金 / 临床品牌淡蓝，与 hover 彩色互不干扰 */
      '&.Mui-selected': {
        background: `rgba(${accent},0.24)`,
        color: '#ffffff',
        fontWeight: 600,
        boxShadow: `inset 0 0 0 1px rgba(${accent},0.6), 0 4px 18px -8px rgba(${accent},0.6)`,
      },
      '&.Mui-selected .MuiListItemIcon-root': { color: '#ffffff' },
      '&.Mui-selected:hover': {
        background: `rgba(${accent},0.34)`,
        boxShadow: `inset 0 0 0 1px rgba(${accent},0.75), 0 6px 20px -8px rgba(${accent},0.75)`,
      },
      '&:focus-visible': { outline: `2px solid rgba(${accent},0.9)`, outlineOffset: '2px' },
    },
  };
}

export default function AppLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  /** 统一后台（黑金主题）：侧栏选中色、顶栏文案、内容面板材质随之切换 */
  const isConsole =
    location.pathname === '/submit-note' ||
    location.pathname === '/site' ||
    location.pathname.startsWith('/site/');
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);

  const [mobileOpen, setMobileOpen] = useState(false);
  const [anchorEl, setAnchorEl] = useState<null | HTMLElement>(null);

  /** 首次登录引导：是否打开 + 是否已探测过完成态（每次登录只探测一次） */
  const [guideOpen, setGuideOpen] = useState(false);
  const guideProbedRef = useRef(false);

  /** 顶栏实测高度：驱动侧栏与内容区的顶部占位，随窗口宽度/文案折行自动更新 */
  const appBarRef = useRef<HTMLElement | null>(null);
  const [headerHeight, setHeaderHeight] = useState(HEADER_FALLBACK);

  useLayoutEffect(() => {
    const el = appBarRef.current;
    if (!el) return undefined;
    const measure = () => {
      const h = Math.round(el.getBoundingClientRect().height);
      if (h > 0) setHeaderHeight((prev) => (prev === h ? prev : h));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /** 当前患者：仅用于「选择患者」页回显上次选中的那位，顶栏不再展示选择条 */
  const setCurrentPatient = usePatientStore((s) => s.setCurrent);
  const currentPatientId = usePatientStore((s) => s.current?.id ?? null);

  /** 从路径解析患者 id：/patients/12、/patients/12/labs、/patients/12/record … */
  const routePatientId = useMemo(() => {
    const m = /^\/patients\/(\d+)(?:\/|$)/.exec(location.pathname);
    return m ? Number(m[1]) : null;
  }, [location.pathname]);

  /**
   * 路由 → 当前患者：进入某位患者的任意子页面时，把该患者记为「当前患者」，
   * 供「选择患者」页回显（顶栏已不再展示选择条）。
   */
  useEffect(() => {
    if (!routePatientId || routePatientId === currentPatientId) return undefined;
    let alive = true;
    patientsApi
      .detail(routePatientId)
      .then((p) => {
        if (!alive) return;
        setCurrentPatient({
          id: p.id,
          name: p.name,
          medicalRecordNo: p.medicalRecordNo,
          admissionTime: p.admissionTime,
        });
      })
      .catch(() => {
        /* 患者不存在或无权访问：保持原状态，由目标页面自行提示 */
      });
    return () => {
      alive = false;
    };
  }, [routePatientId, currentPatientId, setCurrentPatient]);

  // 首次登录引导：user 就绪且未探测过时读取完成态，未完成则自动弹出（每次登录仅探测一次）
  // editor 只负责站点内容，不读临床侧的用户设置（/api/settings 对 editor 返回 1005）。
  // 站点管理页面（/site/*）不弹临床使用引导，避免打断内容维护。
  useEffect(() => {
    if (!user || user.role === 'editor' || guideProbedRef.current) return;
    if (location.pathname === '/site' || location.pathname.startsWith('/site/')) return;
    guideProbedRef.current = true;
    settingsApi
      .get()
      .then((s) => {
        if (s.onboardingCompleted === false) setGuideOpen(true);
      })
      .catch(() => {
        /* 引导不阻断使用，读取失败静默 */
      });
  }, [user, location.pathname]);

  async function handleGuideFinish() {
    setGuideOpen(false);
    try {
      await settingsApi.save({ onboardingCompleted: true });
    } catch {
      /* 落库失败不阻断；下次登录仍会弹出 */
    }
  }

  async function handleLogout() {
    setAnchorEl(null);
    await logout();
    notify('已退出登录', 'info');
    navigate('/login', { replace: true });
  }

  // 侧栏可见项按角色分组：
  //  - main （临床业务）editor 隐藏，但「提示投稿」(everyone) 对 editor 保留；
  //  - admin（管理中心/用户/公告）仅 admin；
  //  - site （站点管理）admin | editor，其中「留言反馈」「更新中心」仅 admin。
  // 普通用户只有 main 组（含提示投稿），侧栏与改造前基本一致；editor 看到「提示投稿 + 站点管理」。
  const isAdmin = user?.role === 'admin';
  const isEditor = user?.role === 'editor';
  const canSite = isAdmin || isEditor;
  const mainNav = NAV_ITEMS.filter((item) => item.group === 'main' && (!isEditor || item.everyone));
  const adminNav = NAV_ITEMS.filter((item) => item.group === 'admin' && isAdmin);
  // 站点管理：admin 全部可见；editor 看不到 adminOnly 项（更新中心）
  const siteNav = NAV_ITEMS.filter((item) => item.group === 'site' && canSite && (isAdmin || !item.adminOnly));

  /** 渲染一个导航项：selected 与 aria-current 共用同一个判断，保证二者恒一致 */
  function renderNavItem(item: NavEntry) {
    const selected = item.isActive(location.pathname);
    return (
      <ListItemButton
        key={item.to}
        component={Link}
        to={item.to}
        selected={selected}
        aria-current={selected ? 'page' : undefined}
        onClick={() => setMobileOpen(false)}
        sx={navItemSx(item.tint)}
      >
        <ListItemIcon sx={{ minWidth: 36 }}>{item.icon}</ListItemIcon>
        <ListItemText primary={item.label} />
      </ListItemButton>
    );
  }

  /**
   * 渲染一个分组（标题 + 列表）。
   * 参考 AdminLTE 侧栏 nav-header：分组标题只在组内确实有可见项时渲染。
   * 普通用户 adminNav / siteNav 均为空，这里连标题都不会出现。
   */
  function renderNavGroup(title: string, items: NavEntry[], ariaLabel: string) {
    if (items.length === 0) return null;
    return (
      <>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 2, pt: 2, pb: 0.75 }}>
          <Typography
            component="h2"
            sx={{
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: 1.6,
              color: 'rgba(255,255,255,0.42)',
              whiteSpace: 'nowrap',
            }}
          >
            {title}
          </Typography>
          <Box sx={{ flexGrow: 1, height: '1px', background: 'rgba(255,255,255,0.1)' }} />
        </Box>
        <List sx={{ px: 1, pt: 0 }} aria-label={ariaLabel}>
          {items.map(renderNavItem)}
        </List>
      </>
    );
  }

  const drawerContent = (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* 顶部占位：与顶栏等高，保证导航项不被固定顶栏遮挡 */}
      <Box sx={{ height: headerHeight, flexShrink: 0 }}>
        <Toolbar sx={{ gap: 1 }}>
          <LocalHospitalIcon color="primary" />
          <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
            {isConsole ? '统一后台' : isEditor ? '站点管理' : '病历助手'}
          </Typography>
        </Toolbar>
      </Box>
      <Divider />
      <List sx={{ px: 1, pt: 1 }}>
        {/*
         * 导航项用 `Link` 而非 `NavLink`：NavLink 会按前缀自动生成 aria-current，
         * 例如在 `/patients/1/imaging` 下会把 aria-current 落在「患者管理」上，
         * 与视觉高亮（「检查分析」）不一致，读屏会播报错误的当前项。
         * 这里统一由 NAV_ITEMS.isActive 决定：`selected`（视觉）与 `aria-current`（语义）
         * 共用同一个 selected 变量，保证两者恒指向同一项、且全页最多一个。
         */}
        {mainNav.map(renderNavItem)}
      </List>

        {/*
         * 分组：参考 AdminLTE 侧栏的 nav-header——分组标题只在组内确实有可见项时渲染。
         *  - 普通用户：adminNav / siteNav 均为空 → 只有 main 组，侧栏与改造前完全一致；
         *  - admin：main + 管理 + 站点管理；
         *  - editor：只有「站点管理」组（临床业务与管理组都不渲染）。
         */}
        {renderNavGroup('管理', adminNav, '管理')}
        {renderNavGroup('站点管理', siteNav, '站点管理')}
        <Box sx={{ flexGrow: 1 }} />
        {/* 版本号常驻侧栏底部：管理员随时确认当前运行的是哪一次构建 */}
        <Box sx={{ px: 2, py: 1.25, borderTop: '1px solid', borderColor: 'divider' }}>
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{
              display: 'block',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              fontSize: 10,
              opacity: 0.72,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {versionLabel()}
          </Typography>
        </Box>
    </Box>
  );

  return (
    <Box sx={{ display: 'flex', minHeight: '100vh' }}>
      <AppBar
        ref={appBarRef}
        position="fixed"
        color="inherit"
        elevation={0}
        sx={{ zIndex: (t) => t.zIndex.drawer + 1, borderBottom: '1px solid', borderColor: 'divider' }}
      >
        <Toolbar sx={{ gap: 1 }}>
          <IconButton
            edge="start"
            color="inherit"
            aria-label="menu"
            onClick={() => setMobileOpen((v) => !v)}
            sx={{ display: { md: 'none' } }}
          >
            <MenuIcon />
          </IconButton>
          <Typography variant="h6" sx={{ flexGrow: 1, fontSize: 17 }}>
            {isConsole
              ? '院内导航 · 统一后台'
              : isEditor
                ? '统一后台 · 站点管理'
                : 'AI病历生成与结果分析系统（精神科）'}
          </Typography>
          {/* AI 服务状态 / 临床使用引导属于临床 AI 功能，后台与 editor 不挂载 */}
          {isEditor || isConsole ? null : (
            <>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                <AnnouncementBadge />
                <AiStatusBadge />
                <AiBalanceBadge />
              </Box>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25 }}>
                <Tooltip title="返回主页">
                  <IconButton
                    color="inherit"
                    aria-label="返回主页"
                    onClick={() => window.location.assign(publicNavigationUrl())}
                  >
                    <HomeOutlinedIcon />
                  </IconButton>
                </Tooltip>
                <Tooltip title="使用引导">
                  <IconButton color="inherit" onClick={() => setGuideOpen(true)} aria-label="使用引导">
                    <HelpOutlineIcon />
                  </IconButton>
                </Tooltip>
              </Box>
            </>
          )}
          <Tooltip title="账号菜单（点击可退出登录）">
            <Button
              color="inherit"
              onClick={(e) => setAnchorEl(e.currentTarget)}
              aria-label="账号菜单"
              sx={{
                textTransform: 'none',
                px: { xs: 0.5, sm: 1 },
                py: 0.5,
                minWidth: 0,
                borderRadius: 10,
                gap: 1,
                '&:hover': { bgcolor: 'action.hover' },
              }}
            >
              <Avatar sx={{ width: 32, height: 32, bgcolor: 'primary.main', fontSize: 15 }}>
                {(user?.displayName || user?.username || 'U').slice(0, 1).toUpperCase()}
              </Avatar>
              {/* 用户名 + 8 位用户ID（窄屏只留头像，避免挤压标题） */}
              <Box sx={{ display: { xs: 'none', sm: 'block' }, textAlign: 'left', lineHeight: 1.2 }}>
                <Typography
                  component="span"
                  sx={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'text.primary' }}
                >
                  {user?.displayName || user?.username}
                </Typography>
                <Typography
                  component="span"
                  sx={{
                    display: 'block',
                    fontSize: 11,
                    color: 'text.secondary',
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                    letterSpacing: 0.3,
                  }}
                >
                  ID {user?.userNo || '—'}
                </Typography>
              </Box>
            </Button>
          </Tooltip>
          <Menu
            anchorEl={anchorEl}
            open={Boolean(anchorEl)}
            onClose={() => setAnchorEl(null)}
            anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
            transformOrigin={{ vertical: 'top', horizontal: 'right' }}
          >
            <MenuItem disabled sx={{ opacity: '1 !important' }}>
              <Typography variant="body2">
                当前用户：{user?.displayName || user?.username}
                {user?.userNo ? `（ID ${user.userNo}）` : ''}
              </Typography>
            </MenuItem>
            <Divider />
            <MenuItem onClick={handleLogout}>
              <ListItemIcon>
                <LogoutIcon fontSize="small" />
              </ListItemIcon>
              退出登录
            </MenuItem>
          </Menu>
        </Toolbar>
        {isConsole ? null : <DisclaimerBar dismissible />}
      </AppBar>

      {/* 侧栏 */}
      <Box component="nav" sx={{ width: { md: DRAWER_WIDTH }, flexShrink: { md: 0 } }} aria-label="导航">
        <Drawer
          variant="temporary"
          open={mobileOpen}
          onClose={() => setMobileOpen(false)}
          ModalProps={{ keepMounted: true }}
          sx={{ display: { xs: 'block', md: 'none' }, '& .MuiDrawer-paper': { width: DRAWER_WIDTH } }}
        >
          {drawerContent}
        </Drawer>
        <Drawer
          variant="permanent"
          open
          sx={{
            display: { xs: 'none', md: 'block' },
            '& .MuiDrawer-paper': { width: DRAWER_WIDTH, boxSizing: 'border-box', borderRight: '1px solid', borderColor: 'divider' },
          }}
        >
          {drawerContent}
        </Drawer>
      </Box>

      {/* 内容区 */}
      <Box
        component="main"
        sx={{
          flexGrow: 1,
          width: { md: `calc(100% - ${DRAWER_WIDTH}px)` },
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {/* 顶部占位：与顶栏实测等高（含免责条折行变化） */}
        <Box sx={{ height: headerHeight, flexShrink: 0 }} />
        <Box sx={{ p: { xs: 1.5, md: 2 }, flexGrow: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          {/* 内容区玻璃面板：与主站 .content-area 同款材质，页面卡片浮在其上形成层次 */}
          <Box
            sx={{
              flexGrow: 1,
              minHeight: 0,
              borderRadius: '14px',
              p: { xs: 2, md: 2.5 },
              background: 'rgba(8,7,5,0.10)',
              backdropFilter: 'blur(18px) saturate(120%)',
              WebkitBackdropFilter: 'blur(18px) saturate(120%)',
              border: '1px solid',
              borderColor: 'divider',
              boxShadow:
                '0 20px 50px -24px rgba(0,0,0,0.9), inset 0 1px 0 rgba(255,245,215,0.14), inset 0 -1px 0 rgba(216,180,106,0.10)',
            }}
          >
            <Outlet />
          </Box>
        </Box>
      </Box>

      {isEditor ? null : (
        <OnboardingGuideDialog
          open={guideOpen}
          onClose={() => setGuideOpen(false)}
          onFinish={handleGuideFinish}
        />
      )}
    </Box>
  );
}
