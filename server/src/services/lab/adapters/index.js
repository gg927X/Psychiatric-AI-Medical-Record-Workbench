/**
 * 检验适配器工厂。
 * 职责：按 LAB_FETCH_MODE（http | manual）选择通道适配器。
 * 说明：**browser（Playwright 模拟页面操作）通道已下线** —— 实测拉取后恒为空，
 *       院内页面查询依赖 ExtJS 运行时状态，稳定性不可接受；http 通道复刻同一批 XHR，
 *       快且稳定。browserActions.js 仅保留给 `npm run probe` 探测脚本使用。
 */
import { AppError, ErrorCode } from '../../../utils/errors.js';
import { httpAdapter } from './httpAdapter.js';
import { manualAdapter } from './manualAdapter.js';

const ADAPTERS = {
  http: httpAdapter,
  manual: manualAdapter,
};

/**
 * 获取指定通道的适配器。
 * @param {'http'|'manual'} mode
 * @returns {{ fetchLabReports: Function }}
 */
export function getAdapter(mode) {
  const key = String(mode || '').toLowerCase();
  const adapter = ADAPTERS[key];
  if (!adapter) {
    throw new AppError(
      ErrorCode.INVALID_PARAM,
      `不支持的 LAB_FETCH_MODE：${mode}（可选 http | manual）`,
      400,
    );
  }
  return adapter;
}

export { httpAdapter, manualAdapter };
export default { getAdapter, httpAdapter, manualAdapter };
