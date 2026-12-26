import type { SiteNoteColor } from '../types';

export interface NoteColorOption {
  value: SiteNoteColor;
  label: string;
  /** 后台色块 / 主站胶囊的基准色 */
  hex: string;
}

/** 主站提示标题胶囊固定色板（与主站 CSS 的 note-tab--* 类一一对应） */
export const NOTE_COLOR_OPTIONS: NoteColorOption[] = [
  { value: 'default', label: '默认', hex: '#d8d2c4' },
  { value: 'gold', label: '金色', hex: '#f5be78' },
  { value: 'blue', label: '蓝色', hex: '#4fc3f7' },
  { value: 'red', label: '红色', hex: '#ff7b7b' },
  { value: 'orange', label: '橙色', hex: '#ffa94d' },
  { value: 'yellow', label: '黄色', hex: '#f7d154' },
  { value: 'green', label: '绿色', hex: '#5dd39e' },
  { value: 'cyan', label: '青色', hex: '#4dd0e1' },
];

export function noteColorHex(color?: string | null): string {
  return NOTE_COLOR_OPTIONS.find((item) => item.value === color)?.hex || NOTE_COLOR_OPTIONS[0].hex;
}
