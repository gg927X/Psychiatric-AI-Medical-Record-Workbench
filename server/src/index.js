/**
 * 后端入口。
 * 职责：加载配置 → 确保数据库已建表并写入种子账号（幂等）→ 启动 HTTP 监听 → 处理优雅退出。
 */
import { config } from './config/index.js';
import { createApp } from './app.js';
import { initDatabase } from './db/seed.js';
import { closeDb } from './db/connection.js';
import { logger } from './utils/logger.js';
import { reconcileAisiteJobs } from './services/site/deployService.js';
import { rssService } from './services/rssService.js';

function bootstrap() {
  if (config.usingDefaultJwtSecret) {
    logger.warn('未设置 JWT_SECRET，已为本次进程生成临时随机密钥；重启后登录态会失效，请在 server/.env 中配置强密钥。');
  }

  // 建表 + 种子账号（幂等，保证首次启动即可用）
  const { tables, admin } = initDatabase();
  logger.info(`数据库就绪（${tables.length} 张表）: ${config.dbPath}`);
  logger.info(`初始账号: ${admin.username}（${admin.created ? '已新建' : '已存在'}）`);

  // RSS 默认示例源 + 定时刷新
  try {
    rssService.ensureDefaultSources();
    rssService.startScheduler();
  } catch (err) {
    logger.warn(`[rss] 初始化失败：${err?.message || err}`);
  }

  // 服务启动即恢复更新任务状态：worker 已死但 DB 仍 running 时立刻订正为 failed，
  // 不再依赖管理员打开更新中心页面才触发（避免任务长期阻塞后续升级）。
  try {
    const reconciled = reconcileAisiteJobs();
    if (reconciled > 0) logger.warn(`[更新中心] 启动时订正了 ${reconciled} 个残留 running 任务`);
  } catch (err) {
    logger.warn(`[更新中心] 启动时任务状态恢复失败：${err?.message || err}`);
  }

  const app = createApp();
  const server = app.listen(config.port, () => {
    logger.info(`后端服务已启动: http://localhost:${config.port}  (env=${config.env})`);
    logger.info(`健康检查: http://localhost:${config.port}/api/health`);
  });

  server.on('error', (err) => {
    logger.error('HTTP 服务启动失败:', err?.message || err);
    process.exit(1);
  });

  // 连接复用相关的超时（Node 默认 keepAliveTimeout=5s）：
  // 服务端在 5s 空闲后主动关闭连接，而浏览器/连接池可能正好在此刻复用同一个 socket，
  // 结果是随机的 `ECONNRESET` / `ERR_EMPTY_RESPONSE`（前端表现为偶发"加载失败"，测试表现为随机失败）。
  // 业界通行做法是让服务端的 keep-alive 明显长于客户端空闲窗口。
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  const shutdown = (signal) => {
    logger.info(`收到 ${signal}，正在关闭服务...`);
    server.close(() => {
      closeDb();
      logger.info('服务已关闭。');
      process.exit(0);
    });
    // 兜底：5 秒内未正常关闭则强制退出
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  // Windows 关闭控制台窗口时会派发 SIGHUP；一并做优雅关闭（关闭 HTTP server + db.close() 触发 WAL checkpoint）。
  process.on('SIGHUP', () => shutdown('SIGHUP'));
  process.on('unhandledRejection', (reason) => {
    logger.error('未处理的 Promise 异常:', reason);
  });
  process.on('uncaughtException', (err) => {
    logger.error('未捕获异常:', err?.stack || err);
  });
}

bootstrap();
