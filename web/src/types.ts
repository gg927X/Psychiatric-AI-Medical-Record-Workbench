/** 后端统一响应结构 */
export interface ApiEnvelope<T> {
  code: number;
  message: string;
  data: T;
}

/** 前端统一错误对象（axios 拦截器抛出） */
export interface AppError {
  code: number;
  message: string;
  data?: unknown;
}

/**
 * 账号角色。
 *  - admin  ：管理员（全部功能 + 站点管理 + 用户/公告管理）
 *  - editor ：内容编辑（仅统一后台「站点管理」，临床业务接口一律 1005）
 *  - user   ：普通用户（临床业务，不能进站点管理）
 */
export type UserRole = 'admin' | 'editor' | 'user';

export interface User {
  id: number;
  /** 对外展示的「用户ID」：8 位纯数字业务编号（如 10000001） */
  userNo?: string;
  username: string;
  displayName?: string | null;
  /** 角色：admin=管理员，editor=内容编辑，user=普通用户 */
  role?: UserRole;
}

/** 用户管理列表项（管理员专用，绝不含密码哈希或明文 Key） */
export interface ManagedUser {
  id: number;
  /** 对外展示的「用户ID」：8 位纯数字业务编号 */
  userNo: string;
  username: string;
  displayName: string;
  role: UserRole;
  createdAt: string;
  updatedAt: string;
  hasApiKey: boolean;
}

/** 新建账号入参 */
export interface CreateUserPayload {
  username: string;
  password: string;
  displayName?: string;
  role?: UserRole;
}

/** 编辑账号入参（均为可选，仅更新提供的字段） */
export interface UpdateUserPayload {
  displayName?: string;
  role?: UserRole;
  password?: string;
}

export interface Patient {
  id: number;
  userId: number;
  name: string;
  medicalRecordNo: string;
  admissionTime: string;
  /** 导入患者可暂时为空，待用户在患者信息中配置 */
  bedNo?: string;
  gender?: string;
  age?: number | null;
  /** 住院流水号：系统记录，前台暂不展示 */
  inpatientSerialNo?: string;
  /** 是否已归档；归档只隐藏于当前患者列表，不删除数据 */
  archived?: boolean;
  archivedAt?: string | null;
  /**
   * 病情资料：建档后可补充，病历生成 / 检验分析会自动引用。
   * 详情接口始终返回字符串（未填写为空串）；列表接口为瘦身不返回这些字段。
   */
  chiefComplaint?: string;
  presentIllness?: string;
  pastHistory?: string;
  currentDiagnosis?: string;
  mentalExam?: string;
  currentMedication?: string;
  createdAt: string;
  updatedAt: string;
}

/** 六个病情字段的可选更新负载（空串表示清空该字段） */
export interface PatientClinicalPayload {
  chiefComplaint?: string;
  presentIllness?: string;
  pastHistory?: string;
  currentDiagnosis?: string;
  mentalExam?: string;
  currentMedication?: string;
}

export interface PatientStats {
  reportCount: number;
  recordCount: number;
  lastReportTime: string | null;
  hospitalDays: number | null;
}

export interface PatientDetail extends Patient {
  visits?: PatientVisit[];
  stats: PatientStats;
}

export interface PatientVisit {
  id: number;
  patientId: number;
  inpatientSerialNo: string;
  admissionTime: string;
  dischargeTime: string | null;
  bedNo: string;
  ageAtAdmission: number | null;
  primaryDiagnosis: string;
  isActive: boolean;
  source: string;
  createdAt: string;
  updatedAt: string;
  recordCount?: number;
  labCount?: number;
  imagingCount?: number;
}

export interface Paginated<T> {
  list: T[];
  total: number;
  page: number;
  size: number;
}

export interface ImportError {
  row: number;
  name?: string;
  reason: string;
  /** error=校验/写入失败；skipped=同名冲突选择跳过 */
  type?: 'error' | 'skipped';
}

export interface ImportPreviewRow {
  row: number;
  name: string;
  medicalRecordNo: string;
  admissionTime: string;
  /** new=新增；overwrite=更新；skip=跳过 */
  status: 'new' | 'overwrite' | 'skip';
}

export interface ImportConflictCandidate {
  id: number;
  name: string;
  medicalRecordNo: string;
  admissionTime: string;
  bedNo: string;
  gender: string;
  age: number | null;
  currentDiagnosis: string;
  archived: boolean;
}

export interface ImportConflict {
  row: number;
  imported: {
    name: string;
    bedNo: string;
    gender: string;
    age: number | null;
    admissionTime: string;
    diagnosis: string;
    inpatientSerialNo: string;
  };
  candidates: ImportConflictCandidate[];
}

export type ImportConflictDecisions = Record<string, 'import' | 'skip'>;

export interface ImportResult {
  needsConfirmation?: boolean;
  conflicts?: ImportConflict[];
  successCount: number;
  createdCount?: number;
  updatedCount?: number;
  changedCount?: number;
  newVisitCount?: number;
  updatedVisitCount?: number;
  failCount: number;
  skippedCount: number;
  total: number;
  strategy?: string;
  errors: ImportError[];
  preview: ImportPreviewRow[];
}

export type AbnormalFlag = 'H' | 'L' | 'N' | string;

export interface LabItem {
  id: number;
  itemName: string;
  itemKey: string | null;
  resultValue: string | null;
  numericValue: number | null;
  unit: string | null;
  refRange: string | null;
  abnormalFlag: AbnormalFlag;
}

export interface LabReportBrief {
  id: number;
  patientId: number;
  visitId?: number | null;
  reportTime: string;
  reportNo: string | null;
  reportType: string | null;
  fetchedAt: string;
  itemCount: number;
  abnormalCount: number;
}

export interface LabReportDetail {
  id: number;
  patientId: number;
  visitId?: number | null;
  reportTime: string;
  reportNo: string | null;
  reportType: string | null;
  fetchedAt: string;
  sourceUrl: string | null;
  rawPayload: string | null;
  items: LabItem[];
}

export interface MedicalRecord {
  id: number;
  patientId: number;
  userId: number;
  visitId?: number | null;
  diagnosis: string | null;
  history: string | null;
  /** 保存到历史时的用药快照（可空，供「载入」还原） */
  currentMedication: string | null;
  content: string;
  contentRaw: string | null;
  templateVersion: string | null;
  /** 病程编号（批量生成/保存时为第几份，单份或旧数据为 null） */
  seqNo: number | null;
  /** 病程日期 YYYY-MM-DD（批量生成时由服务端推算，单份或旧数据为 null） */
  recordDate: string | null;
  /** 所属批次 id（批量生成/保存时写入，单份或旧数据为 null） */
  batchId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MedicalRecordBrief {
  id: number;
  patientId: number;
  visitId?: number | null;
  diagnosis: string | null;
  summary: string;
  templateVersion: string | null;
  /** 病程编号（批量生成/保存时为第几份，单份或旧数据为 null） */
  seqNo: number | null;
  /** 病程日期 YYYY-MM-DD（批量生成时由服务端推算，单份或旧数据为 null） */
  recordDate: string | null;
  /** 所属批次 id（批量生成/保存时写入，单份或旧数据为 null） */
  batchId: string | null;
  createdAt: string;
}

export interface GenerateRecordResult {
  content: string;
  raw: string;
  templateVersion: string | null;
  modelName: string;
  mock: boolean;
}

/** 复制/保存时命中的相似历史病历 */
export interface RecordSimilarityMatch {
  id: number;
  seqNo: number | null;
  recordDate: string | null;
  createdAt: string;
  diagnosis: string | null;
  similarity: number;
}

/** POST /records/copy-check 返回 */
export interface RecordCopyCheckResult {
  record: MedicalRecord;
  created: boolean;
  matches: RecordSimilarityMatch[];
}

/* ==================== 病历批量生成（同患者多份） ==================== */

/** 病种进展模板（GET /records/progression-templates 的元素） */
export interface ProgressionTemplate {
  /** 模板 key：schizophrenia / bipolar / depression / anxiety / dementia / parkinson / generic */
  key: string;
  /** 中文病种名（如「精神分裂症」「通用模板」） */
  label: string;
}

/** 批量生成中单份成功项 */
export interface BatchRecordOk {
  seqNo: number;
  /** YYYY-MM-DD */
  recordDate: string;
  status: 'ok';
  content: string;
  raw: string;
  templateVersion: string | null;
  modelName: string;
  mock: boolean;
}

/** 批量生成中单份失败项（失败不阻塞其它份，不可勾选保存） */
export interface BatchRecordFailed {
  seqNo: number;
  recordDate: string;
  status: 'failed';
  error: { code: number; message: string };
}

export type BatchRecordItem = BatchRecordOk | BatchRecordFailed;

/** POST /records/generate-batch 返回 */
export interface GenerateBatchResult {
  batchId: string;
  template: { key: string; label: string; matched: boolean };
  /** 服务器本地当天 YYYY-MM-DD（第 1 份的日期） */
  baseDate: string;
  /** 相邻两份的日期间隔天数（当前固定 3） */
  intervalDays: number;
  items: BatchRecordItem[];
  summary: { requested: number; succeeded: number; failed: number };
}

/** POST /records/rewrite-present-illness 返回（不落库） */
export interface PresentIllnessRewriteResult {
  original: string;
  content: string;
  raw: string;
  templateVersion: string;
  modelName: string;
  mock: boolean;
  promptKey: string;
}

/**
 * 6011（未匹配病种进展模板）时后端返回的 data。
 * 前端据此弹「选择内置病种 / 通用模板」对话框，确认后带 templateKey 重试。
 */
export interface ProgressionTemplateRequiredData {
  options: ProgressionTemplate[];
  diagnosis: string;
}

export interface AnalysisBrief {
  id: number;
  analysisType: 'lab_interpret' | 'lab_trend' | 'imaging_interpret' | 'imaging_summary' | string;
  reportIds: number[];
  summary: string;
  modelName: string | null;
  createdAt: string;
}

export interface AnalysisDetail {
  id: number;
  userId: number;
  patientId: number;
  analysisType: string;
  reportIds: number[];
  prompt: string;
  result: string;
  /** 结构化结果（影像分析用）；解析失败或非影像分析时为 null */
  resultJson?: ImagingAiResult | null;
  modelName: string | null;
  createdAt: string;
}

export interface AnalysisResult {
  analysisId: number;
  result: string;
  modelName: string;
  mock: boolean;
}

export interface TrendPoint {
  reportId: number;
  reportTime: string;
  reportType?: string | null;
  value: number | null;
  resultValue: string | null;
  abnormalFlag: AbnormalFlag | null;
  /** 该次报告的参考区间原文（如 3.5-9.5），无则为 null */
  refRange?: string | null;
}

export interface TrendSeries {
  seriesKey?: string;
  itemKey: string | null;
  itemName: string;
  sampleCategory?: string | null;
  unit: string | null;
  /** 参考区间原文（取首次出现的非空值） */
  refRange?: string | null;
  /** 该指标在所选报告中有几次有效数值 */
  numericCount?: number;
  /** 该指标在所选报告中有几次异常（H/L） */
  abnormalCount?: number;
  points: TrendPoint[];
}

export interface TrendTimelineEntry {
  reportId: number;
  reportTime: string;
  reportNo: string | null;
  reportType: string | null;
}

export interface TrendData {
  timeline: TrendTimelineEntry[];
  series: TrendSeries[];
}

export interface GenParams {
  wordRange?: [number, number];
  style?: string;
  templateOverride?: Record<string, unknown>;
  [key: string]: unknown;
}

/** LLM Provider 枚举（DeepSeek 为默认/第一顺位） */
export type Provider = 'deepseek' | 'openai_compatible';

export interface UserSettings {
  hasApiKey: boolean;
  provider: Provider;
  /** 仅 provider='openai_compatible' 时返回用户配置的 Base URL（非敏感），否则 null */
  baseUrl: string | null;
  modelName: string;
  genParams: GenParams;
  /** 首次登录引导完成态（服务端存储，跨设备一致） */
  onboardingCompleted: boolean;
}

export interface TestConnectionResult {
  ok: boolean;
  model: string;
  mock?: boolean;
}

/** 系统级全局提示词覆盖状态（管理员设置页展示） */
export interface SystemPromptOverride {
  key: string;
  label: string;
  project: string;
  system: string | null;
  user: string | null;
  overridden: boolean;
  builtinSystem: string;
  builtinUser: string;
  updatedAt: string | null;
}

/** 保存全局提示词入参（system/user 至少其一非空，留空表示该段回落内置默认） */
export interface SaveSystemPromptPayload {
  system?: string;
  user?: string;
}

/* ==================== 病种管理（管理员维护病种模板） ==================== */

/**
 * 病种模板（GET /system/progression-templates 的 items 元素）。
 * 内置模板（builtin=true）可恢复默认但不可删除；`generic` 为通用兜底模板，始终可用、不可停用。
 */
export interface ProgressionTemplateAdmin {
  /** 模板 key（稳定标识；generic 为通用模板） */
  key: string;
  /** 中文病种名（列表与 6011 模板选择的展示名） */
  label: string;
  /** 自动匹配关键词（诊断文本命中任一即匹配） */
  keywords: string[];
  /** 提示词模板全文（批量生成该病种时作为病程进展参考） */
  prompt: string;
  /** true=内置模板（不可删除，可恢复默认） */
  builtin: boolean;
  /** 是否启用（停用后不参与自动匹配、不出现在 6011 可选列表；generic 必须启用） */
  enabled: boolean;
  updatedAt: string | null;
}

/** 更新病种模板入参（PUT /system/progression-templates/:key，字段均可选） */
export interface SaveProgressionTemplatePayload {
  label?: string;
  keywords?: string[];
  prompt?: string;
  enabled?: boolean;
}

/** 新建病种模板入参（POST /system/progression-templates） */
export interface CreateProgressionTemplatePayload {
  label: string;
  keywords: string[];
  prompt: string;
  enabled?: boolean;
}

export interface FetchLabsResult {
  reports: LabReportBrief[];
  fetchedAt: string;
  mode: string;
  cached?: boolean;
  savedCount?: number;
}

/* ==================== 影像检查报告（RIS） ==================== */

/** 正文获取状态：pending 未取 / ok 已取（正文可能仍为空）/ failed 取失败 */
export type ImagingDetailStatus = 'pending' | 'ok' | 'failed';

/** 影像报告列表项 */
export interface ImagingReportBrief {
  id: number;
  patientId: number;
  visitId?: number | null;
  /** 检查日期（院内只有日期，无时分秒） */
  examDate: string;
  /** 院内检查类型码：CT / MR / US / DX / MG / RF / XA / ES */
  examType: string | null;
  bodyPart: string | null;
  examMethod: string | null;
  examDept: string | null;
  reportTitle: string | null;
  detailStatus: ImagingDetailStatus;
  /** 该份报告是否被某条影像 AI 分析引用过 */
  hasAnalysis: boolean;
  fetchedAt: string;
}

/** 影像报告详情（含正文） */
export interface ImagingReportDetail {
  id: number;
  patientId: number;
  visitId?: number | null;
  examDate: string;
  examType: string | null;
  bodyPart: string | null;
  examMethod: string | null;
  examDept: string | null;
  /** 仅入库展示，不送 LLM */
  hospitalName: string | null;
  reportTitle: string | null;
  requisitionId: string | null;
  finding: string | null;
  impression: string | null;
  detailStatus: ImagingDetailStatus;
  detailError: string | null;
  detailFetchedAt: string | null;
  fetchedAt: string;
  sourceUrl: string | null;
  rawPayload: string | null;
}

/** 拉取结果（POST /api/imaging/fetch） */
export interface FetchImagingResult {
  reports: ImagingReportBrief[];
  fetchedAt: string;
  cached: boolean;
  savedCount: number;
  /** 院内 lblWarning 声称的条数（解析不到为 null） */
  totalCount: number | null;
  /** 实际解析出的行数 */
  parsedCount: number;
  warnings: string[];
}

/** 手输病历号预览行（不入库、无 id） */
export interface ImagingPreviewRow {
  examDate: string;
  examType: string | null;
  bodyPart: string | null;
  examMethod: string | null;
  examDept: string | null;
  detailStatus: ImagingDetailStatus;
}

/** 手输病历号临时预览结果（不入库，不可用于 AI 分析） */
export interface ImagingPreviewResult {
  medicalRecordNo: string;
  rows: ImagingPreviewRow[];
  totalCount: number | null;
  parsedCount: number;
  warnings: string[];
}

/** 影像要点分类（与后端枚举一一对应） */
export type ImagingKeyFindingCategory =
  | 'infection'
  | 'mass'
  | 'vascular'
  | 'trauma'
  | 'degenerative'
  | 'congenital'
  | 'other';

/** 严重程度：前端按 urgent → attention → normal 排序 */
export type ImagingSeverity = 'normal' | 'attention' | 'urgent';
/** 检查优先级：按 urgent → soon → routine 排序 */
export type ImagingPriority = 'routine' | 'soon' | 'urgent';
/** 风险等级 */
export type ImagingRiskLevel = 'info' | 'warning' | 'critical';
/** 相关性置信度 */
export type ImagingConfidence = 'low' | 'medium' | 'high';

export interface ImagingKeyFinding {
  category: ImagingKeyFindingCategory;
  location: string | null;
  statement: string;
  severity: ImagingSeverity;
  /** 对应本地报告 id，便于「点击回到原文」 */
  sourceReportIds: number[];
}

export interface ImagingPsychiatricRelevance {
  topic: string;
  detail: string;
  relatedMedication: string | null;
  confidence: ImagingConfidence;
}

export interface ImagingSuggestedExam {
  item: string;
  reason: string;
  priority: ImagingPriority;
  timing: string;
}

export interface ImagingFollowUpPlan {
  interval: string;
  items: string[];
  note: string;
}

export interface ImagingRiskAlert {
  level: ImagingRiskLevel;
  text: string;
}

export interface ImagingCoverage {
  consideredReportCount: number;
  totalReportCount: number;
  omittedReportCount: number;
  omittedReason: string;
}

export interface ImagingReportDigest {
  reportId: number;
  examDate: string;
  examType: string | null;
  bodyPart: string | null;
  conclusion: string;
}

/** AI 影像分析结构化结果（single / comprehensive 同一 schema） */
export interface ImagingAiResult {
  schemaVersion: string;
  mode: 'single' | 'comprehensive';
  headline: string;
  keyFindings: ImagingKeyFinding[];
  psychiatricRelevance: ImagingPsychiatricRelevance[];
  suggestedExams: ImagingSuggestedExam[];
  followUpPlan: ImagingFollowUpPlan;
  riskAlerts: ImagingRiskAlert[];
  limitations: string[];
  /** 仅 comprehensive 非空 */
  coverage: ImagingCoverage | null;
  /** 仅 comprehensive；与纳入顺序一致 */
  reportDigest: ImagingReportDigest[];
  disclaimer: string;
}

/** AI 分析接口返回（包裹层，result 解析失败时为 null） */
export interface ImagingAnalysisResult {
  analysisId: number;
  analysisType: 'imaging_interpret' | 'imaging_summary';
  mode: 'single' | 'comprehensive';
  reportIds: number[];
  modelName: string;
  mock: boolean;
  createdAt: string;
  schemaVersion: string;
  result: ImagingAiResult | null;
  /** 模型原始返回文本（降级展示与排障用，绝不丢） */
  resultText: string;
  parseWarning: string | null;
}

/** 公告级别：info=普通通知，important=重要提醒（弹窗用不同配色） */
export type AnnouncementLevel = 'info' | 'important';

/** 系统公告（登录页与全局公告台展示；管理员在「公告管理」维护） */
export interface Announcement {
  id: number;
  title: string;
  /** 纯文本正文，前端按文本渲染（换行保留），不使用 HTML */
  content: string;
  level: AnnouncementLevel;
  /** false = 已停用，不弹出，但管理列表仍可见 */
  enabled: boolean;
  /** 数值小的排前面 */
  sortOrder: number;
  createdBy?: number | null;
  createdByName?: string;
  createdAt: string;
  updatedAt: string;
}

/** 新建 / 修改公告入参（PATCH 时字段均可选） */
export interface AnnouncementInput {
  title?: string;
  content?: string;
  level?: AnnouncementLevel;
  enabled?: boolean;
  sortOrder?: number;
}

/* ============ 管理台（管理员专用） ============ */

/**
 * 管理台总览（GET /api/admin/overview）。
 * 只含聚合数据：**没有患者身份信息、没有任何密钥、没有数据库路径**。
 */
export interface AdminOverview {
  totals: {
    users: number;
    admins: number;
    usersWithKey: number;
    patients: number;
    records: number;
    labReports: number;
    imagingReports: number;
    analyses: number;
    announcements: number;
    announcementsEnabled: number;
  };
  /** 今日新增（口径与后端一致：SQLite localtime） */
  today: { users: number; patients: number; records: number; analyses: number };
  /** 近 7 日趋势（含今天，按日期升序；无数据的日子补 0，保证横轴连续） */
  trend: Array<{
    /** YYYY-MM-DD（完整日期，用于 title 提示） */
    date: string;
    /** MM-DD（横轴展示） */
    label: string;
    patients: number;
    records: number;
    analyses: number;
  }>;
  recentUsers: Array<{
    id: number;
    userNo: string;
    username: string;
    displayName: string;
    role: UserRole;
    createdAt: string;
    hasApiKey: boolean;
  }>;
  recentAnnouncements: Array<{
    id: number;
    title: string;
    level: AnnouncementLevel;
    enabled: boolean;
    updatedAt: string;
  }>;
  /** 运行状态：只说「怎么连的」，不说「连到哪」（院内地址与 Key 都不出现在这里） */
  runtime: {
    llmMock: boolean;
    labFetchMode: string;
    risConfigured: boolean;
    dbSizeBytes: number;
    nodeVersion: string;
    generatedAt: string;
  };
}

/** 分账号功能用量（GET /api/admin/usage） */
export interface AdminUsageUser {
  id: number;
  userNo: string;
  username: string;
  displayName: string;
  role: UserRole;
  createdAt: string;
  lastActiveAt: string | null;
  counts: {
    patients: number;
    records: number;
    labReports: number;
    imagingReports: number;
    analyses: number;
  };
  analysisTypes: {
    labInterpret: number;
    labTrend: number;
    labSummary: number;
    imagingInterpret: number;
    imagingSummary: number;
    comprehensive: number;
  };
}

/** GET /api/admin/usage 返回 */
export interface AdminUsage {
  /** 0 = 累计，其他表示最近 N 天（含今天） */
  rangeDays: number;
  generatedAt: string;
  users: AdminUsageUser[];
}

/** AI 聊天会话 */
export interface ChatConversation {
  id: number;
  title: string;
  createdAt: string;
  updatedAt: string;
}

/** AI 聊天消息 */
export interface ChatMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
}

export interface ChatConversationDetail {
  conversation: ChatConversation;
  messages: ChatMessage[];
}

export interface ChatSendResult extends ChatConversationDetail {
  modelName: string;
  mock: boolean;
}

/* ==================== RSS / Atom 订阅 ==================== */

export interface RssAdminSource {
  id: number;
  name: string;
  url: string;
  category: string;
  enabled: boolean;
  sortOrder: number;
  itemCount: number;
  lastFetchAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RssUserSource {
  id: number;
  name: string;
  category: string;
  subscribed: boolean;
  unreadCount: number;
  lastFetchAt: string | null;
  lastError: string | null;
}

export interface RssItem {
  id: number;
  sourceId: number;
  sourceName: string;
  category: string;
  title: string;
  link: string | null;
  summary: string;
  publishedAt: string | null;
  read: boolean;
  favorite: boolean;
}

export interface RssOpmlImportResult {
  total: number;
  imported: number;
  duplicates: number;
  invalid: number;
  sources: RssAdminSource[];
}

/* ==================== 统一后台 · 站点管理 ==================== */

/**
 * 站点内容 kind（编辑态 → 发布态的类别）。
 *  - nav      ：导航（发布为 data/nav.json）
 *  - notices  ：滚动通知（data/notices.json）
 *  - section  ：分区内容（data/sections.json，需按分区 key 区分）
 *  - schedule ：排班（data/schedule.json，现有格式）
 */
export type SiteContentKind = 'nav' | 'notices' | 'section' | 'schedule';

/** 导航项（发布文件 data/nav.json 的 items 元素） */
export interface SiteNavItem {
  id: string;
  label: string;
  icon?: string;
  /** 跳转地址：http/https 或站点内相对路径 */
  url?: string;
  /** 是否为默认选中项 */
  default?: boolean;
}

/** 导航发布载荷 */
export interface SiteNavPayload {
  version: number;
  items: SiteNavItem[];
}

/** 滚动通知发布载荷 */
export interface SiteNoticesPayload {
  version: number;
  messages: string[];
}

/** 分区内容发布载荷（sections 内每个 key 与 content.js SECTIONS 同构） */
export interface SiteSectionsPayload {
  version: number;
  sections: Record<string, unknown>;
}

/** 排班 Tab */
export interface SiteScheduleTab {
  id: string;
  title: string;
  src: string;
}

/** 排班发布载荷（现有格式：version 为缓存破坏标记，线上用 '2026-11' 这样的字符串） */
export interface SiteSchedulePayload {
  version: string | number;
  tabs: SiteScheduleTab[];
}

/** 内容清单条目（GET /api/site/contents 的 items 元素） */
export interface SiteContentSummary {
  kind: SiteContentKind | string;
  /** 分区内容为 B0/B1/…，其它 kind 为 'main' */
  key: string;
  updatedAt?: string | null;
  /** 最后编辑者 userId（后端不返回姓名，前端不展示） */
  updatedBy?: number | null;
  publishedAt?: string | null;
}

/** GET /api/site/contents 的完整返回：items + 可编辑分区 key 列表 */
export interface SiteContentsResponse {
  items: SiteContentSummary[];
  sections?: string[];
}

/** 单类内容详情（GET /api/site/contents/:kind） */
export interface SiteContentDetail<T = unknown> {
  kind: SiteContentKind | string;
  /** 分区内容时回显分区 id；其它 kind 为 'main' */
  key?: string;
  payload: T;
  updatedAt?: string | null;
  updatedBy?: number | null;
  publishedAt?: string | null;
}

/** 发布文件摘要（site_releases.files 的元素） */
export interface SiteReleaseFile {
  /** 发布类别（nav / notices / sections / schedule / notes / meta） */
  kind?: string;
  /** 相对 SITE_ROOT 的文件路径，如 data/nav.json */
  file: string;
  sha256?: string;
  size?: number;
}

/** 发布记录（site_releases 的对外结构） */
export interface SiteRelease {
  id: number;
  actorId?: number | null;
  /** 操作者显示名（后端联表返回） */
  actorName?: string | null;
  /** 本次发布涉及的 kind 列表 */
  kinds: string[];
  /** 写入站点的文件列表 */
  files: SiteReleaseFile[];
  /** 发布前快照（契约要求；当前列表接口不返回，详情里做兜底展示） */
  before?: Record<string, unknown> | null;
  /** 发布后快照 */
  after?: Record<string, unknown> | null;
  backupDir: string;
  note?: string | null;
  createdAt: string;
}

/** 发布/回滚接口返回（POST /publish、/contents/:kind/publish、/releases/:id/rollback） */
export interface SitePublishResult {
  releaseId?: number;
  rolledBackTo?: number;
  publishedAt?: string;
  files?: SiteReleaseFile[];
  backupDir?: string;
  [key: string]: unknown;
}

/** 站点 data/*.json 文件状态（GET /api/site/meta 的 files） */
export interface SiteDataFileState {
  file: string;
  exists: boolean;
  size: number;
  mtime: string;
}

/** 站点元信息（GET /api/site/meta） */
export interface SiteMeta {
  enabled: boolean;
  siteRoot: string;
  dataDir: string;
  backupDir: string;
  adminBase: string;
  /** 已发布提示条数 */
  notesCount: number;
  /** 待审提示草稿数 */
  pendingReviews: number;
  /** 各内容项的已发布时间（元信息版摘要） */
  contents?: Array<{ kind: string; key: string; publishedAt: string }>;
  /** kind → 发布文件状态 */
  files?: Record<string, SiteDataFileState>;
  lastRelease: SiteRelease | null;
}

/** 提示草稿状态 */
export type SiteNoteDraftStatus = 'editing' | 'pending' | 'approved' | 'rejected' | 'withdrawn';

/** 提示条目内的结构化按钮（后台「提示管理」新增/编辑，发布后主站直接渲染） */
export interface SiteNoteButton {
  label: string;
  url: string;
  /** 与主站 buttons 颜色一致：blue / red / orange / yellow / green / cyan */
  color?: string;
  sub?: string;
}

/** 主站提示标题胶囊固定色板 */
export type SiteNoteColor =
  | 'default'
  | 'gold'
  | 'blue'
  | 'red'
  | 'orange'
  | 'yellow'
  | 'green'
  | 'cyan';

/** 已发布提示条目摘要 */
export interface SiteNotePublished {
  key: string;
  title: string;
  color?: SiteNoteColor | string;
  sort: number;
  updatedAt?: string | null;
}

/** 提示草稿摘要（后端 toDraft 的对外结构，含正文） */
export interface SiteNoteDraftBrief {
  id: number;
  noteKey: string;
  title: string;
  html?: string;
  buttons?: SiteNoteButton[];
  status: SiteNoteDraftStatus | string;
  reviewNote?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

/** 提示管理首页数据（GET /api/site/notes） */
export interface SiteNotesList {
  published: SiteNotePublished[];
  myDrafts: SiteNoteDraftBrief[];
  pendingCount: number;
}

/** 已发布正文快照（GET /api/site/notes/:key 的 published 字段） */
export interface SiteNotePublishedSnapshot {
  title: string;
  html: string;
  buttons?: SiteNoteButton[];
  color?: SiteNoteColor | string;
  updatedAt?: string | null;
}

/** 单条提示详情（GET /api/site/notes/:key） */
export interface SiteNoteDetail {
  key: string;
  title: string;
  html: string;
  buttons?: SiteNoteButton[];
  /** 已发布正文；从未发布为 null */
  published?: SiteNotePublishedSnapshot | null;
  /** 我的草稿（含正文，便于直接续写）；无草稿为 null */
  myDraft?: SiteNoteDraftBrief | null;
  /** 最近 20 条留痕（详情接口顺带返回） */
  history?: SiteNoteHistoryItem[];
}

/** 保存提示草稿入参（PUT /api/site/notes/:key） */
export interface SiteNoteSavePayload {
  title: string;
  html: string;
  buttons?: SiteNoteButton[];
  /** true = 同时提交审核（status → pending） */
  submit?: boolean;
  note?: string;
}

/** 待审条目（GET /api/site/notes/review，管理员） */
export interface SiteNoteReviewItem {
  id: number;
  noteKey: string;
  title: string;
  html: string;
  buttons?: SiteNoteButton[];
  /** 提交人显示名（后端联表返回，可能是空串） */
  submitter?: string;
  createdAt?: string | null;
  updatedAt?: string | null;
}

/** 提示留痕（GET /api/site/notes/history/:key，管理员） */
export interface SiteNoteHistoryItem {
  id: number;
  /** save_submit | save | approve | reject | withdraw | publish | delete | restore */
  action: string;
  title?: string | null;
  html?: string | null;
  /** 操作者显示名（后端联表返回，可能是空串） */
  actor?: string;
  note?: string | null;
  createdAt: string;
}

/** 站点资源目录中的文件（GET /api/site/assets 的 files 元素） */
export interface SiteAsset {
  name: string;
  /** 相对 SITE_ROOT 的路径，如 assets/images/xx.png */
  path: string;
  /** 站点内可访问地址（如 /assets/images/xx.png） */
  url?: string | null;
  size?: number;
  mtime?: string | null;
  ext?: string;
}

/** 站点资源目录（GET /api/site/assets?dir=） */
export interface SiteAssetsResponse {
  dir: string;
  /** 子目录 */
  dirs: Array<{ name: string; path: string }>;
  /** 文件清单 */
  files: SiteAsset[];
  /** 后端允许操作的目录白名单 */
  allowedDirs?: string[];
}

/** 站点 data/*.json 文件状态（GET /api/site/status 的 site.files） */
export interface SiteStatusDataFile {
  exists: boolean;
  size: number;
  mtime: string;
}

/** 站点运行状态（GET /api/site/status） */
export interface SiteStatus {
  /** 应用版本（旧后端可能缺省） */
  app?: {
    name: string;
    version: string;
    gitSha: string;
    buildTime: string;
    schemaVersion: number;
    node?: string;
  };
  node: {
    version: string;
    uptimeSec: number;
    memoryMB: number;
    env: string;
    dbPath: string;
  };
  site: {
    enabled: boolean;
    root: string;
    rootExists: boolean;
    dataDir: string;
    backupDir: string;
    files: Record<string, SiteStatusDataFile>;
  };
  services: {
    tips: { alive: boolean; latencyMs: number };
  };
  counts: {
    contents: number;
    notes: number;
    pendingReviews: number;
    releases: number;
    assets: number;
  };
  disk: { freeBytes: number; totalBytes: number };
  lastRelease: SiteRelease | null;
  recentAssets: Array<{
    path: string;
    size: number;
    actor: string;
    backupPath?: string;
    createdAt: string;
  }>;
  time: string;
}

/* ==================== 统一后台 · 更新中心（站点更新包） ==================== */

/**
 * 部署任务状态：
 *  - uploaded    ：已上传，仅暂存（尚未改动站点），可部署；
 *  - running     ：部署进行中（同步接口，一般只在并发/异常时看到）；
 *  - success     ：部署成功，可回滚到部署前；
 *  - failed      ：失败（后端已自动回滚），可修正后重新部署；
 *  - rolled_back ：已手动回滚。
 */
export type SiteDeployStatus = 'uploaded' | 'running' | 'success' | 'failed' | 'rolled_back';

/** AIsite（AI站）更新目标的元信息（GET /api/site/deploy/meta 的 aisite 字段，旧后端可能缺省） */
export interface SiteDeployAisiteMeta {
  /** 物理机部署根目录（如 /opt/aisite） */
  rootDir?: string | null;
  /** 站点根 / 应用目录（不同后端版本字段名可能不同） */
  root?: string | null;
  /** 健康检查地址 */
  healthUrl?: string | null;
  /** 服务名 / 启动或重启命令 / 重启说明（任选其一存在即可） */
  serviceName?: string | null;
  startCommand?: string | null;
  restartNote?: string | null;
  /** 该目标当前是否可用 */
  enabled?: boolean;
  /** 后端可能继续扩展的字段（页面只展示已知字段） */
  [key: string]: unknown;
}

/** 更新中心元信息（GET /api/site/deploy/meta） */
export interface SiteDeployMeta {
  /** 总开关：false 时上传/部署/回滚接口都会返回「未启用」 */
  enabled: boolean;
  /** 支持的部署目标（site=主站，aisite=AI站） */
  targets: string[];
  /** 目标 key → 中文标签（如 { site: '主站', aisite: 'AI站' }；旧后端缺省时前端兜底） */
  targetLabels?: Record<string, string>;
  /** 更新包体积上限（字节） */
  maxPackageBytes: number;
  /** 更新包内命中即跳过的受保护路径（文件精确匹配 / 目录前缀匹配） */
  blacklist: string[];
  /** 部署后健康检查地址；留空表示本地检查（index.html + 变更文件语法） */
  healthUrl: string;
  /** AIsite（AI站）更新参数：物理机部署路径 / 健康检查 / 重启方式（旧后端缺省） */
  aisite?: SiteDeployAisiteMeta | null;
}

/** 更新包中的一个文件（部署后备份清单里的记录） */
export interface SiteDeployJobFile {
  /** 相对站点根的路径，如 assets/js/app.js */
  rel: string;
  size: number;
  sha256: string | null;
  /** 部署前站点内是否已存在该文件（null = 尚未部署，未知） */
  existed: boolean | null;
  /** 部署前原文件的 sha256（仅 existed=true 时由后端返回） */
  beforeSha256?: string;
  /** 部署前原文件大小（仅 existed=true 时由后端返回） */
  beforeSize?: number;
}

/** 被跳过的受保护路径 */
export interface SiteDeploySkipped {
  name: string;
  reason: string;
}

/** 上传的更新包信息 */
export interface SiteDeployPackageInfo {
  name: string;
  sha256: string;
  size: number;
}

/** 部署任务（GET /api/site/deploy/jobs 列表项） */
export interface SiteDeployJob {
  id: number;
  /** 部署目标 key：site=主站，aisite=AI站 */
  target: string;
  /** 目标中文标签（后端返回；旧任务缺省时前端按 target 兜底） */
  targetLabel?: string | null;
  /** 部署后是否需要重启服务（AI站=true，主站=false） */
  requiresRestart?: boolean | null;
  /** 自动识别出的目标（上传 target=auto 时后端识别结果） */
  detectedTarget?: string | null;
  /** 自动识别依据说明（如「包含 server/src/index.js」） */
  detectionReason?: string | null;
  packageName: string;
  sha256: string;
  status: SiteDeployStatus | string;
  /** 更新包版本（AI站 manifest.version；主站 manifest.json.version / 包名时间戳） */
  version?: string;
  /** 更新包对应 Git 短提交（AI站 manifest.gitShort） */
  gitSha?: string;
  /** 包内 RELEASE-NOTES.md / UPDATE.txt 摘要（管理员可见的更新内容） */
  releaseNotes?: string;
  /** 备份目录（站点同级 backup 下）；上传后为暂存目录 */
  backupDir: string;
  /** 追加式文本日志（平台时间 + 描述，前端等宽展示并保留换行） */
  log: string;
  createdAt: string;
  finishedAt: string;
  /** 操作者显示名（后端联表返回） */
  actor: string;
}

/** 部署任务详情（GET /api/site/deploy/jobs/:id） */
export interface SiteDeployJobDetail extends SiteDeployJob {
  files: SiteDeployJobFile[];
  skipped: SiteDeploySkipped[];
  /** 上传包信息（旧任务缺失时为 null） */
  packageInfo: SiteDeployPackageInfo | null;
  /** AI站自更新 worker 状态（仅 AI站任务；旧后端可能缺省） */
  worker?: {
    state: string;
    mode?: string;
    testMode?: boolean;
    startedAt?: string | null;
    finishedAt?: string | null;
    error?: string | null;
    backupDir?: string | null;
    snapshot?: unknown;
  } | null;
}

/* ==================== 统一后台 · 提示回收站 / 留言反馈 / 资源上传 ==================== */

/**
 * 提示回收站条目（GET /api/site/notes/trash 的 items 元素）。
 * 删除提示时写入的是「删除那一刻的快照」，还原会按原排序重新发布。
 */
export interface SiteNoteTrashItem {
  id: number;
  key: string;
  title: string;
  html: string;
  buttons?: SiteNoteButton[];
  sort: number;
  /** 删除人显示名（后端联表返回，可能是空串） */
  deletedBy: string;
  deletedAt: string;
}

/** 留言反馈状态：new=待处理，done=已处理，hidden=已隐藏（隐藏后公开留言板不展示） */
export type SiteFeedbackStatus = 'new' | 'done' | 'hidden';

/** 留言反馈条目（GET /api/site/feedback 的 items 元素；管理视图含联系方式与客户端指纹） */
export interface SiteFeedbackItem {
  id: number;
  name: string;
  dept: string;
  contact: string;
  content: string;
  created_at: string;
  /** 客户端指纹（后端 sha1 前 12 位，不含明文 IP） */
  client: string;
  status: SiteFeedbackStatus | string;
  /** 管理员回复；空串表示未回复/已清除 */
  reply: string;
  replied_at: string;
  replied_by: string;
}

/** 留言反馈列表返回（含各状态计数，counts 可能缺少某些状态） */
export interface SiteFeedbackListResponse {
  items: SiteFeedbackItem[];
  counts: Partial<Record<SiteFeedbackStatus, number>>;
}

/** 资源上传返回（POST /api/site/assets/upload） */
export interface SiteAssetUploadResult {
  /** 相对 SITE_ROOT 的路径，如 assets/images/xx.png */
  path: string;
  /** 站点内可访问地址 */
  url: string;
  size: number;
  sha256: string;
  /** 覆盖前备份路径（新建文件为空串） */
  backupPath: string;
}
