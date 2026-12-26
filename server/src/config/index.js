/**
 * 配置聚合模块。
 * 职责：加载 server/.env，读取环境变量并给出默认值，统一导出 config 对象。
 * 约定：所有以「相对路径」给出的环境变量，均以 server/ 目录为基准解析为绝对路径。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** server/ 目录的绝对路径（config/index.js → config → src → server） */
export const SERVER_ROOT = path.resolve(__dirname, '..', '..');
/** 项目根目录的绝对路径 */
export const PROJECT_ROOT = path.resolve(SERVER_ROOT, '..');

// 显式从 server/.env 加载，保证无论从哪个工作目录启动都能读到同一份配置
dotenv.config({ path: path.join(SERVER_ROOT, '.env') });

/** 解析整数，非法则返回默认值 */
function toInt(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

/** 解析布尔值（'1'/'true'/'yes'/'on' 为真；'0'/'false'/'no'/'off' 为假），未设置则返回默认值 */
function toBool(value, fallback) {
  if (value === undefined || value === '') return fallback;
  const s = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return fallback;
}

/** 解析字符串，空值返回默认值 */
function toStr(value, fallback) {
  return value === undefined || value === null || value === '' ? fallback : String(value);
}

/** 将相对路径按 server/ 基准解析为绝对路径 */
function toAbs(p) {
  return path.isAbsolute(p) ? p : path.resolve(SERVER_ROOT, p);
}

/**
 * 解析时长表达式（支持 s/m/h/d，纯数字视为秒）为毫秒。
 * @param {string} expr 如 '7d'、'12h'、'30'（秒）
 * @param {number} fallbackMs 解析失败时的兜底毫秒值
 */
function parseDuration(expr, fallbackMs) {
  if (!expr) return fallbackMs;
  const m = String(expr).trim().match(/^(\d+)\s*([smhd])?$/i);
  if (!m) return fallbackMs;
  const n = Number(m[1]);
  const unit = (m[2] || 's').toLowerCase();
  const multiplier = { s: 1000, m: 60000, h: 3600000, d: 86400000 }[unit] || 1000;
  return n * multiplier;
}

/** 未配置 JWT_SECRET 时，每个进程启动生成一次性随机密钥（重启后登录态失效，仅便于本地试用） */
const JWT_SECRET_DEFAULT = crypto.randomBytes(32).toString('hex');

export const config = {
  // ---------- 服务 ----------
  env: toStr(process.env.NODE_ENV, 'development'),
  port: toInt(process.env.PORT, 3001),

  // ---------- 认证 Cookie ----------
  /**
   * 登录 Cookie 是否加 Secure。
   * 默认：NODE_ENV=production → true；否则 false。
   * 纯 HTTP 内网部署必须显式 COOKIE_SECURE=0，否则浏览器不会保存 Secure Cookie（登录态丢失）。
   * 有 HTTPS（或仅本机 localhost）时设为 1 更安全。
   */
  cookieSecure: toBool(process.env.COOKIE_SECURE, process.env.NODE_ENV === 'production'),

  // ---------- 数据库 ----------
  dbPath: toAbs(toStr(process.env.DB_PATH, './data/app.db')),

  // ---------- 认证 ----------
  jwtSecret: toStr(process.env.JWT_SECRET, JWT_SECRET_DEFAULT),
  jwtExpiresIn: toStr(process.env.JWT_EXPIRES_IN, '12h'),
  corsOrigin: toStr(process.env.CORS_ORIGIN, 'http://localhost:5173'),
  /** JWT Cookie 名称 */
  cookieName: 'pmr_token',
  /** 是否使用了不安全的默认 JWT 密钥（用于启动告警） */
  usingDefaultJwtSecret: !process.env.JWT_SECRET,
  /** 登录失败次数上限（同 IP + 同用户名连续失败达到该值后临时锁定） */
  loginMaxAttempts: toInt(process.env.LOGIN_MAX_ATTEMPTS, 5),
  /** 登录临时锁定时长（毫秒，默认 15 分钟） */
  loginLockMs: toInt(process.env.LOGIN_LOCK_MS, 15 * 60 * 1000),

  // ---------- 初始账号 ----------
  initAdminUser: toStr(process.env.INIT_ADMIN_USER, 'admin'),
  /** 首次建库必填；不提供默认密码，避免把弱口令带入部署环境 */
  initAdminPassword: toStr(process.env.INIT_ADMIN_PASSWORD, ''),

  // ---------- 自助注册 ----------
  /**
   * 是否开放自助注册（默认开放）。
   * 关闭后 `POST /api/auth/register` 返回 1005，且登录页不再显示「注册账号」入口；
   * 已注册账号不受影响。院内若只想由管理员统一建号，把 server/.env 里
   * ALLOW_REGISTRATION=0 即可，无需改代码。
   */
  allowRegistration: toBool(process.env.ALLOW_REGISTRATION, true),

  // ---------- 检验拉取（T06 起生效） ----------
  /**
   * 检验通道：auto | http | browser | manual
   *  - auto（默认）：按 http → browser 顺序尝试，前一档「接口不可达(5001)/解析失败(5002)」时自动降级；两档均失败则提示改用手工录入。
   *  - http：直连院内查询接口（最快，约 1s，无需浏览器内核）。
   *  - browser：Playwright 驱动页面交互（较慢，需浏览器内核）。
   *  - manual：人工粘贴/上传文本或 JSON。
   */
  labFetchMode: toStr(process.env.LAB_FETCH_MODE, 'manual'),
  labPageUrl: toStr(process.env.LAB_PAGE_URL, ''),
  labSelectorsPath: toAbs(toStr(process.env.LAB_SELECTORS_PATH, './src/config/lab-page.selectors.json')),
  labHttpTemplatePath: toAbs(toStr(process.env.LAB_HTTP_TEMPLATE_PATH, './src/config/lab-page.http.json')),
  labQueryTimeoutMs: toInt(process.env.LAB_QUERY_TIMEOUT_MS, 30000),
  /** browser 通道专用超时（导航 / 页面默认 / 动作序列 / waitForXhr 的上限），默认 8s 以压缩空态与失败路径耗时 */
  labBrowserTimeoutMs: toInt(process.env.LAB_BROWSER_TIMEOUT_MS, 8000),
  labQueryRetry: toInt(process.env.LAB_QUERY_RETRY, 1),
  labHeadless: toBool(process.env.LAB_HEADLESS, true),
  /** Playwright 浏览器通道：空=使用自带的 Chromium；可设 chrome / msedge 复用系统浏览器 */
  labBrowserChannel: toStr(process.env.LAB_BROWSER_CHANNEL, ''),
  /** 探测脚本报告输出目录 */
  probeOutputDir: toAbs(toStr(process.env.PROBE_OUTPUT_DIR, './src/scripts/probe-output')),

  // ---------- DeepSeek / LLM（T04 起生效） ----------
  llmTimeoutMs: toInt(process.env.LLM_TIMEOUT_MS, 30000),
  llmRetry: toInt(process.env.LLM_RETRY, 1),
  deepseekBaseUrl: toStr(process.env.DEEPSEEK_BASE_URL, 'https://api.deepseek.com'),
  deepseekDefaultModel: toStr(process.env.DEEPSEEK_DEFAULT_MODEL, 'deepseek-chat'),
  /** LLM Mock 模式：无外网时可端到端联调（true 时不发起真实请求） */
  llmMock: toBool(process.env.LLM_MOCK, false),

  // ---------- AI 服务状态（DeepSeek 官方状态订阅） ----------
  /**
   * 是否启用官方状态订阅（默认启用）。
   * 关闭后 /api/ai-status 返回 enabled=false、blocked=false，前端不再做点击前拦截。
   */
  aiStatusEnabled: toBool(process.env.AI_STATUS_ENABLED, true),
  /** 官方 Statuspage 的 Atom 订阅地址（客户机若走代理/专线，可换成内网镜像地址） */
  aiStatusFeedUrl: toStr(process.env.AI_STATUS_FEED_URL, 'https://status.deepseek.com/feed.atom'),
  /** 状态缓存时长（毫秒）：期内点按钮不再重复抓官方站点 */
  aiStatusTtlMs: toInt(process.env.AI_STATUS_TTL_MS, 60000),
  /** 抓取订阅的超时（毫秒）：官方站点不可达时必须快速放弃，不能拖慢点按钮的响应 */
  aiStatusTimeoutMs: toInt(process.env.AI_STATUS_TIMEOUT_MS, 5000),

  // ---------- 影像（RIS） ----------
  /**
   * RIS 根地址（院内地址只写在 server/.env，不写入仓库、不写进源码）。
   * 代码只在其后拼接 ReportList.aspx / ViewPDF.aspx；为空时任何 RIS 调用立即抛 5101，绝不伪造数据。
   */
  risBaseUrl: toStr(process.env.RIS_BASE_URL, ''),
  /** 单次 RIS 请求（查询页 / 列表 POST / 报告页 GET）超时 */
  // 8s：实测列表查询 ~500ms、单份正文 100-200ms，8s 已是 15 倍余量；
  // 原先 15s 比前端预算还宽松，只会让医生多等 7 秒
  risQueryTimeoutMs: toInt(process.env.RIS_QUERY_TIMEOUT_MS, 8000),
  /** AI 综合评估单次送入的报告上限（超出按检查日期取最近 N 份，并显式声明未纳入份数） */
  imagingSummaryMaxReports: toInt(process.env.IMAGING_SUMMARY_MAX_REPORTS, 10),
  /** 正文补拉并发（1 = 串行，避免给院内服务器加压；设计要求串行，故默认 1） */
  imagingDetailConcurrency: toInt(process.env.IMAGING_DETAIL_CONCURRENCY, 1),

  // ---------- 日志 ----------
  logLevel: toStr(process.env.LOG_LEVEL, 'info'),

  // ---------- 统一后台 · 站点内容（2026-11-11 新增） ----------
  /**
   * 站点内容管理总开关。
   * 关闭时不注册 /api/site 业务（仍注册路由但所有写操作返回 9001），页面隐藏入口。
   */
  siteEnabled: toBool(process.env.SITE_ENABLED, true),
  /** IIS 站点根（静态站物理路径）；相对路径以 server/ 为基准 */
  get siteRoot() {
    return toAbs(toStr(process.env.SITE_ROOT, './data/site-public'));
  },
  /** 发布备份目录：默认为站点根同级的 backup（不随 IIS 对外，便于手动同步网盘） */
  get siteBackupDir() {
    const raw = toStr(process.env.SITE_BACKUP_DIR, '');
    return raw ? toAbs(raw) : path.resolve(this.siteRoot, '..', 'backup');
  },
  /** 站点数据目录（发布产物 data/*.json 写这里） */
  get siteDataDir() {
    return path.join(this.siteRoot, 'data');
  },
  /** 统一后台对外基址（用于站点「内容维护」入口；留空则前端用相对路径） */
  siteAdminBase: toStr(process.env.SITE_ADMIN_BASE, ''),
  /** 站点资源上传体积上限（字节），默认 100MB（视频/课件） */
  get siteUploadMaxBytes() {
    return toInt(process.env.SITE_UPLOAD_MAX_BYTES, 100 * 1024 * 1024);
  },
  /** 发布历史保留条数（数据库记录；文件备份由备份目录清理策略控制） */
  siteReleaseKeep: toInt(process.env.SITE_RELEASE_KEEP, 200),

  // ---------- 统一后台 · 更新中心（2026-11-11 新增） ----------
  /** 更新中心总开关：1=允许上传站点更新包 */
  siteDeployEnabled: toBool(process.env.SITE_DEPLOY_ENABLED, true),
  /** 更新包体积上限（字节），默认 300MB */
  get siteMaxPackageBytes() {
    return toInt(process.env.SITE_MAX_PACKAGE_BYTES, 300 * 1024 * 1024);
  },
  /**
   * 更新包中禁止覆盖的路径（逗号分隔，相对站点根）。
   * 站点内容由内容中心管理，web.config/服务代码/归档不通过更新包覆盖。
   */
  get siteDeployBlacklist() {
    return toStr(
      process.env.SITE_DEPLOY_BLACKLIST,
      'web.config,data/,services/,deploy/,backup/,.git/,.deploy/',
    )
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  },
  /** 更新后健康检查地址（留空=本地检查 index.html + 变更 JS 语法） */
  siteHealthUrl: toStr(process.env.SITE_HEALTH_URL, ''),

  // ---------- 统一后台 · 更新中心（AI站自身，2026-11-24 新增） ----------
  /**
   * AIsite 应用根目录（升级包解压后的目标目录，含 server/、web/dist/、scripts/）。
   * 默认由本文件位置推导（server/src/config → AIsite 根）；测试可用 AISITE_APP_ROOT 覆盖。
   */
  appRoot: toAbs(toStr(process.env.AISITE_APP_ROOT, path.resolve(SERVER_ROOT, '..'))),
  /** AI站更新开关：默认跟随 SITE_DEPLOY_ENABLED（可用 AISITE_DEPLOY_ENABLED 单独控制） */
  aisiteDeployEnabled: toBool(
    process.env.AISITE_DEPLOY_ENABLED,
    toBool(process.env.SITE_DEPLOY_ENABLED, true),
  ),
  /**
   * AI站更新工作目录（暂存升级包、worker 参数/状态、部署日志）。
   * 默认 <appRoot>/.deploy/aisite（与 tools/deployer 的 .deploy 同源，且天然受保护）。
   */
  get aisiteDeployDir() {
    const raw = toStr(process.env.AISITE_DEPLOY_DIR, '');
    return raw ? toAbs(raw) : path.join(this.appRoot, '.deploy', 'aisite');
  },
  /** AI站服务端口（自停服/重启/健康检查用；默认跟随 PORT） */
  aisitePort: toInt(process.env.AISITE_PORT, toInt(process.env.PORT, 3001)),
  /**
   * AI站更新测试模式：接口只把任务标记为 running、写 status JSON，**不真正 spawn 自更新 worker**。
   * run-all 测试实例使用，避免测试过程中把测试服务重启掉。
   */
  aisiteUpdateTestMode: toBool(process.env.AISITE_UPDATE_TEST_MODE, false),

  // ---------- 上传 ----------
  /** 上传文件体积上限（字节），默认 10MB */
  uploadMaxBytes: toInt(process.env.UPLOAD_MAX_BYTES, 10 * 1024 * 1024),
  /** 上传文件存放目录（T06 检验页面样本等使用） */
  get uploadsDir() {
    return toAbs(toStr(process.env.UPLOADS_DIR, './uploads'));
  },
  /** JWT Cookie 有效期（毫秒），由 JWT_EXPIRES_IN 推导 */
  get cookieMaxAgeMs() {
    return parseDuration(this.jwtExpiresIn, 7 * 86400000);
  },
};

export default config;
