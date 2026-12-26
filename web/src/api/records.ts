/** 病历接口封装 */
import { del, get, post, put } from './client';
import { ensureAiAvailable } from './aiGuard';
import type {
  GenerateBatchResult,
  GenerateRecordResult,
  MedicalRecord,
  MedicalRecordBrief,
  PresentIllnessRewriteResult,
  ProgressionTemplate,
  RecordCopyCheckResult,
} from '../types';

export interface GenerateRecordDto {
  patientId: number;
  visitId?: number;
  diagnosis?: string;
  history?: string;
  currentMedication?: string;
  params?: { wordRange?: [number, number]; style?: string };
}

export interface SaveRecordDto {
  patientId: number;
  visitId?: number;
  diagnosis?: string;
  history?: string;
  currentMedication?: string;
  content: string;
  contentRaw?: string;
  templateVersion?: string;
}

/** 批量生成入参（count 由前端先校验 2-30） */
export interface GenerateBatchDto {
  patientId: number;
  visitId?: number;
  count: number;
  diagnosis?: string;
  history?: string;
  currentMedication?: string;
  /** 用户在第 6011 弹窗里选定的病种模板 key；不传则由后端按诊断自动匹配 */
  templateKey?: string;
}

/** 批量保存中的单条病历 */
export interface SaveBatchRecordItem {
  seqNo: number;
  /** YYYY-MM-DD */
  recordDate: string;
  diagnosis?: string;
  history?: string;
  currentMedication?: string;
  content: string;
  contentRaw?: string;
  templateVersion?: string;
}

export interface SaveBatchDto {
  patientId: number;
  visitId?: number;
  batchId: string;
  records: SaveBatchRecordItem[];
}

/**
 * 读取「病种进展模板」列表。
 * 契约固定返回数组；兼容后端若包一层 { options } 的情况（灰度期双形态）。
 */
async function fetchProgressionTemplates(): Promise<ProgressionTemplate[]> {
  const res = await get<ProgressionTemplate[] | { options?: ProgressionTemplate[] }>(
    '/records/progression-templates',
  );
  if (Array.isArray(res)) return res;
  if (res && Array.isArray(res.options)) return res.options;
  return [];
}

export const recordsApi = {
  async generate(dto: GenerateRecordDto): Promise<GenerateRecordResult> {
    // 官方 AI 服务异常时不发请求，直接弹官方通告（见 api/aiGuard.ts）
    await ensureAiAvailable();
    return post<GenerateRecordResult>('/records/generate', dto);
  },

  /**
   * 批量生成同患者的多份病历（按固定间隔 3 天递进）。
   * 未匹配病种时后端返回 HTTP 400 / code 6011，data={options,diagnosis}，由页面弹模板选择框。
   *
   * 注：后端是逐份同步调用模型，2-30 份在真实（非 Mock）模式下可能远超默认 120s，
   * 这里单独放宽到 10 分钟，避免用户等到一半被判超时。
   */
  async generateBatch(dto: GenerateBatchDto): Promise<GenerateBatchResult> {
    await ensureAiAvailable();
    return post<GenerateBatchResult>('/records/generate-batch', dto, { timeout: 600000 });
  },

  /** 现病史改写（AI 辅助，不落库、不覆盖患者档案；保存仍走 recordsApi.save） */
  async rewritePresentIllness(dto: { patientId: number; text: string }): Promise<PresentIllnessRewriteResult> {
    await ensureAiAvailable();
    return post<PresentIllnessRewriteResult>('/records/rewrite-present-illness', dto, {
      timeout: 180000,
    });
  },

  /** 批量保存（1-30 条，同一个 batchId），返回已保存记录数组 */
  saveBatch(dto: SaveBatchDto): Promise<MedicalRecord[]> {
    return post<MedicalRecord[]>('/records/batch', dto);
  },

  /** 内置病种进展模板（6011 弹窗兜底、未来也可用于展示） */
  progressionTemplates(): Promise<ProgressionTemplate[]> {
    return fetchProgressionTemplates();
  },

  save(dto: SaveRecordDto): Promise<MedicalRecord> {
    return post<MedicalRecord>('/records', dto);
  },

  /** 保存并检查同患者历史相似度；相同正文不会重复保存 */
  copyCheck(dto: SaveRecordDto): Promise<RecordCopyCheckResult> {
    return post<RecordCopyCheckResult>('/records/copy-check', dto);
  },

  list(patientId: number, visitId?: number): Promise<MedicalRecordBrief[]> {
    return get<MedicalRecordBrief[]>('/records', { patientId, ...(visitId ? { visitId } : {}) });
  },

  detail(id: number): Promise<MedicalRecord> {
    return get<MedicalRecord>(`/records/${id}`);
  },

  update(id: number, content: string): Promise<MedicalRecord> {
    return put<MedicalRecord>(`/records/${id}`, { content });
  },

  remove(id: number): Promise<null> {
    return del<null>(`/records/${id}`);
  },
};
