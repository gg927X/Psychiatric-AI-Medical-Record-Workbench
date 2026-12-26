/** AI 分析接口封装 */
import { get, post } from './client';
import { ensureAiAvailable } from './aiGuard';
import type {
  AnalysisBrief,
  AnalysisDetail,
  AnalysisResult,
  ImagingAnalysisResult,
} from '../types';

export const analysesApi = {
  /** 单次检验解读 */
  async interpret(patientId: number, reportId: number): Promise<AnalysisResult> {
    // 官方 AI 服务异常时不发请求，直接弹官方通告（见 api/aiGuard.ts）
    await ensureAiAvailable();
    return post<AnalysisResult>('/analyses/lab-interpret', { patientId, reportId });
  },

  /** 多份检验报告综合分析（1-20 份） */
  async interpretLabSummary(patientId: number, reportIds: number[]): Promise<AnalysisResult> {
    await ensureAiAvailable();
    return post<AnalysisResult>('/analyses/lab-summary', { patientId, reportIds });
  },

  /** 检验 + 检查联合综合分析（两类各 0-20 份，合计至少 1 份） */
  async interpretComprehensive(
    patientId: number,
    labReportIds: number[],
    imagingReportIds: number[],
  ): Promise<AnalysisResult> {
    await ensureAiAvailable();
    return post<AnalysisResult>('/analyses/comprehensive', {
      patientId,
      labReportIds,
      imagingReportIds,
    });
  },

  /** 纵向趋势分析（≥2 份报告；seriesKeys 为勾选的指标，缺省分析全部） */
  async trend(patientId: number, reportIds: number[], seriesKeys?: string[]): Promise<AnalysisResult> {
    await ensureAiAvailable();
    return post<AnalysisResult>('/analyses/lab-trend', {
      patientId,
      reportIds,
      ...(seriesKeys && seriesKeys.length ? { seriesKeys } : {}),
    });
  },

  /** 影像单份解读（正文为空时后端返回 5120） */
  async interpretImaging(patientId: number, reportId: number): Promise<ImagingAnalysisResult> {
    await ensureAiAvailable();
    return post<ImagingAnalysisResult>('/analyses/imaging-interpret', { patientId, reportId });
  },

  /** 影像综合评估（1–50 份，后端按上限截断并给出覆盖说明） */
  async summarizeImaging(patientId: number, reportIds: number[]): Promise<ImagingAnalysisResult> {
    await ensureAiAvailable();
    return post<ImagingAnalysisResult>('/analyses/imaging-summary', { patientId, reportIds });
  },

  list(
    patientId: number,
    type?: 'lab_interpret' | 'lab_trend' | 'imaging_interpret' | 'imaging_summary',
  ): Promise<AnalysisBrief[]> {
    return get<AnalysisBrief[]>('/analyses', { patientId, ...(type ? { type } : {}) });
  },

  detail(id: number): Promise<AnalysisDetail> {
    return get<AnalysisDetail>(`/analyses/${id}`);
  },
};
