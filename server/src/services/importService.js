/**
 * 病人列表 Excel 导入服务。
 *
 * 解析医院信息系统导出的「病人列表」xlsx/xls：
 *   - 自动跳过标题行，识别表头；
 *   - 导入姓名、床号、性别、年龄、入院时间、诊断、住院流水号；
 *   - 不导入病历号（导入患者可暂为空，后续由用户自行配置）；
 *   - 按姓名匹配已有患者：同名同性别直接更新；同性别仅年龄不同也更新；
 *     同名但性别不同 → 返回冲突，由用户选择导入（姓名后加 2/3…）或跳过；
 *   - 同一文件中重复住院流水号 → 该流水号涉及的所有行报错；
 *   - 空值不覆盖已有值；诊断只比较并替换多个诊断中的第一个（逗号不是分隔符）。
 */
import * as XLSX from 'xlsx';
import { getDb } from '../db/connection.js';
import { AppError, ErrorCode } from '../utils/errors.js';
import { normalizeAdmissionTime } from '../utils/admissionTime.js';
import { pinyinOfName } from '../utils/pinyin.js';
import { visitService } from './visitService.js';

const COLUMN_ALIASES = {
  bedNo: ['床号', '床位', '床位号', '床号床号'],
  name: ['姓名', '患者姓名', '病人姓名', '患者', '名字', 'name'],
  gender: ['性别', '患者性别', '病人性别', 'sex', 'gender'],
  age: ['年龄', '患者年龄', '病人年龄', 'age'],
  admissionTime: ['入院时间', '入院日期', '住院时间', '住院日期', '入院日期时间', 'admissiontime'],
  diagnosis: ['诊断', '主诊断', '初步诊断', '入院诊断', '出院诊断', 'diagnosis'],
  inpatientSerialNo: [
    '住院流水号',
    '住院流水',
    '住院流水号',
    '住院序号',
    '流水号',
    'inpatientserialno',
    'serialno',
  ],
};

const FIELD_LABELS = {
  bedNo: '床号',
  name: '姓名',
  gender: '性别',
  age: '年龄',
  admissionTime: '入院时间',
  diagnosis: '诊断',
  inpatientSerialNo: '住院流水号',
};

const REQUIRED_FIELDS = ['bedNo', 'name', 'gender', 'age', 'admissionTime', 'diagnosis', 'inpatientSerialNo'];
const PREVIEW_LIMIT = 10;

function normalizeHeader(header) {
  return String(header === null || header === undefined ? '' : header)
    .replace(/[\s\u3000]/g, '')
    .replace(/[（）()【】\[\]{}<>《》:：,，.。、/\\|_-]/g, '')
    .toLowerCase();
}

function resolveColumns(headerRow) {
  const headers = (headerRow || []).map(normalizeHeader);
  const result = {};
  for (const [field, aliases] of Object.entries(COLUMN_ALIASES)) {
    const normalizedAliases = aliases.map(normalizeHeader);
    let index = headers.findIndex((h) => h && normalizedAliases.includes(h));
    if (index === -1) {
      index = headers.findIndex(
        (h) => h && normalizedAliases.some((alias) => h.includes(alias)),
      );
    }
    result[field] = index;
  }
  return result;
}

/** 在文件前 10 行中寻找最像表头的一行（医院导出常在第 1 行有标题） */
function findHeaderRow(rows) {
  let bestIndex = 0;
  let bestScore = -1;
  for (let i = 0; i < Math.min(rows.length, 10); i += 1) {
    const cols = resolveColumns(rows[i]);
    const score = Object.values(cols).filter((index) => index >= 0).length;
    if (score > bestScore) {
      bestScore = score;
      bestIndex = i;
    }
  }
  return bestIndex;
}

function cellText(row, index) {
  if (index < 0 || !row) return '';
  const value = row[index];
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function readRows(buffer) {
  let workbook;
  try {
    workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  } catch (err) {
    throw new AppError(
      ErrorCode.FILE_FORMAT_ERROR,
      `文件解析失败：${err?.message || '无法识别的工作簿'}`,
      400,
    );
  }
  const sheetName = workbook.SheetNames && workbook.SheetNames[0];
  if (!sheetName) {
    throw new AppError(ErrorCode.FILE_FORMAT_ERROR, '文件中没有可用的工作表', 400);
  }
  const sheet = workbook.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json(sheet, {
    header: 1,
    defval: '',
    blankrows: false,
    raw: true,
  });
  if (!rows.length) {
    throw new AppError(ErrorCode.FILE_FORMAT_ERROR, '工作表为空', 400);
  }
  return rows;
}

function normalizeGender(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (['男', '男性', 'm', 'male'].includes(raw.toLowerCase())) return '男';
  if (['女', '女性', 'f', 'female'].includes(raw.toLowerCase())) return '女';
  return null;
}

function parseAge(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return { value: null, error: null };
  const match = raw.match(/\d+/);
  if (!match) return { value: null, error: `年龄格式无法识别：「${raw}」` };
  const age = Number(match[0]);
  if (!Number.isInteger(age) || age < 0 || age > 150) {
    return { value: null, error: `年龄超出合理范围：「${raw}」` };
  }
  return { value: age, error: null };
}

function splitDiagnoses(text) {
  return String(text ?? '')
    .split(/[；;\r\n]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function firstDiagnosis(text) {
  return splitDiagnoses(text)[0] || '';
}

/**
 * 已有诊断与新诊断合并：
 *  - 新诊断为空的保持原值；
 *  - 已有诊断为空的写入新诊断的第一段；
 *  - 已有诊断多段时，只替换第一段，其余保留。
 */
function mergeDiagnosis(existingRaw, incomingRaw) {
  const incoming = String(incomingRaw ?? '').trim();
  if (!incoming) return existingRaw || '';
  const incomingFirst = firstDiagnosis(incoming);
  const existing = String(existingRaw ?? '').trim();
  if (!firstDiagnosis(existing)) return incomingFirst;
  const parts = splitDiagnoses(existing);
  if (!parts.length) return incomingFirst;
  if (parts[0] === incomingFirst) return existing;
  parts[0] = incomingFirst;
  return parts.join('；');
}

function rowToPatient(row) {
  return {
    id: row.id,
    user_id: row.user_id,
    name: row.name,
    medical_record_no: row.medical_record_no || '',
    admission_time: row.admission_time,
    bed_no: row.bed_no || '',
    gender: row.gender || '',
    age: row.age === null || row.age === undefined ? null : Number(row.age),
    inpatient_serial_no: row.inpatient_serial_no || '',
    current_diagnosis: row.current_diagnosis || '',
    archived: Boolean(row.archived),
  };
}

function suffixNumber(existingName, baseName) {
  if (!existingName.startsWith(baseName)) return null;
  const rest = existingName.slice(baseName.length);
  if (!/^\d+$/.test(rest)) return null;
  const n = Number(rest);
  return Number.isInteger(n) && n >= 2 ? n : null;
}

function sameGender(existingGender, importedGender) {
  // 导入性别为空或档案性别为空时无法判定冲突，按可直接更新处理
  return !existingGender || !importedGender || existingGender === importedGender;
}

/**
 * 判断一条导入记录应匹配哪个患者，或是否触发同名冲突。
 * 规则：
 *  1. 精确同名且同性别（或性别为空）→ 更新；
 *  2. 精确同名均为不同性别时，查看同名后缀（张三2、张三3…）中是否有同性别 → 更新；
 *  3. 同名家族没有任何同性别患者 → 同名冲突，由用户决定；
 *  4. 同名家族不存在 → 新建。
 */
function resolveMatch(imported, allPatients) {
  const baseName = imported.name;
  const exact = allPatients.filter((patient) => patient.name === baseName);
  const suffixCandidates = allPatients
    .filter((patient) => suffixNumber(patient.name, baseName) !== null)
    .sort((a, b) => suffixNumber(a.name, baseName) - suffixNumber(b.name, baseName));

  const exactSameGender = exact.find((patient) => sameGender(patient.gender, imported.gender));
  if (exactSameGender) return { action: 'update', patient: exactSameGender };

  const suffixSameGender = suffixCandidates.find((patient) =>
    sameGender(patient.gender, imported.gender),
  );
  if (suffixSameGender) return { action: 'update', patient: suffixSameGender };

  const family = [...exact, ...suffixCandidates];
  if (family.length > 0) {
    return { action: 'conflict', candidates: family };
  }
  return { action: 'new' };
}

function nextAvailableName(baseName, allPatients) {
  const names = new Set(allPatients.map((patient) => patient.name));
  for (let n = 2; n < 10000; n += 1) {
    const candidate = `${baseName}${n}`;
    if (!names.has(candidate)) return candidate;
  }
  throw new AppError(ErrorCode.INTERNAL_ERROR, '同名患者编号生成失败', 500);
}

function buildConflict(row, candidates) {
  return {
    row: row.rowNumber,
    imported: {
      name: row.name,
      bedNo: row.bedNo,
      gender: row.gender,
      age: row.age,
      admissionTime: row.admissionTime,
      diagnosis: row.diagnosis,
      inpatientSerialNo: row.serial,
    },
    candidates: candidates.map((patient) => ({
      id: patient.id,
      name: patient.name,
      medicalRecordNo: patient.medical_record_no || '',
      admissionTime: patient.admission_time,
      bedNo: patient.bed_no || '',
      gender: patient.gender || '',
      age: patient.age,
      currentDiagnosis: patient.current_diagnosis || '',
      archived: patient.archived,
    })),
  };
}

function parseDecisionMap(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(String(raw));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    /* invalid JSON → treat as no decisions */
  }
  return null;
}

function pushPreview(preview, item) {
  if (preview.length < PREVIEW_LIMIT) preview.push(item);
}

export const importService = {
  /**
   * 解析并导入病人列表。第一次调用若发现同名冲突，只返回 conflicts，不写库；
   * 用户确认后带 conflictDecisions 再次调用才真正写入。
   *
   * @param {Buffer} buffer
   * @param {string} originalName
   * @param {number} userId
   * @param {object|string|null} conflictDecisions 形如 { "12": "import" | "skip" }
   */
  parseAndImport(buffer, originalName, userId, conflictDecisions = null) {
    if (!buffer || !Buffer.isBuffer(buffer)) {
      throw new AppError(ErrorCode.FILE_FORMAT_ERROR, '未接收到有效文件内容', 400);
    }
    const lowerName = String(originalName || '').toLowerCase();
    if (!lowerName.endsWith('.xlsx') && !lowerName.endsWith('.xls')) {
      throw new AppError(ErrorCode.FILE_FORMAT_ERROR, '仅支持 .xlsx / .xls 格式的文件', 400);
    }

    const rows = readRows(buffer);
    const headerIndex = findHeaderRow(rows);
    const columns = resolveColumns(rows[headerIndex]);
    const missing = REQUIRED_FIELDS.filter((field) => columns[field] < 0).map(
      (field) => FIELD_LABELS[field],
    );
    if (missing.length) {
      throw new AppError(
        ErrorCode.MISSING_COLUMN,
        `缺少必需列：${missing.join('、')}`,
        400,
        { missing },
      );
    }

    const db = getDb();
    const errors = [];
    const preview = [];
    const parsedRows = [];
    const rawSerialCount = new Map();
    let total = 0;

    for (let i = headerIndex + 1; i < rows.length; i += 1) {
      const row = rows[i];
      if (!row || row.every((cell) => cell === null || cell === undefined || String(cell).trim() === '')) {
        continue;
      }
      total += 1;
      const rowNumber = i + 1;
      rawSerialCount.set(
        cellText(row, columns.inpatientSerialNo),
        (rawSerialCount.get(cellText(row, columns.inpatientSerialNo)) || 0) + 1,
      );
      parsedRows.push({ rowNumber, row });
    }

    const validRows = [];
    for (const { rowNumber, row } of parsedRows) {
      const name = cellText(row, columns.name);
      const bedNo = cellText(row, columns.bedNo);
      const rawGender = cellText(row, columns.gender);
      const rawAge = cellText(row, columns.age);
      const rawAdmission = row[columns.admissionTime];
      const diagnosis = cellText(row, columns.diagnosis);
      const serial = cellText(row, columns.inpatientSerialNo);

      if (!name) {
        errors.push({ row: rowNumber, reason: '姓名不能为空', type: 'error' });
        continue;
      }
      if (!serial) {
        errors.push({ row: rowNumber, name, reason: '住院流水号不能为空', type: 'error' });
        continue;
      }
      if ((rawSerialCount.get(serial) || 0) > 1) {
        errors.push({
          row: rowNumber,
          name,
          reason: `住院流水号「${serial}」在文件中重复，整行不导入`,
          type: 'error',
        });
        continue;
      }

      const gender = normalizeGender(rawGender);
      if (gender === null) {
        errors.push({ row: rowNumber, name, reason: `性别格式无法识别：「${rawGender}」`, type: 'error' });
        continue;
      }
      const ageResult = parseAge(rawAge);
      if (ageResult.error) {
        errors.push({ row: rowNumber, name, reason: ageResult.error, type: 'error' });
        continue;
      }

      let admissionTime = '';
      if (rawAdmission !== null && rawAdmission !== undefined && String(rawAdmission).trim() !== '') {
        const normal = normalizeAdmissionTime(rawAdmission);
        if (!normal.value) {
          errors.push({ row: rowNumber, name, reason: normal.error || '入院时间格式无法识别', type: 'error' });
          continue;
        }
        admissionTime = normal.value;
      }

      validRows.push({
        rowNumber,
        name,
        bedNo,
        gender,
        age: ageResult.value,
        admissionTime,
        diagnosis,
        serial,
      });
    }

    const allPatients = db
      .prepare('SELECT * FROM patients WHERE user_id = ? ORDER BY id ASC')
      .all(userId)
      .map(rowToPatient);
    const decisions = parseDecisionMap(conflictDecisions);

    const matches = new Map();
    const conflicts = [];
    for (const parsed of validRows) {
      const match = resolveMatch(parsed, allPatients);
      matches.set(parsed.rowNumber, match);
      if (match.action === 'conflict') {
        conflicts.push(buildConflict(parsed, match.candidates));
      }
    }

    // 存在同名冲突且尚未收到决定：不写入任何数据，回到前端让用户逐人选择
    if (conflicts.length > 0 && !decisions) {
      return {
        needsConfirmation: true,
        conflicts,
        total,
        successCount: 0,
        createdCount: 0,
        updatedCount: 0,
        skippedCount: 0,
        failCount: errors.length,
        errors,
        preview: [],
        strategy: 'name-match',
      };
    }

    let createdCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    let failCount = errors.length;
    let changedCount = 0;
    let newVisitCount = 0;
    let updatedVisitCount = 0;

    const insertPatient = db.prepare(
      `INSERT INTO patients
         (user_id, name, name_initials, name_pinyin, medical_record_no, admission_time, gender)
       VALUES (?, ?, ?, ?, '', ?, ?)`,
    );
    const findVisitBySerial = db.prepare(
      'SELECT * FROM patient_visits WHERE patient_id = ? AND inpatient_serial_no = ?',
    );

    const tx = db.transaction(() => {
      for (const parsed of validRows) {
        const match = matches.get(parsed.rowNumber);
        let action = match.action;
        let decision = null;
        if (action === 'conflict') {
          decision = decisions ? String(decisions[String(parsed.rowNumber)] ?? 'skip') : 'skip';
          if (decision === 'import') action = 'conflict-import';
          else action = 'conflict-skip';
        }

        if (action === 'conflict-skip') {
          skippedCount += 1;
          errors.push({
            row: parsed.rowNumber,
            name: parsed.name,
            reason: '同名患者可能存在冲突，用户选择跳过',
            type: 'skipped',
          });
          pushPreview(preview, {
            row: parsed.rowNumber,
            name: parsed.name,
            medicalRecordNo: '',
            admissionTime: parsed.admissionTime,
            status: 'skip',
          });
          continue;
        }

        try {
          if (action === 'new' || action === 'conflict-import') {
            if (!parsed.admissionTime) {
              failCount += 1;
              errors.push({ row: parsed.rowNumber, name: parsed.name, reason: '入院时间不能为空', type: 'error' });
              continue;
            }
            const finalName =
              action === 'conflict-import' ? nextAvailableName(parsed.name, allPatients) : parsed.name;
            const py = pinyinOfName(finalName);
            const info = insertPatient.run(
              userId,
              finalName,
              py.initials,
              py.full,
              parsed.admissionTime,
              parsed.gender || null,
            );
            const patientId = Number(info.lastInsertRowid);
            visitService.createVisit(userId, patientId, {
              admissionTime: parsed.admissionTime,
              bedNo: parsed.bedNo,
              ageAtAdmission: parsed.age,
              inpatientSerialNo: parsed.serial,
              primaryDiagnosis: firstDiagnosis(parsed.diagnosis),
              source: 'import',
            });
            allPatients.push({
              id: patientId,
              user_id: userId,
              name: finalName,
              medical_record_no: '',
              admission_time: parsed.admissionTime,
              bed_no: parsed.bedNo,
              gender: parsed.gender,
              age: parsed.age,
              inpatient_serial_no: parsed.serial,
              current_diagnosis: firstDiagnosis(parsed.diagnosis),
              archived: false,
            });
            createdCount += 1;
            newVisitCount += 1;
            changedCount += 1;
            pushPreview(preview, {
              row: parsed.rowNumber,
              name: finalName,
              medicalRecordNo: '',
              admissionTime: parsed.admissionTime,
              status: 'new',
            });
            continue;
          }

          if (action === 'update' && match.patient) {
            const existing = match.patient;
            const existingVisit = findVisitBySerial.get(existing.id, parsed.serial);
            if (existingVisit) {
              const patch = {};
              if (parsed.bedNo && parsed.bedNo !== (existingVisit.bed_no || '')) patch.bedNo = parsed.bedNo;
              if (parsed.age !== null && parsed.age !== existingVisit.age_at_admission) patch.ageAtAdmission = parsed.age;
              if (parsed.admissionTime && parsed.admissionTime !== existingVisit.admission_time) {
                patch.admissionTime = parsed.admissionTime;
              }
              if (parsed.diagnosis) {
                const merged = mergeDiagnosis(existingVisit.primary_diagnosis, parsed.diagnosis);
                if (merged !== (existingVisit.primary_diagnosis || '')) patch.primaryDiagnosis = merged;
              }
              if (Object.keys(patch).length > 0) {
                visitService.updateVisit(userId, existingVisit.id, patch);
                changedCount += 1;
              }
              updatedVisitCount += 1;
            } else {
              if (!parsed.admissionTime) {
                failCount += 1;
                errors.push({ row: parsed.rowNumber, name: parsed.name, reason: '新住院记录的入院时间不能为空', type: 'error' });
                continue;
              }
              visitService.createVisit(userId, existing.id, {
                admissionTime: parsed.admissionTime,
                bedNo: parsed.bedNo,
                ageAtAdmission: parsed.age,
                inpatientSerialNo: parsed.serial,
                primaryDiagnosis:
                  firstDiagnosis(parsed.diagnosis) || existing.current_diagnosis || '',
                source: 'import',
              });
              newVisitCount += 1;
              changedCount += 1;
            }
            if (parsed.gender && !existing.gender) {
              db.prepare('UPDATE patients SET gender = ? WHERE id = ?').run(parsed.gender, existing.id);
              existing.gender = parsed.gender;
            }
            updatedCount += 1;
            pushPreview(preview, {
              row: parsed.rowNumber,
              name: existing.name,
              medicalRecordNo: existing.medical_record_no,
              admissionTime: parsed.admissionTime || existing.admission_time,
              status: 'overwrite',
            });
            continue;
          }

          // 理论上不会到这里；保守计为失败，避免静默丢行
          failCount += 1;
          errors.push({ row: parsed.rowNumber, name: parsed.name, reason: '患者匹配失败', type: 'error' });
        } catch (err) {
          failCount += 1;
          errors.push({
            row: parsed.rowNumber,
            name: parsed.name,
            reason: `写入失败：${err?.message || err}`,
            type: 'error',
          });
        }
      }
    });
    tx();

    return {
      needsConfirmation: false,
      conflicts: [],
      total,
      successCount: createdCount + updatedCount,
      createdCount,
      updatedCount,
      changedCount,
      newVisitCount,
      updatedVisitCount,
      skippedCount,
      failCount,
      errors,
      preview,
      strategy: 'name-match',
    };
  },
};

export default importService;
