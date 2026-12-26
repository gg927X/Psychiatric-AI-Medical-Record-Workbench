/**
 * 姓名拼音辅助：用于患者搜索的拼音首字母/全拼匹配。
 * 生成值写入 patients.name_initials / patients.name_pinyin，部署时由数据库迁移回填。
 */
import { pinyin } from '../../vendor/pinyin-pro/dist/esm/index.mjs';

/** @param {string} name @returns {{ initials: string, full: string }} */
export function pinyinOfName(name) {
  const text = String(name ?? '').trim();
  if (!text) return { initials: '', full: '' };
  try {
    const initials = pinyin(text, { pattern: 'first', toneType: 'none', type: 'array' })
      .join('')
      .toLowerCase();
    const full = pinyin(text, { toneType: 'none', type: 'array' }).join('').toLowerCase();
    return { initials, full };
  } catch {
    return { initials: '', full: '' };
  }
}
