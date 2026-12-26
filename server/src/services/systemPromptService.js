/**
 * 系统级全局提示词服务。
 * 职责：读写 system_prompts 表，为「管理员全局提示词」与「运行时取全局覆盖」提供统一入口。
 * 说明：空表 = 全站使用内置默认模板；system/user 任一列为 NULL 表示该段回落内置默认。
 */
import { getDb } from '../db/connection.js';
import { PROMPT_KEYS, PROMPT_LABELS, PROMPT_PROJECTS } from '../utils/promptKeys.js';
import { getBuiltin } from '../prompts/index.js';

/** 数据库行 → 覆盖内容（system/user 缺省一律归一为 null） */
function rowToOverride(row) {
  if (!row) return { system: null, user: null };
  return { system: row.system ?? null, user: row.user ?? null };
}

export const systemPromptService = {
  /**
   * 列出全部提示词 key 的当前覆盖状态（含内置默认，供前端「对照 / 恢复默认」展示）。
   * @returns {Array<{key:string,label:string,project:string,system:string|null,user:string|null,
   *   overridden:boolean,builtinSystem:string,builtinUser:string,updatedAt:string|null}>}
   */
  list() {
    const rows = getDb().prepare('SELECT * FROM system_prompts').all();
    const byKey = new Map(rows.map((r) => [r.prompt_key, r]));
    return PROMPT_KEYS.map((key) => {
      const row = byKey.get(key);
      const builtin = getBuiltin(key);
      return {
        key,
        label: PROMPT_LABELS[key],
        project: PROMPT_PROJECTS[key],
        system: row ? row.system ?? null : null,
        user: row ? row.user ?? null : null,
        overridden: Boolean(row),
        builtinSystem: builtin.system,
        builtinUser: builtin.user,
        updatedAt: row ? row.updated_at : null,
      };
    });
  },

  /**
   * 取某 key 的全局覆盖（无覆盖返回 {system:null,user:null}）。
   * @param {string} key
   * @returns {{system:string|null,user:string|null}}
   */
  getOverride(key) {
    const row = getDb().prepare('SELECT * FROM system_prompts WHERE prompt_key = ?').get(key);
    return rowToOverride(row);
  },

  /**
   * 保存/更新某 key 的全局覆盖（UPSERT）。空串归一为 null（该段回落内置默认）。
   * @param {string} key
   * @param {{system?:string,user?:string}} patch
   * @param {number} [updatedBy]
   * @returns {{system:string|null,user:string|null}}
   */
  save(key, { system, user }, updatedBy) {
    const sys = typeof system === 'string' && system.trim() ? system.trim() : null;
    const usr = typeof user === 'string' && user.trim() ? user.trim() : null;
    getDb()
      .prepare(
        `INSERT INTO system_prompts (prompt_key, system, user, updated_by)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(prompt_key) DO UPDATE SET
           system = excluded.system,
           user = excluded.user,
           updated_by = excluded.updated_by`,
      )
      .run(key, sys, usr, updatedBy ?? null);
    return this.getOverride(key);
  },

  /**
   * 清空某 key 的覆盖（恢复内置默认）。
   * @param {string} key
   * @returns {{system:string|null,user:string|null}}
   */
  remove(key) {
    getDb().prepare('DELETE FROM system_prompts WHERE prompt_key = ?').run(key);
    return this.getOverride(key);
  },
};

export default systemPromptService;
