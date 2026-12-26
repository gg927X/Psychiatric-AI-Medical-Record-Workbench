/** 系统级配置（管理员全局提示词 / 病种模板）接口封装 */
import { del, get, post, put } from './client';
import type {
  CreateProgressionTemplatePayload,
  ProgressionTemplateAdmin,
  SaveProgressionTemplatePayload,
  SaveSystemPromptPayload,
  SystemPromptOverride,
} from '../types';

export const systemApi = {
  /** 管理员：获取全部提示词 key 的覆盖状态（含内置默认对照） */
  listPrompts(): Promise<SystemPromptOverride[]> {
    return get<{ list: SystemPromptOverride[] }>('/system/prompts').then((r) => r.list);
  },

  /** 管理员：保存某 key 的全局覆盖（system/user 至少其一非空） */
  savePrompt(key: string, payload: SaveSystemPromptPayload): Promise<{ system: string | null; user: string | null }> {
    return put<{ system: string | null; user: string | null }>(`/system/prompts/${key}`, payload);
  },

  /** 管理员：删除某 key 的覆盖（恢复内置默认） */
  deletePrompt(key: string): Promise<null> {
    return del<null>(`/system/prompts/${key}`);
  },

  /* ---------- 病种模板（管理员维护） ---------- */

  /** 管理员：列出全部病种模板（内置 + 自定义；含已停用） */
  listProgressionTemplates(): Promise<ProgressionTemplateAdmin[]> {
    return get<{ items?: ProgressionTemplateAdmin[] }>('/system/progression-templates').then((r) =>
      r && Array.isArray(r.items) ? r.items : [],
    );
  },

  /** 管理员：新建自定义病种模板 */
  createProgressionTemplate(payload: CreateProgressionTemplatePayload): Promise<ProgressionTemplateAdmin> {
    return post<ProgressionTemplateAdmin>('/system/progression-templates', payload);
  },

  /** 管理员：更新病种模板（部分字段） */
  updateProgressionTemplate(
    key: string,
    payload: SaveProgressionTemplatePayload,
  ): Promise<ProgressionTemplateAdmin> {
    return put<ProgressionTemplateAdmin>(`/system/progression-templates/${encodeURIComponent(key)}`, payload);
  },

  /** 管理员：删除自定义病种模板（内置模板不可删除，后端 1005/2001 兜底） */
  deleteProgressionTemplate(key: string): Promise<null> {
    return del<null>(`/system/progression-templates/${encodeURIComponent(key)}`);
  },

  /** 管理员：把内置病种模板恢复为代码内置默认（清掉覆盖） */
  resetProgressionTemplate(key: string): Promise<ProgressionTemplateAdmin> {
    return post<ProgressionTemplateAdmin>(`/system/progression-templates/${encodeURIComponent(key)}/reset`);
  },
};
