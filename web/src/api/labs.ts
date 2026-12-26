/** 检验接口封装 */
import type { AxiosRequestConfig } from 'axios';
import { get, post } from './client';
import type { FetchLabsResult, LabReportBrief, LabReportDetail, TrendData } from '../types';

export interface FetchLabsDto {
  patientId: number;
  visitId?: number;
  force?: boolean;
  mode?: 'http' | 'manual';
  startTime?: string;
  endTime?: string;
}

export interface ManualLabDto {
  patientId: number;
  visitId?: number;
  rawText: string;
  reportTime: string;
  reportType?: string;
  reportNo?: string;
}

export const labsApi = {
  /** 拉取检验（http 通道；浏览器通道已下线） */
  fetch(dto: FetchLabsDto, config?: AxiosRequestConfig): Promise<FetchLabsResult> {
    return post<FetchLabsResult>('/labs/fetch', dto, config);
  },

  /** 报告简要列表 */
  reports(patientId: number, visitId?: number): Promise<LabReportBrief[]> {
    return get<LabReportBrief[]>('/labs/reports', { patientId, ...(visitId ? { visitId } : {}) });
  },

  /** 报告详情（含指标） */
  report(id: number): Promise<LabReportDetail> {
    return get<LabReportDetail>(`/labs/reports/${id}`);
  },

  /** 手工录入检验结果 */
  manual(dto: ManualLabDto): Promise<LabReportDetail> {
    return post<LabReportDetail>('/labs/manual', dto);
  },

  /** 纵向趋势数据（≥2 份报告；可只取指定指标 seriesKeys） */
  trendData(patientId: number, reportIds: number[], seriesKeys?: string[]): Promise<TrendData> {
    return post<TrendData>('/labs/trend-data', {
      patientId,
      reportIds,
      ...(seriesKeys && seriesKeys.length ? { seriesKeys } : {}),
    });
  },
};
