/**
 * 影像 AI 分析结果的结构化 schema 与容错解析。
 *
 * 设计要点（PRD §7.1，QA 缺陷 D2/D4 后强化）：
 *  - **单一 schema 覆盖 single / comprehensive**（`mode` 区分），前端一套渲染逻辑；
 *  - 枚举值固定为英文，中文文案由前端映射，避免同义中文导致渲染错乱；
 *  - **先归一化再校验**：模型输出几乎没有一次就完全合规的，实测最常见的三类偏差是
 *    ①把 riskAlerts 的 level 词（info/warning/critical）用到 severity 上；
 *    ②条目数超出上限（10 份报告给出 9 条影像要点）；
 *    ③最后一个字段被截断导致 JSON 不完整。
 *    这三类都不应让医生看到「结构不符合约定」+ 一坨原始 JSON，因此在校验前做
 *    **枚举别名映射 + 超限截断 + 截断修复**，只有真正无法解析时才 `result = null`；
 *  - 结构化优先 + 文本兜底：解析失败时调用方保留 `resultText`，前端按纯文本渲染——
 *    绝不因为格式问题让医生拿不到结果。
 */
import { z } from 'zod';

/** 影像要点分类 */
export const KEY_FINDING_CATEGORIES = [
  'infection',
  'mass',
  'vascular',
  'trauma',
  'degenerative',
  'congenital',
  'other',
];

/** 严重程度（前端按 urgent → attention → normal 排序） */
export const SEVERITIES = ['normal', 'attention', 'urgent'];
/** 检查优先级 */
export const PRIORITIES = ['routine', 'soon', 'urgent'];
/** 风险等级 */
export const RISK_LEVELS = ['info', 'warning', 'critical'];
/** 相关性置信度 */
export const CONFIDENCES = ['low', 'medium', 'high'];

/** 固定免责句（服务端强制覆盖，不信模型自报） */
export const IMAGING_DISCLAIMER = 'AI 模拟分析，需具备资质的医师审核确认';
/** 结果 schema 版本（服务端强制覆盖） */
export const IMAGING_SCHEMA_VERSION = '1.0';

/**
 * 各数组字段的上限。
 * `KEY_FINDING_MAX` = 20：单次最多纳入 10 份报告，实测模型会给到 9 条以上要点，
 * 原来取 8 会让「10 份综合评估」稳定整份降级（QA 缺陷 D4）。超限则截断并留痕，不拒绝整份。
 */
export const LIMITS = Object.freeze({
  KEY_FINDING_MAX: 20,
  PSYCHIATRIC_MAX: 5,
  SUGGESTED_EXAM_MAX: 6,
  RISK_ALERT_MAX: 5,
  LIMITATION_MAX: 6,
  DIGEST_MAX: 10,
  HEADLINE_MAX: 120,
});

/**
 * 枚举别名表：把模型「串词」映射回约定值。
 *
 * 口径：**任何未知值都不得导致整份失败**——命中别名则映射，未命中一律落到安全默认值。
 *
 * 为什么必须做：模型经常把 riskAlerts 的 level 词表（info/warning/critical）套到
 * severity 上（实测 4 次真实调用中 3 次是 `severity: "info"`）。这属于「用词偏差」
 * 而非「内容错误」，直接整份降级会让医生丢掉本来很专业的建议。
 */
const SEVERITY_ALIASES = Object.freeze({
  normal: 'normal',
  low: 'normal',
  mild: 'normal',
  minor: 'normal',
  negative: 'normal',
  attention: 'attention',
  info: 'attention',
  information: 'attention',
  notice: 'attention',
  warning: 'attention',
  warn: 'attention',
  moderate: 'attention',
  medium: 'attention',
  abnormal: 'attention',
  urgent: 'urgent',
  critical: 'urgent',
  severe: 'urgent',
  high: 'urgent',
  danger: 'urgent',
});

const PRIORITY_ALIASES = Object.freeze({
  routine: 'routine',
  normal: 'routine',
  low: 'routine',
  info: 'routine',
  elective: 'routine',
  soon: 'soon',
  medium: 'soon',
  moderate: 'soon',
  warning: 'soon',
  attention: 'soon',
  urgent: 'urgent',
  high: 'urgent',
  critical: 'urgent',
  severe: 'urgent',
  immediate: 'urgent',
});

const LEVEL_ALIASES = Object.freeze({
  info: 'info',
  information: 'info',
  notice: 'info',
  low: 'info',
  normal: 'info',
  warning: 'warning',
  warn: 'warning',
  medium: 'warning',
  moderate: 'warning',
  attention: 'warning',
  critical: 'critical',
  severe: 'critical',
  high: 'critical',
  urgent: 'critical',
  danger: 'critical',
});

const CONFIDENCE_ALIASES = Object.freeze({
  low: 'low',
  uncertain: 'low',
  unknown: 'low',
  medium: 'medium',
  moderate: 'medium',
  high: 'high',
  certain: 'high',
});

const CATEGORY_ALIASES = Object.freeze(
  Object.fromEntries(KEY_FINDING_CATEGORIES.map((c) => [c, c])),
);

/** 影像要点归纳 */
export const keyFindingSchema = z.object({
  category: z.enum(KEY_FINDING_CATEGORIES),
  location: z.string().nullable().default(null),
  statement: z.string().default(''),
  severity: z.enum(SEVERITIES),
  sourceReportIds: z.array(z.number().int()).max(10).default([]),
});

/** 与精神科用药/病情的相关性提示 */
export const psychiatricRelevanceSchema = z.object({
  topic: z.string().default(''),
  detail: z.string().default(''),
  relatedMedication: z.string().nullable().default(null),
  confidence: z.enum(CONFIDENCES),
});

/** 建议进一步检查 */
export const suggestedExamSchema = z.object({
  item: z.string().default(''),
  reason: z.string().default(''),
  priority: z.enum(PRIORITIES),
  timing: z.string().default(''),
});

/** 随访建议 */
export const followUpPlanSchema = z.object({
  interval: z.string().default(''),
  items: z.array(z.string()).max(10).default([]),
  note: z.string().default(''),
});

/** 风险提示 */
export const riskAlertSchema = z.object({
  level: z.enum(RISK_LEVELS),
  text: z.string().default(''),
});

/** 覆盖说明（仅 comprehensive） */
export const coverageSchema = z.object({
  consideredReportCount: z.number().int().nonnegative(),
  totalReportCount: z.number().int().nonnegative(),
  omittedReportCount: z.number().int().nonnegative(),
  omittedReason: z.string().default(''),
});

/** 逐份摘要（仅 comprehensive，与输入顺序一致） */
export const reportDigestSchema = z.object({
  reportId: z.number().int(),
  examDate: z.string(),
  examType: z.string().nullable().default(null),
  bodyPart: z.string().nullable().default(null),
  conclusion: z.string().default(''),
});

/** 完整结果（五大板块 + 覆盖说明 + 局限性） */
export const imagingResultSchema = z
  .object({
    schemaVersion: z.string().default(IMAGING_SCHEMA_VERSION),
    mode: z.enum(['single', 'comprehensive']),
    /** 一句话结论（非诊断），≤120 字；缺失时为空串（是否降级由 normalizeImagingPayload 判定） */
    headline: z.string().max(LIMITS.HEADLINE_MAX).default(''),
    keyFindings: z.array(keyFindingSchema).max(LIMITS.KEY_FINDING_MAX).default([]),
    psychiatricRelevance: z.array(psychiatricRelevanceSchema).max(LIMITS.PSYCHIATRIC_MAX).default([]),
    suggestedExams: z.array(suggestedExamSchema).max(LIMITS.SUGGESTED_EXAM_MAX).default([]),
    followUpPlan: followUpPlanSchema,
    riskAlerts: z.array(riskAlertSchema).max(LIMITS.RISK_ALERT_MAX).default([]),
    limitations: z.array(z.string()).max(LIMITS.LIMITATION_MAX).default([]),
    /** 仅 comprehensive 必填；single 为 null */
    coverage: coverageSchema.nullable().default(null),
    /** 仅 comprehensive；1-10 条，与输入顺序一致 */
    reportDigest: z.array(reportDigestSchema).max(LIMITS.DIGEST_MAX).default([]),
    disclaimer: z.string().default(IMAGING_DISCLAIMER),
  })
  .superRefine((val, ctx) => {
    if (val.mode === 'comprehensive' && !val.coverage) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['coverage'],
        message: 'comprehensive 模式必须提供 coverage',
      });
    }
  });

/** `#lblFinding` 这类正文动辄上千字，截图/文本里夹杂的零宽字符会污染 JSON.parse */
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/**
 * 任意值 → 收敛的单行文本。
 * @param {unknown} value
 * @param {number} max
 * @returns {string}
 */
function clipText(value, max) {
  const s = String(value ?? '')
    .replace(CONTROL_CHARS, '')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > max ? s.slice(0, max) : s;
}

/**
 * 取枚举值：命中别名则映射，未命中则回退默认值并记一条说明。
 * @param {unknown} value
 * @param {Record<string,string>} aliases
 * @param {string} fallback
 * @param {string[]} allowed
 * @param {string[]} notes
 * @param {string} field 字段名（仅用于说明文案）
 * @returns {string}
 */
function pickEnum(value, aliases, fallback, allowed, notes, field) {
  const key = String(value ?? '').trim().toLowerCase();
  if (!key) return fallback;
  const mapped = aliases[key];
  if (mapped && allowed.includes(mapped)) {
    if (mapped !== key) notes.push(`${field}「${key}」→「${mapped}」`);
    return mapped;
  }
  notes.push(`${field}「${key}」不是约定值，已取「${fallback}」`);
  return fallback;
}

/**
 * 任意值 → 整数数组（丢弃非整数项），用于 sourceReportIds。
 * @param {unknown} value
 * @returns {number[]}
 */
function toIntArray(value) {
  const arr = Array.isArray(value) ? value : [];
  return arr
    .map((v) => Number(v))
    .filter((n) => Number.isInteger(n) && n > 0)
    .slice(0, 10);
}

/** 字符串数组（丢弃空串，收敛空白） */
function toStringArray(value, max) {
  const arr = Array.isArray(value) ? value : [];
  return arr
    .map((v) => clipText(v, 200))
    .filter(Boolean)
    .slice(0, max);
}

/**
 * 模型输出 → schema 可接受的形状（**只做形状收敛，不改医学内容**）。
 *
 * 责任边界：这里绝不编造临床结论。所有兜底都来自模型自己的输出
 * （例如 headline 为空时用第一条 statement 代填，keyFindings 为空时用 headline 占位），
 * 且每次修正都会写入 `notes`，由调用方记日志，便于发现提示词退化。
 *
 * @param {unknown} input JSON.parse 后的对象
 * @param {{mode?: 'single'|'comprehensive'}} [options]
 * @returns {{payload: object|null, notes: string[]}}
 */
export function normalizeImagingPayload(input, { mode } = {}) {
  const notes = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { payload: null, notes };
  }

  const payload = { ...input };
  // mode 由服务端决定（调用方知道这次是单份还是综合）：模型自报的 mode 不采信
  if (mode) payload.mode = mode;

  payload.headline = clipText(payload.headline, LIMITS.HEADLINE_MAX);

  // ① keyFindings
  const rawFindings = Array.isArray(payload.keyFindings) ? payload.keyFindings : [];
  const findings = [];
  for (const item of rawFindings) {
    if (!item || typeof item !== 'object') continue;
    const statement = clipText(item.statement, 500);
    if (!statement) continue;
    findings.push({
      category: pickEnum(
        item.category,
        CATEGORY_ALIASES,
        'other',
        KEY_FINDING_CATEGORIES,
        notes,
        'category',
      ),
      location: item.location ? clipText(item.location, 100) : null,
      statement,
      severity: pickEnum(item.severity, SEVERITY_ALIASES, 'attention', SEVERITIES, notes, 'severity'),
      sourceReportIds: toIntArray(item.sourceReportIds),
    });
  }
  if (findings.length > LIMITS.KEY_FINDING_MAX) {
    notes.push(`keyFindings ${findings.length} 条超出上限，已截断为 ${LIMITS.KEY_FINDING_MAX} 条`);
  }
  payload.keyFindings = findings.slice(0, LIMITS.KEY_FINDING_MAX);

  // ② headline / keyFindings 互相兜底（两者皆空才算失败）
  if (!payload.headline && payload.keyFindings.length) {
    payload.headline = clipText(payload.keyFindings[0].statement, LIMITS.HEADLINE_MAX);
    notes.push('headline 为空，已用第一条影像要点代填');
  }
  if (!payload.keyFindings.length && payload.headline) {
    payload.keyFindings = [
      {
        category: 'other',
        location: null,
        statement: payload.headline,
        severity: 'attention',
        sourceReportIds: [],
      },
    ];
    notes.push('keyFindings 为空，已用 headline 占位');
  }

  // ③ psychiatricRelevance（缺依据时模型应返回 []，这里只丢残缺项）
  payload.psychiatricRelevance = (Array.isArray(payload.psychiatricRelevance)
    ? payload.psychiatricRelevance
    : [])
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      topic: clipText(item.topic, 120),
      detail: clipText(item.detail, 600),
      relatedMedication: item.relatedMedication ? clipText(item.relatedMedication, 120) : null,
      confidence: pickEnum(item.confidence, CONFIDENCE_ALIASES, 'low', CONFIDENCES, notes, 'confidence'),
    }))
    .filter((item) => item.topic && item.detail)
    .slice(0, LIMITS.PSYCHIATRIC_MAX);

  // ④ suggestedExams
  payload.suggestedExams = (Array.isArray(payload.suggestedExams) ? payload.suggestedExams : [])
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      item: clipText(item.item, 120),
      reason: clipText(item.reason, 400),
      priority: pickEnum(item.priority, PRIORITY_ALIASES, 'routine', PRIORITIES, notes, 'priority'),
      timing: clipText(item.timing, 60),
    }))
    .filter((item) => item.item && item.reason)
    .slice(0, LIMITS.SUGGESTED_EXAM_MAX);

  // ⑤ followUpPlan
  const plan = payload.followUpPlan && typeof payload.followUpPlan === 'object' ? payload.followUpPlan : {};
  payload.followUpPlan = {
    interval: clipText(plan.interval, 60),
    items: toStringArray(plan.items, 10),
    note: clipText(plan.note, 400),
  };

  // ⑥ riskAlerts
  payload.riskAlerts = (Array.isArray(payload.riskAlerts) ? payload.riskAlerts : [])
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      level: pickEnum(item.level, LEVEL_ALIASES, 'warning', RISK_LEVELS, notes, 'level'),
      text: clipText(item.text, 400),
    }))
    .filter((item) => item.text)
    .slice(0, LIMITS.RISK_ALERT_MAX);

  // ⑦ limitations（schema 要求至少 1 条，缺了给一句客观的通用局限）
  payload.limitations = toStringArray(payload.limitations, LIMITS.LIMITATION_MAX);
  if (!payload.limitations.length) {
    payload.limitations = ['仅基于影像报告文本，未结合影像原图、体征与实验室结果'];
    notes.push('limitations 为空，已补默认局限说明');
  }

  // ⑧ coverage / reportDigest：真实数值由服务端强制覆盖，这里只保证形状合法
  if (payload.mode === 'comprehensive') {
    const c = payload.coverage && typeof payload.coverage === 'object' ? payload.coverage : null;
    const valid =
      c &&
      Number.isFinite(Number(c.consideredReportCount)) &&
      Number.isFinite(Number(c.totalReportCount)) &&
      Number.isFinite(Number(c.omittedReportCount));
    if (!valid) {
      payload.coverage = {
        consideredReportCount: 0,
        totalReportCount: 0,
        omittedReportCount: 0,
        omittedReason: '',
      };
      notes.push('coverage 缺失或非法，已置为占位值（随后由服务端按真实份数覆盖）');
    } else {
      payload.coverage = {
        consideredReportCount: Math.max(0, Math.trunc(Number(c.consideredReportCount))),
        totalReportCount: Math.max(0, Math.trunc(Number(c.totalReportCount))),
        omittedReportCount: Math.max(0, Math.trunc(Number(c.omittedReportCount))),
        omittedReason: clipText(c.omittedReason, 200),
      };
    }
  } else {
    payload.coverage = null;
  }

  payload.reportDigest = (Array.isArray(payload.reportDigest) ? payload.reportDigest : [])
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      reportId: Number.isInteger(Number(item.reportId)) ? Number(item.reportId) : 0,
      examDate: clipText(item.examDate, 20),
      examType: item.examType ? clipText(item.examType, 20) : null,
      bodyPart: item.bodyPart ? clipText(item.bodyPart, 40) : null,
      conclusion: clipText(item.conclusion, 200),
    }))
    .slice(0, LIMITS.DIGEST_MAX);

  payload.disclaimer = IMAGING_DISCLAIMER;

  // 终极兜底：模型返回了合法 JSON 但**什么实质内容都没有**（例如全是空数组/空串）。
  // 这种情况若硬渲染，医生看到的是五个空板块 + 一个空标题，比直接看原文更糟，
  // 因此判为解析失败、走文本降级（这是「未知值不失败」原则的唯一例外：没有内容可展示）。
  const hasContent =
    Boolean(payload.headline) ||
    payload.keyFindings.some((f) => f.statement) ||
    payload.suggestedExams.length > 0 ||
    payload.riskAlerts.length > 0 ||
    payload.psychiatricRelevance.length > 0 ||
    payload.followUpPlan.items.length > 0;
  if (!hasContent) {
    return { payload: null, notes: [...notes, '模型输出无实质内容'] };
  }

  return { payload, notes };
}

/**
 * 补齐被截断的 JSON（模型在 max_tokens 边界上常把最后一个字段写一半）。
 *
 * 只做「括号配平 + 丢弃末尾不完整元素」，绝不猜测缺失字段的内容：
 * 修不出来就返回 null，由上层走文本降级。
 * @param {string} text
 * @returns {string|null}
 */
function closeTruncatedJson(text) {
  let inString = false;
  let escaped = false;
  const stack = [];
  /** 最近一个「顶层元素刚写完」的位置（逗号）与其对应的括号栈快照 */
  let lastSafeCut = -1;
  let lastSafeStack = null;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{' || ch === '[') {
      stack.push(ch);
    } else if (ch === '}' || ch === ']') {
      stack.pop();
    } else if (ch === ',' && stack.length > 0) {
      lastSafeCut = i;
      lastSafeStack = [...stack];
    }
  }

  const closersOf = (frames) =>
    [...frames]
      .reverse()
      .map((f) => (f === '{' ? '}' : ']'))
      .join('');

  const candidates = [];
  // A：原样补括号（末尾可能还停在一个字符串里，因此再补一个引号）
  candidates.push(text + (inString ? '"' : '') + closersOf(stack));
  // B：退回到最近一个完整元素，丢掉后面写了一半的内容
  if (lastSafeCut >= 0 && lastSafeStack) {
    candidates.push(text.slice(0, lastSafeCut) + closersOf(lastSafeStack));
  }
  for (const candidate of candidates) {
    try {
      JSON.parse(candidate);
      return candidate;
    } catch {
      // 试下一个
    }
  }
  return null;
}

/**
 * 单个候选串 → 对象（解析 → 去多余逗号 → 补括号），失败返回 null。
 * @param {string} candidate
 * @returns {{obj: object, note: string|null}|null}
 */
function tryParseCandidate(candidate) {
  try {
    return { obj: JSON.parse(candidate), note: null };
  } catch {
    // 继续尝试轻量修复
  }

  const noTrailingComma = candidate.replace(/,\s*([}\]])/g, '$1');
  try {
    return { obj: JSON.parse(noTrailingComma), note: '已修正 JSON 中的多余逗号' };
  } catch {
    // 继续尝试补全
  }

  const closed = closeTruncatedJson(noTrailingComma);
  if (closed) {
    try {
      return { obj: JSON.parse(closed), note: '模型输出被截断，已补全括号后解析' };
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * 把模型返回的文本解析成对象（多级容错）。
 *
 * 候选顺序很关键：**先试「首个 { 到文本末尾」**，再试「首个 { 到末个 }」。
 * 反过来会出问题——被 max_tokens 截断的输出里，`lastIndexOf('}')` 落在某个内层对象上，
 * 一剪就把后半段结构（riskAlerts / limitations）整块丢掉，表面"解析成功"实则内容缺失。
 *
 * @param {string} raw
 * @returns {{obj: object|null, note: string|null}}
 */
function parseJsonLoose(raw) {
  const cleaned = String(raw ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/^```[a-zA-Z]*\s*/, '')
    .replace(/```\s*$/, '')
    .trim()
    .replace(CONTROL_CHARS, '');

  const start = cleaned.indexOf('{');
  if (start < 0) return { obj: null, note: null };
  const end = cleaned.lastIndexOf('}');

  /** @type {string[]} */
  const candidates = [cleaned.slice(start)];
  if (end > start) candidates.push(cleaned.slice(start, end + 1));

  for (const candidate of candidates) {
    const parsed = tryParseCandidate(candidate);
    if (parsed) return parsed;
  }
  return { obj: null, note: null };
}

/**
 * zod 校验错误 → 可读、可回喂给模型的短文本（用于「按错误重试」）。
 * @param {import('zod').ZodError} error
 * @returns {string}
 */
export function describeImagingIssues(error) {
  const issues = error?.issues || [];
  return issues
    .slice(0, 12)
    .map((i) => `${i.path.join('.') || '(root)'} ${i.message}`)
    .join('; ');
}

/**
 * 容错解析模型输出。
 *
 * 步骤：① 去围栏 / 截取 `{...}`；② JSON.parse（含逗号与截断修复）；③ 形状归一化；④ zod 校验。
 * 任一步失败 → `{ result: null, parseWarning: 可读原因 }`，**绝不丢原文**（调用方保留 resultText）。
 *
 * @param {string} text 模型返回的原始文本
 * @param {{mode?: 'single'|'comprehensive'}} [options] 期望模式（服务端决定，覆盖模型自报值）
 * @returns {{result: object|null, parseWarning: string|null, notes: string[]}}
 */
export function parseImagingResult(text, options = {}) {
  const raw = String(text ?? '').trim();
  if (!raw) return { result: null, parseWarning: 'AI 返回内容为空', notes: [] };

  const { obj, note } = parseJsonLoose(raw);
  if (!obj) {
    return {
      result: null,
      parseWarning: 'AI 返回的内容不是完整 JSON，已按文本展示',
      notes: [],
    };
  }

  const { payload, notes } = normalizeImagingPayload(obj, options);
  if (note) notes.unshift(note);
  if (!payload) {
    const empty = notes.includes('模型输出无实质内容');
    return {
      result: null,
      parseWarning: empty
        ? 'AI 未给出可展示的结构化内容，已按原文展示'
        : 'AI 返回的不是 JSON 对象，已按文本展示',
      notes,
    };
  }

  const parsed = imagingResultSchema.safeParse(payload);
  if (!parsed.success) {
    const detail = describeImagingIssues(parsed.error);
    return {
      result: null,
      parseWarning: `AI 输出结构不符合约定（${detail}），已按文本展示`,
      notes,
    };
  }
  return { result: parsed.data, parseWarning: null, notes };
}

export default {
  imagingResultSchema,
  parseImagingResult,
  normalizeImagingPayload,
  describeImagingIssues,
  IMAGING_DISCLAIMER,
  IMAGING_SCHEMA_VERSION,
  LIMITS,
};
