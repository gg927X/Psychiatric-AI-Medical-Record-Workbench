/**
 * 患者服务。
 * 职责：患者 CRUD，所有读写强制附加 user_id 归属过滤；病历号在用户内唯一。
 */
import { getDb } from '../db/connection.js';
import { AppError, ErrorCode } from '../utils/errors.js';
import { pinyinOfName } from '../utils/pinyin.js';
import { visitService } from './visitService.js';

/**
 * 病情字段映射：对外 camelCase ↔ 库内 snake_case。
 * 这些字段由「新增/编辑患者」录入，并在病历生成、检验分析时注入提示词，
 * 因此必须能随时读回（见 get / getDetail）。
 */
const CLINICAL_FIELDS = [
  ['chiefComplaint', 'chief_complaint'], // 主诉
  ['presentIllness', 'present_illness'], // 现病史
  ['pastHistory', 'past_history'], // 既往病史
  ['currentDiagnosis', 'current_diagnosis'], // 目前诊断
  ['mentalExam', 'mental_exam'], // 精神检查
  ['currentMedication', 'current_medication'], // 目前用药
];

/** 文本归一：去首尾空白，空串存 NULL（便于区分"未填写"） */
function cleanText(value) {
  const s = String(value ?? '').trim();
  return s === '' ? null : s;
}

/** 数据库行 → 对外患者对象（full：含病情字段） */
function toPatient(row) {
  if (!row) return null;
  const patient = {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    medicalRecordNo: row.medical_record_no,
    admissionTime: row.admission_time,
    archived: Boolean(row.archived),
    archivedAt: row.archived_at || null,
    bedNo: row.bed_no || '',
    gender: row.gender || '',
    age: row.age === null || row.age === undefined ? null : Number(row.age),
    inpatientSerialNo: row.inpatient_serial_no || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  for (const [camel, snake] of CLINICAL_FIELDS) {
    patient[camel] = row[snake] || '';
  }
  return patient;
}

/**
 * 列表用精简对象：不返回六段长文本，避免列表接口（含顶栏患者搜索）体积膨胀。
 * @param {object} row
 * @returns {object}
 */
function toPatientBrief(row) {
  const p = toPatient(row);
  return {
    id: p.id,
    userId: p.userId,
    name: p.name,
    medicalRecordNo: p.medicalRecordNo,
    admissionTime: p.admissionTime,
    archived: p.archived,
    archivedAt: p.archivedAt,
    bedNo: p.bedNo,
    gender: p.gender,
    age: p.age,
    currentDiagnosis: p.currentDiagnosis,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

export const patientService = {
  /**
   * 分页查询当前用户的患者列表，支持 keyword（姓名/床号/病历号模糊匹配，及拼音全拼/首字母）。
   * @param {number} userId
   * @param {{ keyword?: string, page?: number, size?: number, archived?: boolean }} [options]
   * @returns {{ list: object[], total: number, page: number, size: number }}
   */
  list(userId, { keyword = '', page = 1, size = 10, archived = false } = {}) {
    const db = getDb();
    const conditions = ['user_id = ?', 'archived = ?'];
    const params = [userId, archived ? 1 : 0];

    const kw = String(keyword || '').trim();
    if (kw) {
      const py = kw.toLowerCase();
      conditions.push(
        '(name LIKE ? OR bed_no LIKE ? OR medical_record_no LIKE ? OR name_initials LIKE ? OR name_pinyin LIKE ?)',
      );
      const like = `%${kw}%`;
      params.push(like, like, like, `${py}%`, `${py}%`);
    }

    const whereSql = `WHERE ${conditions.join(' AND ')}`;
    const total = db.prepare(`SELECT COUNT(*) AS c FROM patients ${whereSql}`).get(...params).c;

    const safePage = Math.max(1, Number(page) || 1);
    const safeSize = Math.min(100, Math.max(1, Number(size) || 10));
    const offset = (safePage - 1) * safeSize;

    const rows = db
      .prepare(`SELECT * FROM patients ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...params, safeSize, offset);

    return { list: rows.map(toPatientBrief), total, page: safePage, size: safeSize };
  },

  /**
   * 获取患者（含归属校验）。
   * @param {number} userId
   * @param {number} patientId
   * @returns {object}
   */
  get(userId, patientId) {
    const row = getDb()
      .prepare('SELECT * FROM patients WHERE id = ? AND user_id = ?')
      .get(patientId, userId);
    if (!row) throw new AppError(ErrorCode.PATIENT_NOT_FOUND, '患者不存在或无权访问', 404);
    return toPatient(row);
  },

  /**
   * 获取患者详情（含统计：报告数、病历数、最近报告时间、住院天数）。
   * @param {number} userId
   * @param {number} patientId
   * @returns {object}
   */
  getDetail(userId, patientId) {
    const patient = this.get(userId, patientId);
    const db = getDb();

    const reportCount = db
      .prepare('SELECT COUNT(*) AS c FROM lab_reports WHERE patient_id = ?')
      .get(patientId).c;
    const recordCount = db
      .prepare('SELECT COUNT(*) AS c FROM medical_records WHERE patient_id = ?')
      .get(patientId).c;
    const lastReport = db
      .prepare('SELECT MAX(report_time) AS t FROM lab_reports WHERE patient_id = ?')
      .get(patientId).t;

    // 住院天数：入院日 00:00 至今日 00:00 的天数差 + 1（至少 1 天）
    let hospitalDays = null;
    const admissionDate = patient.admissionTime ? patient.admissionTime.slice(0, 10) : null;
    if (admissionDate) {
      const start = new Date(`${admissionDate}T00:00:00`);
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      if (!Number.isNaN(start.getTime())) {
        hospitalDays = Math.max(1, Math.floor((today - start) / 86400000) + 1);
      }
    }

    return {
      ...patient,
      visits: visitService.listVisits(userId, patientId),
      stats: {
        reportCount,
        recordCount,
        lastReportTime: lastReport || null,
        hospitalDays,
      },
    };
  },

  /**
   * 新增患者（手工）。
   * @param {number} userId
   * @param {{ name: string, medicalRecordNo: string, admissionTime: string,
   *   chiefComplaint?: string, presentIllness?: string, pastHistory?: string,
   *   currentDiagnosis?: string, mentalExam?: string, currentMedication?: string }} dto
   * @returns {object}
   */
  create(userId, { name, medicalRecordNo, admissionTime, bedNo, gender, age, inpatientSerialNo, ...clinical }) {
    const mrn = String(medicalRecordNo ?? '').trim();
    if (!mrn) {
      throw new AppError(ErrorCode.INVALID_PARAM, '手工新增患者必须填写病历号', 400);
    }
    const db = getDb();
    const dup = db
      .prepare('SELECT id FROM patients WHERE user_id = ? AND medical_record_no = ?')
      .get(userId, mrn);
    if (dup) {
      throw new AppError(ErrorCode.DUPLICATE_RECORD_NO, `病历号「${mrn}」已存在`, 409);
    }

    const columns = [
      'user_id', 'name', 'name_initials', 'name_pinyin', 'medical_record_no', 'admission_time',
      'bed_no', 'gender', 'age', 'inpatient_serial_no',
    ];
    const py = pinyinOfName(name);
    const params = [
      userId, name, py.initials, py.full, mrn, admissionTime,
      cleanText(bedNo), cleanText(gender),
      age === undefined || age === null || age === '' ? null : Number(age),
      cleanText(inpatientSerialNo),
    ];
    for (const [camel, snake] of CLINICAL_FIELDS) {
      columns.push(snake);
      params.push(cleanText(clinical[camel]));
    }

    const info = db
      .prepare(
        `INSERT INTO patients (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      )
      .run(...params);
    const patientId = Number(info.lastInsertRowid);
    // 手工新增患者始终伴随一条首次住院记录（后续可新增多次住院）
    visitService.createVisit(userId, patientId, {
      admissionTime,
      bedNo,
      ageAtAdmission: age === undefined || age === null || age === '' ? null : Number(age),
      inpatientSerialNo,
      primaryDiagnosis: clinical.currentDiagnosis,
      source: 'manual',
    });
    return this.get(userId, patientId);
  },

  /**
   * 更新患者（name / medicalRecordNo / admissionTime 及六个病情字段，仅更新传入的字段）。
   * @param {number} userId
   * @param {number} patientId
   * @param {object} patch
   * @returns {object}
   */
  update(userId, patientId, patch = {}) {
    const existing = this.get(userId, patientId); // 归属校验

    const fields = [];
    const params = [];
    if (patch.name !== undefined) {
      const py = pinyinOfName(patch.name);
      fields.push('name = ?', 'name_initials = ?', 'name_pinyin = ?');
      params.push(patch.name, py.initials, py.full);
    }
    if (patch.medicalRecordNo !== undefined) {
      const mrn = String(patch.medicalRecordNo ?? '').trim();
      if (!mrn) {
        throw new AppError(ErrorCode.INVALID_PARAM, '病历号不能为空', 400);
      }
      // 病历号同一用户内唯一；排除当前患者，允许「原号保持不变」
      const dup = getDb()
        .prepare('SELECT id FROM patients WHERE user_id = ? AND medical_record_no = ? AND id <> ?')
        .get(userId, mrn, patientId);
      if (dup) {
        throw new AppError(
          ErrorCode.DUPLICATE_RECORD_NO,
          `病历号「${mrn}」已存在`,
          409,
        );
      }
      fields.push('medical_record_no = ?');
      params.push(mrn);
    }
    if (patch.admissionTime !== undefined) {
      fields.push('admission_time = ?');
      params.push(patch.admissionTime);
    }
    if (patch.bedNo !== undefined) {
      fields.push('bed_no = ?');
      params.push(cleanText(patch.bedNo));
    }
    if (patch.gender !== undefined) {
      fields.push('gender = ?');
      params.push(cleanText(patch.gender));
    }
    if (patch.age !== undefined) {
      fields.push('age = ?');
      params.push(
        patch.age === null || patch.age === '' || patch.age === undefined ? null : Number(patch.age),
      );
    }
    if (patch.inpatientSerialNo !== undefined) {
      fields.push('inpatient_serial_no = ?');
      params.push(cleanText(patch.inpatientSerialNo));
    }
    for (const [camel, snake] of CLINICAL_FIELDS) {
      if (patch[camel] !== undefined) {
        fields.push(`${snake} = ?`);
        params.push(cleanText(patch[camel]));
      }
    }
    if (fields.length === 0) return existing;

    params.push(patientId, userId);
    getDb()
      .prepare(`UPDATE patients SET ${fields.join(', ')} WHERE id = ? AND user_id = ?`)
      .run(...params);

    // 患者主档编辑（入院时间/床号/年龄/诊疗/住院流水号/目前诊断）同步到当前住院记录，避免两套数据不一致
    const currentVisit = visitService.resolveVisit(userId, patientId);
    if (currentVisit) {
      const visitFields = [];
      const visitParams = [];
      if (patch.admissionTime !== undefined) {
        visitFields.push('admission_time = ?');
        visitParams.push(patch.admissionTime);
      }
      if (patch.bedNo !== undefined) {
        visitFields.push('bed_no = ?');
        visitParams.push(cleanText(patch.bedNo));
      }
      if (patch.age !== undefined) {
        visitFields.push('age_at_admission = ?');
        visitParams.push(patch.age === null || patch.age === '' ? null : Number(patch.age));
      }
      if (patch.inpatientSerialNo !== undefined) {
        visitFields.push('inpatient_serial_no = ?');
        visitParams.push(cleanText(patch.inpatientSerialNo));
      }
      if (patch.currentDiagnosis !== undefined) {
        visitFields.push('primary_diagnosis = ?');
        visitParams.push(cleanText(patch.currentDiagnosis));
      }
      if (visitFields.length > 0) {
        visitParams.push(currentVisit.id);
        getDb()
          .prepare(`UPDATE patient_visits SET ${visitFields.join(', ')}, updated_at = datetime('now','localtime') WHERE id = ?`)
          .run(...visitParams);
        visitService.syncPatientSummary(patientId);
      }
    }
    return this.get(userId, patientId);
  },

  /**
   * 归档患者：保留全部数据，只是从当前患者列表隐藏。
   * @param {number} userId
   * @param {number} patientId
   * @returns {object}
   */
  archive(userId, patientId) {
    this.get(userId, patientId); // 归属校验
    getDb()
      .prepare(
        "UPDATE patients SET archived = 1, archived_at = datetime('now','localtime'), updated_at = datetime('now','localtime') WHERE id = ? AND user_id = ?",
      )
      .run(patientId, userId);
    return this.get(userId, patientId);
  },

  /**
   * 恢复归档患者到当前列表。
   * @param {number} userId
   * @param {number} patientId
   * @returns {object}
   */
  restore(userId, patientId) {
    this.get(userId, patientId); // 归属校验
    getDb()
      .prepare(
        "UPDATE patients SET archived = 0, archived_at = NULL, updated_at = datetime('now','localtime') WHERE id = ? AND user_id = ?",
      )
      .run(patientId, userId);
    return this.get(userId, patientId);
  },

  /**
   * 删除患者（归属校验；级联删除其检验报告/病历）。
   * @param {number} userId
   * @param {number} patientId
   */
  remove(userId, patientId) {
    const info = getDb()
      .prepare('DELETE FROM patients WHERE id = ? AND user_id = ?')
      .run(patientId, userId);
    if (info.changes === 0) {
      throw new AppError(ErrorCode.PATIENT_NOT_FOUND, '患者不存在或无权访问', 404);
    }
  },
};

export default patientService;
