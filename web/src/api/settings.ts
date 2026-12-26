/** 用户配置接口封装（前端绝不接触明文 API Key） */
import { get, post, put } from './client';
import type { GenParams, Provider, TestConnectionResult, UserSettings } from '../types';

export interface SettingsPatch {
  /** DeepSeek provider 的 Key（留空不传 = 保持，传空串 = 清除） */
  apiKey?: string;
  /** 自定义 provider 的 Key（写 custom_api_key，与 DeepSeek Key 双列独立） */
  customApiKey?: string;
  provider?: Provider;
  /** 仅 provider='openai_compatible' 时生效 */
  baseUrl?: string;
  modelName?: string;
  genParams?: GenParams;
  onboardingCompleted?: boolean;
}

export interface TestConnectionPayload {
  provider?: Provider;
  apiKey?: string;
  customApiKey?: string;
  baseUrl?: string;
  modelName?: string;
}

export const settingsApi = {
  get(): Promise<UserSettings> {
    return get<UserSettings>('/settings');
  },

  save(patch: SettingsPatch): Promise<UserSettings> {
    return put<UserSettings>('/settings', patch);
  },

  test(payload: TestConnectionPayload): Promise<TestConnectionResult> {
    return post<TestConnectionResult>('/settings/test', payload);
  },
};
