/**
 * 错误码与业务异常定义。
 * 职责：集中维护架构文档第 8.1 节的统一错误码、HTTP 映射，以及可携带错误码的 AppError。
 */

/** 统一错误码枚举（与 docs/ARCHITECTURE.md 第 8.1 节一致） */
export const ErrorCode = Object.freeze({
  OK: 0,
  // 认证
  INVALID_CREDENTIALS: 1001, // 账号或密码错误
  UNAUTHORIZED: 1002, // 未登录/登录态失效
  USERNAME_TAKEN: 1003, // 用户名已被占用
  USER_NOT_FOUND: 1004, // 用户不存在
  FORBIDDEN: 1005, // 无权限（含管理员专属操作与账号保护规则）
  /** 登录失败次数过多被临时锁定（防爆破）；data.retryAfterMinutes 为剩余锁定分钟数 */
  LOGIN_RATE_LIMITED: 1006,
  // 参数
  INVALID_PARAM: 2001, // 请求参数非法
  // LLM
  DEEPSEEK_INVALID_KEY: 3001,
  DEEPSEEK_INSUFFICIENT_BALANCE: 3002,
  DEEPSEEK_RATE_LIMIT: 3003,
  DEEPSEEK_TIMEOUT: 3004,
  /** 上游 5xx（服务繁忙/不可用）—— 可重试，语义上不是「超时」 */
  DEEPSEEK_SERVICE_BUSY: 3005,
  /** 上游响应体无法解析或结构异常（非 JSON / 缺 choices / content 为空）—— 可重试，需保留原始响应便于诊断 */
  DEEPSEEK_BAD_RESPONSE: 3006,
  // 患者 / 导入
  DUPLICATE_RECORD_NO: 4001, // 病历号重复
  PATIENT_NOT_FOUND: 4002, // 患者不存在或无权访问
  FILE_FORMAT_ERROR: 4010, // 文件格式错误
  MISSING_COLUMN: 4011, // 缺少必需列
  // 检验
  LAB_PAGE_UNREACHABLE: 5001,
  LAB_PARSE_FAILED: 5002,
  LAB_NO_DATA: 5003,
  LAB_TIME_OUT_OF_RANGE: 5004,
  LAB_REPORT_NOT_FOUND: 5010,
  LAB_REPORTS_INSUFFICIENT: 5020,
  // 影像（RIS）
  /** 院内 RIS 不可达 / 超时 / 非 2xx / 未配置 RIS_BASE_URL */
  IMAGING_PAGE_UNREACHABLE: 5101,
  /** 影像列表页或报告页结构不符合预期（拒绝错位入库） */
  IMAGING_PARSE_FAILED: 5102,
  /** 查询范围内无影像记录（空态，HTTP 200） */
  IMAGING_NO_DATA: 5103,
  /** 单份正文获取失败（非致命，HTTP 200） */
  IMAGING_DETAIL_FAILED: 5104,
  /** 影像报告不存在或无权访问 */
  IMAGING_REPORT_NOT_FOUND: 5110,
  /** 参与评估的报告均无正文（空态，HTTP 200） */
  IMAGING_REPORTS_EMPTY: 5120,
  // 病历 / 分析
  LLM_KEY_MISSING: 6001, // 未配置 DeepSeek API Key
  RECORD_NOT_FOUND: 6010,
  /**
   * 批量生成时无法从「目前诊断」自动匹配病种进展模板，且调用方未指定 templateKey。
   * data = { options: [{key,label}], diagnosis }，前端据此让用户选择病种（generic 总是允许）。
   */
  RECORD_PROGRESSION_TEMPLATE_REQUIRED: 6011,
  ANALYSIS_NOT_FOUND: 7001,
  CHAT_CONVERSATION_NOT_FOUND: 7010,
  RSS_SOURCE_NOT_FOUND: 7100,
  RSS_ITEM_NOT_FOUND: 7101,
  // 公告
  ANNOUNCEMENT_NOT_FOUND: 8001,
  // 统一后台 · 站点内容（2026-11-11）
  SITE_DISABLED: 9001, // 站点内容管理未启用
  SITE_CONTENT_NOT_FOUND: 9002,
  SITE_PUBLISH_FAILED: 9003,
  SITE_INVALID_PAYLOAD: 9004,
  SITE_UPLOAD_REJECTED: 9005,
  SITE_PATH_FORBIDDEN: 9006,
  // 兜底
  INTERNAL_ERROR: 9000,
});

/** 错误码 → 默认 HTTP 状态码映射 */
export const httpStatusByCode = Object.freeze({
  [ErrorCode.OK]: 200,
  [ErrorCode.INVALID_CREDENTIALS]: 401,
  [ErrorCode.UNAUTHORIZED]: 401,
  [ErrorCode.USERNAME_TAKEN]: 409,
  [ErrorCode.USER_NOT_FOUND]: 404,
  [ErrorCode.FORBIDDEN]: 403,
  [ErrorCode.LOGIN_RATE_LIMITED]: 429,
  [ErrorCode.INVALID_PARAM]: 400,
  [ErrorCode.DEEPSEEK_INVALID_KEY]: 400,
  [ErrorCode.DEEPSEEK_INSUFFICIENT_BALANCE]: 402,
  [ErrorCode.DEEPSEEK_RATE_LIMIT]: 429,
  [ErrorCode.DEEPSEEK_TIMEOUT]: 504,
  [ErrorCode.DEEPSEEK_SERVICE_BUSY]: 503,
  [ErrorCode.DEEPSEEK_BAD_RESPONSE]: 502,
  [ErrorCode.DUPLICATE_RECORD_NO]: 409,
  [ErrorCode.PATIENT_NOT_FOUND]: 404,
  [ErrorCode.FILE_FORMAT_ERROR]: 400,
  [ErrorCode.MISSING_COLUMN]: 400,
  [ErrorCode.LAB_PAGE_UNREACHABLE]: 502,
  [ErrorCode.LAB_PARSE_FAILED]: 422,
  [ErrorCode.LAB_NO_DATA]: 200, // 空态
  [ErrorCode.LAB_TIME_OUT_OF_RANGE]: 400,
  [ErrorCode.LAB_REPORT_NOT_FOUND]: 404,
  [ErrorCode.LAB_REPORTS_INSUFFICIENT]: 200, // 空态
  [ErrorCode.IMAGING_PAGE_UNREACHABLE]: 502,
  [ErrorCode.IMAGING_PARSE_FAILED]: 422,
  [ErrorCode.IMAGING_NO_DATA]: 200, // 空态
  [ErrorCode.IMAGING_DETAIL_FAILED]: 200, // 非致命，前端按行标红
  [ErrorCode.IMAGING_REPORT_NOT_FOUND]: 404,
  [ErrorCode.IMAGING_REPORTS_EMPTY]: 200, // 空态
  [ErrorCode.LLM_KEY_MISSING]: 400,
  [ErrorCode.RECORD_NOT_FOUND]: 404,
  [ErrorCode.RECORD_PROGRESSION_TEMPLATE_REQUIRED]: 400,
  [ErrorCode.ANALYSIS_NOT_FOUND]: 404,
  [ErrorCode.CHAT_CONVERSATION_NOT_FOUND]: 404,
  [ErrorCode.RSS_SOURCE_NOT_FOUND]: 404,
  [ErrorCode.RSS_ITEM_NOT_FOUND]: 404,
  [ErrorCode.ANNOUNCEMENT_NOT_FOUND]: 404,
  [ErrorCode.SITE_DISABLED]: 503,
  [ErrorCode.SITE_CONTENT_NOT_FOUND]: 404,
  [ErrorCode.SITE_PUBLISH_FAILED]: 500,
  [ErrorCode.SITE_INVALID_PAYLOAD]: 400,
  [ErrorCode.SITE_UPLOAD_REJECTED]: 400,
  [ErrorCode.SITE_PATH_FORBIDDEN]: 403,
  [ErrorCode.INTERNAL_ERROR]: 500,
});

/**
 * 业务异常。抛出后由 errorHandler 统一转换为 { code, message, data }。
 */
export class AppError extends Error {
  /**
   * @param {number} code 业务错误码（见 ErrorCode）
   * @param {string} message 可读中文提示
   * @param {number} [httpStatus] 覆盖默认 HTTP 状态码
   * @param {*} [data=null] 附加数据（如字段错误明细）
   */
  constructor(code, message, httpStatus, data = null) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.httpStatus = httpStatus || httpStatusByCode[code] || 500;
    this.data = data;
    this.isAppError = true;
  }
}

export default { ErrorCode, httpStatusByCode, AppError };
