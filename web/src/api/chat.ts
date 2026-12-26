/** AI 聊天接口封装（使用当前账号自己的 API 配置） */
import { del, get, post } from './client';
import { ensureAiAvailable } from './aiGuard';
import type { ChatConversation, ChatConversationDetail, ChatSendResult } from '../types';

export const chatApi = {
  list(): Promise<ChatConversation[]> {
    return get<ChatConversation[]>('/chat/conversations');
  },

  create(title?: string): Promise<ChatConversation> {
    return post<ChatConversation>('/chat/conversations', title ? { title } : {});
  },

  detail(id: number): Promise<ChatConversationDetail> {
    return get<ChatConversationDetail>(`/chat/conversations/${id}`);
  },

  remove(id: number): Promise<null> {
    return del<null>(`/chat/conversations/${id}`);
  },

  async send(id: number, content: string): Promise<ChatSendResult> {
    await ensureAiAvailable();
    return post<ChatSendResult>(`/chat/conversations/${id}/messages`, { content }, { timeout: 300000 });
  },
};
