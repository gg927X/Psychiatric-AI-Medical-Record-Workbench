/** 登录态（Zustand） */
import { create } from 'zustand';
import { authApi, type RegisterPayload } from '../api/auth';
import type { User } from '../types';

interface AuthState {
  user: User | null;
  /** 是否已完成初始 /auth/me 探测（避免刷新时闪跳登录页） */
  initialized: boolean;
  setUser: (user: User | null) => void;
  clear: () => void;
  login: (username: string, password: string) => Promise<void>;
  /** 自助注册：成功后与登录等价（后端已下发 Cookie） */
  register: (payload: RegisterPayload) => Promise<void>;
  logout: () => Promise<void>;
  hydrate: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  initialized: false,

  setUser: (user) => set({ user }),

  clear: () => set({ user: null }),

  login: async (username, password) => {
    const { user } = await authApi.login(username, password);
    set({ user, initialized: true });
  },

  register: async (payload) => {
    const { user } = await authApi.register(payload);
    set({ user, initialized: true });
  },

  logout: async () => {
    try {
      await authApi.logout();
    } finally {
      set({ user: null });
    }
  },

  hydrate: async () => {
    try {
      const user = await authApi.me();
      set({ user, initialized: true });
    } catch {
      set({ user: null, initialized: true });
    }
  },
}));
