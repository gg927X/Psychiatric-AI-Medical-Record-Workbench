/**
 * 影像 AI 结果的纯文本导出。
 *
 * 为什么要单独一个工具：医生会把「建议处理方案」复制进病程记录/交班本，
 * 复制出去的文本必须①无 Markdown 符号（#、*、- 会被 HIS 当成普通字符但很难看）；
 * ②自带免责句（脱离系统后仍能看出这是 AI 生成的内容，PRD §10.4 C7）。
 */
import type { ImagingAiResult, ImagingPriority, ImagingSeverity } from '../types';

/** 固定免责句（与后端 IMAGING_DISCLAIMER 保持一致） */
export const IMAGING_DISCLAIMER = '本内容为 AI 模拟分析，需具备资质的医师审核确认，不构成诊疗建议。';

/**
 * 院内检查类型码 → 中文提示（P1 展示增强：仅作 tooltip，列表仍显示原码）。
 * `ES` 的确切含义未经院内确认，故不臆造中文名（PRD 假设 A5）。
 */
export const EXAM_TYPE_HINTS: Record<string, string> = {
  CT: 'CT（计算机体层摄影）',
  MR: 'MR（磁共振成像）',
  US: 'US（超声）',
  DX: 'DX（数字X线摄影）',
  MG: 'MG（乳腺X线摄影）',
  RF: 'RF（透视/造影）',
  XA: 'XA（血管造影）',
  ES: 'ES（院内检查类型码，含义待院内确认）',
};

/** 类型码 → tooltip 文案（未命中回退「院内检查类型码」） */
export function examTypeHint(code: string | null | undefined): string {
  const key = String(code ?? '').trim().toUpperCase();
  return EXAM_TYPE_HINTS[key] || '院内检查类型码';
}

/** 严重程度排序权重：urgent → attention → normal */
export const SEVERITY_ORDER: Record<ImagingSeverity, number> = {
  urgent: 0,
  attention: 1,
  normal: 2,
};

/** 检查优先级排序权重：urgent → soon → routine */
export const PRIORITY_ORDER: Record<ImagingPriority, number> = {
  urgent: 0,
  soon: 1,
  routine: 2,
};

/**
 * 结构化结果 → 纯文本（可直接粘进病程记录）。
 *
 * 格式约定：一级段落用「一、二、三…」，条目用「·」，**不使用** `#` / `*` / `-` / 表格。
 *
 * @param result AI 结构化结果
 * @param meta 模型名与生成时间
 * @returns 纯文本
 */
export function buildImagingPlainText(
  result: ImagingAiResult,
  meta: { modelName: string; createdAt: string },
): string {
  const lines: string[] = [];
  const modeText = result.mode === 'comprehensive' ? '综合评估' : '解读';

  lines.push(`影像${modeText}（${meta.createdAt}，${meta.modelName}）`);
  lines.push('');
  lines.push(`结论：${result.headline}`);
  lines.push('');
  lines.push('一、影像要点归纳');
  (result.keyFindings || []).forEach((finding) => {
    lines.push(`· ${finding.statement}${finding.location ? `（${finding.location}）` : ''}`);
  });

  if ((result.psychiatricRelevance || []).length) {
    lines.push('');
    lines.push('二、与精神科用药的相关性提示');
    result.psychiatricRelevance.forEach((item) => {
      lines.push(`· ${item.topic}：${item.detail}`);
    });
  }

  if ((result.suggestedExams || []).length) {
    lines.push('');
    lines.push('三、建议进一步检查');
    result.suggestedExams.forEach((exam) => {
      lines.push(`· ${exam.item}${exam.timing ? `（${exam.timing}）` : ''}：${exam.reason}`);
    });
  }

  lines.push('');
  lines.push('四、随访建议');
  lines.push(`间隔：${result.followUpPlan?.interval || '按临床判断'}`);
  (result.followUpPlan?.items || []).forEach((item) => lines.push(`· ${item}`));
  if (result.followUpPlan?.note) lines.push(`备注：${result.followUpPlan.note}`);

  if ((result.riskAlerts || []).length) {
    lines.push('');
    lines.push('五、风险提示');
    result.riskAlerts.forEach((alert) => lines.push(`· ${alert.text}`));
  }

  if (result.coverage) {
    lines.push('');
    lines.push(
      `覆盖说明：共 ${result.coverage.totalReportCount} 份，本次纳入 ${result.coverage.consideredReportCount} 份` +
        (result.coverage.omittedReportCount ? `，另有 ${result.coverage.omittedReportCount} 份未纳入` : '') +
        (result.coverage.omittedReason ? `（${result.coverage.omittedReason}）` : ''),
    );
  }

  if ((result.limitations || []).length) {
    lines.push('');
    lines.push(`局限性：${result.limitations.join('；')}`);
  }

  lines.push('');
  lines.push(IMAGING_DISCLAIMER);
  return lines.join('\n');
}

/**
 * 结构化结果不可用时的纯文本导出（降级路径）。
 *
 * 为什么必须有它：模型偶尔返回的不是合法 JSON，此时页面按原文展示；
 * 若「复制」按钮跟着消失，医生等于拿不到结果，只能手动框选一屏文字（QA 缺陷 D7）。
 * 因此复制能力与「结构是否可解析」解耦——有原文就必须能带走，并且仍强制带上免责句。
 *
 * @param resultText 模型返回的原始文本
 * @param meta 模型名、生成时间与降级原因
 * @returns 纯文本
 */
export function buildImagingFallbackText(
  resultText: string,
  meta: { modelName: string; createdAt: string; parseWarning?: string | null },
): string {
  const header = `影像 AI 分析（${meta.createdAt}，${meta.modelName}）`;
  const reason = meta.parseWarning ? `${meta.parseWarning}（原文如下）` : '';
  return [header, reason, String(resultText || '').trim(), '', IMAGING_DISCLAIMER]
    .filter((line, index) => index !== 1 || Boolean(reason))
    .join('\n');
}
