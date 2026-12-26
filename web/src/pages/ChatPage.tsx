/**
 * AI 聊天页：使用当前账号在系统设置中配置的 API / 模型进行对话。
 * 布局参考 chat.deepseek.com：左侧会话列表，右侧消息流与输入框。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AddCommentIcon from '@mui/icons-material/AddComment';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import SendIcon from '@mui/icons-material/Send';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import SmartToyOutlinedIcon from '@mui/icons-material/SmartToyOutlined';
import PersonOutlineIcon from '@mui/icons-material/PersonOutline';
import { chatApi } from '../api/chat';
import { settingsApi } from '../api/settings';
import { notify } from '../api/notify';
import { copyText } from '../utils/clipboard';
import { useApi } from '../hooks/useApi';
import LoadingState from '../components/LoadingState';
import MarkdownText from '../components/MarkdownText';
import type { ChatConversation, ChatMessage, ChatSendResult } from '../types';

function formatTime(value: string): string {
  return value ? value.slice(0, 16) : '';
}

export default function ChatPage() {
  const conversationsState = useApi(() => chatApi.list(), []);
  const settingsState = useApi(() => settingsApi.get(), []);
  const conversations: ChatConversation[] = conversationsState.data ?? [];

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [input, setInput] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<ChatConversation | null>(null);
  const [deleting, setDeleting] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const selectedConversation = useMemo(
    () => conversations.find((item) => item.id === selectedId) ?? null,
    [conversations, selectedId],
  );

  useEffect(() => {
    if (!selectedId) {
      setMessages([]);
      return undefined;
    }
    let alive = true;
    setDetailLoading(true);
    chatApi
      .detail(selectedId)
      .then((data) => {
        if (!alive) return;
        setMessages(data.messages);
      })
      .catch(() => {
        if (!alive) return;
        setMessages([]);
      })
      .finally(() => {
        if (alive) setDetailLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, sending]);

  function startNewChat() {
    setSelectedId(null);
    setMessages([]);
    setInput('');
    window.setTimeout(() => inputRef.current?.focus(), 0);
  }

  async function handleSend() {
    const content = input.trim();
    if (!content || sending) return;

    const previousMessages = messages;
    const optimistic: ChatMessage = {
      id: -Date.now(),
      role: 'user',
      content,
      createdAt: new Date().toISOString(),
    };
    setInput('');
    setSending(true);
    setMessages([...messages, optimistic]);

    try {
      let conversationId = selectedId;
      if (!conversationId) {
        const conversation = await chatApi.create();
        conversationId = conversation.id;
        setSelectedId(conversation.id);
        conversationsState.reload();
      }
      const result: ChatSendResult = await chatApi.send(conversationId, content);
      setSelectedId(result.conversation.id);
      setMessages(result.messages);
      conversationsState.reload();
    } catch {
      // 恢复输入框与消息，便于用户重试；具体错误由 axios / AI 守卫统一提示
      setMessages(previousMessages);
      setInput(content);
    } finally {
      setSending(false);
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await chatApi.remove(deleteTarget.id);
      if (selectedId === deleteTarget.id) {
        setSelectedId(null);
        setMessages([]);
      }
      setDeleteTarget(null);
      conversationsState.reload();
      notify('会话已删除', 'success');
    } catch {
      /* 已 toast */
    } finally {
      setDeleting(false);
    }
  }

  const modelText = settingsState.data?.modelName || '未配置模型';

  return (
    <Box sx={{ height: 'calc(100vh - 190px)', minHeight: 520, display: 'flex', gap: 2 }}>
      {/* 会话列表 */}
      <Card variant="outlined" sx={{ width: { xs: 230, md: 280 }, flexShrink: 0, display: 'flex', flexDirection: 'column' }}>
        <CardContent sx={{ pb: 1 }}>
          <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1 }}>
            <Typography variant="h6" sx={{ fontWeight: 700 }}>
              聊天
            </Typography>
            <Tooltip title="新对话">
              <IconButton size="small" onClick={startNewChat} aria-label="新对话">
                <AddCommentIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Stack>
          <Button
            fullWidth
            variant="contained"
            size="small"
            startIcon={<AddCommentIcon />}
            onClick={startNewChat}
          >
            新对话
          </Button>
        </CardContent>
        <Divider />
        <Box sx={{ flexGrow: 1, overflowY: 'auto', px: 1, py: 1 }}>
          <LoadingState
            loading={conversationsState.loading}
            error={conversationsState.error}
            onRetry={conversationsState.reload}
            empty={conversations.length === 0}
            emptyText="还没有会话"
            minHeight={120}
          >
            <List dense disablePadding>
              {conversations.map((conversation) => (
                <ListItemButton
                  key={conversation.id}
                  selected={conversation.id === selectedId}
                  onClick={() => setSelectedId(conversation.id)}
                  sx={{ borderRadius: '8px', mb: 0.25, pr: 0.5 }}
                >
                  <Box sx={{ minWidth: 0, flex: 1 }}>
                    <Typography variant="body2" noWrap sx={{ fontWeight: 600 }}>
                      {conversation.title || '新对话'}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      {formatTime(conversation.updatedAt)}
                    </Typography>
                  </Box>
                  <IconButton
                    size="small"
                    aria-label={`删除会话 ${conversation.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setDeleteTarget(conversation);
                    }}
                  >
                    <DeleteOutlineIcon fontSize="small" />
                  </IconButton>
                </ListItemButton>
              ))}
            </List>
          </LoadingState>
        </Box>
      </Card>

      {/* 消息区 */}
      <Card variant="outlined" sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ px: 2, py: 1.25 }}>
          <Box>
            <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
              {selectedConversation?.title || '新对话'}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              当前模型：{modelText}
            </Typography>
          </Box>
          <Typography variant="caption" color="text.secondary">
            使用当前账号自己配置的 API
          </Typography>
        </Stack>
        <Divider />

        <Box sx={{ flexGrow: 1, overflowY: 'auto', px: { xs: 1.5, md: 3 }, py: 2 }}>
          {detailLoading ? (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 6 }}>
              <CircularProgress size={22} />
            </Box>
          ) : messages.length === 0 ? (
            <Stack alignItems="center" justifyContent="center" sx={{ height: '100%', minHeight: 260, color: 'text.secondary' }}>
              <SmartToyOutlinedIcon sx={{ fontSize: 44, mb: 1, opacity: 0.7 }} />
              <Typography variant="h6">开始新的对话</Typography>
              <Typography variant="body2" sx={{ mt: 0.5 }}>
                在下方输入问题，AI 将使用你在系统设置中配置的 API 和模型回复。
              </Typography>
            </Stack>
          ) : (
            <Stack spacing={2}>
              {messages.map((message) => {
                const isUser = message.role === 'user';
                return (
                  <Stack
                    key={message.id}
                    direction="row"
                    spacing={1}
                    alignItems="flex-start"
                    justifyContent={isUser ? 'flex-end' : 'flex-start'}
                  >
                    {!isUser ? (
                      <Box sx={{ width: 30, height: 30, borderRadius: '50%', bgcolor: 'rgba(245,190,120,0.18)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                        <SmartToyOutlinedIcon fontSize="small" sx={{ color: '#f5be78' }} />
                      </Box>
                    ) : null}
                    <Box sx={{ maxWidth: '82%', minWidth: 0 }}>
                      <Box
                        sx={{
                          px: 1.75,
                          py: 1.25,
                          borderRadius: isUser ? '14px 14px 4px 14px' : '14px 14px 14px 4px',
                          bgcolor: isUser ? 'rgba(245,190,120,0.16)' : 'rgba(255,255,255,0.045)',
                          border: '1px solid',
                          borderColor: isUser ? 'rgba(245,190,120,0.3)' : 'divider',
                        }}
                      >
                        {isUser ? (
                          <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', lineHeight: 1.8 }}>
                            {message.content}
                          </Typography>
                        ) : (
                          <MarkdownText text={message.content} />
                        )}
                      </Box>
                      {!isUser ? (
                        <Tooltip title="复制回复">
                          <IconButton
                            size="small"
                            sx={{ mt: 0.25 }}
                            onClick={() => {
                              void copyText(message.content);
                            }}
                          >
                            <ContentCopyIcon sx={{ fontSize: 15 }} />
                          </IconButton>
                        </Tooltip>
                      ) : (
                        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', textAlign: 'right', mt: 0.25, mr: 0.5 }}>
                          你
                        </Typography>
                      )}
                    </Box>
                    {isUser ? (
                      <Box sx={{ width: 30, height: 30, borderRadius: '50%', bgcolor: 'rgba(50,145,180,0.18)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                        <PersonOutlineIcon fontSize="small" sx={{ color: '#66c2e0' }} />
                      </Box>
                    ) : null}
                  </Stack>
                );
              })}
              {sending ? (
                <Stack direction="row" spacing={1} alignItems="center">
                  <CircularProgress size={16} />
                  <Typography variant="caption" color="text.secondary">
                    AI 正在思考…
                  </Typography>
                </Stack>
              ) : null}
              <div ref={bottomRef} />
            </Stack>
          )}
        </Box>

        <Divider />
        <Box sx={{ p: { xs: 1.25, md: 2 }, pr: { xs: 1.25, md: '320px' } }}>
          <Stack direction="row" spacing={1} alignItems="flex-end">
            <TextField
              inputRef={inputRef}
              fullWidth
              multiline
              maxRows={6}
              placeholder="输入消息，Enter 发送，Shift + Enter 换行"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              disabled={sending}
            />
            <Button
              variant="contained"
              startIcon={<SendIcon />}
              onClick={() => void handleSend()}
              disabled={!input.trim() || sending}
              sx={{ flexShrink: 0, height: 48 }}
            >
              发送
            </Button>
          </Stack>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.75 }}>
            AI 回复仅供参考，重要信息请自行核实。
          </Typography>
        </Box>
      </Card>

      <Dialog open={deleteTarget !== null} onClose={() => !deleting && setDeleteTarget(null)} maxWidth="xs" fullWidth>
        <DialogTitle>删除会话</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary">
            确定删除「{deleteTarget?.title || '新对话'}」及其全部消息？删除后不可恢复。
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteTarget(null)} disabled={deleting}>
            取消
          </Button>
          <Button color="error" variant="contained" onClick={() => void handleDelete()} disabled={deleting}>
            {deleting ? '删除中…' : '确认删除'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
