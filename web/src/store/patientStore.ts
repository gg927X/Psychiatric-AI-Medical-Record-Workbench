/**
 * 「当前目标患者」全局状态（Zustand + localStorage 持久化）。
 *
 * 用途：顶栏常驻一条患者选择栏，用户切换左侧栏目时始终能看到当前正在处理的患者，
 *       不必每次都从患者列表重新进入；刷新页面后仍保留上次选择。
 *
 * 说明：
 *  - 只持久化展示所需的最小字段（id / 姓名 / 病历号 / 入院时间），不缓存业务数据；
 *    需要最新数据时由页面按 id 自行请求，避免状态与库不同步。
 *  - `CurrentPatient` 是 `PatientDetail` 的结构子集，详情页/病历页原有的
 *    `setCurrent(patient)` 调用无需改动。
 */
import { create } from 'zustand';

export interface CurrentPatient {
  id: number;
  name: string;
  medicalRecordNo: string;
  admissionTime?: string;
}

const STORAGE_KEY = 'psy.currentPatient';

/** 读取持久化的当前患者（容错：数据损坏或 localStorage 被禁用时返回 null） */
function loadCurrent(): CurrentPatient | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CurrentPatient>;
    if (parsed && typeof parsed.id === 'number' && typeof parsed.name === 'string') {
      return {
        id: parsed.id,
        name: parsed.name,
        medicalRecordNo: String(parsed.medicalRecordNo || ''),
        admissionTime: parsed.admissionTime,
      };
    }
    return null;
  } catch {
    return null;
  }
}

/** 写入/清除持久化（容错：隐私模式下 localStorage 可能抛错） */
function persist(next: CurrentPatient | null) {
  try {
    if (next) {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          id: next.id,
          name: next.name,
          medicalRecordNo: next.medicalRecordNo,
          admissionTime: next.admissionTime,
        }),
      );
    } else {
      localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    /* 存储失败时退化为仅内存状态 */
  }
}

interface PatientState {
  /** 当前目标患者；null 表示未选择 */
  current: CurrentPatient | null;
  /** 设置当前患者（传 null 等价于清除） */
  setCurrent: (patient: CurrentPatient | null) => void;
  /** 清除当前患者 */
  clear: () => void;
}

export const usePatientStore = create<PatientState>((set) => ({
  current: loadCurrent(),

  setCurrent: (patient) => {
    persist(patient);
    set({ current: patient });
  },

  clear: () => {
    persist(null);
    set({ current: null });
  },
}));

export default usePatientStore;
