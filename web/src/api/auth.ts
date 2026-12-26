/** 认证接口封装 */
import { get, post } from './client';
import type { User } from '../types';

/** 自助注册入参（不接受 role：注册出来的账号恒为普通用户） */
export interface RegisterPayload {
  username: string;
  password: string;
  displayName?: string;
}

export const authApi = {
  /** 登录（成功后后端写入 HttpOnly Cookie） */
  login(username: string, password: string): Promise<{ user: User }> {
    return post<{ user: User }>('/auth/login', { username, password });
  },

  /** 自助注册（成功后同样写入 HttpOnly Cookie，即「注册即登录」） */
  register(payload: RegisterPayload): Promise<{ user: User }> {
    return post<{ user: User }>('/auth/register', payload);
  },

  /** 是否开放自助注册（公开接口，登录页据此决定是否显示「注册账号」） */
  registerStatus(): Promise<{ enabled: boolean; passwordPolicy: string }> {
    return get<{ enabled: boolean; passwordPolicy: string }>('/auth/register-status');
  },

  /** 退出登录（清除 Cookie） */
  logout(): Promise<null> {
    return post<null>('/auth/logout');
  },

  /** 当前登录用户（未登录抛 1002） */
  me(): Promise<User> {
    return get<User>('/auth/me');
  },
};

export type { User };
