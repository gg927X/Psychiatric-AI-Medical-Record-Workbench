/**
 * 提示投稿（/submit-note，任何已登录账号，含 role=user）。
 *
 * 为什么单独一页：统一后台的 /site/* 只给 admin/editor，但科室同事需要「投稿 → 审核 → 发布」。
 * 后端为自助投稿单独挂了 siteSubmit.routes.js（挂载早于 site.routes.js），只开放：
 *   GET  /api/site/notes            已发布 + 我的草稿
 *   GET  /api/site/notes/:key       单条（已发布正文；我的草稿由列表给出）
 *   PUT  /api/site/notes/:key       保存草稿 / 提交审核
 *   POST /api/site/notes/:key/withdraw 撤回待审
 * 审核、删除、排序、直接发布仍只在「提示管理」里由管理员操作——本页**不展示任何管理员按钮**。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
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
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import AddIcon from '@mui/icons-material/Add';
import RefreshIcon from '@mui/icons-material/Refresh';
import SaveIcon from '@mui/icons-material/Save';
import SendIcon from '@mui/icons-material/Send';
import UndoIcon from '@mui/icons-material/Undo';
import { siteApi } from '../api/site';
import { notify } from '../api/notify';
import LoadingState from '../components/LoadingState';
import RichTextEditor from '../components/RichTextEditor';
import { useApi } from '../hooks/useApi';
import type { SiteNoteDetail, SiteNoteDraftBrief, SiteNoteSavePayload } from '../types';
import { noteStatusLabel } from '../utils/siteFormat';

const TITLE_MAX = 60;
/** 正文纯文本字数上限：后端正文上限 200KB 字节，含中文按 UTF-8 约 3 字节/字，这里取 60000 字留余量 */
const TEXT_MAX = 60000;
/** 与后端 noteService.KEY_RE 一致 */
const KEY_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** 草稿状态 → Chip 颜色 */
function statusChipColor(status?: string | null): 'warning' | 'success' | 'default' | 'error' {
  if (status === 'pending') return 'warning';
  if (status === 'approved') return 'success';
  if (status === 'rejected') return 'error';
  return 'default';
}

/** 自动生成一个合法且不易冲突的提示 id：note-<毫秒时间戳> */
function makeDefaultKey(): string {
  return `note-${Date.now()}`;
}

export default function SubmitNotePage() {
  const {
    data: listData,
    loading: listLoading,
    error: listError,
    reload: reloadList,
  } = useApi(() => siteApi.notes.list(), []);
  const published = useMemo(() => listData?.published ?? [], [listData]);
  const myDrafts = useMemo(() => listData?.myDrafts ?? [], [listData]);
  /** 详情 effect 里要读最新草稿列表，但不想把 myDrafts 放进依赖（否则刷新列表会覆盖正在编辑的内容） */
  const myDraftsRef = useRef<SiteNoteDraftBrief[]>(myDrafts);
  myDraftsRef.current = myDrafts;

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [detail, setDetail] = useState<SiteNoteDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [title, setTitle] = useState('');
  const [html, setHtml] = useState('');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  /** 撤回待审后草稿从列表消失，不应把编辑器内容回填成已发布正文（否则用户刚写的内容丢失） */
  const skipAutofillRef = useRef(false);

  // 新建投稿
  const [newOpen, setNewOpen] = useState(false);
  const [newKey, setNewKey] = useState('');

  const publishedNote = useMemo(
    () => (selectedKey ? published.find((note) => note.key === selectedKey) ?? null : null),
    [published, selectedKey],
  );
  const activeDraft = useMemo(
    () => (selectedKey ? myDrafts.find((draft) => draft.noteKey === selectedKey) ?? null : null),
    [myDrafts, selectedKey],
  );
  const draftStatus = activeDraft?.status ?? detail?.myDraft?.status ?? null;
  const pendingLock = draftStatus === 'pending';

  /** 打开某条条目（有未保存修改先确认） */
  function selectNote(key: string) {
    if (key === selectedKey && !isNew) return;
    if (dirty && !window.confirm('当前编辑内容尚未保存，切换后将丢失。确定继续？')) return;
    setIsNew(false);
    setSelectedKey(key);
  }

  // 首次进入：优先选中第一条已发布提示；没有就选第一条我的投稿
  useEffect(() => {
    if (selectedKey || isNew) return;
    const first = published[0]?.key ?? myDrafts[0]?.noteKey;
    if (first) setSelectedKey(first);
  }, [published, myDrafts, selectedKey, isNew]);

  // 载入已发布正文 + 我的草稿（普通用户的详情接口不返回 myDraft，统一用列表里的 myDrafts）
  useEffect(() => {
    if (!selectedKey || isNew) {
      if (isNew) setDetail(null);
      return undefined;
    }
    let alive = true;
    setDetailLoading(true);
    siteApi.notes
      .detail(selectedKey)
      .then((d) => {
        if (!alive) return;
        setDetail(d);
        // 撤回后保留用户正在编辑的内容（见 skipAutofillRef 注释）
        if (skipAutofillRef.current) {
          skipAutofillRef.current = false;
          return;
        }
        const draft = myDraftsRef.current.find((item) => item.noteKey === selectedKey) ?? null;
        setTitle(draft ? draft.title : d.title || '');
        setHtml(draft && typeof draft.html === 'string' ? draft.html : d.html || '');
        setDirty(false);
      })
      .catch((err: { message?: string }) => {
        if (!alive) return;
        setDetail(null);
        notify(err?.message || '提示内容加载失败', 'error');
      })
      .finally(() => {
        if (alive) setDetailLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedKey, isNew, refreshTick]);

  /** 保存草稿；submit=true 时同时提交审核 */
  async function saveNote(submit: boolean) {
    if (!selectedKey) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      notify('请填写提示标题', 'warning');
      return;
    }
    setBusy(true);
    try {
      const payload: SiteNoteSavePayload = { title: cleanTitle, html, submit };
      await siteApi.notes.save(selectedKey, payload);
      notify(submit ? '已提交审核，管理员通过后发布到导航站' : '草稿已保存', 'success');
      setDirty(false);
      setIsNew(false);
      await reloadList();
      setRefreshTick((v) => v + 1);
    } catch {
      /* 已由 client 拦截器统一 toast */
    } finally {
      setBusy(false);
    }
  }

  /** 撤回自己的待审投稿 */
  async function withdrawNote() {
    if (!selectedKey) return;
    setBusy(true);
    try {
      await siteApi.notes.withdraw(selectedKey);
      notify('已撤回待审投稿，可继续编辑后重新提交', 'success');
      // 撤回后草稿不再出现在「我的投稿」，保留编辑器里当前内容，避免刚写的正文丢失
      skipAutofillRef.current = true;
      setDirty(true);
      await reloadList();
      setRefreshTick((v) => v + 1);
    } catch {
      /* 已由 client 拦截器统一 toast */
    } finally {
      setBusy(false);
    }
  }

  function openNewNote() {
    setNewKey(makeDefaultKey());
    setNewOpen(true);
  }

  function confirmNewNote() {
    const key = newKey.trim().toLowerCase();
    if (!KEY_RE.test(key)) {
      notify('提示 id 仅支持 1-32 位小写字母/数字/短横线（如 note-2026）', 'warning');
      return;
    }
    // 已存在（已发布或已有我的草稿）时直接切过去继续编辑，避免重复建条目
    if (published.some((note) => note.key === key) || myDrafts.some((draft) => draft.noteKey === key)) {
      setNewOpen(false);
      notify('该提示 id 已存在，已切换到对应条目继续编辑', 'info');
      setIsNew(false);
      setSelectedKey(key);
      return;
    }
    setNewOpen(false);
    setIsNew(true);
    setSelectedKey(key);
    setDetail(null);
    setTitle('');
    setHtml('');
    setDirty(false);
  }

  const editorDisabled = !selectedKey || detailLoading || busy || pendingLock;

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
            {published.map((note) => (
              <ListItemButton
                key={note.key}
                selected={note.key === selectedKey && !isNew}
                onClick={() => selectNote(note.key)}
                sx={{ borderRadius: '8px', mb: 0.25 }}
              >
                <ListItemText
                  primary={note.title || note.key}
                  secondary={note.key}
                  primaryTypographyProps={{ fontSize: 13 }}
                  secondaryTypographyProps={{ fontSize: 11 }}
                />
              </ListItemButton>
            ))}
          </List>
        )}

        <Divider sx={{ my: 1 }} />
        <Typography variant="subtitle2" sx={{ px: 1, pb: 0.75 }}>
          我的投稿（{myDrafts.length}）
        </Typography>
        {myDrafts.length === 0 ? (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', px: 1, pb: 1 }}>
            暂无投稿，点上方「新建投稿」开始
          </Typography>
        ) : (
          <List dense disablePadding>
            {myDrafts.map((draft) => (
              <ListItemButton
                key={`draft-${draft.id}`}
                selected={draft.noteKey === selectedKey && !isNew}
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
        )}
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
              <Typography variant="subtitle2">{isNew ? '新建投稿' : '编辑投稿'}</Typography>
              {selectedKey ? <Chip size="small" variant="outlined" label={selectedKey} /> : null}
              {publishedNote ? <Chip size="small" color="success" variant="outlined" label="已发布" /> : null}
              {draftStatus ? (
                <Chip size="small" color={statusChipColor(draftStatus)} label={noteStatusLabel(draftStatus)} />
              ) : null}
              {dirty ? <Chip size="small" variant="outlined" label="有未保存修改" /> : null}
            </Stack>
            <Typography variant="caption" color="text.secondary">
              {publishedNote
                ? '这是已发布的提示：提交后作为修改稿等待管理员审核，审核通过才会替换线上内容。'
                : '投稿提交后由管理员审核，通过后发布到院内导航站。'}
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
              variant="contained"
              startIcon={<SendIcon />}
              onClick={() => void saveNote(true)}
              disabled={editorDisabled}
            >
              提交审核
            </Button>
            {draftStatus === 'pending' ? (
              <Button
                size="small"
                startIcon={<UndoIcon />}
                onClick={() => void withdrawNote()}
                disabled={busy}
              >
                撤回待审
              </Button>
            ) : null}
          </Stack>
        </Stack>

        {listError ? (
          <Alert severity="error" sx={{ mb: 1.5 }}>
            {listError}
          </Alert>
        ) : null}

        {pendingLock ? (
          <Alert severity="info" sx={{ mb: 1.5 }}>
            已提交审核，等待管理员处理。如需修改，请先「撤回待审」。
          </Alert>
        ) : null}

        {draftStatus === 'rejected' && activeDraft?.reviewNote ? (
          <Alert severity="warning" sx={{ mb: 1.5 }}>
            投稿被驳回：{activeDraft.reviewNote}。修改后可重新提交。
          </Alert>
        ) : null}

        {!selectedKey ? (
          <Box sx={{ py: 6, textAlign: 'center' }}>
            <Typography color="text.secondary" sx={{ mb: 1 }}>
              从左侧选择一条提示，或新建一条投稿
            </Typography>
            <Button size="small" startIcon={<AddIcon />} onClick={openNewNote}>
              新建投稿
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
              disabled={pendingLock || busy}
              fullWidth
              size="small"
            />
            <Box>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.75 }}>
                正文（支持标题 / 列表 / 引用 / 链接等排版；入库前后端按白名单清洗）
              </Typography>
              <RichTextEditor
                value={html}
                onChange={(next) => {
                  setHtml(next);
                  setDirty(true);
                }}
                minHeight={360}
                disabled={pendingLock || busy}
                placeholder="在这里输入提示正文：可加标题、列表、引用与链接；也可以在源码模式里直接写 HTML"
                maxLength={TEXT_MAX}
              />
            </Box>
          </Stack>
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
            提示投稿
          </Typography>
          <Typography variant="caption" color="text.secondary">
            给院内导航站投稿提示条目：保存草稿 → 提交审核 → 管理员通过后发布。任何登录账号都可以投稿。
          </Typography>
        </Box>
        <Stack direction="row" spacing={1}>
          <Button size="small" startIcon={<AddIcon />} onClick={openNewNote}>
            新建投稿
          </Button>
          <Button size="small" startIcon={<RefreshIcon />} onClick={() => void reloadList()} disabled={listLoading}>
            刷新
          </Button>
        </Stack>
      </Stack>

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

      {/* 新建投稿：key 自动生成 note-<时间戳>，可改；规则与后端一致 */}
      <Dialog open={newOpen} onClose={() => setNewOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>新建投稿</DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ mb: 2 }}>
            提示 id 是站点 data/notes.json 中的 id，仅支持小写字母、数字与短横线（1-32 位，如 note-2026）。
            已存在的 id 会直接切换到该条目继续编辑。
          </DialogContentText>
          <TextField
            label="提示 id"
            value={newKey}
            onChange={(e) => setNewKey(e.target.value.slice(0, 32))}
            helperText={`${newKey.length} / 32`}
            FormHelperTextProps={{ sx: { textAlign: 'right' } }}
            placeholder="如 note-2026"
            autoFocus
            fullWidth
            size="small"
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setNewOpen(false)}>取消</Button>
          <Button variant="contained" onClick={confirmNewNote}>
            开始编辑
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
