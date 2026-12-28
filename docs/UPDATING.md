# 增量更新包与发布规则

本项目日常只发布**增量更新包**（`--update --manifest`），不默认生成完整包或离线包。增量更新包用于已部署同源版本的服务器升级，永不带数据库、密钥或运行时。

## 1. 默认命令

在项目根目录执行：

```powershell
# 1) 构建前端（构建脚本会先清空 web/dist，避免旧哈希产物累积）
npm run build

# 2) 生成增量更新包（自动附带 deploy-manifest.json、SHA256SUMS.txt、RELEASE-NOTES.md）
npm run pack:update
# 等价于：node scripts/pack-portable.mjs --update --manifest
# npm run pack 现已默认指向同一增量更新打包

# 3) 校验（必须 PASS）
node scripts/verify-update-package.mjs dist-portable/<更新包>.zip
```

- 同时交付同名 `.sha256` 校验文件；
- 包文件名包含时间与提交短哈希，版本号取根 `package.json`；
- 构建记录 `build-info.json` 由 `scripts/build-info.mjs` 生成，不手工编写；
- 只有用户/维护者明确要求时，才使用 `npm run pack:full`（完整包）或 `--offline` / `--with-node`。

## 2. 增量更新包包含什么

更新包只携带运行时必需内容，遵守 `Update Package Specification v1`：

- 根级运行配置与说明：`package.json`、`package-lock.json`、`server/package*.json`、`web/package*.json`、`server/.env.example`、`web/dist/`、`scripts/`、`tools/deployer/` 等；
- 服务端代码 `server/src/`、`server/vendor/`（含预编译 SQLite 原生模块与第三方运行时许可）；
- 已构建前端 `web/dist/`（当前版本的资源与静态文件）；
- `deploy-manifest.json`、`SHA256SUMS.txt`、`RELEASE-NOTES.md`、`docs/DEPLOY-PORTABLE.md` 等发布/部署文件。

## 3. 明确排除（不要重新加入更新包）

- `tools/caddy/`（含约 50MB 的 Caddy 可执行文件；由服务器独立安装/维护，不随日常更新覆盖）；
- `web/src/`、`web/public/`（前端源码/静态源文件；运行时使用已构建的 `web/dist/`）；
- `server/data/`、`server/.env`、`server/uploads/`、`logs/`、`.run/`、`.deploy/`、`.git/`；
- 任意层 `node_modules/`、`runtime/`、数据库、WAL/SHM、日志、临时 QA 文件、旧版构建哈希产物；
- `dist-oneclick/`、`dist-portable/` 等打包输出目录。

## 4. 构建产物清理规则

- 每次 `npm run build` 会先执行 `scripts/clean-web-dist.mjs` 清空 `web/dist`，再运行 TypeScript 检查与 Vite 构建；
- `web/dist/assets` 只应保留当前版本的一套带哈希资源（`index-*.js` 只应有 1 个）；
- 若发现 `web/src`/`web/public` 或 `tools/caddy` 又进入更新包，视为打包回归；
- 当前精简更新包约 19～20MB（未压缩约 30MB）；剩余体积主要来自 `OPPO Sans` 字体（未压缩约 21.7MB，压缩后约 15.6MB），不要为了减包擅自替换字体或做有显示风险的子集化，除非维护者明确决定。

## 5. 版本与发布说明

每次功能或修复后：

1. 递增根 `package.json`、`server/package.json`、`web/package.json` 及对应锁文件版本；
2. 更新 `web/src/content/updateHistory.ts`；若维护内部发布说明，同步更新 `RELEASE-NOTES.md`，写明版本、变更、数据库迁移（如无写“无”）；
3. 重新构建并生成增量更新包，校验 `PASS` 后交付包与 `.sha256`；
4. 升级包默认不改动目标机 `server/data`、`.env`、`uploads`、`logs`；无 schema 变更时在发布说明中注明。

## 6. 部署器兼容性

- 部署器清理陈旧文件时，只清理包内实际包含的目录前缀；升级包不再携带 `web/src` 时，不会删除服务器上已有的源码目录；
- `web/dist/`、`server/src/`、`scripts/` 中包内已不存在的旧文件会被清理（在启用 cleanStale 时），避免旧哈希产物残留；
- 更新包不包含 Caddy：服务器首次部署或 Caddy 需要升级时，单独维护 Caddy，不要用应用增量包覆盖。

## 7. GitHub 发布约定

- 只有维护者明确要求时才推送 GitHub；
- 推送前确认没有真实患者信息、医院内网地址、接口模板、账号密码、API Key、日志、数据库或内部部署文件；
- 公开仓库只保留脱敏版本与可以公开的许可证/归属说明。
