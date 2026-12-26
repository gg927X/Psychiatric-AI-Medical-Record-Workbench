/**
 * 影像（RIS）接口测试。
 * 覆盖：参数校验 2001、越权 5110、RIS 不可达 5101（测试期 RIS_BASE_URL 指向 127.0.0.1:9）、
 *       本地列表/详情、单份正文失败 5104、正文为空时的 5120。
 *
 * 说明：
 *  - 「真实院内网 → 5103 空态」与「解析到 20 行」只能在能访问院内网络的机器上验证，
 *    本套件用不可达地址稳定断言 5101，属环境受限项（run-all 会打印 BLOCKED 诊断）。
 *  - 直接写库仅用于构造「已有正文/无正文」两种前置状态，写在独立测试库（qa-test.db），不触碰开发库。
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {
  ApiClient,
  LLM_MOCK,
  USER2,
  createPatient,
  ensureSecondUser,
  randomMrn,
  resolveDbPath,
} from './helpers.mjs';

/**
 * 直接插入一份影像报告（构造前置状态用）。
 * @param {number} patientId
 * @param {{rowKey:string, examDate:string, examType?:string, bodyPart?:string, finding?:string, impression?:string, detailStatus?:string, requisitionId?:string|null}} over
 * @returns {number} reportId
 */
function insertImagingReport(patientId, over) {
  const db = new Database(resolveDbPath());
  try {
    db.pragma('foreign_keys = ON');
    const info = db
      .prepare(
        `INSERT INTO imaging_reports
           (patient_id, row_key, requisition_id, exam_date, exam_type, body_part, exam_method, exam_dept,
            hospital_name, report_title, finding, impression, detail_status, fetched_at, source_url, raw_payload)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'), ?, ?)`,
      )
      .run(
        patientId,
        over.rowKey,
        over.requisitionId ?? null,
        over.examDate,
        over.examType ?? 'CT',
        over.bodyPart ?? '胸部',
        '平扫',
        '放射科',
        '院内医院',
        '胸部CT平扫',
        over.finding ?? null,
        over.impression ?? null,
        over.detailStatus ?? 'pending',
        'http://127.0.0.1:9/ViewPDF.aspx?requisitionid=TEST',
        '{}',
      );
    return Number(info.lastInsertRowid);
  } finally {
    db.close();
  }
}

describe('影像 /api/imaging', () => {
  /** @type {ApiClient} */
  let admin;
  /** @type {object} */
  let patient;
  /** 有正文的报告 id */
  let reportWithBody;
  /** 无正文的报告 id */
  let reportWithoutBody;

  before(async () => {
    admin = new ApiClient();
    assert.equal((await admin.login()).code, 0, 'admin 登录失败');
    await ensureSecondUser(admin);
    patient = await createPatient(admin, {
      name: '张三',
      medicalRecordNo: randomMrn('IM'),
      admissionTime: '2026-09-15 09:00:00',
    });
    reportWithBody = insertImagingReport(patient.id, {
      rowKey: 'meta:testbody0000001',
      examDate: '2026-09-09',
      finding: '双肺纹理增多，双肺下叶见少许斑片状模糊影。',
      impression: '双肺下叶少许炎症；建议结合临床。',
      detailStatus: 'ok',
      requisitionId: 'TEST0000000001',
    });
    reportWithoutBody = insertImagingReport(patient.id, {
      rowKey: 'meta:testnobody000001',
      examDate: '2026-09-05',
      examType: 'MR',
      bodyPart: '头颅',
      detailStatus: 'pending',
    });
  });

  it('I01 拉取影像：RIS 不可达 → 5101（HTTP 502），文案为中文可读提示（不透出英文 fetch failed）', async () => {
    const res = await admin.post('/api/imaging/fetch', { patientId: patient.id });
    assert.equal(res.code, 5101, `应为 5101，实际 ${res.code} ${res.message}`);
    assert.equal(res.status, 502);
    assert.match(res.message, /院内影像系统/);
    assert.match(res.message, /网络环境/, '应提示检查是否在院内网络');
    // undici 的原始报错只能进日志，不能出现在用户可见文案里
    assert.equal(/fetch failed/i.test(res.message), false, `文案含英文原始报错：${res.message}`);
  });

  it('I02 拉取影像：patientId 缺失 → 2001', async () => {
    const res = await admin.post('/api/imaging/fetch', {});
    assert.equal(res.code, 2001, `应为 2001，实际 ${res.code}`);
    assert.equal(res.status, 400);
  });

  it('I03 拉取影像：日期格式非法 → 2001', async () => {
    const res = await admin.post('/api/imaging/fetch', {
      patientId: patient.id,
      startDate: '2026/09/01',
    });
    assert.equal(res.code, 2001, `应为 2001，实际 ${res.code}`);
  });

  it('I04 拉取影像：startDate 晚于 endDate → 2001', async () => {
    const res = await admin.post('/api/imaging/fetch', {
      patientId: patient.id,
      startDate: '2026-09-20',
      endDate: '2026-09-01',
    });
    assert.equal(res.code, 2001, `应为 2001，实际 ${res.code}`);
    assert.match(res.message, /startDate/);
  });

  it('I05 手输号预览：RIS 不可达 → 5101（不是 2001，证明入参通过校验）', async () => {
    const res = await admin.post('/api/imaging/preview', { medicalRecordNo: '0000000' });
    assert.equal(res.code, 5101, `应为 5101，实际 ${res.code} ${res.message}`);
  });

  it('I06 手输号预览：病历号为空 → 2001', async () => {
    const res = await admin.post('/api/imaging/preview', { medicalRecordNo: '   ' });
    assert.equal(res.code, 2001, `应为 2001，实际 ${res.code}`);
  });

  it('I07 报告列表：倒序返回，含 detailStatus 与 hasAnalysis', async () => {
    const res = await admin.get(`/api/imaging/reports?patientId=${patient.id}`);
    assert.equal(res.code, 0, `列表失败：${res.message}`);
    assert.ok(Array.isArray(res.data), '应返回裸数组');
    assert.equal(res.data.length, 2);
    assert.equal(res.data[0].examDate, '2026-09-09', '应按检查日期倒序');
    assert.equal(res.data[1].examDate, '2026-09-05');
    assert.equal(res.data[0].detailStatus, 'ok');
    assert.equal(res.data[1].detailStatus, 'pending');
    assert.equal(res.data[0].hasAnalysis, false);
    assert.equal(res.data[0].examType, 'CT');
    assert.equal(res.data[0].bodyPart, '胸部');
  });

  it('I08 报告详情：含正文、申请单号与原始字段', async () => {
    const res = await admin.get(`/api/imaging/reports/${reportWithBody}`);
    assert.equal(res.code, 0, `详情失败：${res.message}`);
    assert.equal(res.data.id, reportWithBody);
    assert.match(res.data.finding, /双肺纹理增多/);
    assert.match(res.data.impression, /少许炎症/);
    assert.equal(res.data.requisitionId, 'TEST0000000001');
    assert.equal(res.data.reportTitle, '胸部CT平扫');
    assert.equal(res.data.hospitalName, '院内医院');
  });

  it('I09 越权：读取他用户的影像报告 → 5110', async () => {
    const user2 = new ApiClient();
    assert.equal((await user2.login(USER2.username, USER2.password)).code, 0);
    const res = await user2.get(`/api/imaging/reports/${reportWithBody}`);
    assert.equal(res.code, 5110, `越权应返回 5110，实际 ${res.code}`);
    assert.equal(res.status, 404);
  });

  it('I10 补拉正文：RIS 不可达 → 5104（HTTP 200），并回写 failed 状态', async () => {
    const res = await admin.post(`/api/imaging/reports/${reportWithoutBody}/detail`);
    assert.equal(res.code, 5104, `应为 5104，实际 ${res.code} ${res.message}`);
    assert.equal(res.status, 200, '单份失败属非致命，HTTP 应为 200');
    assert.equal(res.data.detailStatus, 'failed');
    assert.ok(res.data.error, '应返回失败原因');

    const detail = await admin.get(`/api/imaging/reports/${reportWithoutBody}`);
    assert.equal(detail.data.detailStatus, 'failed');
    assert.ok(detail.data.detailError, '库里应记 detail_error');
    assert.equal(detail.data.finding, null, '失败不得写入正文');
  });

  it('I11 补拉正文：已有正文时幂等直接返回（不打院内接口）', async () => {
    const res = await admin.post(`/api/imaging/reports/${reportWithBody}/detail`);
    assert.equal(res.code, 0, `应直接命中已有正文，实际 ${res.code} ${res.message}`);
    assert.equal(res.data.id, reportWithBody);
    assert.match(res.data.finding, /双肺纹理增多/);
  });

  it('I12 报告不存在 → 5110', async () => {
    const res = await admin.get('/api/imaging/reports/99999999');
    assert.equal(res.code, 5110, `应为 5110，实际 ${res.code}`);
  });

  it('I13 列表：缺 patientId → 2001', async () => {
    const res = await admin.get('/api/imaging/reports');
    assert.equal(res.code, 2001, `应为 2001，实际 ${res.code}`);
  });

  it('I14 AI 单份解读：正文为空 → 5120（HTTP 200）', async () => {
    // 报告无正文且本次未取到 → 必须走空态，而不是把空文本送模型
    const res = await admin.post('/api/analyses/imaging-interpret', {
      patientId: patient.id,
      reportId: reportWithoutBody,
    });
    assert.equal(res.code, 5120, `应为 5120，实际 ${res.code} ${res.message}`);
    assert.equal(res.status, 200);
    assert.match(res.message, /正文/);
  });

  it('I15 AI 单份解读：报告不属于该患者 → 5110', async () => {
    const other = await createPatient(admin, {
      name: '李四',
      medicalRecordNo: randomMrn('IM2'),
      admissionTime: '2026-09-15 09:00:00',
    });
    const res = await admin.post('/api/analyses/imaging-interpret', {
      patientId: other.id,
      reportId: reportWithBody,
    });
    assert.equal(res.code, 5110, `应为 5110，实际 ${res.code} ${res.message}`);
  });

  it('I16 LLM 未配置 Key（非 Mock）时解读已有正文报告 → 6001', async (t) => {
    if (LLM_MOCK) {
      t.diagnostic('跳过：当前为 LLM_MOCK=1，不会触发 6001（Mock 模式无需 Key）。');
      return;
    }
    const res = await admin.post('/api/analyses/imaging-interpret', {
      patientId: patient.id,
      reportId: reportWithBody,
    });
    assert.equal(res.code, 6001, `应为 6001，实际 ${res.code} ${res.message}`);
  });
});
