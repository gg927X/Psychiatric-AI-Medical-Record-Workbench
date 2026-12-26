/** 影像（RIS）接口封装。前端不接触院内地址，全部经后端转发。 */
import type { AxiosRequestConfig } from 'axios';
import { get, post } from './client';
import type {
  FetchImagingResult,
  ImagingPreviewResult,
  ImagingReportBrief,
  ImagingReportDetail,
} from '../types';

export interface FetchImagingDto {
  patientId: number;
  visitId?: number;
  /** 影像默认每次真拉（增量 UPSERT 很便宜）；传 false 才走本地缓存 */
  force?: boolean;
  /** YYYY-MM-DD */
  startDate?: string;
  endDate?: string;
}

export interface PreviewImagingDto {
  medicalRecordNo: string;
  startDate?: string;
  endDate?: string;
}

export const imagingApi = {
  /** 拉取影像列表并入库 */
  fetch(dto: FetchImagingDto, config?: AxiosRequestConfig): Promise<FetchImagingResult> {
    return post<FetchImagingResult>('/imaging/fetch', dto, config);
  },

  /** 手输病历号临时预览（不入库、不可用于 AI 分析） */
  preview(dto: PreviewImagingDto): Promise<ImagingPreviewResult> {
    return post<ImagingPreviewResult>('/imaging/preview', dto);
  },

  /** 本地报告列表（检查日期倒序） */
  reports(patientId: number, visitId?: number): Promise<ImagingReportBrief[]> {
    return get<ImagingReportBrief[]>('/imaging/reports', { patientId, ...(visitId ? { visitId } : {}) });
  },

  /** 单份详情（含正文） */
  report(id: number): Promise<ImagingReportDetail> {
    return get<ImagingReportDetail>(`/imaging/reports/${id}`);
  },

  /** 补拉单份正文（幂等：已取到正文时后端直接返回，不重复请求院内） */
  fetchDetail(id: number): Promise<ImagingReportDetail> {
    return post<ImagingReportDetail>(`/imaging/reports/${id}/detail`, {});
  },
};
