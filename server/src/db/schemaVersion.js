/**
 * 数据库 schema 版本。
 *
 * 目前数据库仍以「schema.sql + 幂等迁移」为主；这里额外把版本写进 SQLite
 * 的 PRAGMA user_version，便于后台/健康检查确认现场库结构是否落后。
 * 以后每次新增破坏性迁移时递增 DB_SCHEMA_VERSION，并在 migrateSchema 中处理旧版本。
 */
export const DB_SCHEMA_VERSION = 7;
