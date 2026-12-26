import { createTheme, ThemeOptions } from '@mui/material/styles';
import { theme as baseTheme } from './theme';

/**
 * 统一后台（/site/*、/submit-note）专用「黑金」主题。
 *
 * 视觉对齐院内导航主站（主站/public/assets/css/main.css + particles.js）：
 *  - 近黑底 + 金色尘埃粒子（ConsoleShell 动态载入主站的 particles.js）
 *  - 深色半透明玻璃面板，金色描边/高光
 *  - 强调色：暖金 #d8b46a；按钮沿用基础主题的暖金玻璃
 *
 * 只在后台路由上包一层 ThemeProvider，不影响临床业务页面（仍用基础蓝玻璃主题）。
 * 实现方式：以基础主题为底，覆盖 palette + 少数蓝调组件；业务组件无需改动。
 */

const GOLD = '#d8b46a';
const GOLD_LIGHT = '#f3dc9f';
const GOLD_DARK = '#a9822d';
const GOLD_RGB = '216,180,106';
const INK = '#14100a';
const TEXT = '#fbf3e2';
const TEXT_2 = 'rgba(251,243,226,0.68)';
const PAGE_BG = '#07060a';
const BORDER = `rgba(${GOLD_RGB},0.24)`;
const BORDER_SOFT = `rgba(${GOLD_RGB},0.14)`;
const PANEL = 'rgba(20,16,11,0.12)';
const PANEL_FLOAT = 'rgba(14,12,8,0.92)';

const GOLD_GLASS = {
  background: PANEL,
  backdropFilter: 'blur(18px) saturate(120%)',
  WebkitBackdropFilter: 'blur(18px) saturate(120%)',
  border: `1px solid ${BORDER}`,
  boxShadow: `0 18px 44px -24px rgba(0,0,0,0.85), inset 0 1px 0 rgba(255,245,215,0.18), inset 0 -1px 0 rgba(${GOLD_RGB},0.10)`,
} as const;

const options: ThemeOptions = {
  palette: {
    mode: 'dark',
    primary: { main: GOLD, light: GOLD_LIGHT, dark: GOLD_DARK, contrastText: INK },
    secondary: { main: GOLD_DARK, light: '#e3c889', contrastText: INK },
    error: { main: '#ff6b6b' },
    warning: { main: '#ffb74d' },
    success: { main: '#4ade80' },
    info: { main: GOLD },
    text: { primary: TEXT, secondary: TEXT_2, disabled: 'rgba(251,243,226,0.36)' },
    divider: BORDER,
    background: { default: PAGE_BG, paper: PANEL },
    action: {
      hover: 'rgba(255,244,214,0.08)',
      selected: `rgba(${GOLD_RGB},0.18)`,
      disabled: 'rgba(251,243,226,0.26)',
      disabledBackground: 'rgba(255,255,255,0.05)',
    },
  },
  shape: { borderRadius: 12 },
  components: {
    MuiCssBaseline: {
      styleOverrides: {
        body: { backgroundColor: PAGE_BG, backgroundImage: 'none', color: TEXT },
      },
    },

    MuiPaper: {
      styleOverrides: { root: { backgroundImage: 'none', backgroundColor: PANEL } },
    },
    MuiCard: {
      styleOverrides: { root: { ...GOLD_GLASS, borderRadius: 14 } },
    },
    MuiAppBar: {
      styleOverrides: {
        root: {
          background: 'rgba(8,7,5,0.62)',
          backdropFilter: 'blur(20px) saturate(130%)',
          WebkitBackdropFilter: 'blur(20px) saturate(130%)',
          borderBottom: `1px solid ${BORDER}`,
          boxShadow: '0 8px 28px -18px rgba(0,0,0,0.95)',
          backgroundImage: 'none',
        },
      },
    },
    MuiDrawer: {
      styleOverrides: {
        paper: {
          background: 'rgba(8,7,5,0.38)',
          backdropFilter: 'blur(20px) saturate(130%)',
          WebkitBackdropFilter: 'blur(20px) saturate(130%)',
          borderRight: `1px solid ${BORDER}`,
          boxShadow: `inset -1px 0 0 rgba(255,240,200,0.05), inset 1px 0 0 rgba(${GOLD_RGB},0.06)`,
          backgroundImage: 'none',
        },
      },
    },

    MuiListItemButton: {
      styleOverrides: {
        root: {
          '&:hover': {
            background: `rgba(${GOLD_RGB},0.12)`,
            boxShadow: `inset 0 0 0 1px rgba(${GOLD_RGB},0.28)`,
          },
          '&.Mui-selected': {
            background: `rgba(${GOLD_RGB},0.20)`,
            boxShadow: `inset 0 0 0 1px rgba(${GOLD_RGB},0.52), 0 4px 18px -8px rgba(${GOLD_RGB},0.45)`,
          },
          '&.Mui-selected:hover': { background: `rgba(${GOLD_RGB},0.30)` },
        },
      },
    },

    MuiTableCell: {
      styleOverrides: {
        root: { borderColor: BORDER_SOFT },
        head: {
          backgroundColor: `rgba(${GOLD_RGB},0.10)`,
          borderBottom: `1px solid rgba(${GOLD_RGB},0.30)`,
        },
      },
    },
    MuiTableRow: {
      styleOverrides: {
        root: {
          '&.MuiTableRow-hover:hover': { backgroundColor: 'rgba(255,244,214,0.06)' },
          '&.Mui-selected': { backgroundColor: `rgba(${GOLD_RGB},0.12)` },
        },
      },
    },

    MuiOutlinedInput: {
      styleOverrides: {
        root: {
          backgroundColor: 'rgba(255,245,220,0.035)',
          '&:hover .MuiOutlinedInput-notchedOutline': { borderColor: `rgba(${GOLD_RGB},0.45)` },
          '&.Mui-focused .MuiOutlinedInput-notchedOutline': {
            borderColor: GOLD,
            boxShadow: `0 0 0 3px rgba(${GOLD_RGB},0.14)`,
          },
        },
        notchedOutline: { borderColor: BORDER_SOFT },
      },
    },
    MuiInputLabel: { styleOverrides: { root: { color: TEXT_2 } } },

    MuiMenu: { styleOverrides: { paper: { background: PANEL_FLOAT, border: `1px solid ${BORDER}` } } },
    MuiPopover: { styleOverrides: { paper: { background: PANEL_FLOAT, border: `1px solid ${BORDER}` } } },
    MuiMenuItem: {
      styleOverrides: { root: { '&:hover': { background: `rgba(${GOLD_RGB},0.14)` } } },
    },
    MuiAutocomplete: {
      styleOverrides: { paper: { background: PANEL_FLOAT, border: `1px solid ${BORDER}` } },
    },

    MuiCheckbox: { styleOverrides: { root: { '&.Mui-checked': { color: GOLD } } } },
    MuiRadio: { styleOverrides: { root: { '&.Mui-checked': { color: GOLD } } } },
    MuiSwitch: {
      styleOverrides: {
        root: { '& .MuiSwitch-switchBase.Mui-checked': { color: GOLD } },
      },
    },
    MuiTabs: {
      styleOverrides: {
        indicator: { background: GOLD, boxShadow: `0 0 12px 1px rgba(${GOLD_RGB},0.65)` },
      },
    },
    MuiTab: {
      styleOverrides: { root: { '&.Mui-selected': { color: GOLD_LIGHT } } },
    },
    MuiChip: {
      styleOverrides: {
        root: { border: `1px solid ${BORDER_SOFT}` },
        colorPrimary: { background: `rgba(${GOLD_RGB},0.16)`, color: GOLD_LIGHT },
        outlined: { background: 'rgba(255,245,220,0.03)' },
      },
    },
    MuiDialog: {
      styleOverrides: { paper: { background: PANEL_FLOAT, border: `1px solid ${BORDER}` } },
    },
    MuiBackdrop: { styleOverrides: { root: { backgroundColor: 'rgba(2,2,3,0.62)' } } },
    MuiAlert: {
      styleOverrides: {
        standardInfo: { background: `rgba(${GOLD_RGB},0.12)`, borderColor: `rgba(${GOLD_RGB},0.4)`, color: TEXT },
      },
    },
    MuiTooltip: {
      styleOverrides: {
        tooltip: {
          backgroundColor: 'rgba(12,10,7,0.96)',
          border: `1px solid ${BORDER}`,
          color: TEXT,
        },
        arrow: { color: 'rgba(12,10,7,0.96)' },
      },
    },
    MuiDivider: { styleOverrides: { root: { borderColor: BORDER_SOFT } } },
    MuiAvatar: {
      styleOverrides: { root: { backgroundColor: GOLD, color: INK, fontWeight: 700 } },
    },
    MuiSnackbarContent: {
      styleOverrides: {
        root: { background: 'rgba(16,13,9,0.95)', border: `1px solid ${BORDER}`, color: TEXT },
      },
    },
    MuiLinearProgress: {
      styleOverrides: { root: { backgroundColor: 'rgba(255,245,220,0.10)' } },
    },
    MuiIconButton: {
      styleOverrides: { root: { color: 'rgba(251,243,226,0.86)' } },
    },
  },
};

/**
 * 以基础主题为底做深合并：保留按钮/表格/表单等成熟样式，只把蓝调换成黑金。
 * 注：MUI 的 createTheme 接受 ThemeOptions；基础 theme 对象结构兼容，运行时为深合并。
 */
export const consoleTheme = createTheme(baseTheme as unknown as ThemeOptions, options);

export default consoleTheme;
