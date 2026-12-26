/**
 * 提示管理（/site/notes）。
 *
 * 契约：docs/CONSOLE-DESIGN.md 第 5.2 节。
 *  - 普通内容编辑（editor）：左侧已发布提示列表 + 右侧编辑器；保存草稿 / 提交审核 / 撤回；
 *  - 管理员（admin）：额外有「待审」Tab（通过 / 驳回）、直接发布、删除、查看留痕。
 *
 * 正文用自研 RichTextEditor（contenteditable，无新增依赖）编辑，产出仍是 HTML 字符串；
 * 入库前由后端 sanitizeNoteHtml() 按白名单清洗，本页**不使用 innerHTML 渲染已发布内容**，
 * 避免把未清洗内容直接挂到 DOM 上。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Stack from '@mui/material/Stack';
import Tab from '@mui/material/Tab';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Tabs from '@mui/material/Tabs';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AddIcon from '@mui/icons-material/Add';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import CheckIcon from '@mui/icons-material/Check';
import CloseIcon from '@mui/icons-material/Close';
import DeleteForeverIcon from '@mui/icons-material/DeleteForever';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import HistoryIcon from '@mui/icons-material/History';
import PublishIcon from '@mui/icons-material/Publish';
import RefreshIcon from '@mui/icons-material/Refresh';
import RestoreFromTrashIcon from '@mui/icons-material/RestoreFromTrash';
import SaveIcon from '@mui/icons-material/Save';
import SendIcon from '@mui/icons-material/Send';
import UndoIcon from '@mui/icons-material/Undo';
import { siteApi } from '../api/site';
import { notify } from '../api/notify';
import LoadingState from '../components/LoadingState';
import RichTextEditor from '../components/RichTextEditor';
import NoteButtonsEditor, { validateNoteButtons } from '../components/NoteButtonsEditor';
import { useApi } from '../hooks/useApi';
import { useAuthStore } from '../store/authStore';
import type {
  SiteNoteButton,
  SiteNoteColor,
  SiteNoteDetail,
  SiteNoteHistoryItem,
  SiteNotePublished,
  SiteNoteReviewItem,
  SiteNoteSavePayload,
  SiteNoteTrashItem,
} from '../types';
import { formatDateTime, noteActionLabel, noteStatusLabel } from '../utils/siteFormat';
import { NOTE_COLOR_OPTIONS, noteColorHex } from '../utils/noteColors';

const TITLE_MAX = 60;
/** 正文纯文本字数上限：后端正文上限 200KB 字节，含中文按 UTF-8 约 3 字节/字，这里取 60000 字留余量 */
const TEXT_MAX = 60000;

/** 状态 → Chip 颜色（pending 高亮，其余用描边） */
function statusChipColor(status?: string | null): 'warning' | 'success' | 'default' | 'error' {
  if (status === 'pending') return 'warning';
  if (status === 'approved') return 'success';
  if (status === 'rejected') return 'error';
  return 'default';
}

export default function SiteNotesPage() {
  const role = useAuthStore((s) => s.user?.role);
  const isAdmin = role === 'admin';

  const [tab, setTab] = useState<'edit' | 'review' | 'trash'>('edit');

  const {
    data: listData,
    loading: listLoading,
    error: listError,
    reload: reloadList,
  } = useApi(() => siteApi.notes.list(), []);
  const published = useMemo(() => listData?.published ?? [], [listData]);
  const myDrafts = useMemo(() => listData?.myDrafts ?? [], [listData]);
  const pendingCount = listData?.pendingCount ?? 0;
  /** 外观调整（颜色/顺序）进行中，避免重复点击 */
  const [appearanceBusy, setAppearanceBusy] = useState<string | null>(null);

  /** 上移 / 下移一条已发布提示（管理员，自动发布） */
  async function movePublishedNote(index: number, delta: number) {
    if (!isAdmin || appearanceBusy) return;
    const target = index + delta;
    if (target < 0 || target >= published.length) return;
    const keys = published.map((note) => note.key);
    [keys[index], keys[target]] = [keys[target], keys[index]];
    setAppearanceBusy(`order-${published[index].key}`);
    try {
      await siteApi.notes.reorder(keys);
      notify('提示顺序已更新并发布', 'success');
      await reloadList();
    } catch {
      /* 已由 axios 拦截器提示 */
    } finally {
      setAppearanceBusy(null);
    }
  }

  /** 调整已发布提示的标题胶囊颜色（管理员，自动发布） */
  async function changePublishedColor(note: SiteNotePublished, color: SiteNoteColor) {
    if (!isAdmin || appearanceBusy || note.color === color) return;
    setAppearanceBusy(`color-${note.key}`);
    try {
      await siteApi.notes.setColor(note.key, color);
      notify('标题颜色已更新并发布', 'success');
      await reloadList();
    } catch {
      /* 已由 axios 拦截器提示 */
    } finally {
      setAppearanceBusy(null);
    }
  }

  // 编辑区
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [isNewKey, setIsNewKey] = useState(false);
  const [detail, setDetail] = useState<SiteNoteDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [title, setTitle] = useState('');
  const [html, setHtml] = useState('');
  const [buttons, setButtons] = useState<SiteNoteButton[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  // 新建提示
  const [newOpen, setNewOpen] = useState(false);
  const [newKey, setNewKey] = useState('');
  const [newTitle, setNewTitle] = useState('');

  // 留痕
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyItems, setHistoryItems] = useState<SiteNoteHistoryItem[]>([]);

  // 审核（管理员）
  const [reviewItems, setReviewItems] = useState<SiteNoteReviewItem[]>([]);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewSelected, setReviewSelected] = useState<SiteNoteReviewItem | null>(null);
  const [reviewTitle, setReviewTitle] = useState('');
  const [reviewHtml, setReviewHtml] = useState('');
  const [reviewButtons, setReviewButtons] = useState<SiteNoteButton[]>([]);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');

  // 回收站（管理员）：删除的提示先入回收站，可还原或彻底删除
  const [trashItems, setTrashItems] = useState<SiteNoteTrashItem[]>([]);
  const [trashLoading, setTrashLoading] = useState(false);
  const [trashError, setTrashError] = useState<string | null>(null);
  const [trashBusyId, setTrashBusyId] = useState<number | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<SiteNoteTrashItem | null>(null);
  const [purgeBusy, setPurgeBusy] = useState(false);

  /** 打开某条提示（有未保存修改先确认） */
  function selectNote(key: string) {
    if (key === selectedKey && !isNewKey) return;
    if (dirty && !window.confirm('当前编辑内容尚未保存，切换后将丢失。确定继续？')) return;
    setIsNewKey(false);
    setSelectedKey(key);
  }

  // 首次进入自动选中第一条已发布提示
  useEffect(() => {
    if (selectedKey || published.length === 0) return;
    setSelectedKey(published[0].key);
  }, [published, selectedKey]);

  // 载入详情（isNewKey 时不请求：新 key 还没入库）
  useEffect(() => {
    if (!selectedKey || isNewKey) {
      if (isNewKey) setDetail(null);
      return undefined;
    }
    let alive = true;
    setDetailLoading(true);
    siteApi.notes
      .detail(selectedKey)
      .then((d) => {
        if (!alive) return;
        setDetail(d);
        const draft = d.myDraft;
        const draftTitle = draft && typeof draft.title === 'string' ? draft.title : null;
        const draftHtml = draft && typeof draft.html === 'string' ? draft.html : null;
        const draftButtons = draft && Array.isArray(draft.buttons) ? draft.buttons : null;
        setTitle(draftTitle !== null ? draftTitle : d.title || '');
        setHtml(draftHtml !== null ? draftHtml : d.html || '');
        setButtons(
          draftButtons !== null
            ? draftButtons
            : Array.isArray(d.published?.buttons)
              ? d.published.buttons
              : Array.isArray(d.buttons)
                ? d.buttons
                : [],
        );
        setDirty(false);
      })
      .catch((err: { message?: string }) => {
        if (!alive) return;
        setDetail(null);
        notify(err?.message || '提示详情加载失败', 'error');
      })
      .finally(() => {
        if (alive) setDetailLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedKey, isNewKey, refreshTick]);

  const myDraft = detail?.myDraft ?? null;
  const activeDraftStatus = myDraft?.status ?? null;

  /** 保存草稿；submit=true 时保存并提交审核 */
  async function saveNote(submit: boolean) {
    if (!selectedKey) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      notify('请填写提示标题', 'warning');
      return;
    }
    const buttonError = validateNoteButtons(buttons);
    if (buttonError) {
      notify(buttonError, 'warning');
      return;
    }
    setBusy(true);
    try {
      const payload: SiteNoteSavePayload = { title: cleanTitle, html, buttons, submit };
      await siteApi.notes.save(selectedKey, payload);
      notify(submit ? '已保存并提交审核，等待管理员处理' : '草稿已保存', 'success');
      setDirty(false);
      setIsNewKey(false);
      await reloadList();
      setRefreshTick((v) => v + 1);
    } catch {
      /* 已由 client 拦截器统一 toast */
    } finally {
      setBusy(false);
    }
  }

  /** 撤回自己的待审草稿 */
  async function withdrawNote() {
    if (!selectedKey) return;
    setBusy(true);
    try {
      await siteApi.notes.withdraw(selectedKey);
      notify('已撤回待审草稿，可继续编辑后重新提交', 'success');
      await reloadList();
      setRefreshTick((v) => v + 1);
    } catch {
      /* 已由 client 拦截器统一 toast */
    } finally {
      setBusy(false);
    }
  }

  /** 管理员：直接发布（新建 / 覆盖） */
  async function publishNote() {
    if (!selectedKey) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      notify('请填写提示标题', 'warning');
      return;
    }
    const buttonError = validateNoteButtons(buttons);
    if (buttonError) {
      notify(buttonError, 'warning');
      return;
    }
    setBusy(true);
    try {
      await siteApi.notes.publish(selectedKey, { title: cleanTitle, html, buttons });
      notify('提示已直接发布到站点', 'success');
      setDirty(false);
      setIsNewKey(false);
      await reloadList();
      setRefreshTick((v) => v + 1);
    } catch {
      /* 已由 client 拦截器统一 toast */
    } finally {
      setBusy(false);
    }
  }

  /** 管理员：删除（移入回收站，可还原） */
  async function deleteNote() {
    if (!selectedKey) return;
    setBusy(true);
    try {
      await siteApi.notes.remove(selectedKey);
      notify('已移入回收站，可在「回收站」Tab 还原或彻底删除', 'success');
      setDeleteOpen(false);
      setIsNewKey(false);
      setSelectedKey(null);
      setDetail(null);
      setTitle('');
      setHtml('');
      setButtons([]);
      await reloadList();
    } catch {
      /* 已由 client 拦截器统一 toast */
    } finally {
      setBusy(false);
    }
  }

  async function openHistory() {
    if (!selectedKey) return;
    setHistoryOpen(true);
    setHistoryLoading(true);
    setHistoryItems([]);
    try {
      const items = await siteApi.notes.history(selectedKey);
      setHistoryItems(items);
    } catch {
      /* 已由 client 拦截器统一 toast */
    } finally {
      setHistoryLoading(false);
    }
  }

  /** 新建提示：先要一个 key（站点 data/notes.json 的 id） */
  function openNewNote() {
    setNewKey('');
    setNewTitle('');
    setNewOpen(true);
  }

  function confirmNewNote() {
    const key = newKey.trim();
    // 与后端 noteService.KEY_RE 一致：1-32 位小写字母/数字/短横线，且以字母或数字开头
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(key)) {
      notify('提示 id 仅支持 1-32 位小写字母/数字/短横线（如 ct-mri）', 'warning');
      return;
    }
    // 已存在的 id 不当作「新建」，直接切到对应条目继续编辑（避免误覆盖已发布内容）
    const existsInPublished = published.some((note) => note.key === key);
    const existsInDrafts = myDrafts.some((draft) => draft.noteKey === key);
    if (existsInPublished || existsInDrafts) {
      setNewOpen(false);
      notify('该提示 id 已存在，已切换到对应条目继续编辑', 'info');
      setIsNewKey(false);
      setSelectedKey(key);
      return;
    }
    setNewOpen(false);
    setIsNewKey(true);
    setSelectedKey(key);
    setDetail(null);
    setTitle(newTitle.trim());
    setHtml('');
    setButtons([]);
    setDirty(true);
  }

  /* ---------------- 待审（管理员） ---------------- */

  const loadReview = useCallback(async () => {
    setReviewLoading(true);
    setReviewError(null);
    try {
      const items = await siteApi.notes.review();
      setReviewItems(items);
      setReviewSelected((prev) => {
        if (!prev) return items.length > 0 ? items[0] : null;
        const same = items.find((item) => item.id === prev.id);
        return same ?? (items.length > 0 ? items[0] : null);
      });
    } catch (err) {
      const e = err as { message?: string };
      setReviewError(e?.message || '待审列表加载失败');
    } finally {
      setReviewLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab !== 'review' || !isAdmin) return;
    void loadReview();
  }, [tab, isAdmin, loadReview]);

  // 选中待审条目时把正文回填到可编辑区（管理员可通过时顺手修正）
  useEffect(() => {
    if (!reviewSelected) {
      setReviewTitle('');
      setReviewHtml('');
      setReviewButtons([]);
      return;
    }
    setReviewTitle(reviewSelected.title || '');
    setReviewHtml(reviewSelected.html || '');
    setReviewButtons(Array.isArray(reviewSelected.buttons) ? reviewSelected.buttons : []);
  }, [reviewSelected]);

  async function approveReview() {
    if (!reviewSelected) return;
    const buttonError = validateNoteButtons(reviewButtons);
    if (buttonError) {
      notify(buttonError, 'warning');
      return;
    }
    setReviewBusy(true);
    try {
      await siteApi.notes.approve(reviewSelected.id, {
        title: reviewTitle.trim() || undefined,
        html: reviewHtml,
        buttons: reviewButtons,
      });
      notify('已通过审核并发布到站点', 'success');
      await loadReview();
      await reloadList();
      setRefreshTick((v) => v + 1);
    } catch {
      /* 已由 client 拦截器统一 toast */
    } finally {
      setReviewBusy(false);
    }
  }

  async function rejectReview() {
    if (!reviewSelected) return;
    const reason = rejectReason.trim();
    if (!reason) {
      notify('请填写驳回原因', 'warning');
      return;
    }
    setReviewBusy(true);
    try {
      await siteApi.notes.reject(reviewSelected.id, reason);
      notify('已驳回该草稿', 'success');
      setRejectOpen(false);
      setRejectReason('');
      await loadReview();
      await reloadList();
    } catch {
      /* 已由 client 拦截器统一 toast */
    } finally {
      setReviewBusy(false);
    }
  }

  /* ---------------- 回收站（管理员） ---------------- */

  const loadTrash = useCallback(async () => {
    setTrashLoading(true);
    setTrashError(null);
    try {
      setTrashItems(await siteApi.notes.trash());
    } catch (err) {
      const e = err as { message?: string };
      setTrashError(e?.message || '回收站加载失败');
    } finally {
      setTrashLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab !== 'trash' || !isAdmin) return;
    void loadTrash();
  }, [tab, isAdmin, loadTrash]);

  /** 还原回收站条目：写回 site_notes 并重新发布 notes.json */
  async function restoreTrashItem(item: SiteNoteTrashItem) {
    setTrashBusyId(item.id);
    try {
      await siteApi.notes.restoreTrash(item.id);
      notify(`已还原「${item.title || item.key}」并重新发布`, 'success');
      await loadTrash();
      await reloadList();
      setRefreshTick((v) => v + 1);
    } catch {
      /* 已由 client 拦截器统一 toast */
    } finally {
      setTrashBusyId(null);
    }
  }

  /** 彻底删除（不可恢复）：弹二次确认后执行 */
  async function purgeTrashItem() {
    if (!purgeTarget) return;
    setPurgeBusy(true);
    try {
      await siteApi.notes.purgeTrash(purgeTarget.id);
      notify('已彻底删除，无法恢复', 'success');
      setPurgeTarget(null);
      await loadTrash();
    } catch {
      /* 已由 client 拦截器统一 toast */
    } finally {
      setPurgeBusy(false);
    }
  }

  /* ---------------- 渲染 ---------------- */

  const editorDisabled = !selectedKey || detailLoading || busy;

  const leftList = (
    <Card>
      <CardContent sx={{ p: 1 }}>
        <Typography variant="subtitle2" sx={{ px: 1, pt: 0.5, pb: 0.75 }}>
          已发布提示（{published.length}）
        </Typography>
        {listLoading ? (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 3 }}>
            <CircularProgress size={22} />
          </Box>
        ) : published.length === 0 ? (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', px: 1, pb: 1 }}>
            暂无已发布提示
          </Typography>
        ) : (
          <List dense disablePadding>
            {published.map((note, index) => {
              const busy = appearanceBusy === `order-${note.key}` || appearanceBusy === `color-${note.key}`;
              return (
                <Box
                  key={note.key}
                  sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mb: 0.25 }}
                >
                  <ListItemButton
                    selected={note.key === selectedKey && !isNewKey}
                    onClick={() => selectNote(note.key)}
                    sx={{ borderRadius: '8px', flex: 1, minWidth: 0 }}
                  >
                    <ListItemText
                      primary={note.title || note.key}
                      secondary={`${note.key} · 排序 ${note.sort}`}
                      primaryTypographyProps={{ fontSize: 13 }}
                      secondaryTypographyProps={{ fontSize: 11 }}
                    />
                  </ListItemButton>
                  {isAdmin ? (
                    <Stack direction="row" spacing={0.25} alignItems="center">
                      <Tooltip title="上移">
                        <span>
                          <IconButton
                            size="small"
                            aria-label="上移"
                            disabled={busy || index === 0}
                            onClick={() => void movePublishedNote(index, -1)}
                          >
                            <ArrowUpwardIcon fontSize="small" />
                          </IconButton>
                        </span>
                      </Tooltip>
                      <Tooltip title="下移">
                        <span>
                          <IconButton
                            size="small"
                            aria-label="下移"
                            disabled={busy || index === published.length - 1}
                            onClick={() => void movePublishedNote(index, 1)}
                          >
                            <ArrowDownwardIcon fontSize="small" />
                          </IconButton>
                        </span>
                      </Tooltip>
                      <Tooltip title="标题胶囊颜色">
                        <Select
                          size="small"
                          value={note.color || 'default'}
                          disabled={busy}
                          onChange={(e) =>
                            void changePublishedColor(note, e.target.value as SiteNoteColor)
                          }
                          renderValue={(value) => (
                            <Stack direction="row" spacing={0.5} alignItems="center">
                              <Box
                                sx={{
                                  width: 10,
                                  height: 10,
                                  borderRadius: '50%',
                                  bgcolor: noteColorHex(String(value)),
                                  flexShrink: 0,
                                }}
                              />
                              <Typography variant="caption">
                                {NOTE_COLOR_OPTIONS.find((item) => item.value === value)?.label || '默认'}
                              </Typography>
                            </Stack>
                          )}
                          sx={{ height: 30, minWidth: 88, fontSize: 12 }}
                        >
                          {NOTE_COLOR_OPTIONS.map((option) => (
                            <MenuItem key={option.value} value={option.value}>
                              <Stack direction="row" spacing={1} alignItems="center">
                                <Box
                                  sx={{
                                    width: 12,
                                    height: 12,
                                    borderRadius: '50%',
                                    bgcolor: option.hex,
                                  }}
                                />
                                <Typography variant="body2">{option.label}</Typography>
                              </Stack>
                            </MenuItem>
                          ))}
                        </Select>
                      </Tooltip>
                    </Stack>
                  ) : null}
                </Box>
              );
            })}
          </List>
        )}
        {myDrafts.length > 0 ? (
          <>
            <Divider sx={{ my: 1 }} />
            <Typography variant="subtitle2" sx={{ px: 1, pb: 0.75 }}>
              我的草稿（{myDrafts.length}）
            </Typography>
            <List dense disablePadding>
              {myDrafts.map((draft) => (
                <ListItemButton
                  key={`draft-${draft.id}`}
                  selected={draft.noteKey === selectedKey && !isNewKey}
                  onClick={() => selectNote(draft.noteKey)}
                  sx={{ borderRadius: '8px', mb: 0.25 }}
                >
                  <ListItemText
                    primary={draft.title || draft.noteKey}
                    secondary={draft.noteKey}
                    primaryTypographyProps={{ fontSize: 13 }}
                    secondaryTypographyProps={{ fontSize: 11 }}
                  />
                  <Chip
                    size="small"
                    color={statusChipColor(draft.status)}
                    label={noteStatusLabel(draft.status)}
                    sx={{ ml: 1 }}
                  />
                </ListItemButton>
              ))}
            </List>
          </>
        ) : null}
      </CardContent>
    </Card>
  );

  const editorCard = (
    <Card>
      <CardContent sx={{ p: { xs: 1.5, md: 2 } }}>
        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          spacing={1}
          alignItems={{ sm: 'center' }}
          justifyContent="space-between"
          sx={{ mb: 1.5 }}
        >
          <Box sx={{ minWidth: 0 }}>
            <Stack direction="row" spacing={0.75} alignItems="center" sx={{ flexWrap: 'wrap' }}>
              <Typography variant="subtitle2">{isNewKey ? '新建提示' : '编辑提示'}</Typography>
              {selectedKey ? <Chip size="small" variant="outlined" label={selectedKey} /> : null}
              {activeDraftStatus ? (
                <Chip size="small" color={statusChipColor(activeDraftStatus)} label={noteStatusLabel(activeDraftStatus)} />
              ) : null}
              {detail?.published ? <Chip size="small" color="success" variant="outlined" label="已发布" /> : null}
              {dirty ? <Chip size="small" variant="outlined" label="有未保存修改" /> : null}
            </Stack>
            <Typography variant="caption" color="text.secondary">
              提交审核后由管理员在「待审」中通过；管理员也可直接发布。
            </Typography>
          </Box>
          <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap' }}>
            <Button
              size="small"
              variant="outlined"
              startIcon={busy ? <CircularProgress size={14} color="inherit" /> : <SaveIcon />}
              onClick={() => void saveNote(false)}
              disabled={editorDisabled}
            >
              保存草稿
            </Button>
            <Button
              size="small"
              variant="outlined"
              startIcon={<SendIcon />}
              onClick={() => void saveNote(true)}
              disabled={editorDisabled}
            >
              提交审核
            </Button>
            {activeDraftStatus === 'pending' ? (
              <Button size="small" startIcon={<UndoIcon />} onClick={() => void withdrawNote()} disabled={busy}>
                撤回待审
              </Button>
            ) : null}
            {isAdmin ? (
              <Button
                size="small"
                variant="contained"
                startIcon={<PublishIcon />}
                onClick={() => void publishNote()}
                disabled={editorDisabled}
              >
                直接发布
              </Button>
            ) : null}
            {isAdmin && selectedKey ? (
              <Button size="small" startIcon={<HistoryIcon />} onClick={() => void openHistory()}>
                修改留痕
              </Button>
            ) : null}
            {isAdmin && selectedKey ? (
              <Button
                size="small"
                color="error"
                startIcon={<DeleteOutlineIcon />}
                onClick={() => setDeleteOpen(true)}
                disabled={busy}
              >
                删除
              </Button>
            ) : null}
          </Stack>
        </Stack>

        {listError ? <Alert severity="error" sx={{ mb: 1.5 }}>{listError}</Alert> : null}

        {!selectedKey ? (
          <Box sx={{ py: 6, textAlign: 'center' }}>
            <Typography color="text.secondary" sx={{ mb: 1 }}>
              从左侧选择一条提示开始编辑，或新建一条提示
            </Typography>
            <Button size="small" startIcon={<AddIcon />} onClick={openNewNote}>
              新建提示
            </Button>
          </Box>
        ) : detailLoading ? (
          <LoadingState loading minHeight={320} />
        ) : (
          <Stack spacing={1.5}>
            <TextField
              label="标题"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value.slice(0, TITLE_MAX));
                setDirty(true);
              }}
              helperText={`${title.length} / ${TITLE_MAX}`}
              FormHelperTextProps={{ sx: { textAlign: 'right' } }}
              fullWidth
              size="small"
            />
            <NoteButtonsEditor
              buttons={buttons}
              onChange={(next) => {
                setButtons(next);
                setDirty(true);
              }}
              disabled={editorDisabled}
            />
            <Box>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.75 }}>
                正文（支持标题 / 列表 / 引用 / 链接等排版；入库前后端按白名单清洗，去 script/iframe/on*/javascript:）
              </Typography>
              <RichTextEditor
                value={html}
                onChange={(next) => {
                  setHtml(next);
                  setDirty(true);
                }}
                minHeight={360}
                disabled={editorDisabled}
                placeholder="在这里输入正文：可加标题、列表、引用与链接；也可以在源码模式里直接写 HTML"
                maxLength={TEXT_MAX}
              />
            </Box>
          </Stack>
        )}
      </CardContent>
    </Card>
  );

  const reviewCard = (
    <Card>
      <CardContent sx={{ p: { xs: 1.5, md: 2 } }}>
        {reviewError ? <Alert severity="error" sx={{ mb: 1.5 }}>{reviewError}</Alert> : null}
        <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1.5 }}>
          <Button size="small" startIcon={<RefreshIcon />} onClick={() => void loadReview()} disabled={reviewLoading}>
            刷新待审
          </Button>
        </Stack>
        {reviewLoading ? (
          <LoadingState loading minHeight={260} />
        ) : reviewItems.length === 0 ? (
          <LoadingState empty emptyText="暂无待审草稿" minHeight={220} />
        ) : (
          <Stack spacing={1.5}>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
              <TextField
                label="标题（可通过时修正）"
                value={reviewTitle}
                onChange={(e) => setReviewTitle(e.target.value.slice(0, TITLE_MAX))}
                size="small"
                sx={{ flexGrow: 1 }}
              />
              <Stack direction="row" spacing={1}>
                <Button
                  size="small"
                  variant="contained"
                  color="success"
                  startIcon={reviewBusy ? <CircularProgress size={14} color="inherit" /> : <CheckIcon />}
                  onClick={() => void approveReview()}
                  disabled={reviewBusy || !reviewSelected}
                >
                  通过并发布
                </Button>
                <Button
                  size="small"
                  color="error"
                  startIcon={<CloseIcon />}
                  onClick={() => {
                    setRejectReason('');
                    setRejectOpen(true);
                  }}
                  disabled={reviewBusy || !reviewSelected}
                >
                  驳回
                </Button>
              </Stack>
            </Stack>
            <NoteButtonsEditor
              buttons={reviewButtons}
              onChange={setReviewButtons}
              disabled={reviewBusy || !reviewSelected}
            />
            <Box>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.75 }}>
                正文（可通过时修正，同样按白名单清洗后发布）
              </Typography>
              <RichTextEditor
                value={reviewHtml}
                onChange={(next) => setReviewHtml(next)}
                minHeight={280}
                disabled={reviewBusy || !reviewSelected}
                placeholder="待审正文"
                maxLength={TEXT_MAX}
              />
            </Box>
            {reviewSelected ? (
              <Typography variant="caption" color="text.secondary">
                提交人：{reviewSelected.submitter || '—'} · 提交时间：
                {formatDateTime(reviewSelected.updatedAt || reviewSelected.createdAt)} · key：{reviewSelected.noteKey}
              </Typography>
            ) : null}
          </Stack>
        )}
      </CardContent>
    </Card>
  );

  const trashCard = (
    <Card>
      <CardContent sx={{ p: { xs: 1.5, md: 2 } }}>
        {trashError ? <Alert severity="error" sx={{ mb: 1.5 }}>{trashError}</Alert> : null}
        <Stack
          direction="row"
          spacing={1}
          alignItems="center"
          justifyContent="space-between"
          sx={{ mb: 1.5 }}
        >
          <Typography variant="subtitle2">回收站（{trashItems.length}）</Typography>
          <Button
            size="small"
            startIcon={<RefreshIcon />}
            onClick={() => void loadTrash()}
            disabled={trashLoading}
          >
            刷新回收站
          </Button>
        </Stack>
        <Alert severity="info" sx={{ mb: 1.5 }}>
          删除提示只是移入回收站：可在此还原（会重新发布 notes.json）；
          「彻底删除」会永久移除快照，不可恢复。
        </Alert>
        {trashLoading ? (
          <LoadingState loading minHeight={240} />
        ) : trashItems.length === 0 ? (
          <LoadingState empty emptyText="回收站为空" minHeight={200} />
        ) : (
          <TableContainer>
            <Table size="small" sx={{ minWidth: 760 }}>
              <TableHead>
                <TableRow>
                  <TableCell>标题</TableCell>
                  <TableCell width={180}>提示 id</TableCell>
                  <TableCell width={110}>原排序</TableCell>
                  <TableCell width={120}>删除人</TableCell>
                  <TableCell width={170}>删除时间</TableCell>
                  <TableCell width={190} align="right">
                    操作
                  </TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {trashItems.map((item) => (
                  <TableRow key={item.id} hover>
                    <TableCell>
                      <Typography variant="body2">{item.title || item.key}</Typography>
                    </TableCell>
                    <TableCell>
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        sx={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' }}
                      >
                        {item.key}
                      </Typography>
                    </TableCell>
                    <TableCell>{item.sort}</TableCell>
                    <TableCell>
                      <Typography variant="caption" color="text.secondary">
                        {item.deletedBy || '—'}
                      </Typography>
                    </TableCell>
                    <TableCell>
                      <Typography variant="caption" color="text.secondary">
                        {formatDateTime(item.deletedAt)}
                      </Typography>
                    </TableCell>
                    <TableCell align="right">
                      <Stack direction="row" spacing={0.75} justifyContent="flex-end">
                        <Tooltip title="还原并重新发布到站点">
                          <span>
                            <Button
                              size="small"
                              startIcon={<RestoreFromTrashIcon />}
                              onClick={() => void restoreTrashItem(item)}
                              disabled={trashBusyId !== null || purgeBusy}
                            >
                              还原
                            </Button>
                          </span>
                        </Tooltip>
                        <Button
                          size="small"
                          color="error"
                          startIcon={<DeleteForeverIcon />}
                          onClick={() => setPurgeTarget(item)}
                          disabled={trashBusyId !== null || purgeBusy}
                        >
                          彻底删除
                        </Button>
                      </Stack>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </CardContent>
    </Card>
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
            提示管理
          </Typography>
          <Typography variant="caption" color="text.secondary">
            提示条目经「投稿 → 审核 → 发布」写入站点 data/notes.json；驳回后可修改再次提交。
          </Typography>
        </Box>
        <Stack direction="row" spacing={1}>
          <Button size="small" startIcon={<AddIcon />} onClick={openNewNote}>
            新建提示
          </Button>
          <Button size="small" startIcon={<RefreshIcon />} onClick={() => void reloadList()} disabled={listLoading}>
            刷新
          </Button>
        </Stack>
      </Stack>

      <Tabs
        value={tab}
        onChange={(_, next: 'edit' | 'review' | 'trash') => setTab(next)}
        variant="scrollable"
        scrollButtons={false}
        sx={{ mb: 2, borderBottom: '1px solid', borderColor: 'divider', minHeight: 40 }}
      >
        <Tab value="edit" label="提示编辑" sx={{ minHeight: 40 }} />
        {isAdmin ? (
          <Tab
            value="review"
            label={
              pendingCount > 0 ? (
                <Stack direction="row" spacing={0.75} alignItems="center">
                  <span>待审</span>
                  <Chip size="small" color="warning" label={pendingCount} sx={{ height: 18, fontSize: 11 }} />
                </Stack>
              ) : (
                '待审'
              )
            }
            sx={{ minHeight: 40 }}
          />
        ) : null}
        {isAdmin ? <Tab value="trash" label="回收站" sx={{ minHeight: 40 }} /> : null}
      </Tabs>

      {tab === 'edit' ? (
        <Box
          sx={{
            display: 'flex',
            flexDirection: { xs: 'column', lg: 'row' },
            gap: 2,
            alignItems: 'flex-start',
          }}
        >
          <Box sx={{ width: { xs: '100%', lg: 300 }, flexShrink: 0 }}>{leftList}</Box>
          <Box sx={{ flexGrow: 1, minWidth: 0, width: '100%' }}>{editorCard}</Box>
        </Box>
      ) : tab === 'review' ? (
        <Box
          sx={{
            display: 'flex',
            flexDirection: { xs: 'column', lg: 'row' },
            gap: 2,
            alignItems: 'flex-start',
          }}
        >
          <Box sx={{ width: { xs: '100%', lg: 300 }, flexShrink: 0 }}>
            <Card>
              <CardContent sx={{ p: 1 }}>
                <Typography variant="subtitle2" sx={{ px: 1, pt: 0.5, pb: 0.75 }}>
                  待审草稿（{reviewItems.length}）
                </Typography>
                {reviewItems.length === 0 ? (
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', px: 1, pb: 1 }}>
                    暂无待审草稿
                  </Typography>
                ) : (
                  <List dense disablePadding>
                    {reviewItems.map((item) => (
                      <ListItemButton
                        key={item.id}
                        selected={reviewSelected?.id === item.id}
                        onClick={() => setReviewSelected(item)}
                        sx={{ borderRadius: '8px', mb: 0.25 }}
                      >
                        <ListItemText
                          primary={item.title || item.noteKey}
                          secondary={`${item.noteKey} · ${item.submitter || '—'}`}
                          primaryTypographyProps={{ fontSize: 13 }}
                          secondaryTypographyProps={{ fontSize: 11 }}
                        />
                      </ListItemButton>
                    ))}
                  </List>
                )}
              </CardContent>
            </Card>
          </Box>
          <Box sx={{ flexGrow: 1, minWidth: 0, width: '100%' }}>{reviewCard}</Box>
        </Box>
      ) : (
        trashCard
      )}

      {/* 新建提示 */}
      <Dialog open={newOpen} onClose={() => setNewOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>新建提示</DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ mb: 2 }}>
            提示 id 是站点 data/notes.json 中的 id，发布后一般不再修改；仅支持小写字母、数字与短横线（如 ct-mri）。
          </DialogContentText>
          <Stack spacing={1.5}>
            <TextField
              label="提示 id"
              value={newKey}
              onChange={(e) => setNewKey(e.target.value.slice(0, 32))}
              placeholder="如 b1-maintenance"
              autoFocus
              fullWidth
              size="small"
            />
            <TextField
              label="标题"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value.slice(0, TITLE_MAX))}
              fullWidth
              size="small"
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setNewOpen(false)}>取消</Button>
          <Button variant="contained" onClick={confirmNewNote}>
            开始编辑
          </Button>
        </DialogActions>
      </Dialog>

      {/* 删除确认（移入回收站，可还原） */}
      <Dialog open={deleteOpen} onClose={() => (busy ? undefined : setDeleteOpen(false))} fullWidth maxWidth="xs">
        <DialogTitle>删除提示</DialogTitle>
        <DialogContent>
          <DialogContentText>
            确定删除提示「{title || selectedKey}」？删除后会移入「回收站」并立即重新发布 notes.json（站点不再展示该提示）；
            可在回收站中还原，或在那里彻底删除。
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteOpen(false)} disabled={busy}>
            取消
          </Button>
          <Button color="error" variant="contained" onClick={() => void deleteNote()} disabled={busy}>
            {busy ? '删除中…' : '移入回收站'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* 彻底删除确认（不可恢复） */}
      <Dialog
        open={purgeTarget !== null}
        onClose={() => (purgeBusy ? undefined : setPurgeTarget(null))}
        fullWidth
        maxWidth="xs"
      >
        <DialogTitle>彻底删除</DialogTitle>
        <DialogContent>
          <DialogContentText>
            确定彻底删除提示「{purgeTarget?.title || purgeTarget?.key}」？彻底删除会永久移除回收站中的快照，
            <strong>不可恢复</strong>，也不会影响站点当前已发布的内容。
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPurgeTarget(null)} disabled={purgeBusy}>
            取消
          </Button>
          <Button color="error" variant="contained" onClick={() => void purgeTrashItem()} disabled={purgeBusy}>
            {purgeBusy ? '删除中…' : '确认彻底删除'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* 驳回原因 */}
      <Dialog open={rejectOpen} onClose={() => (reviewBusy ? undefined : setRejectOpen(false))} fullWidth maxWidth="xs">
        <DialogTitle>驳回草稿</DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ mb: 1.5 }}>
            驳回原因会记入留痕，作者可修改后重新提交。
          </DialogContentText>
          <TextField
            label="驳回原因"
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            multiline
            minRows={3}
            fullWidth
            autoFocus
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRejectOpen(false)} disabled={reviewBusy}>
            取消
          </Button>
          <Button color="error" variant="contained" onClick={() => void rejectReview()} disabled={reviewBusy}>
            {reviewBusy ? '提交中…' : '确认驳回'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* 修改留痕 */}
      <Dialog open={historyOpen} onClose={() => setHistoryOpen(false)} fullWidth maxWidth="md">
        <DialogTitle>修改留痕：{selectedKey}</DialogTitle>
        <DialogContent>
          {historyLoading ? (
            <LoadingState loading minHeight={200} />
          ) : historyItems.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              暂无留痕记录
            </Typography>
          ) : (
            <Stack spacing={1} sx={{ maxHeight: '55vh', overflowY: 'auto' }}>
              {historyItems.map((item) => (
                <Box
                  key={item.id}
                  sx={{ p: 1.25, borderRadius: '10px', border: '1px solid', borderColor: 'divider' }}
                >
                  <Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: 'wrap' }}>
                    <Chip size="small" label={noteActionLabel(item.action)} />
                    <Typography variant="caption" color="text.secondary">
                      {formatDateTime(item.createdAt)}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      操作者：{item.actor || '—'}
                    </Typography>
                  </Stack>
                  {item.title ? (
                    <Typography variant="body2" sx={{ mt: 0.5 }}>
                      标题：{item.title}
                    </Typography>
                  ) : null}
                  {item.note ? (
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.25 }}>
                      备注：{item.note}
                    </Typography>
                  ) : null}
                </Box>
              ))}
            </Stack>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setHistoryOpen(false)}>关闭</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
