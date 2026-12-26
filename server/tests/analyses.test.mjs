/**
 * T07 AI 分析测试。
 * 覆盖：单次检验解读（含「可能存在的问题」「后期处理方案」）、纵向趋势分析（含「变化趋势」「可能原因」）、
 *       归档后按 patientId+type 回看；未配置 Key → 6001；报告不足 → 5020。
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient, LLM_MOCK, createPatient, randomMrn } from './helpers.mjs';

/** 手工录入一份报告并返回报告对象 */
async function addReport(client, patientId, reportTime, reportNo, items) {
  const res = await client.post('/api/labs/manual', {
    patientId,
    reportTime,
    reportNo,
    rawText: JSON.stringify({ reportNo, items }),
  });
  assert.equal(res.code, 0, `录入报告失败：${res.message}`);
  return res.data;
}

describe('AI 分析 /api/analyses', () => {
  /** @type {ApiClient} */
  let admin;
  /** @type {object} */
  let patient;
  /** @type {object[]} */
  let reports = [];

  before(async () => {
    admin = new ApiClient();
    assert.equal((await admin.login()).code, 0, 'admin 登录失败');
    patient = await createPatient(admin, {
      name: '张三',
      medicalRecordNo: randomMrn('A'),
      admissionTime: '2026-09-15 09:00:00',
    });
    reports.push(
      await addReport(admin, patient.id, '2026-10-02 08:30:00', 'QA-A001', [
        { itemName: '白细胞计数', resultValue: '12.5', unit: '10^9/L', refRange: '3.5-9.5', abnormalFlag: 'H' },
        { itemName: '血红蛋白', resultValue: '110', unit: 'g/L', refRange: '115-150', abnormalFlag: 'L' },
      ]),
    );
    reports.push(
      await addReport(admin, patient.id, '2026-10-09 09:15:00', 'QA-A002', [
        { itemName: '白细胞计数', resultValue: '9.8', unit: '10^9/L', refRange: '3.5-9.5', abnormalFlag: 'H' },
        { itemName: '血红蛋白', resultValue: '121', unit: 'g/L', refRange: '115-150', abnormalFlag: 'N' },
      ]),
    );
  });

  it('F01 单次检验解读：Mock 下含「可能存在的问题」「后期处理方案」', async (t) => {
    if (!LLM_MOCK) {
      t.skip('非 Mock 模式，跳过内容断言');
      return;
    }
    await admin.put('/api/settings', { apiKey: '' }); // Mock 不校验 Key
    const res = await admin.post('/api/analyses/lab-interpret', {
      patientId: patient.id,
      reportId: reports[0].id,
    });
    assert.equal(res.code, 0, `解读失败：${res.message}`);
    assert.equal(res.data.mock, true);
    assert.ok(res.data.result.includes('可能存在的问题'), '应包含「可能存在的问题」');
    assert.ok(res.data.result.includes('后期处理方案'), '应包含「后期处理方案」');
    assert.ok(/[\u4e00-\u9fa5]/.test(res.data.result), '应为中文文本');
  });

  it('F02 纵向趋势分析：Mock 下含「变化趋势」「可能原因」', async (t) => {
    if (!LLM_MOCK) {
      t.skip('非 Mock 模式，跳过内容断言');
      return;
    }
    const res = await admin.post('/api/analyses/lab-trend', {
      patientId: patient.id,
      reportIds: reports.map((r) => r.id),
    });
    assert.equal(res.code, 0, `趋势分析失败：${res.message}`);
    assert.equal(res.data.mock, true);
    assert.ok(res.data.result.includes('变化趋势'), '应包含「变化趋势」');
    assert.ok(res.data.result.includes('可能原因'), '应包含「可能原因」');
  });

  it('F03 归档后可回看：GET /api/analyses?patientId=&type=', async (t) => {
    if (!LLM_MOCK) {
      t.skip('非 Mock 模式，跳过（归档依赖成功分析）');
      return;
    }
    const all = await admin.get(`/api/analyses?patientId=${patient.id}`);
    assert.equal(all.code, 0);
    assert.ok(Array.isArray(all.data) && all.data.length >= 2, '应至少归档 2 条分析');

    const interpretOnly = await admin.get(
      `/api/analyses?patientId=${patient.id}&type=lab_interpret`,
    );
    assert.equal(interpretOnly.code, 0);
    assert.ok(interpretOnly.data.length >= 1, 'lab_interpret 应有归档');
    assert.ok(
      interpretOnly.data.every((a) => a.analysisType === 'lab_interpret'),
      'type 过滤应生效',
    );

    const trendOnly = await admin.get(`/api/analyses?patientId=${patient.id}&type=lab_trend`);
    assert.ok(trendOnly.data.every((a) => a.analysisType === 'lab_trend'));

    // 详情
    const detail = await admin.get(`/api/analyses/${interpretOnly.data[0].id}`);
    assert.equal(detail.code, 0);
    assert.ok(detail.data.result, '详情应含 result 正文');
  });

  it('F04 未配置 Key 分析 → 6001（非 Mock 模式）', async (t) => {
    if (LLM_MOCK) {
      t.skip('Mock 模式不校验 Key，跳过');
      return;
    }
    await admin.put('/api/settings', { apiKey: '' });
    const res = await admin.post('/api/analyses/lab-interpret', {
      patientId: patient.id,
      reportId: reports[0].id,
    });
    assert.equal(res.code, 6001, `未配置 Key 应返回 6001，实际 ${res.code}`);
  });

  it('F05 趋势分析 reportIds<2 → 2001（参数校验）', async () => {
    const res = await admin.post('/api/analyses/lab-trend', {
      patientId: patient.id,
      reportIds: [reports[0].id],
    });
    assert.equal(res.code, 2001, `reportIds<2 应返回参数错误 2001，实际 ${res.code}`);
  });

  it('F06 趋势分析 2 个 id 但仅 1 份存在 → 5020', async () => {
    const res = await admin.post('/api/analyses/lab-trend', {
      patientId: patient.id,
      reportIds: [reports[0].id, 99999999],
    });
    assert.equal(res.code, 5020, `有效报告不足应返回 5020，实际 ${res.code}`);
  });

  it('F07 分析不存在的报告 → 5010', async () => {
    const res = await admin.post('/api/analyses/lab-interpret', {
      patientId: patient.id,
      reportId: 99999999,
    });
    assert.equal(res.code, 5010, `报告不存在应返回 5010，实际 ${res.code}`);
  });
});
