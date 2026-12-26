import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { visitsApi } from '../api/visits';
import { useApi } from './useApi';
import type { PatientVisit } from '../types';

/** 读取患者住院记录，并通过 URL ?visitId= 保持当前选中的住院；缺省选在院 ＞ 最近一次。 */
export function usePatientVisits(patientId: number) {
  const [searchParams, setSearchParams] = useSearchParams();
  const state = useApi(() => visitsApi.list(patientId), [patientId]);
  const visits: PatientVisit[] = state.data ?? [];
  const paramVisitId = searchParams.get('visitId');

  const selected = useMemo(() => {
    if (paramVisitId) {
      const matched = visits.find((v) => String(v.id) === paramVisitId);
      if (matched) return matched;
    }
    return visits.find((v) => v.isActive) || visits[0] || null;
  }, [visits, paramVisitId]);

  function setVisitId(id: number) {
    const next = new URLSearchParams(searchParams);
    next.set('visitId', String(id));
    setSearchParams(next, { replace: true });
  }

  return { ...state, visits, selected, setVisitId };
}

export default usePatientVisits;
