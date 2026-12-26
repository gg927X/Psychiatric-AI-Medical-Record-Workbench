/**
 * 提示正文富文本编辑器（基于 contenteditable 自研，零新增依赖）。
 *
 * 背景：提示管理 / 提示投稿两页原先用 `<textarea>` 直接写 HTML，对不懂 HTML 的同事不友好。
 * 这里只用浏览器原生 `document.execCommand`（Chrome 90 长期支持）覆盖基础排版，
 * 产出的仍然是 HTML 字符串——字段契约不变，入库前后端 sanitizeNoteHtml() 按白名单清洗。
 *
 * 关键交互约定（改动时请保持）：
 *  - 工具栏按钮 onMouseDown 里 preventDefault：不抢焦点，点击后原选区不丢，再 focus 回编辑区；
 *  - value 同步：仅当「外部 value」与当前 innerHTML 不同才写回 DOM，否则输入时会被重置光标；
 *  - 空内容归一化为空字符串（不残留 `<br>`），占位符用绝对定位覆盖层显示；
 *  - 源码模式切原生 textarea，切回可视化时把最新 HTML 渲染进 contenteditable；
 *  - 工具条/编辑区配色全部走 MUI 主题 token（primary / text / divider / alpha），
 *    不写死任何具体颜色，深色蓝主题与即将切换的「黑金」主题都能协调。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import Box from '@mui/material/Box';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { alpha, useTheme } from '@mui/material/styles';
import UndoIcon from '@mui/icons-material/Undo';
import RedoIcon from '@mui/icons-material/Redo';
import FormatBoldIcon from '@mui/icons-material/FormatBold';
import FormatItalicIcon from '@mui/icons-material/FormatItalic';
import FormatUnderlinedIcon from '@mui/icons-material/FormatUnderlined';
import FormatStrikethroughIcon from '@mui/icons-material/FormatStrikethrough';
import LooksTwoIcon from '@mui/icons-material/LooksTwo';
import Looks3Icon from '@mui/icons-material/Looks3';
import NotesIcon from '@mui/icons-material/Notes';
import FormatListBulletedIcon from '@mui/icons-material/FormatListBulleted';
import FormatListNumberedIcon from '@mui/icons-material/FormatListNumbered';
import FormatQuoteIcon from '@mui/icons-material/FormatQuote';
import LinkIcon from '@mui/icons-material/Link';
import LinkOffIcon from '@mui/icons-material/LinkOff';
import FormatClearIcon from '@mui/icons-material/FormatClear';
import CodeIcon from '@mui/icons-material/Code';
import WysiwygIcon from '@mui/icons-material/Wysiwyg';

export interface RichTextEditorProps {
  /** 正文 HTML（字段契约不变：仍是 HTML 字符串） */
  value: string;
  /** 内容变化回调；空内容回调空字符串 */
  onChange: (html: string) => void;
  /** 编辑区最小高度（px）；内容超出后内部滚动 */
  minHeight?: number;
  disabled?: boolean;
  placeholder?: string;
  /** 纯文本字数上限（可选）；超出上限的输入不会写入 */
  maxLength?: number;
}

interface ActiveState {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  ul: boolean;
  ol: boolean;
  link: boolean;
  /** 当前块级标签（h2/h3/p/blockquote/…），小写、不含尖括号 */
  block: string;
}

const EMPTY_ACTIVE: ActiveState = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  ul: false,
  ol: false,
  link: false,
  block: '',
};

const MONO_FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

/** 把 HTML 转纯文本（用于字数统计与判空） */
function htmlToText(html: string): string {
  if (!html) return '';
  const host = document.createElement('div');
  host.innerHTML = html;
  const text = host.textContent || '';
  return text.replace(/\u00a0/g, ' ').replace(/\u200b/g, '');
}

/** 纯文本字数：去掉首尾空白后按字符数统计 */
function countText(html: string): number {
  const text = htmlToText(html);
  return text.replace(/^\s+/, '').replace(/\s+$/, '').length;
}

/** 是否等价于空内容（只有 <br> / 空段落 / 空白），用于避免把 `<br>` 写进 state */
function isBlankHtml(html: string): boolean {
  if (!html || html.trim() === '') return true;
  // 图片 / 分隔线 / 表格也算有内容
  if (/<(img|hr|table|iframe|video|audio)\b/i.test(html)) return false;
  return htmlToText(html).replace(/\s+/g, '') === '';
}

/** 把光标放到编辑区末尾（外部回填 / 超限回滚后调用） */
function focusEditorAtEnd(el: HTMLElement) {
  el.focus();
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
}

/** 保存当前选区（window.prompt 会打断选区，恢复后再执行 createLink） */
function saveRange(): Range | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  try {
    return sel.getRangeAt(0).cloneRange();
  } catch {
    return null;
  }
}

function restoreRange(range: Range | null) {
  if (!range) return;
  const sel = window.getSelection();
  if (!sel) return;
  try {
    sel.removeAllRanges();
    sel.addRange(range);
  } catch {
    /* 选区已失效（DOM 变了），忽略 */
  }
}

/** 从当前光标向上的祖先里找 <a>，用于「编辑链接」回显原地址 */
function findAnchor(root: HTMLElement): HTMLAnchorElement | null {
  const sel = window.getSelection();
  let node: Node | null = sel && sel.rangeCount > 0 ? sel.getRangeAt(0).startContainer : null;
  while (node && node !== root) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as HTMLElement;
      if (el.tagName === 'A') return el as HTMLAnchorElement;
    }
    node = node.parentNode;
  }
  return null;
}

/** 纯文本粘贴时转义，再按换行拼 `<br>` 插入，保证换行不丢 */
function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** 拼接 HTML 属性值时再转义引号 */
function escapeAttr(text: string): string {
  return escapeHtml(text).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** 宽松补全 http(s)：只给裸域名补协议，站内相对路径原样保留 */
function normalizeHref(raw: string): string {
  const url = raw.trim();
  if (/^(https?:\/\/|mailto:|tel:|\/|#|\.{1,2}\/)/i.test(url)) return url;
  if (/^www\./i.test(url) || /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/|$)/i.test(url)) return `https://${url}`;
  return url;
}

function queryState(command: string): boolean {
  try {
    return document.queryCommandState(command);
  } catch {
    return false;
  }
}

function queryBlock(): string {
  try {
    const value = String(document.queryCommandValue('formatBlock') || '');
    return value.replace(/[<>]/g, '').toLowerCase();
  } catch {
    return '';
  }
}

interface ToolButtonProps {
  title: string;
  icon: ReactNode;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
}

/** 工具栏按钮：Tooltip + IconButton，mousedown preventDefault 保住编辑区选区 */
function ToolButton({ title, icon, onClick, active = false, disabled = false }: ToolButtonProps) {
  const theme = useTheme();
  return (
    <Tooltip title={title} enterDelay={350}>
      <span style={{ display: 'inline-flex' }}>
        <IconButton
          size="small"
          disabled={disabled}
          aria-label={title}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onClick}
          sx={{
            p: 0.625,
            borderRadius: 1.5,
            color: active ? 'primary.main' : 'text.secondary',
            bgcolor: active ? alpha(theme.palette.primary.main, 0.18) : 'transparent',
            boxShadow: active ? `inset 0 0 0 1px ${alpha(theme.palette.primary.main, 0.45)}` : 'none',
            transition: 'color .16s ease, background-color .16s ease, box-shadow .16s ease',
            '&:hover': {
              color: 'text.primary',
              bgcolor: alpha(theme.palette.common.white, 0.1),
            },
            '&.Mui-disabled': { color: 'text.disabled' },
            '& svg': { fontSize: 18 },
          }}
        >
          {icon}
        </IconButton>
      </span>
    </Tooltip>
  );
}

export default function RichTextEditor({
  value,
  onChange,
  minHeight = 240,
  disabled = false,
  placeholder = '在这里输入正文，可用上方工具栏排版…',
  maxLength,
}: RichTextEditorProps) {
  const theme = useTheme();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const composingRef = useRef(false);
  /** 最近一次「合法」内容的 HTML，超字数回滚时用 */
  const lastGoodHtmlRef = useRef(value || '');
  const noticeTimerRef = useRef<number | null>(null);
  const prevSourceModeRef = useRef(false);

  const [sourceMode, setSourceMode] = useState(false);
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState<ActiveState>(EMPTY_ACTIVE);
  const [notice, setNotice] = useState('');

  const textLength = useMemo(() => countText(value), [value]);
  const isEmpty = textLength === 0;
  const overLimit = maxLength != null && textLength >= maxLength;

  /** 临时提示（超字数 / 链接地址不合法），2.6s 后自动消失 */
  const showNotice = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice('');
      noticeTimerRef.current = null;
    }, 2600);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    };
  }, []);

  /** 从 DOM 读回内容并上报；空内容归一化成 ''，超字数回滚 */
  const emitFromDom = useCallback(() => {
    const el = editorRef.current;
    if (!el || disabled || composingRef.current) return;
    const raw = el.innerHTML;
    const html = isBlankHtml(raw) ? '' : raw;
    if (maxLength != null && countText(html) > maxLength) {
      el.innerHTML = lastGoodHtmlRef.current;
      focusEditorAtEnd(el);
      showNotice(`已达 ${maxLength} 字上限，超出部分未写入`);
      return;
    }
    lastGoodHtmlRef.current = html;
    if (noticeTimerRef.current === null && notice !== '') setNotice('');
    onChange(html);
  }, [disabled, maxLength, notice, onChange, showNotice]);

  // 外部 value 变化 → 写回 DOM；但输入过程中的「自己发出去的值」不写回，避免光标被重置
  useEffect(() => {
    if (sourceMode) return;
    const el = editorRef.current;
    if (!el) return;
    const next = value || '';
    if (el.innerHTML === next) {
      lastGoodHtmlRef.current = next;
      return;
    }
    // 编辑器里可能残留 `<br>`，与空字符串等价，不要为此重写 DOM
    if (isBlankHtml(el.innerHTML) && isBlankHtml(next)) {
      lastGoodHtmlRef.current = next;
      return;
    }
    el.innerHTML = next;
    lastGoodHtmlRef.current = next;
  }, [value, sourceMode]);

  // 源码模式 / 可视化模式切换后把焦点交给对应控件（切换时旧控件已卸载，焦点会掉到 body）
  useEffect(() => {
    if (prevSourceModeRef.current === sourceMode) return;
    prevSourceModeRef.current = sourceMode;
    if (disabled) return;
    if (sourceMode) {
      const textarea = rootRef.current ? rootRef.current.querySelector('textarea') : null;
      if (textarea) textarea.focus();
    } else {
      const el = editorRef.current;
      if (el) focusEditorAtEnd(el);
    }
  }, [sourceMode, disabled]);

  const refreshActive = useCallback(() => {
    const el = editorRef.current;
    setActive({
      bold: queryState('bold'),
      italic: queryState('italic'),
      underline: queryState('underline'),
      strike: queryState('strikeThrough'),
      ul: queryState('insertUnorderedList'),
      ol: queryState('insertOrderedList'),
      link: el ? findAnchor(el) !== null : false,
      block: queryBlock(),
    });
  }, []);

  // 选区变化时刷新工具栏按下态（只关心编辑区内部的选区）
  useEffect(() => {
    function handleSelectionChange() {
      if (sourceMode || disabled) return;
      const el = editorRef.current;
      if (!el) return;
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const node = sel.getRangeAt(0).commonAncestorContainer;
      if (el.contains(node)) refreshActive();
    }
    document.addEventListener('selectionchange', handleSelectionChange);
    return () => document.removeEventListener('selectionchange', handleSelectionChange);
  }, [sourceMode, disabled, refreshActive]);

  const handleInput = useCallback(() => {
    if (disabled || sourceMode || composingRef.current) return;
    emitFromDom();
  }, [disabled, sourceMode, emitFromDom]);

  /** 执行一条 execCommand，然后同步 DOM → state */
  const runCommand = useCallback(
    (command: string, arg?: string) => {
      if (disabled || sourceMode) return;
      const el = editorRef.current;
      if (!el) return;
      el.focus();
      try {
        document.execCommand(command, false, arg);
      } catch {
        /* 命令不被当前浏览器支持时静默忽略 */
      }
      emitFromDom();
      refreshActive();
    },
    [disabled, sourceMode, emitFromDom, refreshActive],
  );

  /** 套用块级格式（h2 / h3 / p / blockquote），已处于该格式时再点一次回到正文 */
  const applyBlock = useCallback(
    (tag: string) => {
      if (disabled || sourceMode) return;
      const el = editorRef.current;
      if (!el) return;
      el.focus();
      try {
        document.execCommand('formatBlock', false, `<${tag}>`);
      } catch {
        /* 忽略不支持的命令 */
      }
      emitFromDom();
      refreshActive();
    },
    [disabled, sourceMode, emitFromDom, refreshActive],
  );

  const toggleHeading = useCallback(
    (tag: 'h2' | 'h3') => {
      applyBlock(active.block === tag ? 'p' : tag);
    },
    [active.block, applyBlock],
  );

  const toggleQuote = useCallback(() => {
    applyBlock(active.block === 'blockquote' ? 'p' : 'blockquote');
  }, [active.block, applyBlock]);

  const clearFormatting = useCallback(() => {
    if (disabled || sourceMode) return;
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    try {
      document.execCommand('removeFormat');
      document.execCommand('unlink');
      document.execCommand('formatBlock', false, '<p>');
    } catch {
      /* 忽略不支持的命令 */
    }
    emitFromDom();
    refreshActive();
  }, [disabled, sourceMode, emitFromDom, refreshActive]);

  /** 插入 / 编辑链接：空 = 移除；拦截 javascript:/data:/vbscript: */
  const editLink = useCallback(() => {
    if (disabled || sourceMode) return;
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    const range = saveRange();
    const hasSelection = range !== null && !range.collapsed;
    const anchor = findAnchor(el);
    const current = anchor ? anchor.getAttribute('href') || '' : '';
    const input = window.prompt('链接地址（http/https、mailto: 或站内相对路径；留空 = 移除链接）', current || 'https://');
    if (input === null) {
      el.focus();
      return;
    }
    const url = input.trim();
    el.focus();
    restoreRange(range);
    if (!url) {
      try {
        document.execCommand('unlink');
      } catch {
        /* 忽略 */
      }
      emitFromDom();
      refreshActive();
      return;
    }
    if (/^(javascript|data|vbscript)\s*:/i.test(url)) {
      showNotice('不支持 javascript: / data: / vbscript: 链接');
      return;
    }
    const href = normalizeHref(url);
    try {
      if (hasSelection) {
        document.execCommand('createLink', false, href);
      } else {
        // 没有选中文字时 createLink 不生效：插入一个以地址为文字的链接
        document.execCommand('insertHTML', false, `<a href="${escapeAttr(href)}">${escapeHtml(href)}</a>`);
      }
    } catch {
      /* 忽略 */
    }
    emitFromDom();
    refreshActive();
  }, [disabled, sourceMode, emitFromDom, refreshActive, showNotice]);

  const handlePaste = useCallback(
    (event: React.ClipboardEvent<HTMLDivElement>) => {
      if (disabled || sourceMode) return;
      const clipboard = event.clipboardData;
      if (!clipboard) return;
      // 剪贴板里有 HTML（来自网页 / Word）：走浏览器默认粘贴，保留富文本；后端会白名单清洗
      if (clipboard.getData('text/html')) return;
      const text = clipboard.getData('text/plain');
      if (!text) return;
      // 纯文本：按换行转 `<br>` 插入，保证换行不丢
      event.preventDefault();
      const html = text
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .split('\n')
        .map(escapeHtml)
        .join('<br>');
      try {
        document.execCommand('insertHTML', false, html);
      } catch {
        /* 忽略 */
      }
      emitFromDom();
      refreshActive();
    },
    [disabled, sourceMode, emitFromDom, refreshActive],
  );

  /** 源码模式里直接编辑 HTML：同样受字数上限约束 */
  const handleSourceChange = useCallback(
    (next: string) => {
      if (disabled) return;
      if (maxLength != null && countText(next) > maxLength) {
        showNotice(`已达 ${maxLength} 字上限，超出部分未写入`);
        return;
      }
      lastGoodHtmlRef.current = next;
      onChange(next);
    },
    [disabled, maxLength, onChange, showNotice],
  );

  const toggleSourceMode = useCallback(() => {
    if (disabled) return;
    setSourceMode((prev) => !prev);
  }, [disabled]);

  const toolDisabled = disabled || sourceMode;

  return (
    <Box
      ref={rootRef}
      sx={{
        borderRadius: 2,
        border: '1px solid',
        borderColor: focused && !disabled ? 'primary.main' : 'divider',
        bgcolor: alpha(theme.palette.common.black, 0.22),
        opacity: disabled ? 0.62 : 1,
        overflow: 'hidden',
        transition: 'border-color .2s ease, box-shadow .2s ease, opacity .2s ease',
        boxShadow:
          focused && !disabled
            ? `0 0 0 3px ${alpha(theme.palette.primary.main, 0.16)}`
            : `inset 0 1px 0 ${alpha(theme.palette.common.white, 0.05)}`,
      }}
    >
      {/* 工具栏：深色玻璃；onMouseDown preventDefault 保住选区 */}
      <Box
        sx={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 0.25,
          px: 0.75,
          py: 0.5,
          borderBottom: '1px solid',
          borderColor: 'divider',
          bgcolor: alpha(theme.palette.common.white, 0.04),
          backdropFilter: 'blur(10px)',
          WebkitBackdropFilter: 'blur(10px)',
        }}
      >
        <ToolButton title="撤销（Ctrl+Z）" icon={<UndoIcon />} onClick={() => runCommand('undo')} disabled={toolDisabled} />
        <ToolButton title="重做（Ctrl+Y）" icon={<RedoIcon />} onClick={() => runCommand('redo')} disabled={toolDisabled} />
        <Divider orientation="vertical" flexItem sx={{ mx: 0.5, my: 0.75 }} />
        <ToolButton
          title="加粗（Ctrl+B）"
          icon={<FormatBoldIcon />}
          onClick={() => runCommand('bold')}
          active={active.bold}
          disabled={toolDisabled}
        />
        <ToolButton
          title="斜体（Ctrl+I）"
          icon={<FormatItalicIcon />}
          onClick={() => runCommand('italic')}
          active={active.italic}
          disabled={toolDisabled}
        />
        <ToolButton
          title="下划线（Ctrl+U）"
          icon={<FormatUnderlinedIcon />}
          onClick={() => runCommand('underline')}
          active={active.underline}
          disabled={toolDisabled}
        />
        <ToolButton
          title="删除线"
          icon={<FormatStrikethroughIcon />}
          onClick={() => runCommand('strikeThrough')}
          active={active.strike}
          disabled={toolDisabled}
        />
        <Divider orientation="vertical" flexItem sx={{ mx: 0.5, my: 0.75 }} />
        <ToolButton
          title="二级标题（H2，再点回到正文）"
          icon={<LooksTwoIcon />}
          onClick={() => toggleHeading('h2')}
          active={active.block === 'h2'}
          disabled={toolDisabled}
        />
        <ToolButton
          title="三级标题（H3，再点回到正文）"
          icon={<Looks3Icon />}
          onClick={() => toggleHeading('h3')}
          active={active.block === 'h3'}
          disabled={toolDisabled}
        />
        <ToolButton
          title="正文段落"
          icon={<NotesIcon />}
          onClick={() => applyBlock('p')}
          active={active.block === 'p'}
          disabled={toolDisabled}
        />
        <Divider orientation="vertical" flexItem sx={{ mx: 0.5, my: 0.75 }} />
        <ToolButton
          title="无序列表"
          icon={<FormatListBulletedIcon />}
          onClick={() => runCommand('insertUnorderedList')}
          active={active.ul}
          disabled={toolDisabled}
        />
        <ToolButton
          title="有序列表"
          icon={<FormatListNumberedIcon />}
          onClick={() => runCommand('insertOrderedList')}
          active={active.ol}
          disabled={toolDisabled}
        />
        <ToolButton
          title="引用块"
          icon={<FormatQuoteIcon />}
          onClick={toggleQuote}
          active={active.block === 'blockquote'}
          disabled={toolDisabled}
        />
        <Divider orientation="vertical" flexItem sx={{ mx: 0.5, my: 0.75 }} />
        <ToolButton
          title="插入 / 编辑链接"
          icon={<LinkIcon />}
          onClick={editLink}
          active={active.link}
          disabled={toolDisabled}
        />
        <ToolButton
          title="取消链接"
          icon={<LinkOffIcon />}
          onClick={() => runCommand('unlink')}
          disabled={toolDisabled}
        />
        <ToolButton title="清除格式" icon={<FormatClearIcon />} onClick={clearFormatting} disabled={toolDisabled} />
        <Divider orientation="vertical" flexItem sx={{ mx: 0.5, my: 0.75 }} />
        <ToolButton
          title={sourceMode ? '切回可视化编辑' : '源码模式（直接编辑 HTML）'}
          icon={sourceMode ? <WysiwygIcon /> : <CodeIcon />}
          onClick={toggleSourceMode}
          active={sourceMode}
          disabled={disabled}
        />
      </Box>

      {sourceMode ? (
        <Box
          component="textarea"
          value={value}
          onChange={(event) => handleSourceChange(event.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          disabled={disabled}
          spellCheck={false}
          placeholder="直接编辑 HTML 源码…"
          sx={{
            display: 'block',
            width: '100%',
            boxSizing: 'border-box',
            border: 0,
            outline: 'none',
            resize: 'vertical',
            bgcolor: 'transparent',
            color: 'text.primary',
            p: 2,
            minHeight,
            maxHeight: '70vh',
            overflowY: 'auto',
            fontFamily: MONO_FONT,
            fontSize: 12.5,
            lineHeight: 1.7,
            '&::placeholder': { color: 'text.disabled', opacity: 1 },
          }}
        />
      ) : (
        <Box sx={{ position: 'relative' }}>
          <Box
            ref={editorRef}
            role="textbox"
            aria-multiline="true"
            aria-label={placeholder}
            contentEditable={!disabled}
            suppressContentEditableWarning
            spellCheck={false}
            onInput={handleInput}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
              emitFromDom();
            }}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onPaste={handlePaste}
            sx={{
              minHeight,
              maxHeight: '70vh',
              overflowY: 'auto',
              p: 2,
              outline: 'none',
              cursor: disabled ? 'not-allowed' : 'text',
              color: 'text.primary',
              fontSize: 13.5,
              lineHeight: 1.8,
              wordBreak: 'break-word',
              '& h2': {
                fontSize: '1.35em',
                fontWeight: 700,
                lineHeight: 1.5,
                mt: 0.75,
                mb: 0.75,
                color: 'text.primary',
              },
              '& h3': {
                fontSize: '1.18em',
                fontWeight: 600,
                lineHeight: 1.5,
                mt: 0.75,
                mb: 0.5,
                color: 'text.primary',
              },
              '& p': { my: 0.5 },
              '& ul': { pl: 3, my: 0.5 },
              '& ol': { pl: 3, my: 0.5 },
              '& li': { mb: 0.25 },
              '& blockquote': {
                m: 0,
                mt: 0.75,
                mb: 0.75,
                pl: 1.5,
                borderLeft: '3px solid',
                borderColor: 'primary.main',
                color: 'text.secondary',
                fontStyle: 'italic',
              },
              '& a': { color: 'primary.main', textDecoration: 'underline', textUnderlineOffset: '2px' },
              '& img': { maxWidth: '100%', height: 'auto', borderRadius: 1 },
              '& hr': { border: 0, borderTop: '1px solid', borderColor: 'divider', my: 1.5 },
              '& code': {
                fontFamily: MONO_FONT,
                fontSize: '0.92em',
                bgcolor: alpha(theme.palette.common.white, 0.1),
                px: 0.5,
                py: 0.1,
                borderRadius: 0.5,
              },
            }}
          />
          {isEmpty ? (
            <Box
              aria-hidden
              sx={{
                position: 'absolute',
                left: 16,
                top: 16,
                right: 16,
                color: 'text.disabled',
                pointerEvents: 'none',
                userSelect: 'none',
                fontSize: 13.5,
                lineHeight: 1.8,
                overflow: 'hidden',
              }}
            >
              {placeholder}
            </Box>
          ) : null}
        </Box>
      )}

      {/* 底部状态栏：字数按纯文本统计；超限/临时提示用主题警告色 */}
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 1,
          px: 1.25,
          py: 0.5,
          borderTop: '1px solid',
          borderColor: 'divider',
          bgcolor: alpha(theme.palette.common.white, 0.02),
        }}
      >
        <Typography
          variant="caption"
          sx={{
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            color: notice ? 'warning.main' : 'text.secondary',
          }}
        >
          {notice || (sourceMode ? '源码模式：直接编辑 HTML，切回可视化后生效' : '支持粘贴富文本；字数按纯文本统计')}
        </Typography>
        <Typography
          variant="caption"
          sx={{ flexShrink: 0, whiteSpace: 'nowrap', color: overLimit ? 'warning.main' : 'text.secondary' }}
        >
          {sourceMode
            ? `HTML ${value.length} 字符`
            : `${textLength}${maxLength != null ? ` / ${maxLength}` : ''} 字`}
        </Typography>
      </Box>
    </Box>
  );
}
