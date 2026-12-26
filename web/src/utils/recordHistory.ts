/**
 * 历史病历的展示辅助：
 *  - recordSequenceLabel：有 seqNo/recordDate 时拼出「编号 3 · 2026-11-27」；
 *  - groupRecordHistory：同 batchId 的连续记录聚成一组（后端按时间倒序返回，同批次天然连续）。
 */
import type { MedicalRecordBrief } from '../types';

/** 入院记录·现病史改写保存后的 templateVersion 前缀 */
export const PRESENT_ILLNESS_REWRITE_PREFIX = '现病史改写';

/** 是否为「入院记录生成」保存的现病史改写记录（与日常病历区分展示） */
export function isPresentIllnessRewriteRecord(
  record: Pick<MedicalRecordBrief, 'templateVersion'>,
): boolean {
  return String(record.templateVersion ?? '').startsWith(PRESENT_ILLNESS_REWRITE_PREFIX);
}

/** 单条历史记录的「编号 + 日期」标签；两者都为空返回空串（页面按无标签展示） */
export function recordSequenceLabel(record: Pick<MedicalRecordBrief, 'seqNo' | 'recordDate'>): string {
  const seq = typeof record.seqNo === 'number' ? record.seqNo : null;
  const date = record.recordDate ? record.recordDate : '';
  if (seq !== null && date) return `编号 ${seq} · ${date}`;
  if (seq !== null) return `编号 ${seq}`;
  return date;
}

export interface RecordHistoryGroup {
  /** React key */
  key: string;
  /** 批次 id；单份记录为 null（不分组） */
  batchId: string | null;
  records: MedicalRecordBrief[];
}

/** 把历史列表按 batchId 分组：只有 batchId 相同且连续的记录才归到一组，单份记录各自成组 */
export function groupRecordHistory(records: MedicalRecordBrief[]): RecordHistoryGroup[] {
  const groups: RecordHistoryGroup[] = [];
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    const batchId = record.batchId ? record.batchId : null;
    const last = groups.length > 0 ? groups[groups.length - 1] : null;
    if (batchId && last && last.batchId === batchId) {
      last.records.push(record);
    } else {
      groups.push({
        key: batchId ? `batch-${batchId}-${record.id}` : `single-${record.id}`,
        batchId,
        records: [record],
      });
    }
  }
  // 列表整体是时间倒序，同批次内部按编号升序展示（编号 1 → N 更符合阅读习惯）
  for (const group of groups) {
    if (!group.batchId) continue;
    group.records.sort((a, b) => {
      const sa = typeof a.seqNo === 'number' ? a.seqNo : 0;
      const sb = typeof b.seqNo === 'number' ? b.seqNo : 0;
      return sa - sb;
    });
  }
  return groups;
}
