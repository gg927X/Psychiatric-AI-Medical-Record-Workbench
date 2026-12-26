/**
 * Express 应用装配。
 * 职责：注册全局中间件（CORS/JSON/Cookie/日志）、挂载 /api 路由、
 *       在 web/dist 存在时托管前端产物（含 SPA fallback）、注册 404 与统一错误处理。
 */
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { config, PROJECT_ROOT } from './config/index.js';
import { requestLogger } from './middlewares/logger.js';
import routes from './routes/index.js';
import { notFoundHandler, errorHandler } from './middlewares/errorHandler.js';
import { logger } from './utils/logger.js';

/** 前端构建产物目录：<项目根>/web/dist */
const WEB_DIST_DIR = path.join(PROJECT_ROOT, 'web', 'dist');
/** 前端 SPA 入口文件：<项目根>/web/dist/index.html */
const WEB_INDEX_HTML = path.join(WEB_DIST_DIR, 'index.html');

/**
 * 创建并装配 Express 应用。
 * @returns {import('express').Express}
 */
export function createApp() {
  const app = express();
  app.disable('x-powered-by');

  // 跨域：开发期前端 Vite dev server → API；携带 Cookie 需 credentials
  const originList = String(config.corsOrigin || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  app.use(
    cors({
      origin: originList.length ? originList : true,
      credentials: true,
    }),
  );

  // 请求体解析
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));

  // Cookie 解析（JWT 存于 HttpOnly Cookie）
  app.use(cookieParser());

  // 访问日志
  app.use(requestLogger());

  // 业务路由
  app.use('/api', routes);

  // ---------- 前端静态产物托管（仅当 web/dist 存在时启用） ----------
  // 设计：
  //   - /api/* 已在上面优先匹配；未匹配的 /api/* 仍会穿透到此，由下方 SPA fallback 的
  //     前缀判断放行，最终落到 notFoundHandler 返回 JSON 404，保持接口错误约定不变。
  //   - web/dist 不存在时（开发模式 / 未构建）完全跳过：仅记录 debug 日志，不抛错，
  //     不影响 API、CORS 与既有测试。
  //   - 生产 / 一键启动模式下，前后端同源同端口（3001），无需 CORS。
  const hasWebDist = fs.existsSync(WEB_INDEX_HTML);
  if (hasWebDist) {
    // 静态资源（JS / CSS / 图片 / 字体等）；未命中的文件自动 next() 进入 SPA fallback
    app.use(express.static(WEB_DIST_DIR, { index: false }));

    // SPA fallback：非 /api 的 GET/HEAD 请求统一回落 index.html，
    // 使前端路由（如 /patients、/trend）直接刷新或深链访问不返回 404。
    // 例外：带「文件扩展名」的路径不参与回落（如 /favicon.ico、/robots.txt），
    // 直接交给 404 逻辑，避免把静态资源请求错误地返回 index.html。
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      if (req.path === '/api' || req.path.startsWith('/api/')) return next();
      const ext = path.extname(req.path);
      if (ext && ext.toLowerCase() !== '.html') return next();
      res.sendFile(WEB_INDEX_HTML, (err) => (err ? next(err) : undefined));
    });

    logger.debug(`已启用前端静态托管: ${WEB_DIST_DIR}`);
  } else {
    logger.debug(`未发现前端产物（${WEB_DIST_DIR}），跳过静态托管（仅提供 /api）`);
  }

  // 404 与统一错误处理（必须放在最后）
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

export default createApp;
