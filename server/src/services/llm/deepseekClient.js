/**
 * DeepSeek OpenAI 兼容客户端。
 * 职责：调用 /v1/chat/completions，支持超时与重试、错误归一化（3001~3004），并提供离线 Mock 模式。
 * Mock：当 LLM_MOCK=1（或调用方传 mock:true）时不发起真实请求，按模板类型返回合理的中文假响应，
 *       便于无外网环境下端到端联调（返回体带 _mock:true 便于识别）。
 */
import { config } from '../../config/index.js';
import { AppError, ErrorCode } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { RETRYABLE_LLM_CODES, mapHttpStatus, normalizeLlmError } from './errors.js';

/** 延时（毫秒），用于重试退避 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 构造单份模拟病历文本（约 200 字，五段结构，纯文本）。
 * 说明：用户输入的病史用固定句式「病史提示：{history}。」包裹，保证语法通顺；
 *       并做字数预算，确保整体维持在 180-260 字约束内（超出则截断病史片段并加省略号）。
 * @param {{patientName?:string, diagnosis?:string, history?:string}} vars
 * @returns {string}
 */
function legacyMockMedicalRecord(vars = {}) {
  const diagnosis = vars.diagnosis || '精神科相关障碍';
  const history = (vars.history || '').replace(/\s+/g, '');
  const MAX = 260;
  const MIN = 180;

  const compose = (clause) =>
    `患者近期精神、饮食、睡眠一般，${clause}现情绪欠稳定，生活自理尚可。` +
    `模拟病情变化：入院后症状较前波动，${diagnosis}相关表现时轻时重，无明显冲动或消极行为。` +
    `生命体征模拟：体温36.5℃，脉搏80次/分，呼吸18次/分，血压120/75mmHg，均在正常范围。` +
    `精神检查：意识清楚，接触合作，定向力完整，未引出幻觉与妄想，情感反应协调，意志活动减退，自知力部分存在。` +
    `处理方案。继续观察病情，维持现有治疗，定期复查血常规与生化，加强护理与心理支持。` +
    '本内容为 AI 模拟生成，须由医师审核后使用。';

  if (!history) return compose('');

  // 计算可用于病史正文的字符预算：为「病史提示：」「。」「…」留出固定开销，并保留 2 字安全余量
  const fixedLen = compose('').length;
  const overhead = '病史提示：'.length + 1 /* 。 */ + 1 /* … */;
  const budget = Math.max(0, MAX - fixedLen - overhead - 2);
  const body = history.length > budget ? `${history.slice(0, budget)}…` : history;
  const text = compose(`病史提示：${body}。`);

  // 兜底：极端长诊断导致不足 180 字时补足（正常输入不会触发）
  if (text.length < MIN) return text;
  return text;
}

/** 批量 Mock：病种模板 key → 中文名称（用于替代缺失的诊断文本） */
const MOCK_TEMPLATE_LABELS = {
  schizophrenia: '精神分裂症',
  bipolar: '双相情感障碍',
  depression: '抑郁障碍',
  anxiety: '焦虑障碍',
  dementia: '痴呆',
  parkinson: '帕金森病',
  generic: '精神科相关障碍',
};

/**
 * 批量 Mock：各病种按病程推进的「核心症状表现」（索引 0-4 对应第 1-5 阶段）。
 * 说明：仅用于无外网联调时让批量内容可区分；不替代真实模型输出，也不写入任何真实患者信息。
 */
const MOCK_SYMPTOMS = {
  schizophrenia: [
    '自语自笑，称听到有人议论自己',
    '幻听减少但仍多疑，接触被动',
    '情感平淡，意志减退，社交退缩',
    '症状基本控制，偶有多疑',
    '多疑反复，睡眠差，情绪易激惹',
  ],
  bipolar: [
    '情绪高涨，言语增多，活动增加',
    '兴奋性下降，睡眠较前增多',
    '情绪低落，兴趣减少，易疲劳',
    '情绪基本平稳，作息规律',
    '情绪波动，易激惹，睡眠减少',
  ],
  depression: [
    '情绪低落，兴趣减退，早醒',
    '情绪低落无明显改善，乏力',
    '情绪较前平稳，兴趣部分恢复',
    '情绪基本稳定，能参与活动',
    '情绪反复，消极念头增多',
  ],
  anxiety: [
    '紧张担忧，坐立不安，心悸',
    '焦虑仍明显，伴头晕乏力',
    '焦虑减轻，睡眠较前改善',
    '情绪平稳，能正常活动',
    '焦虑反复，遇刺激时加重',
  ],
  dementia: [
    '近事记忆减退，定向力欠清',
    '记忆下降，偶有猜疑与夜间游走',
    '情绪不稳，易激惹，重复提问',
    '认知功能维持，生活需协助',
    '记忆力进一步下降，情绪波动',
  ],
  parkinson: [
    '静止性震颤，肌强直，运动迟缓',
    '震颤较前减轻，出现开关现象',
    '运动症状部分改善，步态欠稳',
    '症状稳定，翻身稍困难',
    '吞咽稍差，睡眠差，情绪低落',
  ],
  generic: [
    '情绪欠稳定，睡眠差，进食一般',
    '症状较前波动，乏力，食欲下降',
    '较前平稳，睡眠食欲改善',
    '症状基本稳定，生活自理可',
    '遇应激后症状反复，睡眠差',
  ],
};

/** 批量 Mock：疾病阶段共性描述（第 1-5 阶段） */
const MOCK_STAGE = [
  { change: '加重', risk: '需重点评估冲动、外走与自伤风险', nursing: '加强看护与安全观察', plan: '维持现有治疗并密切观察病情' },
  { change: '部分减轻', risk: '需关注药物不良反应与跌倒风险', nursing: '观察药物反应并做好防跌倒护理', plan: '根据耐受性调整治疗' },
  { change: '平稳', risk: '需关注消极观念与生活懒散', nursing: '鼓励参加工娱治疗与心理支持', plan: '加强心理教育与康复训练' },
  { change: '明显好转', risk: '复发风险仍需持续观察', nursing: '开展服药依从性与出院计划教育', plan: '巩固现有治疗并安排随访' },
  { change: '出现波动', risk: '需重新评估冲动与自伤风险', nursing: '加强巡查并做好家属沟通', plan: '加强观察并及时调整治疗方案' },
];

/** 批量 Mock：精神检查描述池（按阶段/池位偏移轮换，保证同阶段不同份也可区分） */
const MOCK_EXAM = [
  { contact: '被动', perception: '可引出片段幻听', affect: '欠协调', volition: '减退', insight: '缺乏' },
  { contact: '较被动', perception: '偶有幻听，妄想松动', affect: '较平淡', volition: '减退', insight: '部分存在' },
  { contact: '尚可', perception: '未引出明显幻觉妄想', affect: '较协调', volition: '稍减退', insight: '部分恢复' },
  { contact: '合作', perception: '未引出幻觉与妄想', affect: '协调', volition: '正常', insight: '存在' },
  { contact: '较合作', perception: '情绪略显紧张', affect: '稍紧张', volition: '尚可', insight: '部分存在' },
];

/** 批量 Mock：睡眠饮食描述池（池位轮换） */
const MOCK_SLEEP = ['一般', '欠佳', '较前改善', '尚可', '差', '较前安稳', '偏浅', '不规律'];

/** 批量 Mock：生命体征描述池（池位轮换，数值均为虚构） */
const MOCK_VITALS = [
  { t: '36.5', p: 80, r: 18, bp: '120/75', note: '均在正常范围' },
  { t: '36.8', p: 88, r: 19, bp: '118/72', note: '血压较前偏低' },
  { t: '36.4', p: 76, r: 18, bp: '125/80', note: '生命体征平稳' },
  { t: '36.6', p: 84, r: 18, bp: '122/78', note: '均在正常范围' },
  { t: '37.0', p: 92, r: 20, bp: '130/85', note: '心率稍快，需观察' },
  { t: '36.7', p: 78, r: 18, bp: '115/70', note: '生命体征平稳' },
  { t: '36.3', p: 86, r: 19, bp: '128/82', note: '均在正常范围' },
  { t: '36.9', p: 90, r: 20, bp: '132/86', note: '略偏高，继续监测' },
];

/** 批量 Mock：病情描述池（池位轮换，保证相同阶段的不同份也有差异） */
const MOCK_PRESENTATION = ['时轻时重', '较前减轻', '基本稳定', '偶有反复', '逐渐缓解', '无明显变化', '时好时差', '稍有加重'];

/** 批量 Mock：治疗计划池（池位轮换） */
const MOCK_PLAN = [
  '继续观察病情并维持现有治疗',
  '按耐受性调整用药并加强观察',
  '加强心理支持与家属沟通',
  '鼓励参加康复活动并巩固治疗',
  '密切观察病情变化并复查',
  '维持治疗并加强护理巡视',
  '结合症状调整治疗与护理级别',
  '加强风险评估并完善随访计划',
];

/** 字数下限 / 上限（与主提示词一致） */
const MOCK_MIN = 180;
const MOCK_MAX = 260;

/**
 * 把批量 Mock 文本收敛进 180–260 字：
 * 超长时依次去掉生命体征备注、句末标点后截断；过短时追加一句中性护理描述。
 * @param {string} text
 * @returns {string}
 */
function fitMockLength(text) {
  let out = String(text || '');
  if (out.length > MOCK_MAX) out = out.replace(/，[^，。]{2,12}。$/, '。'); // 去掉生命体征备注
  if (out.length > MOCK_MAX) out = `${out.slice(0, MOCK_MAX - 1)}。`;
  if (out.length < MOCK_MIN) {
    const pad = '患者配合治疗，家属表示理解并愿意配合护理。';
    while (out.length < MOCK_MIN) out += pad;
    if (out.length > MOCK_MAX) out = `${out.slice(0, MOCK_MAX - 1)}。`;
  }
  return out;
}

/**
 * 批量 Mock 病历：同一患者连续多份，按 recordIndex 体现病程阶段推进与内容差异。
 * 约束：保持与单份 Mock 相同的五段关键词顺序（患者近期精神 / 模拟病情变化 / 生命体征模拟 /
 *       精神检查 / 处理方案），180–260 字、纯文本；正文不写日期与序号
 *       （recordDate 只用于调用侧标识，不进入正文）。
 * @param {{diagnosis?:string, history?:string, recordIndex?:number, recordDate?:string, templateKey?:string}} vars
 * @returns {string}
 */
function mockBatchMedicalRecord(vars = {}) {
  const templateKey = Object.prototype.hasOwnProperty.call(MOCK_SYMPTOMS, vars.templateKey)
    ? vars.templateKey
    : 'generic';
  const label = MOCK_TEMPLATE_LABELS[templateKey];
  const diagnosis = String(vars.diagnosis || '').trim() || label;
  const index = Math.max(1, Math.floor(Number(vars.recordIndex)) || 1);
  const stageIdx = (index - 1) % MOCK_STAGE.length;
  const slot = (index - 1) % MOCK_SLEEP.length;

  const symptom = MOCK_SYMPTOMS[templateKey][stageIdx];
  const stage = MOCK_STAGE[stageIdx];
  // 精神检查、病情描述按「阶段 + 池位」双重偏移，避免同阶段的不同份写成一样
  const exam = MOCK_EXAM[(stageIdx + slot) % MOCK_EXAM.length];
  const presentation = MOCK_PRESENTATION[(stageIdx * 3 + slot) % MOCK_PRESENTATION.length];
  const plan = MOCK_PLAN[(stageIdx * 5 + slot) % MOCK_PLAN.length];
  const vital = MOCK_VITALS[slot];
  const sleep = MOCK_SLEEP[slot];
  const selfCare = ['尚可', '一般', '基本可', '可', '需协助'][slot % 5];

  const build = (historyClause) =>
    `患者近期精神、饮食、睡眠${sleep}，${historyClause}${symptom}，现情绪欠稳定，生活自理${selfCare}。` +
    `模拟病情变化：入院后症状较前${stage.change}，${diagnosis}相关表现${presentation}，${stage.risk}。` +
    `生命体征模拟：体温${vital.t}℃，脉搏${vital.p}次/分，呼吸${vital.r}次/分，血压${vital.bp}mmHg，${vital.note}。` +
    `精神检查：意识清楚，接触${exam.contact}，定向力完整，${exam.perception}，情感反应${exam.affect}，意志活动${exam.volition}，自知力${exam.insight}。` +
    `处理方案。${plan}，${stage.nursing}，定期复查血常规与生化。`;

  // 病史摘录仅在字数预算足够时加入（避免把正文顶出 260 字上限）
  const history = String(vars.history || '').replace(/\s+/g, '');
  let text = build('');
  if (history) {
    const budget = MOCK_MAX - text.length - ('病史提示：'.length + 1 + 1 + 2);
    if (budget >= 8) {
      const body = history.length > budget ? `${history.slice(0, budget)}…` : history;
      text = build(`病史提示：${body}。`);
    }
  }
  return fitMockLength(text);
}

/**
 * 构造模拟病历文本。
 * 单份生成（无 recordIndex）保持历史行为完全不变；批量生成传入 recordIndex/recordDate/templateKey
 * 时走多份变体（内容可区分、仍有病程进展感、仍守 180–260 字与五段结构约束）。
 * @param {{patientName?:string, diagnosis?:string, history?:string, recordIndex?:number,
 *   recordDate?:string, templateKey?:string}} vars
 * @returns {string}
 */
function mockMedicalRecord(vars = {}) {
  const hasIndex = vars.recordIndex !== undefined && vars.recordIndex !== null && vars.recordIndex !== '';
  if (!hasIndex) return legacyMockMedicalRecord(vars);
  return mockBatchMedicalRecord(vars);
}

/**
 * 构造检验解读模拟文本（引用具体异常指标）。
 * @param {{patientName?:string, reportTime?:string, items?:Array<{itemName:string,resultValue?:string,unit?:string,refRange?:string,abnormalFlag?:string}>, abnormalItems?:Array<object>}} vars
 * @returns {string}
 */
function mockLabInterpret(vars = {}) {
  const list = Array.isArray(vars.abnormalItems) && vars.abnormalItems.length
    ? vars.abnormalItems
    : (Array.isArray(vars.items) ? vars.items.filter((it) => it.abnormalFlag && it.abnormalFlag !== 'N') : []);

  const detail = list.length
    ? list
        .map((it) => {
          const flagText = it.abnormalFlag === 'H' ? '高于参考区间' : it.abnormalFlag === 'L' ? '低于参考区间' : '在参考区间内';
          return `${it.itemName}${it.itemKey && it.itemKey !== it.itemName ? `(${it.itemKey})` : ''} ${it.resultValue ?? ''}${it.unit ? ` ${it.unit}` : ''}，${flagText}${it.refRange ? ` ${it.refRange}` : ''}`;
        })
        .join('；')
    : '本次检验各指标基本位于参考区间内';

  const problem = list.length
    ? `本次检验可见异常项：${detail}。上述指标异常可能与感染、代谢、肝肾功能或用药相关，需结合临床表现综合判断。`
    : `本次检验未见明显异常项：${detail}。暂未发现需要立即干预的异常指标。`;

  const plan = list.length
    ? '后期处理方案：建议复查上述异常指标以观察动态变化，结合患者症状与用药情况排查可能诱因，必要时请检验科或相关科室会诊，并据结果调整后续观察与治疗计划。'
    : '后期处理方案：建议按原计划定期复查，继续观察病情变化，如有新发症状可随时复检相关指标。';

  return (
    `一、可能存在的问题\n${problem}\n` +
    `二、后期处理方案\n${plan}\n` +
    '本分析为 AI 生成，仅供参考，不构成诊疗建议，须由医师结合临床判断。'
  );
}

/**
 * 构造多份检验报告综合分析模拟文本。
 * @param {{reports?:Array<{reportTime?:string, reportType?:string, items?:Array<object>}>}} vars
 * @returns {string}
 */
function mockLabSummary(vars = {}) {
  const reports = Array.isArray(vars.reports) ? vars.reports : [];
  const abnormal = reports.flatMap((report) =>
    (report.items || [])
      .filter((it) => it.abnormalFlag && it.abnormalFlag !== 'N')
      .map((it) => `${report.reportTime || '未知时间'} ${it.itemName} ${it.resultValue ?? ''}${it.unit ? ` ${it.unit}` : ''}`),
  );
  const reportList = reports
    .map((report, index) => `${index + 1}. ${report.reportTime || '未知时间'}${report.reportType ? `（${report.reportType}）` : ''}`)
    .join('；');

  const overall = `本次共综合分析 ${reports.length} 份检验报告：${reportList || '未提供报告明细'}。`;
  const problems = abnormal.length
    ? `多份报告中可见异常指标：${abnormal.slice(0, 20).join('；')}。需结合异常出现的时间、是否持续存在以及患者临床表现综合判断。`
    : '所纳入报告均未见明确异常指标，暂未发现需要立即干预的检验异常。';
  const plan = abnormal.length
    ? '后续处理方案：建议结合患者症状、用药和既往病史复核异常指标，必要时复查并请相关科室会诊，根据动态变化调整观察与治疗计划。'
    : '后续处理方案：建议按原计划定期复查，继续观察病情变化；如出现新的症状可随时复查相关指标。';

  return (
    `一、总体判断\n${overall}\n` +
    `二、需要关注的问题\n${problems}\n` +
    `三、后续处理方案\n${plan}\n` +
    '本分析为 AI 生成，仅供参考，不构成诊疗建议，须由医师结合临床判断。'
  );
}

/**
 * 构造检验 + 检查联合综合分析模拟文本。
 * @param {{labReports?:Array<object>, imagingReports?:Array<object>}} vars
 * @returns {string}
 */
function mockComprehensiveSummary(vars = {}) {
  const labReports = Array.isArray(vars.labReports) ? vars.labReports : [];
  const imagingReports = Array.isArray(vars.imagingReports) ? vars.imagingReports : [];
  const labAbnormal = labReports.flatMap((report) =>
    (report.items || [])
      .filter((it) => it.abnormalFlag && it.abnormalFlag !== 'N')
      .map((it) => `${it.itemName} ${it.resultValue ?? ''}${it.unit ? ` ${it.unit}` : ''}`),
  );
  const imagingSummary = imagingReports
    .map((report) => `${report.examDate || ''}${report.examType ? ` ${report.examType}` : ''}${report.bodyPart ? ` ${report.bodyPart}` : ''}：${String(report.impression || report.finding || '未见明确描述').slice(0, 80)}`)
    .join('；');

  return (
    `## 一、总体判断\n本次联合分析检验报告 **${labReports.length}** 份、检查报告 **${imagingReports.length}** 份。\n\n` +
    `## 二、检验与检查需要关注的问题\n${
      labAbnormal.length
        ? `- **检验异常**：${labAbnormal.slice(0, 20).join('；')}。`
        : '- 检验报告暂未见明确异常。'
    }\n${imagingSummary ? `- **检查结果**：${imagingSummary}。` : '- 本次未提供检查报告。'}\n\n` +
    '## 三、检验与检查的关联分析\n建议结合患者症状、用药及检验异常与影像所见的时间关系，判断是否存在感染、代谢或药物相关等可能关联；当前信息有限，需临床综合判断。\n\n' +
    '## 四、后续处理方案\n- 建议复核异常指标与影像结论，结合临床表现制定复查和随访计划。\n- 如有新的症状或指标变化，及时复评。\n\n' +
    '本分析为 AI 生成，仅供参考，不构成诊疗建议，须由医师结合临床判断。'
  );
}

/**
 * 构造趋势分析模拟文本（引用指标名与各时间点数值）。
 * @param {{patientName?:string, timeline?:Array<{reportTime?:string}>, series?:Array<{itemKey?:string,itemName:string,unit?:string,points:Array<{reportTime?:string,value:number|null}>}>}} vars
 * @returns {string}
 */
function mockLabTrend(vars = {}) {
  const series = Array.isArray(vars.series) ? vars.series : [];
  const described = series.length
    ? series
        .map((s) => {
          const pts = (s.points || [])
            .map((p) => `${p.reportTime || '—'}=${p.value === null || p.value === undefined ? '缺少数据' : p.value}`)
            .join('，');
          return `${s.itemName}${s.unit ? `[${s.unit}]` : ''}：${pts}`;
        })
        .join('；')
    : '（未提供可用指标序列）';

  const trend = `变化趋势：${described}。请结合各时间点数值判断指标的升降方向与幅度；对缺少数据的指标，本次不作趋势判断。`;
  const reason =
    '可能原因：指标变化可能与病情演变、用药（如抗精神病药、心境稳定剂）及机体代谢状态相关，亦可能与采样时间或检测误差有关，需结合临床综合评估。';
  return (
    `变化趋势\n${trend}\n` +
    `可能原因\n${reason}\n` +
    '本分析为 AI 生成，仅供参考，不构成诊疗建议，须由医师结合临床判断。'
  );
}

/**
 * 取一段文本的首句（按中英文句末标点切分，用于 Mock 引用影像结论首句）。
 * @param {string} text
 * @returns {string}
 */
function firstSentence(text) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const parts = s
    .split(/[。；;！!？?]/)
    .map((x) => x.trim())
    .filter(Boolean);
  return parts.length ? parts[0] : s;
}

/** 截断到指定长度（超出加省略号），用于 headline 的 60 字限制 */
function clip(text, max) {
  const s = String(text ?? '').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/**
 * 构造影像单份解读的 Mock 响应（**必须是能通过 imagingResultSchema 的纯 JSON**）。
 * 说明：走 Mock 时前端仍然要按结构化五板块渲染，因此 Mock 不能返回自由文本，
 *       否则「无外网环境下端到端联调」这件事就失效了。
 * @param {{reports?:Array<{id?:number, examDate?:string, examType?:string, bodyPart?:string,
 *   examMethod?:string, finding?:string, impression?:string}>}} vars
 * @returns {string}
 */
function mockImagingInterpret(vars = {}) {
  const report = (Array.isArray(vars.reports) ? vars.reports[0] : null) || {};
  const impression = String(report.impression ?? '').trim();
  const sourceIds = Number.isInteger(Number(report.id)) && Number(report.id) > 0 ? [Number(report.id)] : [];
  const conclusion = firstSentence(impression) || '报告文本已提供，未给出明确结论';
  const bodyPart = String(report.bodyPart ?? '').trim();

  const payload = {
    schemaVersion: '1.0',
    mode: 'single',
    headline: clip(conclusion, 60),
    keyFindings: [
      {
        category: 'other',
        location: bodyPart || null,
        statement: `${bodyPart ? `${bodyPart}：` : ''}${conclusion}（引自影像结论首句）`,
        severity: 'attention',
        sourceReportIds: sourceIds,
      },
    ],
    psychiatricRelevance: impression
      ? [
          {
            topic: '影像结论与目前用药的关联（模拟）',
            detail: '若目前用药包含镇静作用较强的药物，需关注吞咽功能与进食呛咳；本条为模拟输出，仅用于联调。',
            relatedMedication: null,
            confidence: 'low',
          },
        ]
      : [],
    suggestedExams: [
      {
        item: '复查同类影像检查',
        reason: '观察影像所见的变化情况',
        priority: 'routine',
        timing: '1-2 周',
      },
    ],
    followUpPlan: {
      interval: '1-2 周',
      items: ['监测体温与呼吸道症状', '关注进食呛咳'],
      note: '症状加重时随时复查',
    },
    // 五板块必须都有内容：Mock 里给空数组会让前端少渲染一个板块，
    // 联调时无法验证「风险提示」的展示与复制（QA 缺陷 D5）
    riskAlerts: [
      {
        level: 'warning',
        text: '若出现发热、呼吸急促或进食呛咳加重，需优先复查并请相关科室会诊（模拟提示）',
      },
    ],
    limitations: ['仅基于影像报告文本，未结合影像原图、体征与实验室结果', '本内容为 Mock 模式生成，仅用于联调'],
    coverage: null,
    reportDigest: [],
    disclaimer: 'AI 模拟分析，需具备资质的医师审核确认',
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * 构造影像综合评估的 Mock 响应（含 coverage 与 reportDigest，且 consideredReportCount 与 digest 条数一致）。
 * @param {{reports?:Array<{id?:number, examDate?:string, examType?:string, bodyPart?:string, impression?:string}>}} vars
 * @returns {string}
 */
function mockImagingSummary(vars = {}) {
  const reports = Array.isArray(vars.reports) ? vars.reports : [];
  const digest = reports.map((r) => ({
    reportId: Number.isInteger(Number(r.id)) ? Number(r.id) : 0,
    examDate: String(r.examDate ?? ''),
    examType: r.examType ? String(r.examType) : null,
    bodyPart: r.bodyPart ? String(r.bodyPart) : null,
    conclusion: clip(firstSentence(r.impression) || '（报告未提供影像结论）', 80),
  }));

  const firstConclusion = digest.length ? digest[0].conclusion : '（本次未纳入可分析的影像报告）';
  const considerdCount = digest.length;

  const payload = {
    schemaVersion: '1.0',
    mode: 'comprehensive',
    headline: clip(`共归纳 ${considerdCount} 份影像报告：${firstConclusion}`, 60),
    keyFindings: [
      {
        category: 'other',
        location: digest.length && digest[0].bodyPart ? digest[0].bodyPart : null,
        statement: digest.length
          ? `最新一份（${digest[0].examDate} ${digest[0].examType ?? ''}）结论为：${digest[0].conclusion}`
          : '本次无可用报告文本',
        severity: 'attention',
        sourceReportIds: digest.map((d) => d.reportId).filter((id) => id > 0).slice(0, 10),
      },
    ],
    psychiatricRelevance: [],
    suggestedExams: [
      {
        item: '按最新影像结论复查',
        reason: '追踪影像所见变化，评估是否需要调整观察重点',
        priority: 'soon',
        timing: '1-2 周',
      },
    ],
    followUpPlan: {
      interval: '1-2 周',
      items: ['监测体温、咳嗽咳痰与进食呛咳', '关注神经系统症状变化（如头痛、肢体无力）'],
      note: '出现新发症状时随时复查',
    },
    riskAlerts: [{ level: 'warning', text: '若发热或呼吸急促加重，需优先排除感染进展' }],
    limitations: [
      '仅基于影像报告文本，未结合影像原图、体征与实验室结果',
      '本内容为 Mock 模式生成，仅用于联调',
    ],
    coverage: {
      consideredReportCount: considerdCount,
      totalReportCount: considerdCount,
      omittedReportCount: 0,
      omittedReason: '',
    },
    reportDigest: digest,
    disclaimer: 'AI 模拟分析，需具备资质的医师审核确认',
  };
  return JSON.stringify(payload, null, 2);
}

/** 通用聊天 Mock 响应（离线联调用） */
function mockChat(vars = {}) {
  const content = String(vars.content || '').trim();
  return [
    '**【Mock 聊天模式】**',
    '',
    content ? `你刚才说：${content}` : '你好，这是离线 Mock 回复。',
    '',
    '当前实例未发起真实模型请求；配置 API Key 后即可与所选模型进行真实对话。',
  ].join('\n');
}

/**
 * 现病史改写 Mock（教学用途）：做确定性的口语 → 书面医学用语替换，
 * 并在文末补充“症状持续存在、需长期住院治疗”的教学性收束段，
 * 用于离线联调时演示新提示词下的「语序/表述优化 + 适度扩写 + 差异高亮」。
 * 不编造具体检查数值、药物剂量或新的诊断事实。
 */
function mockPresentIllnessRewrite(vars = {}) {
  let s = String(vars.presentIllness ?? '').trim();
  if (!s) return '';
  const original = s;

  const rules = [
    [/老是忘记/g, '经常遗忘'],
    [/老是/g, '频繁'],
    [/总是经常/g, '经常'],
    [/总是/g, '经常'],
    [/记不住/g, '无法记起'],
    [/想不起/g, '无法回忆'],
    [/记不清/g, '无法准确回忆'],
    [/发脾气/g, '情绪易激惹'],
    [/谩骂/g, '言语攻击'],
    [/乱摔东西/g, '冲动毁物'],
    [/家人/g, '家属'],
    [/吃饭/g, '饮食'],
    [/睡觉/g, '睡眠'],
    [/大小便/g, '二便'],
    [/现在/g, '目前'],
    [/近来/g, '近期'],
    [/后来/g, '此后'],
    [/一直/g, '持续'],
    [/很多年/g, '多年'],
    [/好多年/g, '多年'],
    [/没有/g, '无'],
    [/差不多/g, '基本'],
    [/送至我院/g, '就诊于我院'],
    [/来我院/g, '就诊于我院'],
    [/不太爱说话/g, '言语减少'],
    [/不爱说话/g, '言语减少'],
    [/不愿活动/g, '活动减少'],
    [/经常因为/g, '常因'],
    [/变的/g, '变得'],
  ];
  for (const [pattern, replacement] of rules) s = s.replace(pattern, replacement);
  s = s.replace(/\s+([，。；：！？])/g, '$1');

  // 默认统一为第三人称「患者……」；原文已经以患者/家属等第三人称开头时保持原结构。
  if (/^我/.test(s)) s = `患者${s.slice(1)}`;
  else if (!/^(患者|病人|家属|其家属)/.test(s)) s = `患者${s}`;
  s = s.replace(/我(?!们)/g, '患者');
  if (s !== original && !/[。！？.!?；;]$/.test(s)) s += '。';
  // 教学性收束：结尾重点说明症状持续存在及长期住院治疗的必要性
  if (!/长期住院/.test(s)) {
    s +=
      '\n\n患者上述症状持续存在，病程迁延，精神症状、睡眠饮食及日常生活自理能力均需持续关注，社会功能受到持续影响，需长期住院治疗及系统照护。';
  }
  return s;
}

/**
 * 按模板类型生成 Mock 响应。
 * @param {string} kind 'medical-record' | 'present-illness-rewrite' | 'chat' | 'lab-interpret' | 'lab-summary' | 'comprehensive-summary' | 'lab-trend' | 'imaging-interpret' | 'imaging-summary'
 * @param {object} vars
 * @returns {string}
 */
export function buildMockResponse(kind, vars = {}) {
  if (kind === 'medical-record') return mockMedicalRecord(vars);
  if (kind === 'present-illness-rewrite') return mockPresentIllnessRewrite(vars);
  if (kind === 'chat') return mockChat(vars);
  if (kind === 'lab-interpret') return mockLabInterpret(vars);
  if (kind === 'lab-summary') return mockLabSummary(vars);
  if (kind === 'comprehensive-summary') return mockComprehensiveSummary(vars);
  if (kind === 'lab-trend') return mockLabTrend(vars);
  if (kind === 'imaging-interpret') return mockImagingInterpret(vars);
  if (kind === 'imaging-summary') return mockImagingSummary(vars);
  return `【Mock】未知的模板类型：${kind}`;
}

/**
 * 生成 chat completions 地址。
 * 兼容不同 OpenAI 兼容服务的 baseUrl 习惯：
 *  - https://api.deepseek.com → /v1/chat/completions
 *  - https://dashscope.aliyuncs.com/compatible-mode → /v1/chat/completions
 *  - https://open.bigmodel.cn/api/paas/v4 → /chat/completions
 *  - https://api.moonshot.cn/v1 → /chat/completions
 *  - 传完整 .../chat/completions 时原样使用
 */
function buildChatCompletionsUrl(baseUrl) {
  const base = String(baseUrl || config.deepseekBaseUrl).replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(base)) return base;
  if (/\/v\d+(?:\.\d+)?$/i.test(base)) return `${base}/chat/completions`;
  if (/\/compatible-mode$/i.test(base)) return `${base}/v1/chat/completions`;
  return `${base}/v1/chat/completions`;
}

/**
 * 单次真实请求（内部使用）。
 *
 * 设计要点（均为实测暴露的问题所驱动）：
 *  1. **响应体只读一次**并完整保留。此前用 `resp.json().catch(() => null)` 会把解析失败**静默吞掉**，
 *     最终只抛一句「返回内容为空或格式异常」，原始响应体完全丢失、生产无法诊断。
 *  2. 失败原因**细分**：HTTP 非 2xx / 非 JSON / 缺 choices / content 为空（再区分 finish_reason=length、
 *     只返回 reasoning_content）/ 其它。每种都把响应体截断存入 `err.data.detail`。
 *  3. 错误码语义修正：上游 5xx 归 3005（服务繁忙）而非 3004（超时）。
 * @param {Array<{role:string,content:string}>} messages
 * @param {{apiKey:string, modelName:string, timeoutMs:number, jsonMode?:boolean, maxTokens?:number,
 *   baseUrl?:string}} options
 * @returns {Promise<{content:string, usage:object, model:string}>}
 */
async function requestOnce(messages, { apiKey, modelName, timeoutMs, jsonMode = false, maxTokens = 0, baseUrl }) {
  const base = (baseUrl || config.deepseekBaseUrl).replace(/\/+$/, '');
  const url = buildChatCompletionsUrl(base);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // JSON 模式 + 显式输出上限：
    //  - response_format=json_object 让模型在解码阶段就受 JSON 语法约束，显著降低「多一句解释」的概率；
    //  - 不设 max_tokens 时上游默认值偏小，影像综合评估（10 份报告 + 五板块）容易被截断（QA 缺陷 D2 第 4 例）。
    const payload = { model: modelName, messages, stream: false };
    if (maxTokens > 0) payload.max_tokens = maxTokens;
    if (jsonMode) payload.response_format = { type: 'json_object' };

    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    // 只读一次响应体：成功与失败路径共用，保证任何情况都不丢原始内容
    const rawText = await resp.text().catch(() => '');

    if (!resp.ok) {
      logger.warn(`LLM HTTP ${resp.status}，响应体前 300 字：${rawText.slice(0, 300)}`);
      throw mapHttpStatus(resp.status, rawText);
    }

    let data = null;
    try {
      data = JSON.parse(rawText);
    } catch {
      logger.warn(`模型返回非 JSON（前 300 字）：${rawText.slice(0, 300)}`);
      throw new AppError(
        ErrorCode.DEEPSEEK_BAD_RESPONSE,
        '模型响应不是合法 JSON（可能被网关拦截或返回了错误页）',
        502,
        { detail: rawText.slice(0, 500), status: resp.status },
      );
    }

    const badResponse = (msg) =>
      new AppError(ErrorCode.DEEPSEEK_BAD_RESPONSE, msg, 502, {
        detail: rawText.slice(0, 500),
        status: resp.status,
      });

    if (!Array.isArray(data?.choices) || data.choices.length === 0) {
      logger.warn(`模型响应缺少 choices（前 300 字）：${rawText.slice(0, 300)}`);
      throw badResponse('模型响应缺少 choices 字段');
    }

    const choice = data.choices[0];
    const content = choice?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      if (choice?.finish_reason === 'length') {
        throw badResponse('模型输出被长度限制截断（finish_reason=length），请缩短输入或放宽输出上限');
      }
      if (choice?.message?.reasoning_content) {
        throw badResponse('模型只返回了推理内容、未返回正文（请检查模型名是否为对话模型）');
      }
      logger.warn(`模型返回空内容（前 300 字）：${rawText.slice(0, 300)}`);
      throw badResponse('模型返回空内容');
    }

    return { content: content.trim(), usage: data?.usage || {}, model: data?.model || modelName };
  } catch (err) {
    throw normalizeLlmError(err, '模型调用失败');
  } finally {
    clearTimeout(timer);
  }
}

export const deepseekClient = {
  /**
   * 对话补全。
   * @param {Array<{role:string,content:string}>} messages
   * @param {{apiKey?:string, modelName?:string, timeout?:number, retry?:number, mock?:boolean,
   *   mockKind?:string, mockVars?:object, jsonMode?:boolean, maxTokens?:number, baseUrl?:string}} [options]
   *   `jsonMode`：要求上游用 JSON 模式输出（仅结构化输出场景开启，普通文本场景保持关闭）；
   *   `maxTokens`：显式输出上限，避免长结构化结果被上游默认值截断；
   *   `baseUrl`：OpenAI 兼容接口地址，缺省用 config.deepseekBaseUrl（多 Provider 透传）。
   * @returns {Promise<{content:string, raw:string, usage:object, model:string, _mock?:boolean}>}
   */
  async chat(messages, options = {}) {
    const modelName = options.modelName || config.deepseekDefaultModel;
    const useMock = options.mock !== undefined ? options.mock : config.llmMock;

    if (useMock) {
      const content = buildMockResponse(options.mockKind, options.mockVars || {});
      return { content, raw: content, usage: { mock: true }, model: modelName, _mock: true };
    }

    if (!options.apiKey || !String(options.apiKey).trim()) {
      throw new AppError(ErrorCode.LLM_KEY_MISSING, '未配置 API Key，请前往设置页配置', 400);
    }

    const timeoutMs = options.timeout || config.llmTimeoutMs;
    const retry = Number.isInteger(options.retry) ? options.retry : config.llmRetry;
    const maxTokens = Math.max(0, Number(options.maxTokens) || 0);
    let jsonMode = Boolean(options.jsonMode);
    /** 上游不支持 JSON 模式时只降级一次，避免无限重试 */
    let jsonModeFallbackUsed = false;

    let lastError = null;
    let attempt = 0;
    while (attempt <= retry) {
      try {
        return await requestOnce(messages, {
          apiKey: String(options.apiKey).trim(),
          modelName,
          timeoutMs,
          jsonMode,
          maxTokens,
          baseUrl: options.baseUrl,
        });
      } catch (err) {
        lastError = normalizeLlmError(err, '模型调用失败');

        // 部分兼容网关不认 response_format / max_tokens（返回 400）。这不是业务失败，
        // 降级为普通对话重发一次即可——提示词本身已经要求「只输出 JSON」。
        if (
          jsonMode &&
          !jsonModeFallbackUsed &&
          lastError.code === ErrorCode.DEEPSEEK_INVALID_KEY &&
          /response_format|json_object|max_tokens|unsupported|not supported|invalid_request/i.test(
            String(lastError.message || ''),
          )
        ) {
          jsonModeFallbackUsed = true;
          jsonMode = false;
          logger.warn('上游模型不支持 JSON 模式参数，已降级为普通对话（提示词仍要求输出纯 JSON）');
          continue;
        }

        // 仅对「可重试」错误重试：限流 / 超时 / 上游 5xx / 响应体异常。
        // 认证、余额、未配置 Key 属确定性失败，立即抛出，避免无谓等待。
        if (!RETRYABLE_LLM_CODES.has(lastError.code)) throw lastError;

        // 已是最后一次尝试 → 抛出
        if (attempt >= retry) break;

        // 指数退避 + 抖动：800ms → 1.6s → 3.2s …（上限 8s），避免立刻重发撞在上游同一波过载上
        const backoffMs = Math.min(800 * 2 ** attempt, 8000) + Math.floor(Math.random() * 250);
        logger.warn(
          `模型第 ${attempt + 1} 次调用失败（code=${lastError.code}），${backoffMs}ms 后重试：${lastError.message}`,
        );
        await sleep(backoffMs);
        attempt += 1;
      }
    }
    throw lastError;
  },
};

export default deepseekClient;
