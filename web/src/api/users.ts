/** 用户管理接口封装（管理员专用；前端绝不接触密码哈希或明文 API Key） */
import { del, get, patch, post } from './client';
import type { CreateUserPayload, ManagedUser, UpdateUserPayload } from '../types';

export const usersApi = {
  /** 账号列表 */
  list(): Promise<ManagedUser[]> {
    return get<ManagedUser[]>('/users');
  },

  /** 新建账号 */
  create(payload: CreateUserPayload): Promise<ManagedUser> {
    return post<ManagedUser>('/users', payload);
  },

  /** 修改显示名 / 角色 / 重置密码 */
  update(id: number, payload: UpdateUserPayload): Promise<ManagedUser> {
    return patch<ManagedUser>(`/users/${id}`, payload);
  },

  /** 删除账号 */
  remove(id: number): Promise<null> {
    return del<null>(`/users/${id}`);
  },
};
