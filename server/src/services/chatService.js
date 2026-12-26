/**
 * AI 聊天服务：按登录账号保存会话与消息，使用该账号在系统设置中配置的
 * Provider / Base URL / 模型 / API Key 调用模型。
 */
import { getDb } from '../db/connection.js';
import { AppError, ErrorCode } from '../utils/errors.js';
import { settingsService } from './settingsService.js';
import { chat } from './llm/index.js';

const MAX_MESSAGE_LENGTH = 8000;
const MAX_CONTEXT_MESSAGES = 40;

function toConversation(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toMessage(row) {
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    createdAt: row.created_at,
  };
}

function getConversationRow(userId, id) {
  const row = getDb()
    .prepare('SELECT * FROM chat_conversations WHERE id = ? AND user_id = ?')
    .get(id, userId);
  if (!row) {
    throw new AppError(ErrorCode.CHAT_CONVERSATION_NOT_FOUND, '会话不存在或无权访问', 404);
  }
  return row;
}

export const chatService = {
  listConversations(userId) {
    return getDb()
      .prepare(
        `SELECT * FROM chat_conversations
          WHERE user_id = ?
          ORDER BY datetime(updated_at) DESC, id DESC`,
      )
      .all(userId)
      .map(toConversation);
  },

  createConversation(userId, title = '新对话') {
    const cleanTitle = String(title || '').trim().slice(0, 60) || '新对话';
    const info = getDb()
      .prepare('INSERT INTO chat_conversations (user_id, title) VALUES (?, ?)')
      .run(userId, cleanTitle);
    return toConversation(
      getDb().prepare('SELECT * FROM chat_conversations WHERE id = ?').get(Number(info.lastInsertRowid)),
    );
  },

  getConversation(userId, id) {
    const conversation = toConversation(getConversationRow(userId, id));
    const messages = getDb()
      .prepare('SELECT * FROM chat_messages WHERE conversation_id = ? ORDER BY id ASC')
      .all(id)
      .map(toMessage);
    return { conversation, messages };
  },

  removeConversation(userId, id) {
    getConversationRow(userId, id);
    getDb().prepare('DELETE FROM chat_conversations WHERE id = ? AND user_id = ?').run(id, userId);
  },

  async sendMessage(userId, conversationId, rawContent) {
    const content = String(rawContent ?? '').trim();
    if (!content) {
      throw new AppError(ErrorCode.INVALID_PARAM, '消息不能为空', 400);
    }
    if (content.length > MAX_MESSAGE_LENGTH) {
      throw new AppError(ErrorCode.INVALID_PARAM, `单条消息最多 ${MAX_MESSAGE_LENGTH} 字`, 400);
    }

    const db = getDb();
    const conversation = getConversationRow(userId, conversationId);
    const cfg = settingsService.getConfig(userId);
    if (!cfg.apiKey || !cfg.apiKey.trim()) {
      throw new AppError(ErrorCode.LLM_KEY_MISSING, '未配置 API Key，请先到系统设置配置后再聊天', 400);
    }

    const history = db
      .prepare('SELECT role, content FROM chat_messages WHERE conversation_id = ? ORDER BY id ASC')
      .all(conversationId)
      .slice(-MAX_CONTEXT_MESSAGES)
      .map((row) => ({ role: row.role, content: row.content }));

    const messages = [...history, { role: 'user', content }];
    const resp = await chat(messages, {
      apiKey: cfg.apiKey,
      modelName: cfg.modelName,
      baseUrl: cfg.baseUrl,
      mockKind: 'chat',
      mockVars: { content },
    });

    const assistantContent = String(resp.content || '').trim();
    if (!assistantContent) {
      throw new AppError(ErrorCode.DEEPSEEK_BAD_RESPONSE, '模型返回内容为空', 502);
    }

    const tx = db.transaction(() => {
      db.prepare('INSERT INTO chat_messages (conversation_id, role, content) VALUES (?, ?, ?)').run(
        conversationId,
        'user',
        content,
      );
      db.prepare('INSERT INTO chat_messages (conversation_id, role, content) VALUES (?, ?, ?)').run(
        conversationId,
        'assistant',
        assistantContent,
      );
      const nextTitle = conversation.title === '新对话'
        ? content.replace(/\s+/g, ' ').slice(0, 24)
        : conversation.title;
      db.prepare(
        "UPDATE chat_conversations SET title = ?, updated_at = datetime('now','localtime') WHERE id = ?",
      ).run(nextTitle || '新对话', conversationId);
    });
    tx();

    const after = this.getConversation(userId, conversationId);
    return {
      conversation: after.conversation,
      messages: after.messages,
      modelName: resp.model || cfg.modelName,
      mock: Boolean(resp._mock),
    };
  },
};

export default chatService;
