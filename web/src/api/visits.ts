/** 住院记录接口封装 */
import { get, post, put } from './client';
import type { PatientVisit } from '../types';

export interface VisitInput {
  admissionTime?: string;
  dischargeTime?: string | null;
  bedNo?: string;
  ageAtAdmission?: number | null;
  primaryDiagnosis?: string;
  inpatientSerialNo?: string;
}

export const visitsApi = {
  list(patientId: number): Promise<PatientVisit[]> {
    return get<PatientVisit[]>(`/patients/${patientId}/visits`);
  },

  create(patientId: number, dto: VisitInput): Promise<PatientVisit> {
    return post<PatientVisit>(`/patients/${patientId}/visits`, dto);
  },

  update(id: number, dto: VisitInput): Promise<PatientVisit> {
    return put<PatientVisit>(`/visits/${id}`, dto);
  },

  discharge(id: number, dischargeTime?: string): Promise<PatientVisit> {
    return post<PatientVisit>(`/visits/${id}/discharge`, { dischargeTime });
  },

  recall(id: number): Promise<PatientVisit> {
    return post<PatientVisit>(`/visits/${id}/recall`, {});
  },

  reassign(type: 'record' | 'lab' | 'imaging', itemId: number, visitId: number): Promise<unknown> {
    return post<unknown>('/visits/reassign', { type, itemId, visitId });
  },
};
