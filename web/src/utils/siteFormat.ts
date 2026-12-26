/**
 * 站点管理页的格式化小工具（时间 / 字节 / 运行时长 / 状态文案）。
 * 注意：为兼容 Chrome 90，不使用 Object.hasOwn / Array.prototype.at / findLast / structuredClone。
 */

const PAD = (n: number) => String(n).padStart(2, '0');

/** 字节数 → 人类可读（1024 进制） */
export function formatBytes(bytes?: number | null): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = units[0];
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
    unit = units[i];
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${unit}`;
}

/** 秒级运行时长 → 「3 天 4 小时 5 分」 */
export function formatUptime(seconds?: number | null): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.floor(seconds);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (days > 0) return `${days} 天 ${hours} 小时 ${minutes} 分`;
  if (hours > 0) return `${hours} 小时 ${minutes} 分`;
  if (minutes > 0) return `${minutes} 分 ${secs} 秒`;
  return `${secs} 秒`;
}

/** 后端时间字符串（'YYYY-MM-DD HH:mm:ss' 或 ISO）→ 原样截断展示，避免时区二次换算 */
export function formatDateTime(value?: string | null): string {
  if (!value) return '—';
  const text = String(value);
  if (text.length <= 19) return text;
  const iso = /^\d{4}-\d{2}-\d{2}T/.test(text) ? text : text.replace(' ', 'T');
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return text.slice(0, 19);
  return `${d.getFullYear()}-${PAD(d.getMonth() + 1)}-${PAD(d.getDate())} ${PAD(d.getHours())}:${PAD(
    d.getMinutes(),
  )}:${PAD(d.getSeconds())}`;
}

/** sha256 只展示前 8 位 */
export function shortSha(sha?: string | null): string {
  if (!sha) return '—';
  return String(sha).slice(0, 8);
}

/** 提示草稿状态 → 中文文案 */
export function noteStatusLabel(status?: string | null): string {
  switch (status) {
    case 'editing':
      return '编辑中';
    case 'pending':
      return '待审核';
    case 'approved':
      return '已通过';
    case 'rejected':
      return '已驳回';
    case 'withdrawn':
      return '已撤回';
    default:
      return status || '—';
  }
}

/** 提示留痕动作 → 中文文案 */
export function noteActionLabel(action?: string | null): string {
  switch (action) {
    case 'save_submit':
      return '保存并提交';
    case 'approve':
      return '审核通过';
    case 'reject':
      return '驳回';
    case 'withdraw':
      return '撤回';
    case 'publish':
      return '直接发布';
    case 'delete':
      return '删除';
    case 'restore':
      return '恢复';
    default:
      return action || '—';
  }
}

/** 站点内容 kind → 中文文案 */
export function contentKindLabel(kind?: string | null): string {
  switch (kind) {
    case 'nav':
      return '导航';
    case 'notices':
      return '通知';
    case 'section':
    case 'sections':
      return '分区内容';
    case 'schedule':
      return '排班';
    case 'notes':
      return '提示条目';
    case 'meta':
      return '站点元信息';
    default:
      return kind || '—';
  }
}

/** 部署任务状态（更新中心）→ 中文文案 */
export function deployStatusLabel(status?: string | null): string {
  switch (status) {
    case 'uploaded':
      return '已上传（待部署）';
    case 'running':
      return '部署中';
    case 'success':
      return '部署成功';
    case 'failed':
      return '部署失败';
    case 'rolled_back':
      return '已回滚';
    default:
      return status || '—';
  }
}

/** 更新目标是否为 AIsite（AI站）：AI站部署后会自动重启服务 */
export function isAisiteTarget(target?: string | null): boolean {
  return target === 'aisite';
}

/**
 * 更新目标 key → 中文文案。
 * 优先使用后端 meta.targetLabels（便于后端扩展新目标），旧后端缺省时本地兜底。
 */
export function deployTargetLabel(
  target?: string | null,
  labels?: Record<string, string> | null,
): string {
  if (!target) return '—';
  if (labels && Object.prototype.hasOwnProperty.call(labels, target) && labels[target]) {
    return labels[target];
  }
  if (target === 'site') return '主站';
  if (target === 'aisite') return 'AI站';
  return target;
}
