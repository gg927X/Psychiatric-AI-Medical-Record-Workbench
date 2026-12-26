/**
 * T06 检验拉取 / 手工录入 / 趋势数据测试。
 * 覆盖：http/manual 通道（院内接口不可达时应为 5001/5002、无数据 5003，环境受限记 BLOCKED）、
 *       时间越界 5004、manual 通道 JSON/文本录入、异常标记 H/L/N 归一、
 *       趋势 reportIds<2 返回 5020、≥2 返回 timeline+series 且缺失指标为 null、越权 4002。
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient, LLM_MOCK, createPatient, randomMrn, USER2, ensureSecondUser } from './helpers.mjs';

const ADMISSION = '2026-09-15 09:00:00';

describe('检验 /api/labs', () => {
  /** @type {ApiClient} */
  let admin;
  /** @type {object} */
  let patient;

  before(async () => {
    admin = new ApiClient();
    assert.equal((await admin.login()).code, 0, 'admin 登录失败');
    await ensureSecondUser(admin); // 越权用例需要第二账号存在（幂等）
    patient = await createPatient(admin, {
      name: '张三',
      medicalRecordNo: randomMrn('L'),
      admissionTime: ADMISSION,
    });
  });

  it('E01 http 通道：不存在的病历号应为 5003 空态（院内接口不可达时记 BLOCKED）', async (t) => {
    const res = await admin.post(
      '/api/labs/fetch',
      { patientId: patient.id, mode: 'http' },
      { timeoutMs: 90000 },
    );
    if (res.code === 5003) {
      assert.equal(res.code, 5003, '空态应为 5003');
      return;
    }
    if (res.code === 5001 || res.code === 5002) {
      t.diagnostic(
        `BLOCKED：院内页面不可达（返回 ${res.code}），无法在该环境验证「真实页面 + 不存在病历号 → 5003」。` +
          `服务端未崩溃，错误被归一化为 5001/5002，符合「不伪造数据」约定。`,
      );
      return;
    }
    assert.fail(`http 通道应返回 5003（或不可达 5001/解析失败 5002），实际 ${res.code} ${res.message}`);
  });

  it('E02 startTime 早于入院时间 → 5004', async () => {
    const res = await admin.post('/api/labs/fetch', {
      patientId: patient.id,
      mode: 'http',
      startTime: '2026-01-01 00:00:00',
    });
    assert.equal(res.code, 5004, `早于入院时间应返回 5004，实际 ${res.code}`);
    assert.equal(res.status, 400);
  });

  it('E03 endTime 晚于当天 → 5004', async () => {
    const res = await admin.post('/api/labs/fetch', {
      patientId: patient.id,
      mode: 'http',
      startTime: ADMISSION,
      endTime: '2099-01-01 00:00:00',
    });
    assert.equal(res.code, 5004, `晚于当天应返回 5004，实际 ${res.code}`);
  });

  it('E04 manual 通道无 rawText → 2001（引导使用手工录入接口）', async () => {
    const res = await admin.post('/api/labs/fetch', { patientId: patient.id, mode: 'manual' });
    assert.equal(res.code, 2001, `manual 缺 rawText 应返回 2001，实际 ${res.code}`);
  });

  it('E05 手工录入 JSON：入库并在报告列表可查，标记按 H/L/N 归一', async () => {
    const rawText = JSON.stringify({
      reportType: '血常规',
      reportNo: 'QA-R001',
      items: [
        { itemName: '白细胞计数', resultValue: '12.5', unit: '10^9/L', refRange: '3.5-9.5', abnormalFlag: '↑' },
        { itemName: '血红蛋白', resultValue: '110', unit: 'g/L', refRange: '115-150', abnormalFlag: '偏低' },
        { itemName: '血小板计数', resultValue: '210', unit: '10^9/L', refRange: '125-350' }, // 缺标记 → 自动判定
        { itemName: '丙氨酸氨基转移酶', resultValue: '58', unit: 'U/L', refRange: '9-50' }, // 缺标记 → 自动 H
      ],
    });
    const res = await admin.post('/api/labs/manual', {
      patientId: patient.id,
      reportTime: '2026-10-02 08:30:00',
      reportType: '血常规',
      reportNo: 'QA-R001',
      rawText,
    });
    assert.equal(res.code, 0, `手工录入失败：${res.message}`);
    assert.ok(res.data.items.length >= 4, '报告应含 ≥4 项指标');

    const byName = Object.fromEntries(res.data.items.map((i) => [i.itemName, i]));
    assert.equal(byName['白细胞计数'].abnormalFlag, 'H', '↑ 应归一为 H');
    assert.equal(byName['血红蛋白'].abnormalFlag, 'L', '偏低 应归一为 L');
    assert.equal(byName['血小板计数'].abnormalFlag, 'N', '区间内应判定 N');
    assert.equal(byName['丙氨酸氨基转移酶'].abnormalFlag, 'H', '高于上限应判定 H');
    assert.equal(byName['白细胞计数'].itemKey, 'WBC', '项目名应归一为 item_key=WBC');
    assert.equal(byName['血红蛋白'].itemKey, 'HGB');

    const list = await admin.get(`/api/labs/reports?patientId=${patient.id}`);
    assert.equal(list.code, 0);
    assert.ok(
      list.data.some((r) => r.reportNo === 'QA-R001'),
      '报告列表应包含手工录入的报告',
    );
  });

  it('E06 手工录入纯文本（| 分隔）：解析成功', async () => {
    const rawText = [
      '报告时间: 2026-10-09 09:15:00',
      '报告号: QA-R002',
      '报告类型: 血生化',
      '白细胞计数 | 9.8 | 10^9/L | 3.5-9.5',
      '血红蛋白 | 121 | g/L | 115-150',
    ].join('\n');
    const res = await admin.post('/api/labs/manual', {
      patientId: patient.id,
      reportTime: '2026-10-09 09:15:00',
      reportNo: 'QA-R002',
      rawText,
    });
    assert.equal(res.code, 0, `文本解析失败：${res.message}`);
    assert.ok(res.data.items.length >= 2, '纯文本应解析出 ≥2 项');
  });

  it('E07 trend-data：报告不足 2 次 → 5020', async () => {
    const list = await admin.get(`/api/labs/reports?patientId=${patient.id}`);
    const first = list.data[0];
    const res = await admin.post('/api/labs/trend-data', {
      patientId: patient.id,
      reportIds: [first.id],
    });
    assert.equal(res.code, 5020, `报告 <2 应返回 5020，实际 ${res.code}`);
    assert.equal(res.status, 200, '空态业务码应 HTTP 200');
  });

  it('E08 trend-data：≥2 份返回 timeline + series，缺失指标为 null', async () => {
    const list = await admin.get(`/api/labs/reports?patientId=${patient.id}`);
    const ids = list.data.slice(0, 2).map((r) => r.id);
    assert.ok(ids.length >= 2, '前置需至少 2 份报告');
    const res = await admin.post('/api/labs/trend-data', { patientId: patient.id, reportIds: ids });
    assert.equal(res.code, 0, `趋势数据失败：${res.message}`);
    assert.ok(Array.isArray(res.data.timeline) && res.data.timeline.length >= 2, 'timeline 应 ≥2 点');
    assert.ok(Array.isArray(res.data.series) && res.data.series.length >= 1, 'series 应非空');

    // 血小板仅在报告1出现 → 报告2 位置应为 null（缺失占位，前端不连点）
    const plt = res.data.series.find((s) => s.itemKey === 'PLT');
    assert.ok(plt, '应存在 PLT 序列');
    const values = plt.points.map((p) => p.value);
    assert.ok(values.includes(null), `缺失指标应以 null 占位，实际 ${JSON.stringify(values)}`);
    assert.ok(values.some((v) => typeof v === 'number'), '应存在有效数值点');
  });

  it('E09 trend-data：seriesKeys 只返回勾选的指标（趋势按指标选取）', async () => {
    const list = await admin.get(`/api/labs/reports?patientId=${patient.id}`);
    const ids = list.data.slice(0, 2).map((r) => r.id);
    const all = await admin.post('/api/labs/trend-data', { patientId: patient.id, reportIds: ids });
    const target = all.data.series.find((s) => s.itemKey === 'WBC') || all.data.series[0];
    assert.ok(target, '前置需有可用序列');

    const res = await admin.post('/api/labs/trend-data', {
      patientId: patient.id,
      reportIds: ids,
      seriesKeys: [target.seriesKey],
    });
    assert.equal(res.code, 0, `按指标筛选失败：${res.message}`);
    assert.equal(res.data.series.length, 1, '应只返回 1 条勾选指标');
    assert.equal(res.data.series[0].seriesKey, target.seriesKey);
    assert.equal(res.data.timeline.length, all.data.timeline.length, '时间轴不应被裁剪');
    assert.ok('refRange' in res.data.series[0], '序列应带出参考区间字段');
    assert.equal(typeof res.data.series[0].numericCount, 'number', '序列应带出有效数值点数');
  });

  it('E10 越权：对无权患者手工录入 → 4002', async () => {
    const user2 = new ApiClient();
    assert.equal((await user2.login(USER2.username, USER2.password)).code, 0);
    const res = await user2.post('/api/labs/manual', {
      patientId: patient.id,
      reportTime: '2026-10-02 08:30:00',
      rawText: JSON.stringify({ items: [{ itemName: '白细胞计数', resultValue: '1' }] }),
    });
    assert.equal(res.code, 4002, `越权录入应返回 4002，实际 ${res.code}`);
  });

  it('E11 越权：访问他用户报告详情 → 5010', async () => {
    const list = await admin.get(`/api/labs/reports?patientId=${patient.id}`);
    const reportId = list.data[0].id;
    const user2 = new ApiClient();
    await user2.login(USER2.username, USER2.password);
    const res = await user2.get(`/api/labs/reports/${reportId}`);
    assert.equal(res.code, 5010, `越权读报告应返回 5010，实际 ${res.code}`);
  });

  it('E12 空 items JSON → 5002 解析失败（不产生空报告）', async () => {
    const res = await admin.post('/api/labs/manual', {
      patientId: patient.id,
      reportTime: '2026-10-10 08:00:00',
      rawText: JSON.stringify({ items: [] }),
    });
    assert.equal(res.code, 5002, `空 items 应返回 5002，实际 ${res.code}`);
  });
});
