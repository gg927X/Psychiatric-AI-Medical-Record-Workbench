/**
 * 端到端（E2E）测试脚本 —— 覆盖主业务闭环。
 * 链路：登录 → Excel 导入患者 → 生成模拟病历 → 保存到档案 → 手工录入检验（2 份）
 *       → AI 单次解读 → 趋势数据 → AI 趋势分析 → 分析历史回看。
 *
 * 运行（后端须 LLM_MOCK=1）：
 *   node --test server/tests/e2e.test.mjs
 * 或纳入整套：LLM_MOCK=1 node --test server/tests/
 *
 * 说明：生成/分析相关断言在非 Mock 模式下自动跳过（避免依赖真实 Key）。
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient, ADMIN, LLM_MOCK, importXlsx } from './helpers.mjs';

const SEGMENT_KEYWORDS = ['患者近期精神', '模拟病情变化', '生命体征模拟', '精神检查', '处理方案'];

describe('E2E 主链路', () => {
  /** @type {ApiClient} */
  let client;
  /** @type {object} */
  let patient;

  before(async () => {
    client = new ApiClient();
    const res = await client.login(ADMIN.username, ADMIN.password);
    assert.equal(res.code, 0, '登录失败');
  });

  it('E2E-1 登录成功并获取当前用户', async () => {
    const me = await client.get('/api/auth/me');
    assert.equal(me.code, 0);
    assert.equal(me.data.username, 'admin');
  });

  it('E2E-2 导入病人列表并取出首位', async () => {
    const suffix = `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
    const name = `E2E张三${suffix}`;
    const res = await importXlsx(client, [
      ['床号', '姓名', '性别', '年龄', '入院时间', '诊断', '住院流水号'],
      ['E201', name, '男', '40岁', '2026-09-20 09:00:00', '精神分裂症', `E2E-${suffix}-1`],
      ['E202', `E2E李四${suffix}`, '女', '50岁', '2026-09-22 10:30:00', '抑郁障碍', `E2E-${suffix}-2`],
    ]);
    assert.equal(res.code, 0, `导入失败：${res.message}`);
    assert.ok(res.data.createdCount >= 2);

    const list = await client.get(`/api/patients?keyword=${encodeURIComponent(name)}`);
    assert.equal(list.code, 0);
    patient = list.data.list.find((p) => p.name === name);
    assert.ok(patient, '导入的患者应可查询到');
  });

  it('E2E-3 生成模拟病历（字数 + 五段结构）', async (t) => {
    if (!LLM_MOCK) {
      t.skip('非 Mock 模式，跳过（需真实 Key）');
      return;
    }
    const res = await client.post('/api/records/generate', {
      patientId: patient.id,
      diagnosis: '精神分裂症（偏执型）',
      history: '患者近三个月出现明显阳性症状，自语自笑，认为他人针对自己，睡眠差饮食一般。',
    });
    assert.equal(res.code, 0, `生成失败：${res.message}`);
    const content = res.data.content;
    assert.ok(content.length >= 180 && content.length <= 260, `字数应 180-260，实际 ${content.length}`);
    let cursor = -1;
    for (const kw of SEGMENT_KEYWORDS) {
      const idx = content.indexOf(kw);
      assert.ok(idx > cursor, `段落「${kw}」缺失或顺序错误`);
      cursor = idx;
    }
    patient.__record = res.data;
  });

  it('E2E-4 保存病历并在历史列表中回看', async (t) => {
    if (!LLM_MOCK || !patient.__record) {
      t.skip('非 Mock 模式，跳过');
      return;
    }
    const save = await client.post('/api/records', {
      patientId: patient.id,
      diagnosis: '精神分裂症（偏执型）',
      content: patient.__record.content,
      contentRaw: patient.__record.raw,
      templateVersion: patient.__record.templateVersion,
    });
    assert.equal(save.code, 0, `保存失败：${save.message}`);
    const list = await client.get(`/api/records?patientId=${patient.id}`);
    assert.ok(list.data.some((r) => r.id === save.data.id), '历史列表应包含该病历');
  });

  it('E2E-5 手工录入 2 份检验报告', async () => {
    const r1 = await client.post('/api/labs/manual', {
      patientId: patient.id,
      reportTime: '2026-10-02 08:30:00',
      reportNo: 'E2E-R1',
      rawText: JSON.stringify({
        reportType: '血常规',
        items: [
          { itemName: '白细胞计数', resultValue: '12.5', unit: '10^9/L', refRange: '3.5-9.5', abnormalFlag: 'H' },
          { itemName: '血红蛋白', resultValue: '110', unit: 'g/L', refRange: '115-150', abnormalFlag: 'L' },
          { itemName: '丙氨酸氨基转移酶', resultValue: '58', unit: 'U/L', refRange: '9-50', abnormalFlag: 'H' },
        ],
      }),
    });
    assert.equal(r1.code, 0, `录入报告1失败：${r1.message}`);

    const r2 = await client.post('/api/labs/manual', {
      patientId: patient.id,
      reportTime: '2026-10-09 09:15:00',
      reportNo: 'E2E-R2',
      rawText: JSON.stringify({
        reportType: '血常规',
        items: [
          { itemName: '白细胞计数', resultValue: '9.8', unit: '10^9/L', refRange: '3.5-9.5', abnormalFlag: 'H' },
          { itemName: '血红蛋白', resultValue: '121', unit: 'g/L', refRange: '115-150', abnormalFlag: 'N' },
        ],
      }),
    });
    assert.equal(r2.code, 0, `录入报告2失败：${r2.message}`);

    const list = await client.get(`/api/labs/reports?patientId=${patient.id}`);
    assert.ok(list.data.length >= 2, '应至少 2 份报告');
    patient.__reports = list.data;
  });

  it('E2E-6 AI 单次检验解读', async (t) => {
    if (!LLM_MOCK) {
      t.skip('非 Mock 模式，跳过');
      return;
    }
    const reportId = patient.__reports[0].id;
    const res = await client.post('/api/analyses/lab-interpret', {
      patientId: patient.id,
      reportId,
    });
    assert.equal(res.code, 0, `解读失败：${res.message}`);
    assert.ok(res.data.result.includes('可能存在的问题'));
    assert.ok(res.data.result.includes('后期处理方案'));
  });

  it('E2E-7 趋势数据 + AI 趋势分析', async (t) => {
    const ids = patient.__reports.slice(0, 2).map((r) => r.id);
    const trend = await client.post('/api/labs/trend-data', { patientId: patient.id, reportIds: ids });
    assert.equal(trend.code, 0, `趋势数据失败：${trend.message}`);
    assert.ok(trend.data.timeline.length >= 2);
    assert.ok(trend.data.series.length >= 1);

    if (!LLM_MOCK) {
      t.skip('非 Mock 模式，跳过 AI 趋势分析');
      return;
    }
    const ai = await client.post('/api/analyses/lab-trend', { patientId: patient.id, reportIds: ids });
    assert.equal(ai.code, 0, `AI 趋势分析失败：${ai.message}`);
    assert.ok(ai.data.result.includes('变化趋势'));
    assert.ok(ai.data.result.includes('可能原因'));
  });

  it('E2E-8 分析历史回看', async (t) => {
    if (!LLM_MOCK) {
      t.skip('非 Mock 模式，跳过');
      return;
    }
    const res = await client.get(`/api/analyses?patientId=${patient.id}`);
    assert.equal(res.code, 0);
    assert.ok(res.data.length >= 2, '应归档 ≥2 条分析');
  });
});
