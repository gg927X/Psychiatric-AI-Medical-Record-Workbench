/**
 * 影像 AI 分析测试（T04）。
 * 覆盖：Mock 模式下单份解读/综合评估返回结构化结果（五板块齐全）、coverage 与库内真实值一致、
 *       归档落 result_json、历史查询 type 枚举已扩展（R7）、
 *       以及**合规硬约束**：归档的 prompt 里检索不到患者姓名与病历号。
 *
 * 说明：非 Mock 轮次没有 API Key，两个接口都应以 6001 失败——本套件据 LLM_MOCK 分别断言。
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { ApiClient, LLM_MOCK, createPatient, randomMrn, resolveDbPath } from './helpers.mjs';

/** 测试患者姓名（用于断言 prompt 里绝不出现） */
const PATIENT_NAME = '张三';
/** 该报告正文（虚构） */
const FINDING = '双肺纹理增多，双肺下叶见少许斑片状模糊影，边界欠清。';
const IMPRESSION = '双肺下叶少许炎症；建议结合临床，必要时复查。';

/**
 * 直接插入一份「已取到正文」的影像报告（构造前置状态）。
 * @param {number} patientId
 * @param {{rowKey:string, examDate:string, examType?:string, bodyPart?:string}} over
 * @returns {number}
 */
function insertReport(patientId, over) {
  const db = new Database(resolveDbPath());
  try {
    db.pragma('foreign_keys = ON');
    const info = db
      .prepare(
        `INSERT INTO imaging_reports
           (patient_id, row_key, requisition_id, exam_date, exam_type, body_part, exam_method, exam_dept,
            hospital_name, report_title, finding, impression, detail_status, detail_fetched_at, fetched_at,
            source_url, raw_payload)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ok', datetime('now','localtime'),
                 datetime('now','localtime'), ?, '{}')`,
      )
      .run(
        patientId,
        over.rowKey,
        `TEST${over.examDate.replace(/-/g, '')}0001`,
        over.examDate,
        over.examType ?? 'CT',
        over.bodyPart ?? '胸部',
        '平扫',
        '放射科',
        '院内医院',
        '胸部CT平扫',
        FINDING,
        IMPRESSION,
        'http://127.0.0.1:9/ViewPDF.aspx?requisitionid=TEST',
      );
    return Number(info.lastInsertRowid);
  } finally {
    db.close();
  }
}

/** 读取归档的 prompt（用于合规断言） */
function readPrompt(analysisId) {
  const db = new Database(resolveDbPath());
  try {
    const row = db.prepare('SELECT prompt, result_json FROM ai_analyses WHERE id = ?').get(analysisId);
    return row || { prompt: '', result_json: null };
  } finally {
    db.close();
  }
}

describe('影像 AI 分析 /api/analyses/imaging-*', () => {
  /** @type {ApiClient} */
  let admin;
  /** @type {object} */
  let patient;
  /** @type {number[]} */
  let reportIds;

  before(async () => {
    admin = new ApiClient();
    assert.equal((await admin.login()).code, 0, 'admin 登录失败');
    patient = await createPatient(admin, {
      name: PATIENT_NAME,
      medicalRecordNo: randomMrn('AIM'),
      admissionTime: '2026-09-15 09:00:00',
    });
    const first = insertReport(patient.id, { rowKey: 'meta:aitest000000001', examDate: '2026-09-09' });
    const second = insertReport(patient.id, {
      rowKey: 'meta:aitest000000002',
      examDate: '2026-09-05',
      examType: 'MR',
      bodyPart: '头颅',
    });
    reportIds = [first, second];
  });

  it('A01 单份解读：Mock 模式下返回五大板块齐全的结构化结果', async (t) => {
    if (!LLM_MOCK) {
      const res = await admin.post('/api/analyses/imaging-interpret', {
        patientId: patient.id,
        reportId: reportIds[0],
      });
      assert.equal(res.code, 6001, `非 Mock 且无 Key 应返回 6001，实际 ${res.code}`);
      t.diagnostic('跳过结构化断言：当前 LLM_MOCK=0 且未配置 Key（6001 已断言）。');
      return;
    }

    const res = await admin.post('/api/analyses/imaging-interpret', {
      patientId: patient.id,
      reportId: reportIds[0],
    });
    assert.equal(res.code, 0, `解读失败：${res.code} ${res.message}`);
    assert.equal(res.data.analysisType, 'imaging_interpret');
    assert.equal(res.data.mode, 'single');
    assert.deepEqual(res.data.reportIds, [reportIds[0]]);
    assert.equal(res.data.parseWarning, null, `结构化解析不应告警：${res.data.parseWarning}`);
    assert.equal(res.data.schemaVersion, '1.0');
    assert.equal(res.data.mock, true);

    const result = res.data.result;
    assert.ok(result, 'result 不应为 null');
    assert.ok(result.headline && result.headline.length <= 120, 'headline 应存在且 ≤120 字');
    assert.ok(Array.isArray(result.keyFindings) && result.keyFindings.length >= 1, 'keyFindings 至少 1 条');
    assert.ok(Array.isArray(result.psychiatricRelevance), 'psychiatricRelevance 必须是数组');
    assert.ok(Array.isArray(result.suggestedExams), 'suggestedExams 必须是数组');
    assert.ok(result.followUpPlan && typeof result.followUpPlan === 'object', 'followUpPlan 必须存在');
    assert.ok(Array.isArray(result.riskAlerts), 'riskAlerts 必须是数组');
    assert.ok(Array.isArray(result.limitations) && result.limitations.length >= 1, 'limitations 至少 1 条');
    assert.equal(result.coverage, null, 'single 模式 coverage 必须为 null');
    assert.match(result.disclaimer, /AI 模拟分析，需具备资质的医师审核确认/, '必须带合规免责句');
  });

  it('A02 单份解读：归档落 result_json，且 prompt 不含姓名与病历号', async (t) => {
    if (!LLM_MOCK) {
      t.diagnostic('跳过：非 Mock 轮次无 Key，未产生归档。');
      return;
    }
    const res = await admin.post('/api/analyses/imaging-interpret', {
      patientId: patient.id,
      reportId: reportIds[0],
    });
    assert.equal(res.code, 0, `解读失败：${res.message}`);

    const archived = readPrompt(res.data.analysisId);
    assert.ok(archived.result_json, 'result_json 应落库（结构化结果）');
    const parsedJson = JSON.parse(archived.result_json);
    assert.equal(parsedJson.mode, 'single');

    // 合规硬约束（PRD §10.4 C3/C4）
    assert.equal(archived.prompt.includes(PATIENT_NAME), false, 'prompt 中不得出现患者姓名');
    assert.equal(
      archived.prompt.includes(patient.medicalRecordNo),
      false,
      'prompt 中不得出现病历号',
    );
    // 注意：模板里有一句「不得复述…入院时间」的约束说明，所以不能断言 prompt 不含「入院」二字，
    // 只能断言**入院时间的具体值**没有被送进去。
    assert.equal(
      archived.prompt.includes(patient.admissionTime),
      false,
      `prompt 中不得出现入院时间（${patient.admissionTime}）`,
    );
    assert.equal(archived.prompt.includes('院内医院'), false, 'prompt 中不得出现医院名称');
  });

  it('A03 综合评估：coverage 与库内真实值一致、reportDigest 与纳入顺序一致', async (t) => {
    if (!LLM_MOCK) {
      const res = await admin.post('/api/analyses/imaging-summary', {
        patientId: patient.id,
        reportIds,
      });
      assert.equal(res.code, 6001, `非 Mock 且无 Key 应返回 6001，实际 ${res.code}`);
      t.diagnostic('跳过结构化断言：当前 LLM_MOCK=0 且未配置 Key（6001 已断言）。');
      return;
    }

    const res = await admin.post('/api/analyses/imaging-summary', {
      patientId: patient.id,
      reportIds,
    });
    assert.equal(res.code, 0, `综合评估失败：${res.code} ${res.message}`);
    assert.equal(res.data.analysisType, 'imaging_summary');
    assert.equal(res.data.mode, 'comprehensive');

    const result = res.data.result;
    assert.ok(result, 'result 不应为 null');
    assert.ok(result.coverage, 'comprehensive 必须带 coverage');
    assert.equal(result.coverage.consideredReportCount, reportIds.length);
    assert.ok(
      result.coverage.totalReportCount >= result.coverage.consideredReportCount,
      'totalReportCount 不应小于纳入数',
    );

    // 纳入顺序：按检查日期倒序（2026-09-09 在前）
    assert.equal(result.reportDigest.length, reportIds.length);
    assert.deepEqual(
      result.reportDigest.map((d) => d.reportId),
      [reportIds[0], reportIds[1]],
      'reportDigest 的 reportId 必须与本次纳入顺序一致（服务端强制覆盖）',
    );
    assert.equal(result.reportDigest[0].examDate, '2026-09-09');
    assert.equal(result.reportDigest[1].examDate, '2026-09-05');
    assert.match(result.disclaimer, /医师审核确认/);
  });

  it('A04 综合评估：prompt 不含姓名/病历号，且含「未提供」声明（当存在未纳入项时）', async (t) => {
    if (!LLM_MOCK) {
      t.diagnostic('跳过：非 Mock 轮次无 Key，未产生归档。');
      return;
    }
    const res = await admin.post('/api/analyses/imaging-summary', {
      patientId: patient.id,
      reportIds,
    });
    assert.equal(res.code, 0, `综合评估失败：${res.message}`);
    const archived = readPrompt(res.data.analysisId);
    assert.ok(archived.result_json, 'result_json 应落库');
    assert.equal(archived.prompt.includes(PATIENT_NAME), false, 'prompt 中不得出现患者姓名');
    assert.equal(archived.prompt.includes(patient.medicalRecordNo), false, 'prompt 中不得出现病历号');
    assert.equal(archived.prompt.includes('院内医院'), false, 'prompt 中不得出现医院名称');
    // 申请单号也不得送（reportDigest 里只有本地 id）
    assert.equal(archived.prompt.includes('TEST2026'), false, 'prompt 中不得出现申请单号');
  });

  it('A05 历史查询：type=imaging_summary 不再 400（zod 枚举已扩展）', async () => {
    const res = await admin.get(
      `/api/analyses?patientId=${patient.id}&type=imaging_summary`,
    );
    assert.equal(res.code, 0, `历史查询失败：${res.code} ${res.message}`);
    assert.ok(Array.isArray(res.data), '应返回数组');
    if (LLM_MOCK) {
      assert.ok(res.data.length >= 1, 'Mock 轮次应至少有一条影像综合评估记录');
      assert.equal(res.data[0].analysisType, 'imaging_summary');
    }

    const interpretRes = await admin.get(
      `/api/analyses?patientId=${patient.id}&type=imaging_interpret`,
    );
    assert.equal(interpretRes.code, 0, `type=imaging_interpret 应被接受，实际 ${interpretRes.code}`);
  });

  it('A06 分析详情：返回 resultJson 字段（解析失败时为 null）', async (t) => {
    if (!LLM_MOCK) {
      t.diagnostic('跳过：非 Mock 轮次无归档可查。');
      return;
    }
    const created = await admin.post('/api/analyses/imaging-summary', {
      patientId: patient.id,
      reportIds,
    });
    assert.equal(created.code, 0, `综合评估失败：${created.message}`);

    const detail = await admin.get(`/api/analyses/${created.data.analysisId}`);
    assert.equal(detail.code, 0, `详情失败：${detail.message}`);
    assert.ok('resultJson' in detail.data, '详情必须包含 resultJson 字段');
    assert.equal(detail.data.resultJson.mode, 'comprehensive');
    assert.equal(detail.data.analysisType, 'imaging_summary');
  });

  it('A07 参数校验：reportIds 为空 → 2001', async () => {
    const res = await admin.post('/api/analyses/imaging-summary', {
      patientId: patient.id,
      reportIds: [],
    });
    assert.equal(res.code, 2001, `应为 2001，实际 ${res.code}`);
  });

  it('A08 参数校验：reportId 缺失 → 2001', async () => {
    const res = await admin.post('/api/analyses/imaging-interpret', { patientId: patient.id });
    assert.equal(res.code, 2001, `应为 2001，实际 ${res.code}`);
  });

  it('A09 综合评估：报告 id 全部越权/不存在 → 5110', async () => {
    const other = await createPatient(admin, {
      name: '李四',
      medicalRecordNo: randomMrn('AIM2'),
      admissionTime: '2026-09-15 09:00:00',
    });
    const res = await admin.post('/api/analyses/imaging-summary', {
      patientId: other.id,
      reportIds,
    });
    assert.equal(res.code, 5110, `应为 5110，实际 ${res.code} ${res.message}`);
  });
});
