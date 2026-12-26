/**
 * 入院时间归一与校验（前端）。
 *
 * 规则与 server/src/utils/admissionTime.js **一一对应**（空值、格式、晚于当前时间、早于 1950），
 * 提示文案也刻意保持一致：改一处必须同步另一处，否则前端会放行后端拒绝的输入。
 *
 * 前端没有服务端那套 `parseDateTime`（还兼容 Excel 序列号），这里只实现界面输入需要的
 * 常见文本格式：`YYYY-M-D`、`YYYY/M/D`、`YYYY.M.D`，可选 ` HH:mm` / ` HH:mm:ss`。
 * 注意必须做「进位校验」：`2026-13-45` 交给 Date 会被静默回滚成 2027-02-14，必须拒绝。
 */

/** 允许的最早入院时间（与后端 ADMISSION_MIN 一致） */
export const ADMISSION_MIN = '1950-01-01 00:00:00';

/** 统一补零到两位 */
const pad2 = (n: number): string => String(n).padStart(2, '0');

/** 时间分量的解析结果 */
interface TimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/**
 * 把 Date 格式化为 'YYYY-MM-DD HH:mm:ss'（本地时间）。
 * 与后端 datetime.js#formatDateTime 输出格式一致，用于「填入现在」与默认 nowStr。
 *
 * @param date 待格式化的日期对象
 * @returns 定长 19 位字符串
 */
export function formatDateTime(date: Date): string {
  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ` +
    `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
  );
}

/**
 * 解析常见文本日期为时间分量（私有工具）。
 *
 * @param raw 原始文本
 * @returns 解析成功返回六个分量，格式非法 / 出现进位（如 2 月 30 日）时返回 null
 */
function parseToParts(raw: string): TimeParts | null {
  const s = raw.trim();
  if (!s) return null;

  const matched = s.match(
    /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/,
  );
  if (!matched) return null;

  const year = Number(matched[1]);
  const month = Number(matched[2]);
  const day = Number(matched[3]);
  const hour = Number(matched[4] || 0);
  const minute = Number(matched[5] || 0);
  const second = Number(matched[6] || 0);

  const dt = new Date(year, month - 1, day, hour, minute, second);
  if (Number.isNaN(dt.getTime())) return null;

  // 进位校验：Date 会把 2026-13-45 回滚成合法日期，只有逐项比对才能识别
  if (
    dt.getFullYear() !== year ||
    dt.getMonth() !== month - 1 ||
    dt.getDate() !== day ||
    dt.getHours() !== hour ||
    dt.getMinutes() !== minute ||
    dt.getSeconds() !== second
  ) {
    return null;
  }

  return { year, month, day, hour, minute, second };
}

/**
 * 归一 + 业务校验入院时间。
 *
 * @param raw 用户输入（原样传入即可，内部会 trim）
 * @param nowStr 当前时间字符串，默认取本机当前时间（便于测试注入固定值）
 * @returns value 为 'YYYY-MM-DD HH:mm:ss'（成功时，失败为 null）；error 为中文提示（成功为 null）
 */
export function normalizeAdmissionTime(
  raw: string,
  nowStr: string = formatDateTime(new Date()),
): { value: string | null; error: string | null } {
  // 0) 类型守卫：工具函数不该假设调用方一定传字符串（null / Date / number 直接调用不能崩）
  if (typeof raw !== 'string') {
    return {
      value: null,
      error: '入院时间格式无法识别，请使用 2026-10-05 或 2026-10-05 08:30 这样的格式',
    };
  }

  // 1) 空 / 全空白
  if (raw.trim() === '') {
    return { value: null, error: '入院时间不能为空' };
  }

  // 2) 无法识别的格式
  const parts = parseToParts(raw);
  if (!parts) {
    return {
      value: null,
      error: '入院时间格式无法识别，请使用 2026-10-05 或 2026-10-05 08:30 这样的格式',
    };
  }

  const value =
    `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)} ` +
    `${pad2(parts.hour)}:${pad2(parts.minute)}:${pad2(parts.second)}`;

  // 3) 未来时间（定长字符串可直接字典序比较，避免 Date 的时区陷阱）
  if (value > nowStr) {
    return { value: null, error: '入院时间不能晚于当前时间' };
  }

  // 4) 过早
  if (value < ADMISSION_MIN) {
    return { value: null, error: '入院时间过早，请确认是否填写正确（不得早于 1950-01-01）' };
  }

  // 5) 通过
  return { value, error: null };
}
