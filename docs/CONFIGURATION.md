# 配置说明

后端配置通过 `server/.env` 加载（模板见根目录 `.env.example`）。所有相对路径均以 `server/` 为基准解析。

> 请不要把 `server/.env` 提交到版本库。`.gitignore` 已忽略 `.env`、数据库、日志、上传文件与构建产物。

## 1. 必要配置

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `3001` | 后端监听端口 |
| `DB_PATH` | `./data/app.db` | SQLite 数据库路径（相对 `server/`） |
| `JWT_SECRET` | 临时随机值 | 登录 Cookie 签名密钥。**生产必须设置固定强随机值**；未设置时每次启动随机生成，重启后登录态失效 |
| `INIT_ADMIN_USER` | `admin` | 首次初始化时的管理员用户名 |
| `INIT_ADMIN_PASSWORD` | 空 | 首次初始化时的管理员密码；**为空且尚无管理员时首次建库会失败**，必须显式设置强密码 |
| `COOKIE_SECURE` | 生产 `1` / 开发 `0` | HTTPS 下应设为 `1`；纯 HTTP 本机开发需设为 `0` |
| `ALLOW_REGISTRATION` | `1` | 是否开放自助注册。生产建议 `0`，由管理员统一创建账号 |
| `CORS_ORIGIN` | `http://localhost:5173` | 开发期允许的前端来源，多个用逗号分隔 |
| `JWT_EXPIRES_IN` | `12h` | 登录态有效期，支持 `s/m/h/d` |
| `LOGIN_MAX_ATTEMPTS` | `5` | 同 IP + 账号连续登录失败上限 |
| `LOGIN_LOCK_MS` | `900000` | 锁定时长（毫秒） |

生成强随机密钥：

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## 2. 大模型（LLM）配置

| 变量 | 默认值 | 说明 |
|---|---|---|
| `LLM_MOCK` | `0` | `1` = 离线 Mock 模式，不请求真实模型；`0` = 调用配置的模型 |
| `LLM_TIMEOUT_MS` | `60000` | 单次模型调用超时（毫秒） |
| `LLM_RETRY` | `1` | 可重试错误（限流/超时/上游 5xx）的重试次数 |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | 默认 Provider 的 OpenAI 兼容接口基址 |
| `DEEPSEEK_DEFAULT_MODEL` | `deepseek-chat` | 默认模型名 |

**API Key 不通过 `.env` 提供**：登录后在「系统设置 → 模型配置」按账号填写，仅保存在本地 SQLite `user_settings` 表中。也支持配置自定义 OpenAI 兼容 Provider（Key、Base URL、模型名）。

## 3. AI 官方服务状态提醒

| 变量 | 默认值 | 说明 |
|---|---|---|
| `AI_STATUS_ENABLED` | `1` | 是否启用官方状态订阅 |
| `AI_STATUS_FEED_URL` | `https://status.deepseek.com/feed.atom` | 官方 Atom 订阅地址，可改为可访问的镜像 |
| `AI_STATUS_TTL_MS` | `60000` | 状态缓存时间 |
| `AI_STATUS_TIMEOUT_MS` | `5000` | 抓取超时；不可达时快速放弃 |

## 4. 检验结果拉取适配器（可选）

默认仅使用手工录入：

```dotenv
LAB_FETCH_MODE=manual
```

如果确有需要接入自己所在机构的检验系统：

| 变量 | 说明 |
|---|---|
| `LAB_FETCH_MODE` | `manual` / `http` / `browser` / `auto` |
| `LAB_PAGE_URL` | 院内检验查询页面地址 |
| `LAB_HTTP_TEMPLATE_PATH` | HTTP 请求模板 JSON 路径；**本仓库不提供医院专用模板** |
| `LAB_SELECTORS_PATH` | 页面选择器 JSON 路径；**本仓库不提供医院专用选择器** |
| `LAB_QUERY_TIMEOUT_MS` | 查询超时 |
| `LAB_QUERY_RETRY` | 查询重试次数 |
| `LAB_HEADLESS` | 浏览器通道是否无头运行 |
| `LAB_BROWSER_CHANNEL` | 留空使用 Playwright Chromium；可填 `chrome` / `msedge` |
| `LAB_BROWSER_TIMEOUT_MS` | 浏览器导航 / 等待动作超时 |

适配器实现位于：

- `server/src/services/lab/adapters/httpAdapter.js`
- `server/src/services/lab/parsers/`
- `server/src/services/labService.js`

不同医院的检验系统地址、认证方式、页面结构与响应格式完全不同。使用前请先确认获得正式授权，并**不要将真实配置文件提交到公开仓库**。

## 5. 影像检查报告拉取（可选）

| 变量 | 默认值 | 说明 |
|---|---|---|
| `RIS_BASE_URL` | 空 | 院内 RIS 根地址；留空时影像自动拉取不可用，不会伪造数据 |
| `RIS_QUERY_TIMEOUT_MS` | `15000` | 单次请求超时 |
| `IMAGING_SUMMARY_MAX_REPORTS` | `10` | AI 综合评估单次纳入报告上限 |
| `IMAGING_DETAIL_CONCURRENCY` | `1` | 报告正文补拉并发；默认串行 |

适配器实现位于 `server/src/services/imaging/`。不要将真实院内地址、页面源码或患者样本写入仓库。

## 6. 站点内容管理与更新中心（可选）

开源使用默认关闭：

```dotenv
SITE_ENABLED=0
SITE_DEPLOY_ENABLED=0
```

如需启用站点内容发布、更新包上传与自更新工具，请阅读代码内 `server/src/services/site/` 与 `tools/deployer/` 的注释，并自行设置 `SITE_ROOT`、`SITE_BACKUP_DIR`、`SITE_ADMIN_BASE` 等。生产使用前务必：

- 将站点根与备份目录放在非敏感位置；
- 限制管理后台访问来源；
- 对更新包做来源和完整性校验；
- 不要把生产主机路径、IP、密码写入样例或提交历史。

## 7. 日志与运行

| 变量 | 默认值 | 说明 |
|---|---|---|
| `LOG_LEVEL` | `info` | `error` / `warn` / `info` / `debug` |
| `NODE_ENV` | `development` | `development` / `production` / `test` |

日志写入 `logs/`；请确保日志中不记录真实患者身份信息，并定期归档/清理。

## 8. 配置检查建议

- 启动后访问 `GET /api/health` 查看版本、schema 版本与健康状态；
- 生产前搜索代码仓库确认没有 `.env`、`.db`、真实地址、真实姓名或密钥；
- 更改 `JWT_SECRET` 后所有已登录用户需要重新登录；
- 修改 `INIT_ADMIN_PASSWORD` 不会重置已存在管理员的密码，请使用系统内「修改密码」或管理员重置流程；
- 管理员可通过「病种管理 → 全局提示词」覆盖内置提示词；自定义覆盖不会随升级自动更新，升级后如内置提示词有新要求，请点击「恢复默认」或手动同步。
