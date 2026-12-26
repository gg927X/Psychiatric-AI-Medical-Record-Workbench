/**
 * 前端展示用版本信息：由 Vite define 在构建时注入。
 * 开发环境（未构建）显示 dev，避免页面空白。
 */
export const APP_VERSION: string = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev';
export const GIT_SHA: string = typeof __GIT_SHA__ !== 'undefined' ? __GIT_SHA__ : 'unknown';
export const BUILD_TIME: string = typeof __BUILD_TIME__ !== 'undefined' ? __BUILD_TIME__ : '';

/** 例：v1.0.0 · 93d705c */
export function versionLabel(): string {
  return `v${APP_VERSION} · ${GIT_SHA}`;
}

/** 2026-11-27 17:55（构建时间；为空显示 —） */
export function formatBuildTime(): string {
  if (!BUILD_TIME) return '—';
  const d = new Date(BUILD_TIME);
  if (Number.isNaN(d.getTime())) return BUILD_TIME;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
