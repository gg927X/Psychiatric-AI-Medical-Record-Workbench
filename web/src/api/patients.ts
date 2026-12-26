/** 患者与 Excel 导入接口封装 */
import { del, get, post, put, upload } from './client';
import type { ImportConflictDecisions, ImportResult, Paginated, Patient, PatientClinicalPayload, PatientDetail } from '../types';

export interface PatientListQuery {
  keyword?: string;
  page?: number;
  size?: number;
  /** true = 查询已归档患者；默认查询当前患者 */
  archived?: boolean;
}

/** 新建患者入参：身份信息必填，病情资料可选（建档后仍可补充） */
export interface CreatePatientDto extends PatientClinicalPayload {
  name: string;
  medicalRecordNo: string;
  admissionTime: string;
}

/** 更新患者入参：姓名 / 病历号 / 入院时间 + 六项病情资料，均可选 */
export interface UpdatePatientDto extends PatientClinicalPayload {
  name?: string;
  medicalRecordNo?: string;
  admissionTime?: string;
}

export const patientsApi = {
  list(query: PatientListQuery = {}): Promise<Paginated<Patient>> {
    return get<Paginated<Patient>>('/patients', {
      keyword: query.keyword ?? '',
      page: query.page ?? 1,
      size: query.size ?? 10,
      archived: query.archived ? 1 : 0,
    });
  },

  detail(id: number): Promise<PatientDetail> {
    return get<PatientDetail>(`/patients/${id}`);
  },

  create(dto: CreatePatientDto): Promise<Patient> {
    return post<Patient>('/patients', dto);
  },

  update(id: number, dto: UpdatePatientDto): Promise<Patient> {
    return put<Patient>(`/patients/${id}`, dto);
  },

  remove(id: number): Promise<null> {
    return del<null>(`/patients/${id}`);
  },

  /** 归档患者：保留病历/检验数据，仅从当前患者列表隐藏 */
  archive(id: number): Promise<Patient> {
    return post<Patient>(`/patients/${id}/archive`);
  },

  /** 恢复已归档患者到当前列表 */
  restore(id: number): Promise<Patient> {
    return post<Patient>(`/patients/${id}/restore`);
  },

  /** 病人列表导入（xlsx/xls）；同名冲突时先返回 conflicts，用户选择后带 decisions 再提交 */
  importExcel(
    file: File,
    conflictDecisions?: ImportConflictDecisions,
  ): Promise<ImportResult> {
    const form = new FormData();
    form.append('file', file);
    if (conflictDecisions) {
      form.append('conflictDecisions', JSON.stringify(conflictDecisions));
    }
    return upload<ImportResult>('/patients/import', form);
  },
};
