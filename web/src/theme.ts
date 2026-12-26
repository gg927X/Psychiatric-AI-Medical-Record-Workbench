import { createTheme } from '@mui/material/styles';

/**
 * 主题：对齐院内主站（Website Display）的「深色壁纸 + 玻璃拟态」视觉语言。
 *
 * 视觉取值参考 `主站样式文件`：
 *  - 强调色 = **淡蓝 rgb(50,145,180)**（#3291b4）——面板、选中态、描边光晕、进度条用它
 *  - **按钮例外**：全站按钮统一为「淡黄色（暖金）玻璃」，深褐文字，与冷青蓝面板互补
 *  - 壁纸底 + 暗色蒙层；所有面板半透明：rgba(50,145,180,0.10) 为主的蓝玻璃 + blur(18px) saturate(120%)
 *  - 描边 rgba(170,220,235,0.20)、上沿高光 inset 0 1px 0 rgba(255,255,255,0.5)、下沿冷光
 *  - 正文 #ffffff；圆角 12~14px；字体 'Segoe UI' / PingFang SC / Microsoft YaHei
 *  - 按钮 = 主站 `.glass-button` 材质 + 暖黄配色：淡金描边 + 上沿高光 + hover 暖扫光 + 外光晕
 *
 * 说明：主站的页面骨架是「壁纸 + 玻璃容器」，本项目是 MUI 后台结构，
 * 这里只移植**视觉语言**（材质、描边、光晕、圆角、配色），不搬布局。
 */

/** 主站强调色：淡蓝 rgb(50,145,180) */
const ACCENT = '#3291b4';
const ACCENT_LIGHT = '#6ab6d2';
const ACCENT_DARK = '#26708a';
/** 供 rgba(...) 内联使用：与 ACCENT 同一色 */
const ACCENT_RGB = '50,145,180';

/**
 * 按钮主色：淡黄（暖金），配深褐文字 —— 与冷青蓝主色调形成明确互补，是全站唯一的高饱和暖色。
 * 只作用于 MuiButton / MuiToggleButton；面板、表格、导航仍用上面的冷蓝玻璃。
 */
const BTN_LIGHT = '#ffe9a6'; // 上沿 / 描边 / outlined 文字
const BTN_MAIN = '#f7c948'; // 实底主色
const BTN_DEEP = '#e0a92e'; // 渐变下沿 / hover 深色
const BTN_RGB = '247,201,72';
/** 淡黄底上的文字色：深褐（对 #f7c948 对比度约 9:1，远超 AA） */
const BTN_INK = '#33240a';
const TEXT = '#ffffff';
const TEXT_2 = 'rgba(255,255,255,0.68)';
const BORDER = 'rgba(170,220,235,0.20)';
const BORDER_SOFT = 'rgba(255,255,255,0.12)';
const PAGE_BG = '#0b2f3c';

/** 玻璃材质（面板级）：带主站淡蓝色调，而不是中性白玻璃 */
const GLASS = {
  background: 'rgba(50,145,180,0.10)',
  backdropFilter: 'blur(18px) saturate(120%)',
  WebkitBackdropFilter: 'blur(18px) saturate(120%)',
  border: `1px solid ${BORDER}`,
  boxShadow: `0 18px 44px -24px rgba(0,0,0,0.75), inset 0 1px 0 rgba(255,255,255,0.28), inset 0 -1px 0 rgba(${ACCENT_RGB},0.10)`,
} as const;

/** 玻璃材质（浮层：菜单 / 弹窗，透明度更高一点保证文字对比） */
const GLASS_FLOAT = {
  background: 'rgba(14,44,58,0.84)',
  backdropFilter: 'blur(24px) saturate(140%)',
  WebkitBackdropFilter: 'blur(24px) saturate(140%)',
  border: `1px solid ${BORDER}`,
  boxShadow: '0 24px 60px -24px rgba(0,0,0,0.85), inset 0 1px 0 rgba(255,255,255,0.28)',
} as const;

/**
 * 主站 `.glass-button` 的材质（main.css 第 8 节），此处改成**暖色玻璃**：
 *  暖黄高透明底 + 淡金描边 + 上沿白高光 + 下沿暖光 + 外投影，
 *  ::before 斜向高光条 hover 时从左扫到右（left: -30% → 100%），扫光调成「暖光」而非冷白。
 * 这里做成 MUI 主题级覆盖，页面上所有 Button 自动继承，不需要逐处加 class。
 */
const GLASS_BUTTON = {
  position: 'relative' as const,
  overflow: 'hidden' as const,
  borderRadius: 12,
  background: 'rgba(255,214,102,0.05)',
  border: '1px solid rgba(255,224,150,0.40)',
  boxShadow:
    'inset 0 1px 0 rgba(255,255,255,0.45), inset 0 -1px 0 rgba(255,214,102,0.10), 0 8px 20px -10px rgba(0,0,0,0.45)',
  textShadow: '0 1px 3px rgba(0,0,0,0.55)',
  transition:
    'background-color .25s ease, border-color .25s ease, box-shadow .25s ease, transform .25s ease, color .25s ease',
  /* 内部斜向高光条（hover 扫光）——暖白调，避免冷白扫光与暖底打架 */
  '&::before': {
    content: '""',
    position: 'absolute',
    top: '-20%',
    left: '-30%',
    width: '60%',
    height: '140%',
    background:
      'linear-gradient(100deg, transparent 0%, rgba(255,242,200,0.10) 45%, rgba(255,242,200,0.22) 50%, rgba(255,242,200,0.10) 55%, transparent 100%)',
    transform: 'rotate(10deg)',
    transition: 'left .7s ease',
    pointerEvents: 'none',
  },
  '&:hover::before': { left: '100%' },
  /* 禁用态不扫光、不发光 */
  '&.Mui-disabled::before': { display: 'none' },
  /* 键盘可达性：暖色描边，键盘 Tab 到按钮时明确可见 */
  '&.Mui-focusVisible': {
    outline: '2px solid rgba(255,233,166,0.75)',
    outlineOffset: 2,
  },
} as const;


const FONT_STACK =
  "'OPPO Sans 4.0','Segoe UI','PingFang SC','Hiragino Sans GB','Microsoft YaHei','Helvetica Neue',Arial,sans-serif";

export const theme = createTheme({
  palette: {
    mode: 'dark',
    primary: { main: ACCENT, light: ACCENT_LIGHT, dark: ACCENT_DARK, contrastText: '#04222c' },
    secondary: { main: '#5fa8c4', contrastText: '#04222c' },
    error: { main: '#ff6b6b' },
    warning: { main: '#ffb74d' },
    success: { main: '#4ade80' },
    info: { main: ACCENT },
    text: { primary: TEXT, secondary: TEXT_2, disabled: 'rgba(255,255,255,0.38)' },
    divider: BORDER,
    background: { default: PAGE_BG, paper: 'rgba(50,145,180,0.10)' },
    action: {
      hover: 'rgba(255,255,255,0.09)',
      selected: 'rgba(50,145,180,0.20)',
      disabled: 'rgba(255,255,255,0.28)',
      disabledBackground: 'rgba(255,255,255,0.06)',
    },
  },
  typography: {
    fontFamily: FONT_STACK,
    fontSize: 13,
    h5: { fontSize: 19, fontWeight: 600, letterSpacing: 0.5, textShadow: '0 2px 6px rgba(0,0,0,0.55)' },
    h6: { fontSize: 15, fontWeight: 600, letterSpacing: 0.3 },
    subtitle1: { fontSize: 15, fontWeight: 600 },
    subtitle2: { fontSize: 13, fontWeight: 600 },
    body1: { fontSize: 13 },
    body2: { fontSize: 13 },
    caption: { fontSize: 12 },
    button: { textTransform: 'none', fontSize: 13, fontWeight: 500, letterSpacing: 0.2 },
  },
  shape: { borderRadius: 12 },
  components: {
    MuiCssBaseline: {
      styleOverrides: {
        body: { backgroundColor: PAGE_BG, color: TEXT },
      },
    },

    /* ---------- 面板 ---------- */
    MuiPaper: {
      defaultProps: { elevation: 0 },
      styleOverrides: {
        root: { backgroundImage: 'none', backgroundColor: 'rgba(50,145,180,0.09)' },
      },
    },
    MuiCard: {
      styleOverrides: { root: { ...GLASS, borderRadius: 14 } },
    },
    MuiCardContent: { styleOverrides: { root: { padding: 16, '&:last-child': { paddingBottom: 16 } } } },
    MuiAppBar: {
      styleOverrides: {
        root: {
          background: 'rgba(10,42,54,0.72)',
          backdropFilter: 'blur(20px) saturate(130%)',
          WebkitBackdropFilter: 'blur(20px) saturate(130%)',
          borderBottom: `1px solid ${BORDER}`,
          boxShadow: '0 8px 28px -18px rgba(0,0,0,0.9)',
          backgroundImage: 'none',
        },
      },
    },
    MuiDrawer: {
      styleOverrides: {
        paper: {
          background: 'rgba(10,42,54,0.55)',
          backdropFilter: 'blur(20px) saturate(130%)',
          WebkitBackdropFilter: 'blur(20px) saturate(130%)',
          borderRight: `1px solid ${BORDER}`,
          boxShadow: 'inset -1px 0 0 rgba(255,255,255,0.06)',
          backgroundImage: 'none',
        },
      },
    },
    MuiToolbar: {
      styleOverrides: {
        root: { minHeight: 54 },
        gutters: { paddingLeft: 14, paddingRight: 14 },
      },
    },

    /* ---------- 按钮（主站 .glass-button 材质） ---------- */
    MuiButton: {
      defaultProps: { disableElevation: true },
      styleOverrides: {
        // 基础材质在 root 上：所有尺寸/变体共用玻璃底 + 描边 + 高光 + hover 扫光
        root: {
          ...GLASS_BUTTON,
          minHeight: 30,
          paddingInline: 14,
          // 文字按钮保留最小位移，避免表格行内密集按钮抖动
          '& .MuiButton-startIcon, & .MuiButton-endIcon': { position: 'relative', zIndex: 1 },
        },
        sizeSmall: { minHeight: 26, paddingInline: 10, fontSize: 12 },
        sizeLarge: { minHeight: 40, fontSize: 14 },

        // 主按钮：淡黄暖金实底 + 深褐文字（全站唯一高饱和暖色，主操作一眼可辨）
        containedPrimary: {
          color: BTN_INK,
          textShadow: 'none',
          background: `linear-gradient(180deg, ${BTN_LIGHT} 0%, ${BTN_MAIN} 100%)`,
          border: '1px solid rgba(255,240,190,0.85)',
          boxShadow:
            'inset 0 1px 0 rgba(255,255,255,0.65), inset 0 -1px 0 rgba(180,130,10,0.25), 0 8px 20px -10px rgba(0,0,0,0.45), 0 0 18px -6px rgba(247,201,72,0.55)',
          '&:hover': {
            background: 'linear-gradient(180deg, #fff3c4 0%, #ffd76a 100%)',
            borderColor: '#fff3c4',
            boxShadow:
              'inset 0 1px 0 rgba(255,255,255,0.7), inset 0 -1px 0 rgba(180,130,10,0.2), 0 10px 24px -10px rgba(0,0,0,0.5), 0 0 24px 2px rgba(247,201,72,0.42)',
            transform: 'translateY(-1px)',
          },
          '&.Mui-disabled': {
            color: 'rgba(255,255,255,0.35)',
            background: 'rgba(255,255,255,0.05)',
            borderColor: 'rgba(255,255,255,0.10)',
            boxShadow: 'none',
          },
        },
        // 次按钮实底：同暖色家族但略深，避免和主按钮抢注意力
        containedSecondary: {
          color: BTN_INK,
          textShadow: 'none',
          background: `linear-gradient(180deg, #ffe08a 0%, ${BTN_DEEP} 100%)`,
          border: '1px solid rgba(255,236,180,0.75)',
          boxShadow:
            'inset 0 1px 0 rgba(255,255,255,0.55), inset 0 -1px 0 rgba(170,120,10,0.25), 0 8px 20px -10px rgba(0,0,0,0.45)',
          '&:hover': {
            background: 'linear-gradient(180deg, #fff0bd 0%, #f0c33c 100%)',
            borderColor: '#fff0bd',
            transform: 'translateY(-1px)',
          },
          '&.Mui-disabled': {
            color: 'rgba(255,255,255,0.35)',
            background: 'rgba(255,255,255,0.05)',
            borderColor: 'rgba(255,255,255,0.10)',
            boxShadow: 'none',
          },
        },

        // 次要按钮：暖色玻璃（淡金描边），hover 转暖金实底 + 深褐文字
        outlined: {
          color: BTN_LIGHT,
          background: 'rgba(255,214,102,0.06)',
          border: '1px solid rgba(255,224,150,0.55)',
          '&:hover': {
            background: `rgba(${BTN_RGB},0.92)`,
            color: BTN_INK,
            textShadow: 'none',
            borderColor: BTN_LIGHT,
            boxShadow:
              'inset 0 1px 0 rgba(255,255,255,0.6), inset 0 -1px 0 rgba(180,130,10,0.2), 0 8px 24px -10px rgba(247,201,72,0.6), 0 0 22px 3px rgba(247,201,72,0.3)',
            transform: 'translateY(-1px)',
          },
          '&.Mui-disabled': {
            color: 'rgba(255,255,255,0.32)',
            borderColor: 'rgba(255,255,255,0.12)',
            background: 'rgba(255,255,255,0.03)',
            boxShadow: 'none',
          },
        },

        // 文字按钮（如「返回患者详情」「填入现在」）：保持轻量，只借用同一套扫光与暖色 hover
        text: {
          color: BTN_LIGHT,
          background: 'transparent',
          border: '1px solid transparent',
          boxShadow: 'none',
          '&:hover': {
            background: `rgba(${BTN_RGB},0.18)`,
            borderColor: 'rgba(255,224,150,0.35)',
            boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.22)',
          },
          '&.Mui-disabled': { color: 'rgba(255,255,255,0.3)' },
        },

        // 破坏性文字按钮（列表行内的「删除」）：上面的 text 档会覆盖 MUI 内置 textError，
        // 必须单独补一档，否则删除与编辑同色，误点风险明显。
        textError: {
          color: '#ff8a8a',
          background: 'transparent',
          border: '1px solid transparent',
          boxShadow: 'none',
          '&:hover': {
            color: '#ffb0b0',
            background: 'rgba(255,107,107,0.16)',
            borderColor: 'rgba(255,140,140,0.45)',
            boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.18)',
          },
          '&.Mui-disabled': { color: 'rgba(255,255,255,0.3)' },
        },
        // 破坏性描边按钮：同理补齐，防止将来出现 outlined 的删除按钮时又被暖色吃掉
        outlinedError: {
          color: '#ff8a8a',
          background: 'rgba(255,107,107,0.06)',
          border: '1px solid rgba(255,140,140,0.55)',
          '&:hover': { background: 'rgba(255,107,107,0.2)', borderColor: '#ffb0b0', color: '#ffffff' },
          '&.Mui-disabled': { color: 'rgba(255,255,255,0.32)', borderColor: 'rgba(255,255,255,0.12)' },
        },

        // 破坏性实底按钮（公告 / 用户管理的「确认删除」）：不能被暖色吃掉，
        // 显式保持红色语义 + 白字；两档红已压深到白字对比度 ≥ 4.5:1。
        containedError: {
          color: '#ffffff',
          background: 'linear-gradient(180deg, #cf4040 0%, #a82d2d 100%)',
          border: '1px solid rgba(255,170,170,0.55)',
          textShadow: '0 1px 3px rgba(0,0,0,0.45)',
          // hover 刻意压深而不是提亮：提亮到 #d94a4a 时白字仅 4.18:1（低于 AA），
          // #c23a3a 为 5.30:1，既满足对比度又仍有明确的 hover 变化
          '&:hover': { background: '#c23a3a' },
          '&.Mui-disabled': {
            color: 'rgba(255,255,255,0.35)',
            background: 'rgba(255,255,255,0.05)',
            borderColor: 'rgba(255,255,255,0.10)',
            boxShadow: 'none',
            textShadow: 'none',
          },
        },
      },
    },
    MuiIconButton: {
      styleOverrides: {
        root: { borderRadius: 10, transition: 'background-color .2s ease, transform .2s ease, box-shadow .2s ease' },
      },
    },
    // 分段选择器（检验/趋势页的「按日汇总 / 单次」等）：与按钮同一套暖色家族
    MuiToggleButton: {
      styleOverrides: {
        root: {
          color: 'rgba(255,233,166,0.82)',
          background: 'rgba(255,214,102,0.04)',
          borderColor: 'rgba(255,224,150,0.35)',
          paddingInline: 12,
          borderRadius: 12,
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.4)',
          transition:
            'background-color .25s ease, border-color .25s ease, box-shadow .25s ease, color .25s ease',
          '&:hover': {
            background: `rgba(${BTN_RGB},0.16)`,
            borderColor: 'rgba(255,224,150,0.6)',
            color: BTN_LIGHT,
          },
          '&.Mui-selected': {
            color: BTN_INK,
            background: `linear-gradient(180deg, ${BTN_LIGHT}, ${BTN_MAIN})`,
            borderColor: '#fff3c4',
            textShadow: 'none',
            boxShadow:
              'inset 0 1px 0 rgba(255,255,255,0.6), inset 0 -1px 0 rgba(180,130,10,0.22), 0 8px 20px -10px rgba(0,0,0,0.45), 0 0 18px -4px rgba(247,201,72,0.55)',
            '&:hover': { background: 'linear-gradient(180deg, #fff0bd, #ffd76a)' },
          },
        },
      },
    },

    /* ---------- 表格 ---------- */
    MuiTableCell: {
      styleOverrides: {
        root: { borderColor: 'rgba(180,220,255,0.12)', fontSize: 13, padding: '6px 12px' },
        head: {
          backgroundColor: 'rgba(50,145,180,0.13)',
          color: '#ffffff',
          fontWeight: 600,
          whiteSpace: 'nowrap',
          backdropFilter: 'blur(8px)',
          borderBottom: '1px solid rgba(50,145,180,0.28)',
        },
      },
    },
    MuiTableRow: {
      styleOverrides: {
        root: {
          '&.MuiTableRow-hover:hover': { backgroundColor: 'rgba(255,255,255,0.06)' },
          '&.Mui-selected': { backgroundColor: 'rgba(50,145,180,0.12)' },
        },
      },
    },
    MuiTableContainer: {
      styleOverrides: { root: { borderRadius: 10 } },
    },

    /* ---------- 导航 ---------- */
    // 这里的通用样式服务于「报告列表」等行式列表；**侧栏导航不吃这套**——
    // 侧栏条目在 AppLayout 里用 navItemSx() 覆盖成「常态透明 + 每项专属 hover 色」。
    MuiListItemButton: {
      styleOverrides: {
        root: {
          borderRadius: 10,
          marginBottom: 4,
          color: TEXT_2,
          boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.08)',
          background: 'rgba(255,255,255,0.03)',
          transition: 'background-color .25s ease, box-shadow .25s ease, transform .25s ease, color .25s ease',
          '&:hover': {
            background: 'rgba(255,255,255,0.10)',
            color: TEXT,
            transform: 'translateX(3px)',
            boxShadow: 'inset 0 0 0 1px rgba(180,220,255,0.28)',
          },
          '&.Mui-selected': {
            background: 'rgba(50,145,180,0.22)',
            color: '#ffffff',
            fontWeight: 600,
            boxShadow: 'inset 0 0 0 1px rgba(50,145,180,0.6), 0 4px 18px -8px rgba(50,145,180,0.6)',
            '& .MuiListItemIcon-root': { color: '#ffffff' },
          },
          '&.Mui-selected:hover': { background: 'rgba(50,145,180,0.3)' },
        },
      },
    },
    MuiListItemIcon: { styleOverrides: { root: { minWidth: 34, color: 'rgba(191,233,255,0.8)' } } },
    MuiListItemText: { styleOverrides: { primary: { fontSize: 13 } } },

    /* ---------- 表单 ---------- */
    MuiOutlinedInput: {
      styleOverrides: {
        root: {
          backgroundColor: 'rgba(255,255,255,0.05)',
          fontSize: 13,
          borderRadius: 10,
          '&:hover .MuiOutlinedInput-notchedOutline': { borderColor: 'rgba(180,220,255,0.42)' },
          '&.Mui-focused .MuiOutlinedInput-notchedOutline': {
            borderColor: ACCENT,
            boxShadow: '0 0 0 3px rgba(50,145,180,0.16)',
          },
        },
        notchedOutline: { borderColor: 'rgba(180,220,255,0.24)' },
        sizeSmall: { minHeight: 32 },
      },
    },
    MuiInputLabel: { styleOverrides: { root: { fontSize: 13, color: TEXT_2 } } },
    MuiInputBase: { styleOverrides: { input: { '&::placeholder': { color: 'rgba(255,255,255,0.45)', opacity: 1 } } } },
    MuiSelect: { styleOverrides: { icon: { color: TEXT_2 } } },
    MuiMenu: {
      styleOverrides: {
        paper: { ...GLASS_FLOAT, borderRadius: 12, marginTop: 6 },
        list: { paddingTop: 4, paddingBottom: 4 },
      },
    },
    MuiMenuItem: {
      styleOverrides: {
        root: { fontSize: 13, borderRadius: 8, marginInline: 4, '&:hover': { background: 'rgba(50,145,180,0.16)' } },
      },
    },
    MuiPopover: { styleOverrides: { paper: { ...GLASS_FLOAT, borderRadius: 12 } } },
    MuiAutocomplete: {
      styleOverrides: {
        paper: { ...GLASS_FLOAT, borderRadius: 12 },
        option: { fontSize: 13, '&[aria-selected="true"]': { background: 'rgba(50,145,180,0.2) !important' } },
      },
    },
    MuiCheckbox: {
      styleOverrides: {
        root: { color: 'rgba(180,220,255,0.45)', '&.Mui-checked': { color: ACCENT } },
      },
    },
    MuiRadio: { styleOverrides: { root: { color: 'rgba(180,220,255,0.45)' } } },
    MuiSwitch: { styleOverrides: { root: { '& .MuiSwitch-track': { backgroundColor: 'rgba(180,220,255,0.3)' } } } },

    /* ---------- 其他 ---------- */
    MuiChip: {
      styleOverrides: {
        root: { borderRadius: 999, fontSize: 12, height: 22, border: `1px solid ${BORDER_SOFT}` },
        sizeSmall: { height: 20, fontSize: 11 },
        outlined: { background: 'rgba(255,255,255,0.04)' },
      },
    },
    MuiDialog: {
      styleOverrides: {
        paper: { ...GLASS_FLOAT, borderRadius: 16, backgroundImage: 'none' },
      },
    },
    MuiDialogTitle: { styleOverrides: { root: { fontSize: 15, fontWeight: 600, paddingBottom: 8 } } },
    MuiBackdrop: {
      styleOverrides: { root: { backgroundColor: 'rgba(3,10,20,0.55)', backdropFilter: 'blur(3px)' } },
    },
    MuiAlert: {
      styleOverrides: {
        root: {
          borderRadius: 10,
          fontSize: 13,
          border: '1px solid',
          backdropFilter: 'blur(10px)',
        },
        standardInfo: { background: 'rgba(50,145,180,0.14)', borderColor: 'rgba(50,145,180,0.4)', color: '#ffffff' },
        standardWarning: { background: 'rgba(255,183,77,0.14)', borderColor: 'rgba(255,183,77,0.4)', color: '#ffe4bd' },
        standardError: { background: 'rgba(255,107,107,0.14)', borderColor: 'rgba(255,107,107,0.4)', color: '#ffd6d6' },
        standardSuccess: { background: 'rgba(74,222,128,0.14)', borderColor: 'rgba(74,222,128,0.4)', color: '#d3ffe1' },
      },
    },
    MuiTooltip: {
      defaultProps: { arrow: true },
      styleOverrides: {
        tooltip: {
          backgroundColor: 'rgba(9,34,44,0.95)',
          border: `1px solid ${BORDER}`,
          borderRadius: 8,
          fontSize: 12,
          padding: '6px 10px',
          boxShadow: '0 12px 30px -14px rgba(0,0,0,0.9)',
        },
        arrow: { color: 'rgba(9,34,44,0.95)' },
      },
    },
    MuiDivider: { styleOverrides: { root: { borderColor: 'rgba(180,220,255,0.14)' } } },
    MuiTabs: {
      styleOverrides: {
        indicator: { height: 2, background: ACCENT, boxShadow: '0 0 12px 1px rgba(50,145,180,0.7)' },
      },
    },
    MuiTab: {
      styleOverrides: {
        root: {
          minHeight: 40,
          fontSize: 13,
          paddingTop: 8,
          paddingBottom: 8,
          color: TEXT_2,
          '&.Mui-selected': { color: '#ffffff' },
        },
      },
    },
    MuiAvatar: { styleOverrides: { root: { backgroundColor: 'rgba(50,145,180,0.9)', color: '#04222c', fontWeight: 700 } } },
    MuiSnackbarContent: {
      styleOverrides: {
        root: {
          background: 'rgba(13,44,57,0.92)',
          backdropFilter: 'blur(18px)',
          border: `1px solid ${BORDER}`,
          borderRadius: 12,
          color: TEXT,
          boxShadow: '0 18px 44px -20px rgba(0,0,0,0.9)',
        },
      },
    },
    MuiLinearProgress: {
      styleOverrides: { root: { backgroundColor: 'rgba(255,255,255,0.10)', borderRadius: 999 } },
    },
    MuiCircularProgress: { defaultProps: { color: 'primary' } },
  },
});

export default theme;
