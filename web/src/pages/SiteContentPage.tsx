/**
 * 站点内容中心（/site/content）。
 *
 * 契约：docs/CONSOLE-DESIGN.md 第 5.1 节 + 第 4 节发布文件格式。
 * 交互模型（与设计文档一致）：
 *   编辑态（DB） → 「保存编辑态」 → 「发布」写站点 data/*.json（后端负责备份 + 原子替换）→
 *   「发布记录」可一键回滚到发布前。
 *
 * Tabs：
 *   导航   —— 列表编辑（label/icon/url/默认/上下移/增删）→ data/nav.json
 *   通知   —— 多行文本列表 → data/notices.json
 *   分区内容 —— JSON 编辑器（实时格式校验）→ data/sections.json（按 B0/B1/… 分 key）
 *   排班表 —— version + tabs(id/title/src)；页面内可直接编辑日期标题、上传并替换排班图 → data/schedule.json
 *
 * 发布与回滚都二次确认；写操作成功后 toast + 刷新；1005 由 client 拦截器统一提示「无权限」。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Checkbox from '@mui/material/Checkbox';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AddIcon from '@mui/icons-material/Add';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import PublishIcon from '@mui/icons-material/Publish';
import RefreshIcon from '@mui/icons-material/Refresh';
import RestoreIcon from '@mui/icons-material/Restore';
import SaveIcon from '@mui/icons-material/Save';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import { SITE_SECTION_KEYS, siteApi } from '../api/site';
import { notify } from '../api/notify';
import LoadingState from '../components/LoadingState';
import { useAuthStore } from '../store/authStore';
import type {
  SiteContentKind,
  SiteContentSummary,
  SiteMeta,
  SiteNavItem,
  SiteRelease,
  SiteSchedulePayload,
} from '../types';
import { contentKindLabel, formatDateTime } from '../utils/siteFormat';
import {
  normalizeNavItems,
  normalizeNoticeMessages,
  normalizeSchedule,
  parseSectionJson,
} from '../utils/siteContent';

const TABS: Array<{ value: SiteContentKind; label: string; hint: string }> = [
  { value: 'nav', label: '导航', hint: '站点顶部导航条目，发布为 data/nav.json' },
  { value: 'notices', label: '通知', hint: '首页滚动通知文案，发布为 data/notices.json' },
  { value: 'section', label: '分区内容', hint: '分区正文（与 content.js SECTIONS 同构），发布为 data/sections.json' },
  { value: 'schedule', label: '排班表', hint: '直接编辑日期标题、上传/替换排班表图片，发布为 data/schedule.json' },
];

/**
 * 后台在 8081，主站在 80：预览排班图时不能直接用后台 origin（会请求到 AIsite 后端 404）。
 * 统一拼到主站 origin；外链/DataURL 原样返回。
 */
function sitePublicAssetUrl(src: string): string {
  const value = String(src || '').trim();
  if (!value) return '';
  if (/^(https?:|data:|blob:)/i.test(value)) return value;
  const protocol = window.location.protocol || 'http:';
  const host = window.location.hostname || 'localhost';
  const port = window.location.port;
  const base = port && port !== '80' ? `${protocol}//${host}` : window.location.origin;
  return `${base.replace(/\/$/, '')}${value.startsWith('/') ? value : `/${value}`}`;
}

/** 二次确认弹窗状态 */
interface ConfirmState {
  title: string;
  text: string;
  confirmText?: string;
  danger?: boolean;
  run: () => Promise<void>;
}

/** 新增导航项的自增 id（后端要求 1-16 位字母/数字/下划线/短横线；站点惯例为 B 开头） */
let navSeq = 0;
/** 按站点惯例（B0/B1/…）生成下一个导航 id；无 B 系列时退回随机短 id */
function nextNavId(items: SiteNavItem[]): string {
  let maxNum = -1;
  items.forEach((item) => {
    const m = /^B(\d+)$/.exec((item.id || '').trim());
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  });
  if (maxNum >= 0 && maxNum < 999) return `B${maxNum + 1}`;
  navSeq += 1;
  return `n${Date.now().toString(36).slice(-6)}${navSeq}`;
}

let scheduleSeq = 0;
function nextScheduleId(): string {
  scheduleSeq += 1;
  return `t${Date.now().toString(36).slice(-6)}${scheduleSeq}`;
}

export default function SiteContentPage() {
  const role = useAuthStore((s) => s.user?.role);
  /** 分区内容仅管理员可编辑/发布（后端 PUT /contents/section 与 publish sections 均 requireAdmin） */
  const isAdmin = role === 'admin';

  const [meta, setMeta] = useState<SiteMeta | null>(null);
  const [summary, setSummary] = useState<SiteContentSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [tab, setTab] = useState<SiteContentKind>('nav');
  const [contentLoading, setContentLoading] = useState(false);
  const [contentError, setContentError] = useState<string | null>(null);
  const [publishedAt, setPublishedAt] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);

  // 各 kind 的编辑态
  const [navItems, setNavItems] = useState<SiteNavItem[]>([]);
  const [notices, setNotices] = useState<string[]>([]);
  const [sectionKeys, setSectionKeys] = useState<string[]>(() => SITE_SECTION_KEYS.slice());
  const [sectionKey, setSectionKey] = useState<string>(SITE_SECTION_KEYS[1]);
  const [sectionText, setSectionText] = useState('{}');
  const [schedule, setSchedule] = useState<SiteSchedulePayload>({ version: '', tabs: [] });
  /** 排班 version 单独用文本保存（线上是 '2026-11' 这类缓存破坏标记，不一定是数字） */
  const [scheduleVersionText, setScheduleVersionText] = useState('');
  /** 正在上传/替换排班图的页签索引（null 表示没有上传中） */
  const [scheduleUploading, setScheduleUploading] = useState<number | null>(null);

  const sectionParsed = useMemo(() => parseSectionJson(sectionText), [sectionText]);
  const activeTabMeta = useMemo(() => TABS.find((t) => t.value === tab) ?? TABS[0], [tab]);
  /** 分区内容对 editor 只读 */
  const sectionReadOnly = tab === 'section' && !isAdmin;

  /** 刷新 meta + 内容清单（保存 / 发布 / 回滚后调用） */
  const reloadSummary = useCallback(async () => {
    const [m, contents] = await Promise.all([siteApi.meta(), siteApi.contents()]);
    setMeta(m);
    setSummary(contents.items);
    if (contents.sections && contents.sections.length > 0) setSectionKeys(contents.sections);
  }, []);

  // 首屏：站点元信息 + 内容清单
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setLoadError(null);
    Promise.all([siteApi.meta(), siteApi.contents()])
      .then(([m, contents]) => {
        if (!alive) return;
        setMeta(m);
        setSummary(contents.items);
        if (contents.sections && contents.sections.length > 0) setSectionKeys(contents.sections);
      })
      .catch((err: { message?: string }) => {
        if (!alive) return;
        setLoadError(err?.message || '站点信息加载失败');
      })
      .finally(() => {
        if (!alive) return;
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  /** 拉取当前 tab 的编辑态内容 */
  const loadContent = useCallback(async (kind: SiteContentKind, key?: string) => {
    setContentLoading(true);
    setContentError(null);
    try {
      const detail = await siteApi.content(kind, key);
      const payload = detail?.payload;
      if (kind === 'nav') {
        setNavItems(normalizeNavItems(payload));
      } else if (kind === 'notices') {
        setNotices(normalizeNoticeMessages(payload));
      } else if (kind === 'section') {
        setSectionText(JSON.stringify(payload ?? {}, null, 2));
      } else {
        const normalized = normalizeSchedule(payload);
        setSchedule(normalized);
        setScheduleVersionText(String(normalized.version));
      }
      setPublishedAt(detail?.publishedAt ?? null);
      setDirty(false);
    } catch (err) {
      const e = err as { message?: string };
      setContentError(e?.message || '内容加载失败');
    } finally {
      setContentLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadContent(tab, tab === 'section' ? sectionKey : undefined);
  }, [tab, sectionKey, loadContent]);

  /** 切换 Tab：有未保存修改时先确认（避免一键丢掉整页编辑） */
  function handleTabChange(next: SiteContentKind) {
    if (next === tab) return;
    if (dirty && !window.confirm('当前内容有未保存的修改，切换后将丢失。确定继续？')) return;
    setTab(next);
  }

  /** 切换分区 key：同样防丢修改 */
  function handleSectionKeyChange(next: string) {
    if (next === sectionKey) return;
    if (dirty && !window.confirm('当前分区内容有未保存的修改，切换后将丢失。确定继续？')) return;
    setSectionKey(next);
  }

  /** 把当前编辑态整理成发布载荷（不合法时给出提示，不静默丢弃） */
  function buildPayload(): { ok: true; payload: unknown } | { ok: false; error: string } {
    if (tab === 'nav') {
      if (navItems.length === 0) return { ok: false, error: '导航至少需要 1 个条目' };
      if (navItems.length > 30) return { ok: false, error: '导航项最多 30 个' };
      const emptyIndex = navItems.findIndex((item) => !item.label.trim());
      if (emptyIndex >= 0) return { ok: false, error: `第 ${emptyIndex + 1} 个导航项的名称不能为空` };
      const items = navItems.map((item) => {
        const next: SiteNavItem = {
          id: item.id.trim() || nextNavId(navItems),
          label: item.label.trim().slice(0, 20),
        };
        const icon = (item.icon || '').trim();
        const url = (item.url || '').trim();
        if (icon) next.icon = icon;
        if (url) next.url = url;
        if (item.default) next.default = true;
        return next;
      });
      return { ok: true, payload: { version: 1, items } };
    }

    if (tab === 'notices') {
      if (notices.length > 30) return { ok: false, error: '通知条数最多 30 条' };
      const tooLong = notices.findIndex((m) => m.trim().length > 300);
      if (tooLong >= 0) return { ok: false, error: `第 ${tooLong + 1} 条通知超过 300 字` };
      const messages = notices.map((m) => m.trim()).filter((m) => m.length > 0);
      return { ok: true, payload: { version: 1, messages } };
    }

    if (tab === 'section') {
      const parsed = parseSectionJson(sectionText);
      if (parsed.ok === false) return { ok: false, error: parsed.error };
      return { ok: true, payload: parsed.value };
    }

    const versionText = scheduleVersionText.trim();
    if (!versionText) return { ok: false, error: '排班 version 不能为空（换排班图后必须改，用于破缓存）' };
    if (schedule.tabs.length === 0) return { ok: false, error: '排班至少需要 1 个页签' };
    if (schedule.tabs.length > 8) return { ok: false, error: '排班图最多 8 张' };
    const badIndex = schedule.tabs.findIndex((t) => !t.title.trim() || !t.src.trim().startsWith('/') || t.src.includes('..'));
    if (badIndex >= 0) {
      return { ok: false, error: `第 ${badIndex + 1} 个排班页签：标题不能为空，src 必须是站内绝对路径（以 / 开头且不含 ..）` };
    }
    const tabs = schedule.tabs.map((t) => ({
      id: t.id.trim(),
      title: t.title.trim(),
      src: t.src.trim(),
    }));
    return { ok: true, payload: { version: versionText, tabs } };
  }

  /** 保存编辑态（不发布）。返回是否成功。 */
  async function saveEditing(showToast = true): Promise<boolean> {
    if (sectionReadOnly) {
      notify('分区内容仅管理员可编辑', 'warning');
      return false;
    }
    const built = buildPayload();
    if (!built.ok) {
      notify(built.error, 'warning');
      return false;
    }
    setSaving(true);
    try {
      await siteApi.saveContent(tab, built.payload, {
        key: tab === 'section' ? sectionKey : undefined,
      });
      setDirty(false);
      if (showToast) notify('编辑态已保存（尚未发布到站点）', 'success');
      await reloadSummary();
      return true;
    } catch {
      /* 已由 client 拦截器统一 toast */
      return false;
    } finally {
      setSaving(false);
    }
  }

  /** 发布当前 Tab（发布前若 dirty 先落库，保证发布的就是屏幕上这份内容） */
  function requestPublish() {
    if (sectionReadOnly) {
      notify('分区内容仅管理员可发布', 'warning');
      return;
    }
    const target = tab === 'section' ? `全部分区内容（当前编辑 ${sectionKey}）` : activeTabMeta.label;
    setConfirm({
      title: '发布确认',
      text: `将把「${target}」的编辑态发布到站点：后端会先备份旧文件，再原子替换 data/*.json。发布后可在「发布记录」回滚。确定发布？`,
      confirmText: '发布',
      run: async () => {
        if (dirty) {
          const saved = await saveEditing(false);
          if (!saved) throw new Error('编辑态保存失败，已取消发布');
        }
        await siteApi.publishContent(tab);
        notify('发布成功，站点已更新', 'success');
        await reloadSummary();
        await loadContent(tab, tab === 'section' ? sectionKey : undefined);
      },
    });
  }

  /** 发布全部 */
  function requestPublishAll() {
    const scope = isAdmin ? '导航 / 通知 / 分区内容 / 排班' : '导航 / 通知 / 排班（分区与提示由管理员发布）';
    setConfirm({
      title: '发布全部确认',
      text: `将把全部站点内容（${scope}）的编辑态发布到站点，发布前自动备份，可回滚。确定发布全部？`,
      confirmText: '发布全部',
      run: async () => {
        await siteApi.publish();
        notify('全部内容已发布', 'success');
        await reloadSummary();
        await loadContent(tab, tab === 'section' ? sectionKey : undefined);
      },
    });
  }

  /** 回滚到某次发布之前（二次确认；后端要求管理员） */
  function requestRollback(release: SiteRelease) {
    if (!isAdmin) {
      notify('仅管理员可回滚发布', 'warning');
      return;
    }
    setConfirm({
      title: '回滚确认',
      text: `将把站点回滚到发布 #${release.id}（${formatDateTime(release.createdAt)}）之前的状态，并写回站点文件；回滚本身也会记录一条新的发布记录。确定回滚？`,
      confirmText: '确认回滚',
      danger: true,
      run: async () => {
        await siteApi.rollback(release.id);
        notify('已回滚到该次发布之前的状态', 'success');
        await reloadSummary();
        await loadContent(tab, tab === 'section' ? sectionKey : undefined);
      },
    });
  }

  async function handleConfirm() {
    if (!confirm) return;
    setBusy(true);
    try {
      await confirm.run();
      setConfirm(null);
    } catch {
      /* 已由 client 拦截器统一 toast；保留弹窗便于重试 */
    } finally {
      setBusy(false);
    }
  }

  /* ---------------- 导航编辑器 ---------------- */

  function updateNavItem(index: number, patch: Partial<SiteNavItem>) {
    setNavItems((prev) => prev.map((item, i) => (i === index ? { ...item, ...patch } : item)));
    setDirty(true);
  }

  function setNavDefault(index: number, checked: boolean) {
    // 默认项同一时刻只允许一个：勾选即把其它项取消
    setNavItems((prev) =>
      prev.map((item, i) => {
        if (i === index) return { ...item, default: checked };
        return checked ? { ...item, default: false } : item;
      }),
    );
    setDirty(true);
  }

  function moveNavItem(index: number, delta: number) {
    const target = index + delta;
    setNavItems((prev) => {
      if (target < 0 || target >= prev.length) return prev;
      const next = prev.slice();
      const tmp = next[index];
      next[index] = next[target];
      next[target] = tmp;
      return next;
    });
    setDirty(true);
  }

  function addNavItem() {
    setNavItems((prev) => [...prev, { id: nextNavId(prev), label: '', icon: '', url: '' }]);
    setDirty(true);
  }

  function removeNavItem(index: number) {
    setNavItems((prev) => prev.filter((_, i) => i !== index));
    setDirty(true);
  }

  function renderNavEditor() {
    return (
      <Stack spacing={1.5}>
        <Alert severity="info" sx={{ py: 0.5 }}>
          导航项按列表顺序展示；「默认」表示进入站点时默认选中的分区（同一时刻只保留一个）。
          id 惯例为 B 开头（与站点分区对应），url 留空时按 id 定位分区，填 url 则作为跳转链接；
          icon 需为站内路径或 http(s) 地址。
        </Alert>
        {navItems.length === 0 ? (
          <Typography variant="body2" color="text.secondary" sx={{ py: 2, textAlign: 'center' }}>
            暂无导航项，点击下方「新增导航项」开始编辑
          </Typography>
        ) : null}
        {navItems.map((item, index) => (
          <Box
            key={`${item.id || 'nav'}-${index}`}
            sx={{
              p: 1.25,
              borderRadius: '10px',
              border: '1px solid',
              borderColor: 'divider',
              bgcolor: 'rgba(255,255,255,0.025)',
            }}
          >
            <Stack direction={{ xs: 'column', md: 'row' }} spacing={1} alignItems={{ md: 'center' }}>
              <Chip size="small" variant="outlined" label={item.id || '新'} sx={{ flexShrink: 0 }} />
              <TextField
                size="small"
                label="名称 label"
                value={item.label}
                onChange={(e) => updateNavItem(index, { label: e.target.value.slice(0, 20) })}
                helperText={`${item.label.length} / 20`}
                FormHelperTextProps={{ sx: { textAlign: 'right' } }}
                sx={{ flexGrow: 1, minWidth: 130 }}
              />
              <TextField
                size="small"
                label="图标 icon"
                value={item.icon || ''}
                onChange={(e) => updateNavItem(index, { icon: e.target.value })}
                placeholder="/assets/images/xxx.ico"
                sx={{ width: { xs: '100%', md: 170 } }}
              />
              <TextField
                size="small"
                label="跳转 url"
                value={item.url || ''}
                onChange={(e) => updateNavItem(index, { url: e.target.value })}
                placeholder="留空或 /index.html#b1"
                sx={{ flexGrow: 1, minWidth: 160 }}
              />
              <FormControlLabel
                sx={{ m: 0, flexShrink: 0 }}
                control={
                  <Checkbox
                    size="small"
                    checked={item.default === true}
                    onChange={(e) => setNavDefault(index, e.target.checked)}
                  />
                }
                label={<Typography variant="caption">默认</Typography>}
              />
              <Stack direction="row" spacing={0.25} sx={{ flexShrink: 0 }}>
                <Tooltip title="上移">
                  <span>
                    <IconButton size="small" disabled={index === 0} onClick={() => moveNavItem(index, -1)}>
                      <ArrowUpwardIcon fontSize="small" />
                    </IconButton>
                  </span>
                </Tooltip>
                <Tooltip title="下移">
                  <span>
                    <IconButton
                      size="small"
                      disabled={index === navItems.length - 1}
                      onClick={() => moveNavItem(index, 1)}
                    >
                      <ArrowDownwardIcon fontSize="small" />
                    </IconButton>
                  </span>
                </Tooltip>
                <Tooltip title="删除">
                  <IconButton size="small" color="error" onClick={() => removeNavItem(index)}>
                    <DeleteOutlineIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              </Stack>
            </Stack>
          </Box>
        ))}
        <Box>
          <Button size="small" startIcon={<AddIcon />} onClick={addNavItem}>
            新增导航项
          </Button>
        </Box>
      </Stack>
    );
  }

  /* ---------------- 通知编辑器 ---------------- */

  function updateNotice(index: number, value: string) {
    setNotices((prev) => prev.map((item, i) => (i === index ? value : item)));
    setDirty(true);
  }

  function addNotice() {
    if (notices.length >= 30) {
      notify('通知最多 30 条', 'warning');
      return;
    }
    setNotices((prev) => [...prev, '']);
    setDirty(true);
  }

  function removeNotice(index: number) {
    setNotices((prev) => prev.filter((_, i) => i !== index));
    setDirty(true);
  }

  function renderNoticesEditor() {
    return (
      <Stack spacing={1.5}>
        <Alert severity="info" sx={{ py: 0.5 }}>
          每条通知独立滚动展示；空行保存时自动丢弃。发布为 data/notices.json 的 messages 数组。
        </Alert>
        {notices.length === 0 ? (
          <Typography variant="body2" color="text.secondary" sx={{ py: 2, textAlign: 'center' }}>
            暂无通知，点击下方「新增通知」开始编辑
          </Typography>
        ) : null}
        {notices.map((message, index) => (
          <Stack key={`notice-${index}`} direction="row" spacing={1} alignItems="flex-start">
            <TextField
              fullWidth
              multiline
              minRows={2}
              maxRows={6}
              size="small"
              label={`通知 ${index + 1}`}
              value={message}
              onChange={(e) => updateNotice(index, e.target.value.slice(0, 300))}
              helperText={`${message.length} / 300`}
              FormHelperTextProps={{ sx: { textAlign: 'right' } }}
            />
            <Tooltip title="删除这条通知">
              <IconButton color="error" onClick={() => removeNotice(index)} sx={{ mt: 0.5 }}>
                <DeleteOutlineIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Stack>
        ))}
        <Box>
          <Button size="small" startIcon={<AddIcon />} onClick={addNotice}>
            新增通知
          </Button>
        </Box>
      </Stack>
    );
  }

  /* ---------------- 分区内容编辑器 ---------------- */

  /** 各分区的 type 期望值（与后端 validate.js 的 SECTION_TYPES 一致，仅作编辑提示） */
  const SECTION_TYPE_HINTS: Record<string, string> = {
    B0: 'guides',
    B1: 'standard',
    B2: 'standard',
    B7: 'standard',
    B8: 'iframe（必须提供 src）',
    B10: 'composite',
    B13: 'empty（type 必须为 empty）',
  };

  function renderSectionEditor() {
    const typeHint = SECTION_TYPE_HINTS[sectionKey] || '—';
    return (
      <Stack spacing={1.5}>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ sm: 'center' }}>
          <TextField
            select
            size="small"
            label="分区"
            value={sectionKey}
            onChange={(e) => handleSectionKeyChange(e.target.value)}
            sx={{ width: { xs: '100%', sm: 180 } }}
          >
            {sectionKeys.map((key) => (
              <MenuItem key={key} value={key}>
                {key}（type: {SECTION_TYPE_HINTS[key] || '—'}）
              </MenuItem>
            ))}
          </TextField>
          <Button
            size="small"
            startIcon={<RefreshIcon />}
            onClick={() => void loadContent('section', sectionKey)}
            disabled={contentLoading}
          >
            重新载入
          </Button>
          <Button
            size="small"
            onClick={() => {
              const parsed = parseSectionJson(sectionText);
              if (parsed.ok === false) {
                notify(parsed.error, 'warning');
                return;
              }
              setSectionText(JSON.stringify(parsed.value, null, 2));
              setDirty(true);
            }}
            disabled={!isAdmin}
          >
            格式化 JSON
          </Button>
        </Stack>
        {!isAdmin ? (
          <Alert severity="warning" sx={{ py: 0.5 }}>
            分区内容仅管理员可编辑/发布；当前账号可查看但不能保存。如需修改请联系管理员。
          </Alert>
        ) : null}
        <Alert severity="info" sx={{ py: 0.5 }}>
          {`编辑的是分区 ${sectionKey} 的内容对象（期望 type：${typeHint}），字段与站点 content.js 的 SECTIONS.${sectionKey} 同构；保存/发布时后端负责合并进 data/sections.json。发布分区会一次性发布全部分区。`}
        </Alert>
        <TextField
          fullWidth
          multiline
          minRows={16}
          maxRows={30}
          value={sectionText}
          onChange={(e) => {
            setSectionText(e.target.value);
            setDirty(true);
          }}
          disabled={!isAdmin}
          inputProps={{
            spellCheck: false,
            style: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 12.5 },
          }}
        />
        {sectionParsed.ok === false ? (
          <Alert severity="error" sx={{ py: 0.5 }}>
            {sectionParsed.error}
          </Alert>
        ) : (
          <Alert severity="success" sx={{ py: 0.5 }}>
            JSON 格式正确
          </Alert>
        )}
      </Stack>
    );
  }

  /* ---------------- 排班编辑器 ---------------- */

  function updateScheduleTab(index: number, patch: Partial<{ id: string; title: string; src: string }>) {
    setSchedule((prev) => ({
      ...prev,
      tabs: prev.tabs.map((t, i) => (i === index ? { ...t, ...patch } : t)),
    }));
    setDirty(true);
  }

  function moveScheduleTab(index: number, delta: number) {
    setSchedule((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.tabs.length) return prev;
      const tabs = prev.tabs.slice();
      const tmp = tabs[index];
      tabs[index] = tabs[target];
      tabs[target] = tmp;
      return { ...prev, tabs };
    });
    setDirty(true);
  }

  function addScheduleTab() {
    if (schedule.tabs.length >= 8) {
      notify('排班图最多 8 张', 'warning');
      return;
    }
    setSchedule((prev) => ({
      ...prev,
      tabs: [...prev.tabs, { id: nextScheduleId(), title: '', src: '' }],
    }));
    setDirty(true);
  }

  function removeScheduleTab(index: number) {
    setSchedule((prev) => ({ ...prev, tabs: prev.tabs.filter((_, i) => i !== index) }));
    setDirty(true);
  }

  /** 当前 src 是否站内路径 → 取相对路径，用于覆盖同名图片（真正“替换”而不是另存一张） */
  function scheduleSrcRel(src: string): string {
    const clean = String(src || '').trim().split('?')[0].split('#')[0].replace(/^\/+/, '');
    if (!clean || /^https?:/i.test(clean) || clean.includes('..')) return '';
    return clean;
  }

  /** 上传排班图后自动更新缓存 version，避免浏览器继续用旧图 */
  function bumpScheduleVersion() {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    const v = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    setScheduleVersionText(v);
    setDirty(true);
  }

  async function uploadScheduleImage(index: number, file: File | null) {
    if (!file) return;
    const tab = schedule.tabs[index];
    if (!tab) return;
    setScheduleUploading(index);
    try {
      const form = new FormData();
      form.append('file', file);
      const rel = scheduleSrcRel(tab.src);
      if (rel) {
        // 已存在站内图：按原路径覆盖，实现真正的“替换排版表”
        form.append('relPath', rel);
      } else {
        // 首次上传/外部地址：放到排班图默认目录
        form.append('dir', 'assets/images/pbb');
      }
      const result = await siteApi.assets.upload(form);
      updateScheduleTab(index, { src: result.url });
      bumpScheduleVersion();
      notify(
        rel
          ? `已替换排班图：${result.path}，记得保存并发布`
          : `已上传排班图：${result.path}，记得保存并发布`,
        'success',
      );
    } catch {
      /* 统一拦截器已 toast */
    } finally {
      setScheduleUploading(null);
    }
  }

  function renderScheduleEditor() {
    return (
      <Stack spacing={1.5}>
        <Alert severity="info" sx={{ py: 0.5 }}>
          可直接修改每张排班图上方的「日期标题」，也可上传图片替换当前排班表。
          上传后会覆盖当前图片并自动更新缓存 version；修改完成后需「保存编辑态」再「发布」才会显示到主站。
        </Alert>
        <TextField
          size="small"
          label="缓存版本 version"
          value={scheduleVersionText}
          onChange={(e) => {
            setScheduleVersionText(e.target.value.slice(0, 32));
            setDirty(true);
          }}
          placeholder="如 2026-11"
          helperText="换排班图后必须改（用于让浏览器重新加载图片）"
          sx={{ width: 260 }}
        />
        {schedule.tabs.length === 0 ? (
          <Typography variant="body2" color="text.secondary" sx={{ py: 2, textAlign: 'center' }}>
            暂无排班页签，点击下方「新增排班页签」开始编辑
          </Typography>
        ) : null}
        {schedule.tabs.map((item, index) => (
          <Box
            key={`${item.id || 'schedule'}-${index}`}
            sx={{
              p: 1.25,
              borderRadius: '10px',
              border: '1px solid',
              borderColor: 'divider',
              bgcolor: 'rgba(255,255,255,0.025)',
            }}
          >
            <Stack spacing={1}>
              <Stack direction={{ xs: 'column', md: 'row' }} spacing={1} alignItems={{ md: 'center' }}>
                <TextField
                  size="small"
                  label="id"
                  value={item.id}
                  onChange={(e) => updateScheduleTab(index, { id: e.target.value })}
                  sx={{ width: { xs: '100%', md: 120 } }}
                />
                <TextField
                  size="small"
                  label="日期标题（排班表顶部）"
                  value={item.title}
                  onChange={(e) => updateScheduleTab(index, { title: e.target.value })}
                  placeholder="如 11月3日-11月9日"
                  helperText="显示在主站排班表图片上方的日期页签"
                  sx={{ flexGrow: 1, minWidth: 180 }}
                />
                <Button
                  component="label"
                  size="small"
                  variant="outlined"
                  startIcon={
                    scheduleUploading === index ? (
                      <CircularProgress size={14} color="inherit" />
                    ) : (
                      <UploadFileIcon fontSize="small" />
                    )
                  }
                  disabled={scheduleUploading !== null}
                  sx={{ flexShrink: 0 }}
                >
                  {scheduleUploading === index
                    ? '上传中…'
                    : item.src
                      ? '上传并替换'
                      : '上传排班图'}
                  <input
                    hidden
                    type="file"
                    accept="image/*"
                    onChange={(e) => {
                      const file = e.currentTarget.files && e.currentTarget.files[0] ? e.currentTarget.files[0] : null;
                      e.currentTarget.value = '';
                      void uploadScheduleImage(index, file);
                    }}
                  />
                </Button>
                <Stack direction="row" spacing={0.25} sx={{ flexShrink: 0 }}>
                  <Tooltip title="上移">
                    <span>
                      <IconButton size="small" disabled={index === 0} onClick={() => moveScheduleTab(index, -1)}>
                        <ArrowUpwardIcon fontSize="small" />
                      </IconButton>
                    </span>
                  </Tooltip>
                  <Tooltip title="下移">
                    <span>
                      <IconButton
                        size="small"
                        disabled={index === schedule.tabs.length - 1}
                        onClick={() => moveScheduleTab(index, 1)}
                      >
                        <ArrowDownwardIcon fontSize="small" />
                      </IconButton>
                    </span>
                  </Tooltip>
                  <Tooltip title="删除">
                    <IconButton size="small" color="error" onClick={() => removeScheduleTab(index)}>
                      <DeleteOutlineIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                </Stack>
              </Stack>

              <Stack direction={{ xs: 'column', md: 'row' }} spacing={1} alignItems={{ md: 'center' }}>
                <TextField
                  size="small"
                  label="图片地址 src"
                  value={item.src}
                  onChange={(e) => updateScheduleTab(index, { src: e.target.value })}
                  placeholder="/assets/images/pbb/0.jpg"
                  helperText="站内绝对路径或 http(s) 地址；上传图片后自动填入"
                  sx={{ flexGrow: 1, minWidth: 220 }}
                />
                <Box
                  sx={{
                    width: { xs: '100%', md: 180 },
                    height: 96,
                    flexShrink: 0,
                    borderRadius: 1,
                    border: '1px dashed',
                    borderColor: 'divider',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    overflow: 'hidden',
                    bgcolor: 'rgba(255,255,255,0.02)',
                  }}
                >
                  {item.src ? (
                    <Box
                      component="img"
                      src={sitePublicAssetUrl(item.src)}
                      alt={item.title || '排班表预览'}
                      sx={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
                    />
                  ) : (
                    <Typography variant="caption" color="text.secondary">
                      暂无排班图
                    </Typography>
                  )}
                </Box>
              </Stack>
            </Stack>
          </Box>
        ))}
        <Box>
          <Button size="small" startIcon={<AddIcon />} onClick={addScheduleTab}>
            新增排班页签
          </Button>
        </Box>
      </Stack>
    );
  }

  function renderEditor() {
    if (contentLoading) return <LoadingState loading minHeight={320} />;
    if (contentError) {
      return (
        <LoadingState
          error={contentError}
          minHeight={320}
          onRetry={() => void loadContent(tab, tab === 'section' ? sectionKey : undefined)}
        />
      );
    }
    if (tab === 'nav') return renderNavEditor();
    if (tab === 'notices') return renderNoticesEditor();
    if (tab === 'section') return renderSectionEditor();
    return renderScheduleEditor();
  }

  /* ---------------- 右侧：最近发布 / 内容状态 ---------------- */

  const lastRelease = meta?.lastRelease ?? null;

  const rightCards = (
    <Stack spacing={2}>
      <Card>
        <CardContent>
          <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1 }}>
            <Typography variant="subtitle2">最近一次发布</Typography>
            {lastRelease ? (
              <Chip
                size="small"
                label={`#${lastRelease.id}`}
                sx={{ color: '#6ab6d2', borderColor: 'rgba(106,182,210,0.5)' }}
              />
            ) : null}
          </Stack>
          {!lastRelease ? (
            <Typography variant="body2" color="text.secondary">
              暂无发布记录。发布后会在这里显示，并支持一键回滚。
            </Typography>
          ) : (
            <Stack spacing={1}>
              <Typography variant="caption" color="text.secondary">
                发布时间：{formatDateTime(lastRelease.createdAt)}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                操作者：{lastRelease.actorName || (lastRelease.actorId ? `#${lastRelease.actorId}` : '—')}
              </Typography>
              <Stack direction="row" spacing={0.5} flexWrap="wrap" sx={{ gap: 0.5 }}>
                {lastRelease.kinds.map((kind) => (
                  <Chip key={kind} size="small" variant="outlined" label={contentKindLabel(kind)} />
                ))}
              </Stack>
              <Typography variant="caption" color="text.secondary" sx={{ wordBreak: 'break-all' }}>
                文件：
                {lastRelease.files.length > 0
                  ? lastRelease.files.map((f) => f.file).join('、')
                  : '—'}
              </Typography>
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ wordBreak: 'break-all' }}
              >
                备份目录：{lastRelease.backupDir || '—'}
              </Typography>
              {lastRelease.note ? (
                <Typography variant="caption" color="text.secondary">
                  备注：{lastRelease.note}
                </Typography>
              ) : null}
              {isAdmin ? (
                <Box>
                  <Button
                    size="small"
                    color="error"
                    startIcon={<RestoreIcon />}
                    onClick={() => requestRollback(lastRelease)}
                    disabled={busy}
                  >
                    回滚到此次发布之前
                  </Button>
                </Box>
              ) : null}
            </Stack>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent>
          <Typography variant="subtitle2" sx={{ mb: 1 }}>
            内容状态
          </Typography>
          {summary.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              暂无内容记录
            </Typography>
          ) : (
            <Stack spacing={1}>
              {summary.map((item) => (
                <Box key={`${item.kind}-${item.key || 'main'}`}>
                  <Stack direction="row" spacing={0.75} alignItems="center" sx={{ flexWrap: 'wrap' }}>
                    <Chip size="small" label={contentKindLabel(item.kind)} />
                    {item.key && item.key !== 'main' ? (
                      <Chip size="small" variant="outlined" label={item.key} />
                    ) : null}
                    {item.publishedAt ? (
                      <Chip size="small" color="success" variant="outlined" label="已发布" />
                    ) : null}
                  </Stack>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.25 }}>
                    编辑：{formatDateTime(item.updatedAt)} · 发布：{formatDateTime(item.publishedAt)}
                  </Typography>
                </Box>
              ))}
            </Stack>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent>
          <Typography variant="subtitle2" sx={{ mb: 1 }}>
            站点环境
          </Typography>
          <Stack spacing={0.75}>
            <Typography variant="caption" color="text.secondary" sx={{ wordBreak: 'break-all' }}>
              站点根：{meta?.siteRoot || '—'}
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ wordBreak: 'break-all' }}>
              数据目录：{meta?.dataDir || '—'}
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ wordBreak: 'break-all' }}>
              备份目录：{meta?.backupDir || '—'}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              发布开关：{meta ? (meta.enabled ? '已启用' : '已停用（仍可编辑）') : '—'}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              已发布提示：{meta?.notesCount ?? '—'} 条 · 待审草稿：{meta?.pendingReviews ?? '—'} 条
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ wordBreak: 'break-all' }}>
              后台地址（写入 site-meta.json）：{meta?.adminBase || '—'}
            </Typography>
          </Stack>
        </CardContent>
      </Card>
    </Stack>
  );

  return (
    <Box>
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        spacing={1}
        alignItems={{ xs: 'flex-start', sm: 'center' }}
        justifyContent="space-between"
        sx={{ mb: 2 }}
      >
        <Box>
          <Typography variant="h6" sx={{ fontSize: 18 }}>
            内容中心
          </Typography>
          <Typography variant="caption" color="text.secondary">
            内容在后台编辑并保存，点击「发布」后才写进站点静态文件；发布前自动备份，可随时回滚。
          </Typography>
        </Box>
        <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap' }}>
          <Button size="small" startIcon={<RefreshIcon />} onClick={() => void reloadSummary()} disabled={loading}>
            刷新
          </Button>
          <Button size="small" variant="outlined" startIcon={<PublishIcon />} onClick={requestPublishAll} disabled={busy}>
            发布全部
          </Button>
        </Stack>
      </Stack>

      {loadError ? <Alert severity="error" sx={{ mb: 2 }}>{loadError}</Alert> : null}

      <Box
        sx={{
          display: 'flex',
          flexDirection: { xs: 'column', lg: 'row' },
          gap: 2,
          alignItems: 'flex-start',
        }}
      >
        <Box sx={{ flexGrow: 1, minWidth: 0, width: '100%' }}>
          <Card>
            <Tabs
              value={tab}
              onChange={(_, next: SiteContentKind) => handleTabChange(next)}
              variant="scrollable"
              scrollButtons={false}
              sx={{ px: 1.5, borderBottom: '1px solid', borderColor: 'divider' }}
            >
              {TABS.map((t) => (
                <Tab key={t.value} value={t.value} label={t.label} />
              ))}
            </Tabs>
            <CardContent sx={{ p: { xs: 1.5, md: 2 } }}>
              <Stack
                direction={{ xs: 'column', sm: 'row' }}
                spacing={1}
                alignItems={{ sm: 'center' }}
                justifyContent="space-between"
                sx={{ mb: 1.75 }}
              >
                <Box>
                  <Typography variant="subtitle2">{activeTabMeta.label}</Typography>
                  <Typography variant="caption" color="text.secondary">
                    {activeTabMeta.hint}
                  </Typography>
                </Box>
                <Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: 'wrap' }}>
                  {dirty ? <Chip size="small" color="warning" label="有未保存修改" /> : null}
                  <Chip
                    size="small"
                    variant="outlined"
                    label={`最近发布：${formatDateTime(publishedAt)}`}
                    sx={{ color: 'rgba(255,255,255,0.66)' }}
                  />
                  <Button
                    size="small"
                    variant="outlined"
                    startIcon={saving ? <CircularProgress size={14} color="inherit" /> : <SaveIcon />}
                    onClick={() => void saveEditing()}
                    disabled={saving || busy || contentLoading || sectionReadOnly}
                  >
                    保存编辑态
                  </Button>
                  <Button
                    size="small"
                    variant="contained"
                    startIcon={<PublishIcon />}
                    onClick={requestPublish}
                    disabled={saving || busy || contentLoading || sectionReadOnly}
                  >
                    发布
                  </Button>
                </Stack>
              </Stack>
              {renderEditor()}
            </CardContent>
          </Card>

          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1.5 }}>
            提示：发布/回滚均需二次确认；分区内容与回滚仅管理员可操作；若提示「无权限」说明当前账号角色不足。
          </Typography>
        </Box>

        <Box sx={{ width: { xs: '100%', lg: 360 }, flexShrink: 0 }}>{rightCards}</Box>
      </Box>

      {/* 发布 / 回滚 / 全部发布的二次确认 */}
      <Dialog open={Boolean(confirm)} onClose={() => (busy ? undefined : setConfirm(null))} fullWidth maxWidth="sm">
        <DialogTitle>{confirm?.title || '确认操作'}</DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ whiteSpace: 'pre-wrap' }}>{confirm?.text}</DialogContentText>
          {lastRelease ? (
            <>
              <Divider sx={{ my: 1.5 }} />
              <Typography variant="caption" color="text.secondary">
                当前最近发布：#{lastRelease.id} · {formatDateTime(lastRelease.createdAt)} ·{' '}
                {lastRelease.files.length} 个文件
              </Typography>
            </>
          ) : null}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirm(null)} disabled={busy}>
            取消
          </Button>
          <Button
            variant="contained"
            color={confirm?.danger ? 'error' : 'primary'}
            onClick={() => void handleConfirm()}
            disabled={busy}
          >
            {busy ? '处理中…' : confirm?.confirmText || '确定'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
