/**
 * 住院记录服务：同一患者可多次住院。
 * 患者身份由 patients.id / 病历号稳定标识；一次住院由 patient_visits.id / 住院流水号标识。
 * 约束：同一患者同一时间只保留一个「在院」记录（discharge_time IS NULL 最多一条）。
 */
import { getDb } from '../db/connection.js';
import { AppError, ErrorCode } from '../utils/errors.js';
import { now, parseDateTime } from '../utils/datetime.js';
import { normalizeAdmissionTime } from '../utils/admissionTime.js';

function getPatientRow(userId, patientId) {
  const row = getDb().prepare('SELECT * FROM patients WHERE id = ? AND user_id = ?').get(patientId, userId);
  if (!row) throw new AppError(ErrorCode.PATIENT_NOT_FOUND, '患者不存在或无权访问', 404);
  return row;
}

function getVisitRow(userId, visitId) {
  const row = getDb()
    .prepare(
      `SELECT v.* FROM patient_visits v
       JOIN patients p ON p.id = v.patient_id
       WHERE v.id = ? AND p.user_id = ?`,
    )
    .get(visitId, userId);
  if (!row) throw new AppError(ErrorCode.INVALID_PARAM, '住院记录不存在或无权访问', 404);
  return row;
}

function toVisit(row) {
  return {
    id: row.id,
    patientId: row.patient_id,
    inpatientSerialNo: row.inpatient_serial_no || '',
    admissionTime: row.admission_time,
    dischargeTime: row.discharge_time || null,
    bedNo: row.bed_no || '',
    ageAtAdmission: row.age_at_admission === null || row.age_at_admission === undefined ? null : Number(row.age_at_admission),
    primaryDiagnosis: row.primary_diagnosis || '',
    isActive: !row.discharge_time,
    source: row.source || 'manual',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseVisitDischarge(value, admissionTime) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const parsed = parseDateTime(value);
  if (!parsed) throw new AppError(ErrorCode.INVALID_PARAM, '出院时间格式无法识别', 400);
  if (parsed < admissionTime) {
    throw new AppError(ErrorCode.INVALID_PARAM, '出院时间不能早于入院时间', 400);
  }
  return parsed;
}

function normalizeAge(value) {
  if (value === undefined || value === null || value === '') return null;
  const age = Number(value);
  if (!Number.isInteger(age) || age < 0 || age > 150) {
    throw new AppError(ErrorCode.INVALID_PARAM, '年龄必须为 0-150 的整数', 400);
  }
  return age;
}

function cleanText(value) {
  const s = String(value ?? '').trim();
  return s === '' ? null : s;
}

/**
 * 同一患者只保留一个在院记录：
 * 若出现多条 discharge_time 为空，保留入院时间最晚的一条，其余按「下一次住院入院时间」自动补出院时间。
 */
function reconcileActiveVisits(patientId) {
  const db = getDb();
  const visits = db
    .prepare('SELECT id, admission_time, discharge_time FROM patient_visits WHERE patient_id = ? ORDER BY admission_time ASC, id ASC')
    .all(patientId);
  const active = visits.filter((v) => !v.discharge_time);
  if (active.length <= 1) return;

  const keep = active[active.length - 1];
  const update = db.prepare('UPDATE patient_visits SET discharge_time = ? WHERE id = ?');
  for (let i = 0; i < active.length - 1; i += 1) {
    const v = active[i];
    let end = null;
    for (const next of visits) {
      if (next.admission_time > v.admission_time || (next.admission_time === v.admission_time && next.id > v.id)) {
        end = next.admission_time;
        break;
      }
    }
    if (!end || end <= v.admission_time) end = keep.admission_time || now();
    if (end <= v.admission_time) end = now();
    update.run(end, v.id);
  }
}

/** 将患者表的汇总字段同步为当前在院记录（没有在院则最近一次住院），兼容现有列表/病历生成读取 */
function syncPatientSummary(patientId) {
  const visit = getDb()
    .prepare(
      `SELECT * FROM patient_visits WHERE patient_id = ?
       ORDER BY (discharge_time IS NULL) DESC, admission_time DESC, id DESC LIMIT 1`,
    )
    .get(patientId);
  if (!visit) return;
  getDb()
    .prepare(
      `UPDATE patients SET admission_time = ?, bed_no = ?, age = ?, inpatient_serial_no = ?, current_diagnosis = ?
       WHERE id = ?`,
    )
    .run(
      visit.admission_time,
      visit.bed_no || null,
      visit.age_at_admission,
      visit.inpatient_serial_no || null,
      visit.primary_diagnosis || null,
      patientId,
    );
}

function normalizeAdmission(raw) {
  const { value, error } = normalizeAdmissionTime(raw);
  if (error || !value) throw new AppError(ErrorCode.INVALID_PARAM, error || '入院时间不能为空', 400);
  return value;
}

function assertSerialUnique(patientId, serial, excludeId = 0) {
  if (!serial) return;
  const dup = getDb()
    .prepare('SELECT id FROM patient_visits WHERE patient_id = ? AND inpatient_serial_no = ? AND id <> ?')
    .get(patientId, serial, excludeId);
  if (dup) {
    throw new AppError(ErrorCode.INVALID_PARAM, `该患者的住院流水号「${serial}」已存在`, 409);
  }
}

export const visitService = {
  listVisits(userId, patientId) {
    getPatientRow(userId, patientId);
    const rows = getDb()
      .prepare(
        `SELECT v.*,
           (SELECT COUNT(*) FROM medical_records r WHERE r.visit_id = v.id) AS record_count,
           (SELECT COUNT(*) FROM lab_reports l WHERE l.visit_id = v.id) AS lab_count,
           (SELECT COUNT(*) FROM imaging_reports i WHERE i.visit_id = v.id) AS imaging_count
         FROM patient_visits v
         WHERE v.patient_id = ? AND v.user_id = ?
         ORDER BY (v.discharge_time IS NULL) DESC, v.admission_time DESC, v.id DESC`,
      )
      .all(patientId, userId);
    return rows.map((row) => ({
      ...toVisit(row),
      recordCount: Number(row.record_count) || 0,
      labCount: Number(row.lab_count) || 0,
      imagingCount: Number(row.imaging_count) || 0,
    }));
  },

  /** 取某患者指定住院；未指定时默认「在院 ＞ 最近一次住院」。 */
  resolveVisit(userId, patientId, visitId = null) {
    getPatientRow(userId, patientId);
    if (visitId !== null && visitId !== undefined && visitId !== '') {
      const row = getDb()
        .prepare('SELECT * FROM patient_visits WHERE id = ? AND patient_id = ? AND user_id = ?')
        .get(Number(visitId), patientId, userId);
      if (!row) throw new AppError(ErrorCode.INVALID_PARAM, '住院记录不存在或不属于该患者', 404);
      return toVisit(row);
    }
    const row = getDb()
      .prepare(
        `SELECT * FROM patient_visits WHERE patient_id = ? AND user_id = ?
         ORDER BY (discharge_time IS NULL) DESC, admission_time DESC, id DESC LIMIT 1`,
      )
      .get(patientId, userId);
    return row ? toVisit(row) : null;
  },

  /** 供业务服务使用：返回合法 visit id；未指定时使用默认住院；无住院记录返回 null。 */
  resolveVisitId(userId, patientId, visitId = null) {
    const visit = this.resolveVisit(userId, patientId, visitId);
    return visit ? visit.id : null;
  },

  createVisit(userId, patientId, dto = {}) {
    getPatientRow(userId, patientId);
    const admissionTime = normalizeAdmission(dto.admissionTime);
    const dischargeTime = parseVisitDischarge(dto.dischargeTime, admissionTime);
    const serial = cleanText(dto.inpatientSerialNo);
    assertSerialUnique(patientId, serial);
    const info = getDb()
      .prepare(
        `INSERT INTO patient_visits
           (patient_id, user_id, inpatient_serial_no, admission_time, discharge_time, bed_no,
            age_at_admission, primary_diagnosis, source, source_batch_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        patientId,
        userId,
        serial,
        admissionTime,
        dischargeTime,
        cleanText(dto.bedNo),
        normalizeAge(dto.ageAtAdmission),
        cleanText(dto.primaryDiagnosis),
        cleanText(dto.source) || 'manual',
        cleanText(dto.sourceBatchId),
      );
    reconcileActiveVisits(patientId);
    syncPatientSummary(patientId);
    return toVisit(getDb().prepare('SELECT * FROM patient_visits WHERE id = ?').get(Number(info.lastInsertRowid)));
  },

  updateVisit(userId, visitId, patch = {}) {
    const existing = getVisitRow(userId, visitId);
    const fields = [];
    const params = [];
    let nextAdmission = existing.admission_time;

    if (patch.admissionTime !== undefined) {
      nextAdmission = normalizeAdmission(patch.admissionTime);
      fields.push('admission_time = ?');
      params.push(nextAdmission);
    }
    if (patch.dischargeTime !== undefined) {
      const value = parseVisitDischarge(patch.dischargeTime, nextAdmission);
      fields.push('discharge_time = ?');
      params.push(value);
    }
    if (patch.bedNo !== undefined) {
      fields.push('bed_no = ?');
      params.push(cleanText(patch.bedNo));
    }
    if (patch.ageAtAdmission !== undefined) {
      fields.push('age_at_admission = ?');
      params.push(normalizeAge(patch.ageAtAdmission));
    }
    if (patch.primaryDiagnosis !== undefined) {
      fields.push('primary_diagnosis = ?');
      params.push(cleanText(patch.primaryDiagnosis));
    }
    if (patch.inpatientSerialNo !== undefined) {
      const serial = cleanText(patch.inpatientSerialNo);
      assertSerialUnique(existing.patient_id, serial, visitId);
      fields.push('inpatient_serial_no = ?');
      params.push(serial);
    }
    if (fields.length === 0) return toVisit(existing);
    fields.push("updated_at = datetime('now','localtime')");
    params.push(visitId);
    getDb().prepare(`UPDATE patient_visits SET ${fields.join(', ')} WHERE id = ?`).run(...params);
    reconcileActiveVisits(existing.patient_id);
    syncPatientSummary(existing.patient_id);
    return toVisit(getVisitRow(userId, visitId));
  },

  dischargeVisit(userId, visitId, dischargeTime = null) {
    const existing = getVisitRow(userId, visitId);
    const value = parseVisitDischarge(dischargeTime || now(), existing.admission_time);
    getDb()
      .prepare("UPDATE patient_visits SET discharge_time = ?, updated_at = datetime('now','localtime') WHERE id = ?")
      .run(value, visitId);
    syncPatientSummary(existing.patient_id);
    return toVisit(getVisitRow(userId, visitId));
  },

  /** 召回出院：把已出院记录恢复为在院。同一患者已有其他在院记录时禁止召回，避免同时两个在院。 */
  recallVisit(userId, visitId) {
    const existing = getVisitRow(userId, visitId);
    if (!existing.discharge_time) return toVisit(existing);
    const otherActive = getDb()
      .prepare('SELECT id, admission_time FROM patient_visits WHERE patient_id = ? AND discharge_time IS NULL AND id <> ? LIMIT 1')
      .get(existing.patient_id, visitId);
    if (otherActive) {
      throw new AppError(
        ErrorCode.INVALID_PARAM,
        '该患者当前已有在院记录，请先办理当前在院记录出院后再召回该记录',
        409,
      );
    }
    getDb()
      .prepare("UPDATE patient_visits SET discharge_time = NULL, updated_at = datetime('now','localtime') WHERE id = ?")
      .run(visitId);
    reconcileActiveVisits(existing.patient_id);
    syncPatientSummary(existing.patient_id);
    return toVisit(getVisitRow(userId, visitId));
  },

  /** 手工调整业务数据的住院归属。type: record | lab | imaging */
  reassign(userId, type, itemId, visitId) {
    const map = {
      record: { table: 'medical_records', label: '病历' },
      lab: { table: 'lab_reports', label: '检验报告' },
      imaging: { table: 'imaging_reports', label: '检查报告' },
    };
    const target = map[type];
    if (!target) throw new AppError(ErrorCode.INVALID_PARAM, '不支持的归属类型', 400);
    const item = getDb()
      .prepare(
        `SELECT t.id, t.patient_id, t.visit_id FROM ${target.table} t
         JOIN patients p ON p.id = t.patient_id WHERE t.id = ? AND p.user_id = ?`,
      )
      .get(itemId, userId);
    if (!item) throw new AppError(ErrorCode.INVALID_PARAM, `${target.label}不存在或无权访问`, 404);
    const visit = getDb()
      .prepare('SELECT id FROM patient_visits WHERE id = ? AND patient_id = ? AND user_id = ?')
      .get(visitId, item.patient_id, userId);
    if (!visit) throw new AppError(ErrorCode.INVALID_PARAM, '目标住院记录不存在或不属于该患者', 400);
    getDb()
      .prepare(`UPDATE ${target.table} SET visit_id = ? WHERE id = ?`)
      .run(visitId, itemId);
    return { id: itemId, visitId };
  },

  syncPatientSummary,
};

export default visitService;
