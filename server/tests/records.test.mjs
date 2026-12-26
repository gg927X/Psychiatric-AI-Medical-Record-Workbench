/**
 * T04 病历生成测试。
 * 覆盖：未配置 Key 返回 6001；Mock 下生成内容的字数（180-260）与五段结构顺序（纯文本无 Markdown 标题）；
 *       生成后保存成功、历史列表可回看；越权患者返回 4002；缺参返回 2001。
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient, LLM_MOCK, createPatient, randomMrn } from './helpers.mjs';

/** 五段结构关键词（须按序出现） */
const SEGMENT_KEYWORDS = ['患者近期精神', '模拟病情变化', '生命体征模拟', '精神检查', '处理方案'];

describe('病历生成 /api/records', () => {
  /** @type {ApiClient} */
  let admin;
  /** @type {object} */
  let patient;

  before(async () => {
    admin = new ApiClient();
    assert.equal((await admin.login()).code, 0, 'admin 登录失败');
    patient = await createPatient(admin, {
      name: '张三',
      medicalRecordNo: randomMrn('R'),
      admissionTime: '2026-09-20 09:00:00',
    });
  });

  it('D01 未配置 Key 生成 → 6001（非 Mock 模式）', async (t) => {
    if (LLM_MOCK) {
      t.skip('后端为 Mock 模式，无法验证 6001（Mock 不校验 Key）');
      return;
    }
    // 清除 Key
    await admin.put('/api/settings', { apiKey: '' });
    const res = await admin.post('/api/records/generate', {
      patientId: patient.id,
      diagnosis: '精神分裂症',
      history: '自语自笑',
    });
    assert.equal(res.code, 6001, `未配置 Key 应返回 6001，实际 ${res.code}`);
    assert.equal(res.status, 400);
  });

  it('D02 Mock 生成：字数 180-260 且五段结构按序出现（纯文本）', async (t) => {
    if (!LLM_MOCK) {
      t.skip('后端非 Mock 模式，跳过（内容结构断言需 Mock）');
      return;
    }
    const res = await admin.post('/api/records/generate', {
      patientId: patient.id,
      diagnosis: '精神分裂症（偏执型）',
      history: '患者近三个月出现明显阳性症状，自语自笑，认为他人针对自己，睡眠差饮食一般。',
    });
    assert.equal(res.code, 0, `生成失败：${res.message}`);
    const content = res.data.content;
    assert.equal(typeof content, 'string');
    assert.ok(content.length >= 180 && content.length <= 260, `字数应在 180-260，实际 ${content.length}`);
    assert.equal(res.data.mock, true, 'Mock 模式应标记 mock=true');

    // 五段关键词按序出现
    let cursor = -1;
    for (const kw of SEGMENT_KEYWORDS) {
      const idx = content.indexOf(kw);
      assert.ok(idx >= 0, `缺少段落关键词「${kw}」`);
      assert.ok(idx > cursor, `段落关键词「${kw}」顺序错误`);
      cursor = idx;
    }

    // 纯文本：不含 Markdown 标题
    assert.ok(!/^\s*#{1,6}\s/m.test(content), '不应出现 Markdown 标题（# 开头行）');
    assert.ok(!content.includes('**'), '不应出现 Markdown 加粗');
  });

  it('D03 保存病历成功后历史列表可回看', async () => {
    const gen = await admin.post('/api/records/generate', {
      patientId: patient.id,
      diagnosis: '双相情感障碍',
      history: '情绪波动',
    });
    // 非 Mock 且无 Key 时生成会失败，此处仅在可生成时继续
    if (gen.code !== 0) {
      assert.equal(gen.code, 6001, `生成异常码 ${gen.code}`);
      return;
    }
    const save = await admin.post('/api/records', {
      patientId: patient.id,
      diagnosis: '双相情感障碍',
      history: '情绪波动',
      content: gen.data.content,
      contentRaw: gen.data.raw,
      templateVersion: gen.data.templateVersion,
    });
    assert.equal(save.code, 0, `保存失败：${save.message}`);
    assert.ok(save.data.id, '保存应返回记录 id');

    const list = await admin.get(`/api/records?patientId=${patient.id}`);
    assert.equal(list.code, 0);
    assert.ok(Array.isArray(list.data));
    assert.ok(
      list.data.some((r) => r.id === save.data.id),
      '历史列表应包含刚保存的记录',
    );
  });

  it('D04 对无权访问的患者生成 → 4002', async () => {
    const res = await admin.post('/api/records/generate', {
      patientId: 99999999,
      diagnosis: 'x',
      history: 'y',
    });
    assert.equal(res.code, 4002, `越权患者应返回 4002，实际 ${res.code}`);
  });

  it('D05 缺少 patientId → 2001', async () => {
    const res = await admin.post('/api/records/generate', { diagnosis: 'x' });
    assert.equal(res.code, 2001, `缺参应返回 2001，实际 ${res.code}`);
    assert.equal(res.status, 400);
  });

  it('D06 保存空正文 → 2001', async () => {
    const res = await admin.post('/api/records', { patientId: patient.id, content: '' });
    assert.equal(res.code, 2001, `空正文应返回 2001，实际 ${res.code}`);
  });
});
