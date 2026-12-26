/**
 * axios 客户端与统一拦截器。
 * 约定：
 *  - 所有请求 withCredentials（后端 JWT 存 HttpOnly Cookie）；
 *  - 成功统一解包 {code,message,data} → 直接返回 data；
 *  - code !== 0 → 抛出 AppError，并自动 toast；1002（未登录）清登录态并跳登录页；
 *  - 6001（未配置 DeepSeek API Key）不弹 toast，改为触发全局「去系统设置配置」对话框——
 *    任一页面点 AI 生成按钮都走这里，避免在每个页面重复写判断；
 *  - 前端绝不接触 API Key。
 */
import axios, { type AxiosError, type AxiosRequestConfig } from 'axios';
import type { ApiEnvelope, AppError } from '../types';
import { notify } from './notify';

/**
 * 扩展 axios 请求配置：
 *  - silentError=true：该请求失败时不自动弹全局 toast，由调用方自行提示。
 *    典型场景：AI站升级/回滚触发服务重启，请求会因断连失败——这是预期行为而不是致命错误，
 *    更新中心需要用「升级已开始，服务将重启」的友好提示替代红色「网络错误」toast。
 */
declare module 'axios' {
  interface AxiosRequestConfig {
    silentError?: boolean;
  }
}

/** 后端 LLM_KEY_MISSING：未配置 DeepSeek API Key（与 server/src/utils/errors.js 保持一致） */
const CODE_LLM_KEY_MISSING = 6001;
/** 后端 FORBIDDEN：无权限（editor 越权访问临床接口、普通用户访问站点/管理接口等） */
const CODE_FORBIDDEN = 1005;

export const http = axios.create({
  baseURL: '/api',
  withCredentials: true,
  timeout: 120000,
  headers: { 'Content-Type': 'application/json' },
});

let unauthorizedHandler: (() => void) | null = null;

/** 注册「未登录」处理器（由 App 设置：清登录态 + 跳登录页） */
export function setUnauthorizedHandler(fn: () => void): void {
  unauthorizedHandler = fn;
}

let keyMissingHandler: (() => void) | null = null;

/** 注册「未配置 API Key」处理器（由 App 设置：打开全局提示对话框） */
export function setKeyMissingHandler(fn: (() => void) | null): void {
  keyMissingHandler = fn;
}

function toAppError(code: number, message: string, data?: unknown): AppError {
  return { code, message, data };
}

http.interceptors.response.use(
  (response) => {
    const body = response.data as ApiEnvelope<unknown> | unknown;
    if (body && typeof body === 'object' && 'code' in (body as Record<string, unknown>)) {
      const envelope = body as ApiEnvelope<unknown>;
      if (envelope.code === 0) {
        return envelope.data as never;
      }
      const err = toAppError(envelope.code, envelope.message || '请求失败', envelope.data);
      const silent = Boolean((response.config as AxiosRequestConfig | undefined)?.silentError);
      if (envelope.code === 1002) {
        unauthorizedHandler?.();
      } else if (silent) {
        // 调用方自行处理（如 AI站重启期间的预期失败），不弹全局 toast
      } else if (envelope.code === CODE_LLM_KEY_MISSING) {
        // 未配置 Key：不弹 toast（信息量太少且转瞬即逝），改为弹「去系统设置配置」对话框
        keyMissingHandler?.();
      } else if (envelope.code === CODE_FORBIDDEN) {
        // 1005 统一显示「无权限」：角色不符时后端会返回 1005，
        // 各页面不需要重复写提示，也不会被误当成网络错误。
        notify('无权限：当前账号无权执行该操作', 'error');
      } else {
        notify(err.message, 'error');
      }
      return Promise.reject(err);
    }
    return body as never;
  },
  (error: AxiosError) => {
    const status = error.response?.status;
    const body = error.response?.data as Partial<ApiEnvelope<unknown>> | undefined;
    let code = typeof body?.code === 'number' ? body.code : status ?? 0;
    let message = body?.message;

    if (!message) {
      if (status === 401) {
        code = 1002;
        message = '登录态已失效，请重新登录';
      } else if (status === 404) {
        message = '请求的接口不存在';
      } else if (error.code === 'ECONNABORTED') {
        message = '请求超时，请稍后重试';
      } else {
        message = '网络错误或服务未启动';
      }
    }

    const silent = Boolean((error.config as AxiosRequestConfig | undefined)?.silentError);
    if (code === 1002) {
      unauthorizedHandler?.();
    } else if (silent) {
      // 调用方自行提示（AI站重启导致的断连属预期失败，不弹红色「网络错误」）
    } else if (code === CODE_LLM_KEY_MISSING) {
      keyMissingHandler?.();
    } else if (code === CODE_FORBIDDEN) {
      notify('无权限：当前账号无权执行该操作', 'error');
    } else {
      notify(message, 'error');
    }
    return Promise.reject(toAppError(code, message, body?.data ?? null));
  },
);

/* ---------- 便捷方法（返回值已由拦截器解包为 data） ---------- */

export function get<T>(
  url: string,
  params?: Record<string, unknown>,
  config?: AxiosRequestConfig,
): Promise<T> {
  return http.get(url, { ...config, params: params !== undefined ? params : config?.params }) as unknown as Promise<T>;
}

export function post<T>(url: string, data?: unknown, config?: AxiosRequestConfig): Promise<T> {
  return http.post(url, data, config) as unknown as Promise<T>;
}

export function put<T>(url: string, data?: unknown): Promise<T> {
  return http.put(url, data) as unknown as Promise<T>;
}

export function patch<T>(url: string, data?: unknown): Promise<T> {
  return http.patch(url, data) as unknown as Promise<T>;
}

export function del<T>(url: string): Promise<T> {
  return http.delete(url) as unknown as Promise<T>;
}

/**
 * 上传（multipart/form-data，交由浏览器设置 boundary）。
 * config 可选：更新中心用它挂 onUploadProgress 显示上传进度，其余调用（如页面资源）可省略。
 */
export function upload<T>(url: string, formData: FormData, config?: AxiosRequestConfig): Promise<T> {
  return http.post(url, formData, {
    ...config,
    headers: { 'Content-Type': 'multipart/form-data' },
  }) as unknown as Promise<T>;
}

export default http;
