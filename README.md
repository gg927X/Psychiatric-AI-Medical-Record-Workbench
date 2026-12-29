# 精神科 AI 病历工作台

**Psychiatric AI Medical Record Workbench** · 面向精神科教学与病历书写训练的 AI 病历生成与结果分析系统

面向**精神科临床教学、病历书写训练与辅助分析**的本地优先 Web 应用：集成患者与住院管理、病历生成、现病史改写、检验/检查结果分析、AI 综合分析、趋势对比和提示词管理。

> **定位说明**：本系统主要适配精神科需要，主要面向长期住院方向；功能设计围绕精神科长期住院患者的病历书写、现病史改写、检验/检查结果跟踪与教学辅助展开。

> [!WARNING]
> **本项目不是医疗器械，也不构成诊疗建议。** AI 输出仅用于教学、演示和辅助参考，必须由具备资质的医师审核后才能用于任何临床文书或决策。请勿将真实患者信息用于公开演示或提交到代码仓库。
>
> **建议部署本地模型而非依赖在线大模型。** 涉及患者临床文本时，优先在院内或本地私有化部署模型；如使用在线 API，请先完成数据合规评估并做好脱敏。

## 项目简介

系统采用「本地优先（local-first）」架构：Express 后端、SQLite 单文件数据库、React + MUI 前端。所有业务数据保存在本机数据库；仅在调用 AI 功能时，将完成业务所需的非身份化临床文本发送到用户自行配置的大模型服务。

适合以下场景：

- 精神科住院医师 / 医学生的病历书写与病例分析训练；
- 医院、教学机构或研究团队搭建私有化的 AI 病历演练环境；
- 在不接入真实院内系统的前提下，用 Mock 模式演示完整业务流程；
- 作为医疗 AI 应用工程实践参考：JWT 权限、患者数据隔离、住院归属、提示词治理、AI 结果审阅与差异对照。

## 界面预览

> 以下截图使用虚构的演示患者数据（`DEMO-*`）与演示病历内容，仅用于展示界面；不代表真实患者或真实诊疗记录。

**患者与住院管理**

![患者与住院管理界面](docs/screenshots/patients.png)

**日常病历生成**

![日常病历生成界面](docs/screenshots/record-generation.png)

**入院记录生成 · 现病史改写**

![入院记录生成与现病史改写界面](docs/screenshots/present-illness-rewrite.png)

## 功能特性

### 患者与住院管理

- 患者建档、编辑、归档 / 恢复、列表搜索、Excel 病人列表批量导入；
- 支持导入字段：床号、姓名、性别、年龄、入院时间、诊断、住院流水号；
- 病历号可为空，后续补录；同名同性别更新、同名不同性别冲突确认；
- **多次住院**：同一患者可保留多次住院记录，同一时间仅一个在院记录；
- 新增较新住院时旧在院记录自动出院；支持二次确认出院与召回出院；
- 住院周期内病历、检验报告、检查报告归属管理，支持手工调整归属。

### 病历生成

- **日常病历生成**：根据患者临床资料生成模拟病程记录，支持单份生成、编辑、重新生成对比、一键复制、保存历史、批量生成 2–30 份；
- 批量生成可按病种进展模板推进日期与病情阶段；高相似度提示由用户主动勾选后触发；
- **入院记录生成（现病史改写）**：在患者档案现病史基础上进行书面医学语言重写，支持：
  - 保持时间线、核心事实和原意；
  - 调整语序、优化表述、适度教学扩写；
  - 结尾强调症状持续存在与长期住院治疗必要性；
  - 原文 / 改写结果差异高亮、编辑改写结果、一键复制改写后的现病史；
  - 保存到历史但不覆盖患者档案；
- 历史病历查看、复制、删除；支持按住院区分。

### 检验 / 检查 / 综合分析

- 检验报告手工录入与列表查看、指标趋势分析、AI 解读与趋势分析；
- 影像检查报告查看、AI 单份解读与综合评估；
- **综合分析**：勾选多份检验 / 检查报告生成联合分析；支持一键拉取当前住院周期内检验与检查结果；
- 所有 AI 分析结果归档历史，可回看；
- 检验 / 影像自动拉取为**可选适配器**：本仓库默认仅保留手工录入，不包含任何医院接口地址或请求模板（见下文）。

### AI 与提示词

- 每个账号可独立配置大模型 API Key、Base URL、模型名与生成参数；
- 兼容 DeepSeek / OpenAI 兼容接口；支持 `LLM_MOCK=1` 离线演示；
- 提示词三层优先级：用户级覆盖 > 管理员全局提示词 > 内置默认模板；
- 管理员可在「病种管理 → 全局提示词」维护病历生成、现病史改写、检验解读、影像评估、综合分析等提示词；
- 内置 AI 官方服务状态提醒（可关闭）。

### 平台能力

- JWT HttpOnly Cookie 登录、登录失败限流、改密后旧会话失效、患者数据按用户隔离；
- 管理后台：用户管理、账号用量、管理中心、公告管理、病种模板、全局提示词；
- AI 对话、RSS 资讯订阅、公告台、使用引导、更新历史；
- 可选站点内容管理与自更新工具（默认关闭，见配置文档）。

## 技术栈

| 层 | 选型 |
|---|---|
| 前端 | React 18、TypeScript、Vite 5、MUI 5、ECharts、Zustand、React Router |
| 后端 | Node.js、Express 4、JWT、Zod、Multer、XLSX、Cheerio |
| 数据库 | SQLite（better-sqlite3，WAL 模式） |
| AI | DeepSeek / 任意 OpenAI 兼容 Chat Completions 接口；可切换 Mock |
| 部署 | 单进程 Node.js；可选 Caddy / Nginx 反向代理与 Windows 启动脚本 |

## 系统架构

```mermaid
flowchart LR
  U[浏览器 React SPA] -->|/api + HttpOnly Cookie| A[Express API]
  A --> S[业务 Services]
  S --> DB[(SQLite)]
  S --> LLM[DeepSeek / OpenAI 兼容模型]
  S -. 可选适配器 .-> LAB[检验系统]
  S -. 可选适配器 .-> RIS[影像系统]
  S --> FS[上传文件 / 日志]
  A --> STATIC[web/dist 静态资源]
```

详细设计、数据模型与安全边界见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 目录结构

```text
.
├── server/                  # Express 后端
│   ├── src/
│   │   ├── config/          # 环境变量与配置
│   │   ├── db/              # SQLite schema、迁移、初始化
│   │   ├── routes/          # REST API
│   │   ├── services/        # 业务逻辑、AI 编排、分析
│   │   ├── prompts/         # 内置提示词模板
│   │   ├── middlewares/     # 鉴权、校验、错误处理
│   │   └── utils/
│   ├── tests/               # Node test 回归测试（使用临时测试库）
│   └── vendor/              # 拼音 / XML 解析与原生 SQLite 预编译文件
├── web/                     # React + Vite 前端
│   ├── src/
│   └── public/
├── scripts/                 # 构建、版本、启动与可选运维脚本
├── tools/                   # 可选部署 / 更新管理工具
├── docs/                    # 架构、配置与部署文档
├── .env.example             # 环境变量样例（复制到 server/.env）
├── package.json
└── LICENSE
```

## 环境要求

- **Node.js**：推荐 **22 LTS 或 24**（最低声明 `>=20`）。仓库内置 `better-sqlite3` 的 Node ABI 127 / 137 预编译二进制；Node 20 需自行编译原生模块。
- **npm**：随 Node 安装即可。
- **操作系统**：Windows、Linux、macOS 均可运行；Windows 另提供 `.bat` 便捷脚本。
- **浏览器**：现代 Chromium / Edge / Firefox / Safari。
- **可选**：Playwright Chromium（仅检验页面的浏览器适配器需要）；Caddy / Nginx（生产反代）；医院检验 / 影像系统的适配配置（本仓库不提供）。

## 快速开始

### 1. 安装依赖

```bash
git clone <your-repo-url> psychiatric-ai-record
cd psychiatric-ai-record

npm install
npm --prefix web install
```

> 根目录 `npm install` 会安装后端依赖；前端依赖需单独安装。若只需后端开发，可跳过第二步。

### 2. 配置环境变量

```powershell
# Windows PowerShell
Copy-Item .env.example server/.env
```

```bash
# macOS / Linux
cp .env.example server/.env
```

至少修改以下两项：

```dotenv
# 生成一个随机 JWT 密钥，例如：
# node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
JWT_SECRET=<替换为随机长字符串>

# 首次建库的管理员密码（不要使用示例或弱密码）
INIT_ADMIN_USER=admin
INIT_ADMIN_PASSWORD=<替换为强密码>
```

完整变量说明见 [docs/CONFIGURATION.md](docs/CONFIGURATION.md)。

### 3. 初始化数据库

```bash
npm run db:init
```

生成 `server/data/app.db`（位置由 `DB_PATH` 控制，默认已加入 `.gitignore`）。

### 4. 启动

**开发模式（前后端热更新）**

```bash
npm run dev:all
# 前端 http://localhost:5173
# 后端 http://localhost:3001
```

也可分别运行 `npm run dev:server` / `npm run dev:web`。

**生产 / 单进程模式**

```bash
npm run build       # 生成 web/dist
npm start           # 后端同时托管 web/dist；默认 http://localhost:3001
```

健康检查：

```bash
curl http://localhost:3001/api/health
```

Windows 下也可以使用 `start.bat`、`dev.bat`、`stop.bat` 等便捷脚本（其中离线包相关路径为可选功能）。

### 5. 配置 AI 模型

1. 使用 `INIT_ADMIN_USER` / `INIT_ADMIN_PASSWORD` 登录；
2. 打开「系统设置 → 模型配置」，填写 DeepSeek API Key（或兼容服务的 Key、Base URL、模型名）；
3. 保存后即可使用病历生成与各项 AI 分析。

**没有 API Key 也想体验完整流程？** 在 `server/.env` 设置：

```dotenv
LLM_MOCK=1
```

然后重启后端。Mock 模式不会请求外部模型，返回演示用模拟内容。

## 默认关闭 / 需要自行配置的能力

### 检验结果自动拉取（可选）

公开仓库**不包含**任何医院检验系统地址、请求模板或页面选择器。默认：

```dotenv
LAB_FETCH_MODE=manual
```

可以直接使用「手工录入」录入检验报告。若需要对接自己所在机构的检验系统，请自行提供适配配置，并将路径写入：

```dotenv
LAB_FETCH_MODE=http
LAB_PAGE_URL=https://lis.example.invalid/path/to/query/page
LAB_HTTP_TEMPLATE_PATH=./src/config/lab-page.http.json
LAB_SELECTORS_PATH=./src/config/lab-page.selectors.json
```

相关模板/选择器格式参考 `server/src/services/lab/adapters/` 与 `server/src/services/lab/parsers/` 的代码注释。**请勿把真实内网地址、患者数据或院内接口模板提交到公开仓库。**

### 影像检查报告自动拉取（可选）

`RIS_BASE_URL` 默认为空，此时影像自动拉取不可用（不会伪造报告）。如需接入，请填写你所在机构自己的 RIS 根地址：

```dotenv
RIS_BASE_URL=https://ris.example.invalid
```

具体协议适配代码位于 `server/src/services/imaging/`。不同医院系统差异较大，需要按实际情况调整。

### 站点内容管理与更新中心（可选）

与本项目配套的站点内容维护、自更新能力默认关闭：

```dotenv
SITE_ENABLED=0
SITE_DEPLOY_ENABLED=0
```

如需启用，请自行配置静态站点根目录、备份目录、反代与更新包流程，并确保不暴露真实内网路径。

## 安全与隐私

- `.env`、`server/.env`、`server/data/`、`uploads/`、`logs/`、`build-info.json`、`dist-portable/` 均在 `.gitignore` 中；
- 仓库仅包含**虚构测试数据**（`server/tests` / fixtures），不包含任何真实患者信息；
- 患者数据默认保存在本地 SQLite；不同账号的数据按 `user_id` 隔离；
- AI 请求只发送完成当前任务所需的临床文本（不发送姓名 / 病历号 / 入院时间等身份字段）；调用前请确认所用模型服务的数据合规性；
- **建议部署本地模型而非依赖在线大模型**；生产环境优先使用院内/本地部署的模型服务，降低患者数据外发风险；
- API Key 由用户在界面配置，保存在服务端本地 `user_settings` 表中；请保护数据库文件与服务器访问权限；
- 生产环境请：
  - 使用强 `JWT_SECRET` 与强管理员密码；
  - 设置 `ALLOW_REGISTRATION=0`，由管理员统一建号；
  - 通过 HTTPS 反代并设置 `COOKIE_SECURE=1`；
  - 限制管理后台和 API 的网络访问范围；
  - 定期备份 SQLite 数据库；
  - 对 AI 输出进行医师审核，不将未审核结果直接用于临床。

发现安全问题请参考 [SECURITY.md](SECURITY.md)，不要在公开 Issue 中附带真实患者数据或密钥。

## 测试

```bash
npm test
# 等价于 npm --prefix server test（server/tests/run-all.mjs）
```

- 测试使用独立临时库 `server/data/qa-test.db`（运行前后清理），不会触碰开发库；
- 后端会按 Mock / 非 Mock 两种模式分别运行测试，使用本地 stub 模拟检验、影像与 AI 状态服务；
- 需要端口 `3001` 空闲；如被占用请先停止本机后端；
- 更多细节见 `server/tests/run-all.mjs` 文件头注释。

## 增量更新包

日常更新**默认只生成增量更新包**（用于已部署同源版本的服务器升级）：

```bash
npm run build
npm run pack:update
# 等价于 npm run pack（均自动带 --update --manifest）
node scripts/verify-update-package.mjs dist-portable/<更新包>.zip
```

- 输出 `dist-portable/psych-medrecord-portable-update-*.zip` 及同名 `.sha256`，校验结果必须为 `PASS`；
- 更新包只包含服务端代码、部署脚本、`web/dist` 与运行必需的 vendor/部署文件；
- 不包含数据库、`.env`、`node_modules`、运行时、Caddy 可执行文件（`tools/caddy`）或 `web/src`、`web/public` 源码；
- 构建前会自动清空 `web/dist`，避免旧哈希产物累积；
- 当前精简更新包约 19～20MB，主要剩余体积来自 OPPO Sans 字体；
- 完整包/离线包仅在明确需要时使用 `npm run pack:full` 生成；完整规则见 [docs/UPDATING.md](docs/UPDATING.md)。

## 主要 API 摘要

所有接口返回 `{ code, message, data }`，鉴权使用 `HttpOnly` Cookie `pmr_token`。

| 模块 | 代表接口 |
|---|---|
| 认证 / 账号 | `POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/auth/me`、`PATCH /api/users/:id`（显示名 / 密码 / 角色） |
| 患者 | `GET/POST /api/patients`、`POST /api/patients/import`、`GET /api/patients/:id` |
| 住院 | `GET/POST /api/patients/:id/visits`、`PUT /api/visits/:id`、`POST /api/visits/:id/discharge`、`POST /api/visits/:id/recall` |
| 病历 | `POST /api/records/generate`、`POST /api/records/generate-batch`、`POST /api/records/rewrite-present-illness`、`GET/POST /api/records` |
| 检验 | `POST /api/labs/fetch`、`POST /api/labs/manual`、`GET /api/labs/reports`、`POST /api/labs/trend-data` |
| 检查 | `POST /api/imaging/fetch`、`GET /api/imaging/reports`、`POST /api/imaging/reports/:id/detail` |
| 综合分析 | `POST /api/analyses/comprehensive` 等 |
| 设置 / 提示词 | `GET/PUT /api/settings`、`GET/PUT/DELETE /api/system/prompts/:key` |
| 系统 | `GET /api/health` |

完整路由与参数可在 `server/src/routes/` 下查看。

## 常见问题

**Q：首次启动报错「首次初始化数据库需要设置 INIT_ADMIN_PASSWORD」？**  
A：在 `server/.env` 中设置 `INIT_ADMIN_PASSWORD` 后重新启动。已存在管理员的旧数据库不需要该值。

**Q：`better-sqlite3` 加载失败 / ABI 不匹配？**  
A：推荐使用 Node 22 或 24（仓库内带对应 ABI 预编译文件）。可执行 `npm --prefix server run native:check` 查看诊断；必要时在目标机器重新安装/编译 `better-sqlite3`。

**Q：点击检验/影像拉取提示不可达或模板不存在？**  
A：这是预期的。本仓库不包含医院接口。默认使用手工录入；需要自动拉取时请按上文自行配置适配器。

**Q：使用真实 AI 时提示未配置 API Key？**  
A：登录后在「系统设置 → 模型配置」填写 API Key；或设置 `LLM_MOCK=1` 使用离线演示。

**Q：为什么没有真实患者数据 / 截图？**  
A：公开仓库不包含任何患者信息，也不附带可能泄露患者信息的演示截图。测试数据均为虚构。

## 适用边界与免责声明

1. 本项目用于**教学、科研、演示与工程参考**，不是经注册的医疗器械或临床决策系统。
2. 模型生成内容可能存在事实错误、遗漏或表述偏差；必须由医师复核，且不得直接作为最终病历。
3. 接入真实医院系统前，请完成所在机构的伦理、数据安全、隐私保护与信息系统接入审批，遵守当地法律法规。
4. 本项目不提供医院检验 / 影像接口的授权、凭据或适配保证；相关院内系统接口由使用方自行负责。
5. 本项目按「现状」提供，不对使用结果或临床后果作任何保证。

## 许可证

本项目采用 **Apache License 2.0**（SPDX：`Apache-2.0`）开源许可协议，详见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。

- 允许复制、修改、分发、再许可及商业使用；
- 需保留版权、许可与归属声明，并在修改文件中注明变更；
- 包含专利授权条款；同时按“现状”提供，不附带任何明示或暗示担保；
- 第三方组件（如 `better-sqlite3`、`pinyin-pro`、`fast-xml-parser`、OPPO Sans 字体等）仍遵循各自许可，相关许可文件随仓库保留。

Copyright 2026 gg927X。
