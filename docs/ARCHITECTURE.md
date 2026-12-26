# 架构与设计说明

## 1. 总览

系统是单机可运行的 Web 应用：

- **前端**：`web/`，React + TypeScript + Vite + MUI，构建产物 `web/dist/` 由后端托管；
- **后端**：`server/`，Express 4，REST API 前缀 `/api`，JWT 存放于 HttpOnly Cookie；
- **数据库**：SQLite（`better-sqlite3`，WAL 模式），默认 `server/data/app.db`；
- **AI 服务**：通过用户配置的 DeepSeek 或 OpenAI 兼容接口调用；也可切换为离线 Mock；
- **可选院内系统适配**：检验、影像自动拉取默认不可用，需自行实现/配置。仓库不包含医院专用配置。

```mermaid
flowchart TB
  subgraph Browser[浏览器]
    UI[React SPA<br/>MUI / ECharts / Router]
  end
  subgraph Server[Node.js 单进程服务]
    API[Express Routes]
    MW[Auth / Validate / Error]
    SVC[Services]
    DB[(SQLite)]
    PROMPT[Prompt Templates + Overrides]
  end
  LLM[DeepSeek / OpenAI-compatible API]
  Files[(data / uploads / logs)]
  Hospital[可选：检验 / 影像系统]

  UI -->|/api JSON + Cookie| API
  API --> MW --> SVC
  SVC --> DB
  SVC --> PROMPT
  SVC -->|临床文本，不含姓名/病历号| LLM
  SVC -.->|可选适配器| Hospital
  SVC --> Files
  API -->|静态托管 web/dist| UI
```

## 2. 后端模块

```text
server/src/
├── index.js          # 启动：加载配置 → 初始化数据库 → 启动 HTTP → 优雅退出
├── app.js            # Express 装配、中间件、静态资源、404/错误处理
├── config/           # 环境变量解析与默认值
├── db/               # schema.sql / seed.js（建表、迁移、管理员种子）/ connection
├── routes/           # REST 路由
├── services/         # 业务服务与 AI 编排
├── prompts/          # 内置提示词模板及进展模板
├── middlewares/      # JWT 鉴权、参数校验等
└── utils/            # 错误码、时间、拼音、文本相似度等
```

### 认证与隔离

- 登录成功后写入 HttpOnly Cookie `pmr_token`；JWT 内包含用户 ID 与 token version；
- 改密后 token version 递增，旧令牌失效；
- 登录失败按「IP + 用户名」限流；
- 所有患者 API 都会校验 `user_id` 归属；管理员接口有角色守卫。

### 数据模型（核心表）

| 表 | 作用 |
|---|---|
| `users` | 账号、角色、密码哈希、token version、用户编号 |
| `user_settings` | 每账号 LLM Provider、API Key、Base URL、模型名与生成参数 |
| `patients` | 患者主档：姓名、病历号（可空）、床号、性别、年龄、当前诊断、六项临床资料、归档状态 |
| `patient_visits` | 多次住院：住院流水号、入/出院时间、床号、入院时年龄、主诊断；同一患者最多一个在院记录 |
| `medical_records` | 病历历史（日常病历、批量病历、入院记录 · 现病史改写） |
| `lab_reports` / `lab_items` | 检验报告与逐项指标 |
| `imaging_reports` | 影像检查报告与正文 |
| `ai_analyses` | AI 分析结果归档 |
| `system_prompts` | 管理员全局提示词覆盖 |
| `progression_templates` | 病种进展模板（批量生成使用） |
| `announcements`、`chat_*`、`rss_*` | 平台功能数据 |
| 站点 / 更新相关表 | 可选站点内容与更新中心 |

### 多住院模型

- 患者身份由 `patients.id` 与病历号标识；一次住院由 `patient_visits.id` / 住院流水号标识；
- 新增较新的在院记录时，旧在院记录自动写入 `discharge_time`；
- 同一患者同一时间最多一个 `discharge_time IS NULL` 的记录；
- 病历、检验、检查通过 `visit_id` 关联住院；可手工调整归属；
- 患者列表展示当前在院记录；无在院记录时使用最近一次住院的汇总信息。

### 病历生成流程

1. 前端读取患者详情、当前账号生成参数与当前住院；
2. 后端 `recordService.generate` 组装提示词（仅发送临床资料，不发送姓名、病历号、入院时间）；
3. 调用 LLM 或 Mock；
4. 前端展示生成结果，用户可编辑、重新生成、复制、保存；
5. 保存通过 `POST /api/records` 写入历史并归属当前住院。

**批量生成**：后端按病种进展模板连续生成 2–30 份，带日期与序号；单份失败不阻塞其他份；保存前支持用户主动勾选相似度检查（仅提示，不阻止保存）。

### 入院记录 · 现病史改写

1. 入口：`POST /api/records/rewrite-present-illness`，只接收 `patientId` 与当前原文；
2. 使用独立提示词：默认第三人称「患者……」，可在保持时间与核心事实的前提下调整语序、优化表述并做教学性扩写，结尾强调症状持续存在及长期住院治疗必要性；
3. 只返回 `{original, content, raw, templateVersion, modelName, mock}`，**不写数据库、不修改患者档案**；
4. 前端提供差异高亮与编辑结果；保存时复用普通病历保存接口，`templateVersion` 以 `现病史改写` 为前缀，历史中单独标记；
5. 保存前不执行相似度检查，由医师审阅确认。

### 检验 / 影像 / 综合分析

- 检验：支持手工录入；HTTP / 浏览器自动拉取为可选适配器，需要自行提供院内配置；
- 影像：RIS 拉取为可选能力，`RIS_BASE_URL` 为空时不伪造数据；
- 检验解读、检验综合分析、趋势分析、影像解读、影像综合评估、检验+检查联合分析均归档 `ai_analyses`；
- 当前住院范围：报告查询/拉取可带 `visitId`；综合分析与检验/检查页面均按当前住院选择筛选；
- 综合分析页支持一键并行拉取当前住院周期的检验与检查结果。

## 3. 提示词体系

```text
内置默认模板（server/src/prompts/*.txt）
        ↓ 可被覆盖
管理员全局覆盖（system_prompts 表，按 key）
        ↓ 可被覆盖（最高优先级）
用户级 templateOverride（user_settings.gen_params）
```

每个模板含 `[SYS]` / `[USER]` 段与 `{{变量}}` 占位符。管理员可在「病种管理 → 全局提示词」查看/编辑/恢复默认；每次生成记录使用的模板版本会随历史保存，便于追溯。

## 4. 前端结构

```text
web/src/
├── pages/            # 患者、病历、检验、检查、综合分析、设置、管理后台等
├── components/       # 布局、患者切换、住院选择、差异对照、批量面板、对话框等
├── api/              # Axios 封装与各领域接口
├── hooks/            # useApi、usePatientVisits 等
├── store/            # authStore、patientStore、aiStatusStore
├── context/          # 主题/全局提示等（如有）
├── content/          # 产品内更新历史等静态内容
├── utils/            # 文本差异、记录历史、诊断拆分等
└── types.ts          # 共享类型
```

- API 统一从 `/api` 读取；Vite 开发服务器代理到后端 `3001`；
- 路由使用 React Router；受保护路由要求登录，管理路由要求管理员角色。

## 5. 离线 Mock

`LLM_MOCK=1` 时 `deepseekClient` 按任务类型返回本地构造的演示文本，不发起真实模型请求。Mock 仅用于开发、测试与功能演示，**不代表真实模型效果**；真实环境请配置模型 Key。

## 6. 可选自部署 / 更新工具

`tools/deployer`、`scripts/pack-portable.mjs`、`scripts/daemon.mjs` 等为可选的 Windows 自托管部署与更新工具。开源默认建议只使用 `npm run build && npm start` 或标准进程管理器。相关站点/更新功能默认关闭；详见配置文档。

## 7. 安全边界

- 不随仓库分发患者数据、真实院内地址或密钥；
- 医疗文本提交到第三方 LLM 前请确认机构合规要求；系统只发送完成任务所需的临床文本；
- AI 输出仅作为辅助/教学材料，必须人工审核；
- 生产部署请启用 HTTPS、强密码、限制注册与后台访问、保护数据库与备份。
