/**
 * T04b 批量病历生成测试（同患者一次生成 N 份 + 病种进展模板 + 批量保存）。
 *
 * 覆盖：
 *  - 病种进展模板选项接口、诊断关键词自动匹配（帕金森/痴呆优先于抑郁等共病词）；
 *  - Mock 批量 3 份：序号 1..3、日期 +3 天递增、五段结构 180-260 字、内容互不重复；
 *  - 批量保存 → 历史列表/详情返回 recordDate / seqNo / batchId；
 *  - 无匹配病种 → 6011（HTTP 400，data.options 含 generic），指定 templateKey=generic 可生成；
 *  - count 越界、非法 templateKey、批量保存空记录/空正文 → 2001；
 *  - textSimilarity 归一化与相似度单测。
 *
 * 说明：生成相关用例依赖后端 LLM_MOCK=1（run-all.mjs 会跑一轮 Mock）；批量保存与参数校验
 *       用例两种模式都可运行。
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient, LLM_MOCK, createPatient, randomMrn } from './helpers.mjs';
import { similarityPercent, normalize, isDuplicate } from '../src/utils/textSimilarity.js';
import { recordProgressionService } from '../src/services/recordProgressionService.js';

/** 五段结构关键词（须按序出现） */
const SEGMENT_KEYWORDS = ['患者近期精神', '模拟病情变化', '生命体征模拟', '精神检查', '处理方案'];

const pad2 = (n) => String(n).padStart(2, '0');

/** 服务器本地当天 YYYY-MM-DD */
function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/**
 * 日期加天数（按本地日历日计算，避免时区偏移）。
 * @param {string} dateStr YYYY-MM-DD
 * @param {number} days
 * @returns {string}
 */
function plusDays(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 断言一份 Mock 正文满足：180-260 字、五段关键词按序、纯文本无 Markdown */
function assertValidRecordContent(content, label) {
  assert.equal(typeof content, 'string', `${label} 正文应为字符串`);
  assert.ok(
    content.length >= 180 && content.length <= 260,
    `${label} 字数应在 180-260，实际 ${content.length}`,
  );
  let cursor = -1;
  for (const kw of SEGMENT_KEYWORDS) {
    const idx = content.indexOf(kw);
    assert.ok(idx >= 0, `${label} 缺少段落关键词「${kw}」`);
    assert.ok(idx > cursor, `${label} 段落关键词「${kw}」顺序错误`);
    cursor = idx;
  }
  assert.ok(!/^\s*#{1,6}\s/m.test(content), `${label} 不应出现 Markdown 标题`);
  assert.ok(!content.includes('**'), `${label} 不应出现 Markdown 加粗`);
  // 正文不得出现日期与序号（日期/序号只由接口字段承载）
  assert.ok(!/\d{4}-\d{2}-\d{2}/.test(content), `${label} 正文不应包含日期`);
  assert.ok(!/第\s*\d+\s*份/.test(content), `${label} 正文不应包含序号`);
}

describe('批量病历生成 /api/records/generate-batch', () => {
  /** @type {ApiClient} */
  let admin;
  /** @type {object} 诊断可自动匹配精神分裂症的患者 */
  let patient;
  /** @type {object} 诊断无法匹配任何病种模板的患者 */
  let unmatchedPatient;

  before(async () => {
    admin = new ApiClient();
    assert.equal((await admin.login()).code, 0, 'admin 登录失败');
    patient = await createPatient(admin, {
      name: '张三',
      medicalRecordNo: randomMrn('B'),
      admissionTime: '2026-09-20 09:00:00',
    });
    // createPatient 只覆盖基础三字段，病情字段单独补建/更新
    const upd = await admin.put(`/api/patients/${patient.id}`, {
      currentDiagnosis: '精神分裂症（偏执型）',
      presentIllness: '患者近三个月出现明显阳性症状，自语自笑，认为他人针对自己，睡眠差饮食一般。',
      currentMedication: '利培酮 4mg/日',
    });
    assert.equal(upd.code, 0, `更新患者病情字段失败：${upd.message}`);
    patient = upd.data;

    const res = await admin.post('/api/patients', {
      name: '李四',
      medicalRecordNo: randomMrn('B'),
      admissionTime: '2026-09-20 09:00:00',
      currentDiagnosis: '未匹配测试诊断',
    });
    assert.equal(res.code, 0, `创建未匹配患者失败：${res.message}`);
    unmatchedPatient = res.data;
  });

  it('B01 病种模板选项含 generic，诊断关键词自动匹配（共病词优先级正确）', async () => {
    const res = await admin.get('/api/records/progression-templates');
    assert.equal(res.code, 0, `获取模板选项失败：${res.message}`);
    const options = res.data.options;
    assert.ok(Array.isArray(options), 'data.options 应为数组');
    const keys = options.map((o) => o.key);
    for (const key of ['schizophrenia', 'bipolar', 'depression', 'anxiety', 'dementia', 'parkinson', 'generic']) {
      assert.ok(keys.includes(key), `模板选项缺少 ${key}`);
    }
    assert.ok(options.every((o) => o.label && typeof o.label === 'string'), '每个选项应有中文 label');

    // 关键词匹配（纯函数单测，不走 HTTP）
    assert.equal(recordProgressionService.match('精神分裂症（偏执型）').key, 'schizophrenia');
    assert.equal(recordProgressionService.match('双相情感障碍，目前为抑郁发作').key, 'bipolar');
    assert.equal(recordProgressionService.match('复发性抑郁障碍').key, 'depression');
    assert.equal(recordProgressionService.match('广泛性焦虑障碍').key, 'anxiety');
    assert.equal(recordProgressionService.match('帕金森病伴抑郁').key, 'parkinson', '帕金森应优先于抑郁共病词');
    assert.equal(recordProgressionService.match('阿尔茨海默病性痴呆').key, 'dementia', '痴呆模板应可匹配');
    assert.equal(recordProgressionService.match('未匹配测试诊断'), null);
    assert.equal(recordProgressionService.match(''), null);
  });

  it('B02 Mock 批量 3 份：序号/日期递增、五段结构、内容互不重复', async (t) => {
    if (!LLM_MOCK) {
      t.skip('后端非 Mock 模式，跳过（批量内容结构断言需 Mock）');
      return;
    }
    const res = await admin.post('/api/records/generate-batch', {
      patientId: patient.id,
      count: 3,
      diagnosis: '精神分裂症（偏执型）',
      history: '患者近三个月出现明显阳性症状，自语自笑，认为他人针对自己，睡眠差饮食一般。',
    });
    assert.equal(res.code, 0, `批量生成失败：${res.message}`);
    const data = res.data;

    assert.match(data.batchId, /^batch-\d+-[a-z0-9]+$/i, `batchId 格式不符：${data.batchId}`);
    assert.deepEqual(
      { key: data.template.key, label: data.template.label, matched: data.template.matched },
      { key: 'schizophrenia', label: '精神分裂症', matched: true },
      '模板应自动匹配精神分裂症',
    );
    assert.equal(data.baseDate, localToday(), 'baseDate 应为服务器本地当天');
    assert.equal(data.intervalDays, 3, '日期间隔应为 3 天');
    assert.equal(data.items.length, 3);
    assert.deepEqual(data.summary, { requested: 3, succeeded: 3, failed: 0 });

    const contents = [];
    data.items.forEach((item, i) => {
      assert.equal(item.status, 'ok', `第 ${i + 1} 份应生成成功`);
      assert.equal(item.seqNo, i + 1, '序号应从 1 递增');
      assert.equal(item.recordDate, plusDays(data.baseDate, 3 * i), '日期应每份 +3 天');
      assert.equal(item.mock, true, 'Mock 模式应标记 mock=true');
      assert.ok(item.raw && item.templateVersion, '应返回 raw 与 templateVersion');
      assertValidRecordContent(item.content, `第 ${i + 1} 份`);
      contents.push(item.content);
    });

    // 两两相似度 < 90%（批量去重的产品要求）
    for (let a = 0; a < contents.length; a += 1) {
      for (let b = a + 1; b < contents.length; b += 1) {
        const sim = similarityPercent(contents[a], contents[b]);
        assert.ok(sim < 90, `第 ${a + 1}/${b + 1} 份相似度 ${sim}% 应 < 90%`);
        assert.notEqual(contents[a], contents[b], '各份正文不应完全相同');
      }
    }
  });

  it('B03 批量保存 → 历史列表/详情返回 recordDate/seqNo/batchId', async () => {
    const batchId = `batch-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const baseDate = localToday();
    const records = [0, 1, 2].map((i) => ({
      seqNo: i + 1,
      recordDate: plusDays(baseDate, 3 * i),
      batchId,
      diagnosis: '双相情感障碍',
      history: '情绪波动',
      content: `批量保存测试正文第${i + 1}份，患者情绪较前稳定，睡眠改善，继续观察病情变化。`,
      // 第 1 条用 contentRaw，其余用生成结果字段名 raw（兼容两种前端映射写法）
      ...(i === 0 ? { contentRaw: `raw-${i + 1}` } : { raw: `raw-${i + 1}` }),
      templateVersion: '1.0.2+test',
    }));

    const save = await admin.post('/api/records/batch', {
      patientId: patient.id,
      batchId,
      diagnosis: '双相情感障碍',
      records,
    });
    assert.equal(save.code, 0, `批量保存失败：${save.message}`);
    assert.ok(Array.isArray(save.data), '批量保存应返回已保存记录数组');
    assert.equal(save.data.length, 3);
    save.data.forEach((row, i) => {
      assert.ok(row.id, '保存后应有 id');
      assert.equal(row.seqNo, i + 1);
      assert.equal(row.recordDate, plusDays(baseDate, 3 * i));
      assert.equal(row.batchId, batchId);
      assert.equal(row.patientId, patient.id);
      assert.equal(row.contentRaw, `raw-${i + 1}`, 'contentRaw / raw 均应正确入库');
    });

    const list = await admin.get(`/api/records?patientId=${patient.id}`);
    assert.equal(list.code, 0);
    const savedIds = new Set(save.data.map((r) => r.id));
    const listed = list.data.filter((r) => savedIds.has(r.id));
    assert.equal(listed.length, 3, '历史列表应包含整批 3 条记录');
    for (const row of listed) {
      assert.ok('recordDate' in row && 'seqNo' in row && 'batchId' in row, '列表应返回批量新字段');
      assert.equal(row.batchId, batchId);
    }

    // 详情接口也返回新字段（单份 CRUD 兼容）
    const detail = await admin.get(`/api/records/${save.data[0].id}`);
    assert.equal(detail.code, 0);
    assert.equal(detail.data.seqNo, 1);
    assert.equal(detail.data.recordDate, plusDays(baseDate, 0));
    assert.equal(detail.data.batchId, batchId);
    assert.equal(detail.data.contentRaw, 'raw-1');
  });

  it('B04 诊断无匹配 → 6011（HTTP 400，data.options 含 generic）；指定 generic 可生成', async (t) => {
    if (!LLM_MOCK) {
      t.skip('后端非 Mock 模式且无 Key，无法走到模板匹配分支（会先返回 6001）');
      return;
    }
    const res = await admin.post('/api/records/generate-batch', {
      patientId: unmatchedPatient.id,
      count: 2,
      history: '情绪不稳',
    });
    assert.equal(res.code, 6011, `无匹配病种应返回 6011，实际 ${res.code}`);
    assert.equal(res.status, 400, '6011 的 HTTP 状态应为 400');
    assert.equal(res.data.diagnosis, '未匹配测试诊断', 'data.diagnosis 应回显有效诊断');
    assert.ok(Array.isArray(res.data.options) && res.data.options.length >= 1, 'data.options 应为可选项数组');
    assert.ok(
      res.data.options.some((o) => o.key === 'generic'),
      'data.options 应包含 generic（generic 总是允许）',
    );

    // 指定 templateKey=generic 应成功，且 matched=false（非自动匹配）
    const forced = await admin.post('/api/records/generate-batch', {
      patientId: unmatchedPatient.id,
      count: 2,
      templateKey: 'generic',
      history: '情绪不稳，睡眠差',
    });
    assert.equal(forced.code, 0, `generic 强制生成应成功：${forced.message}`);
    assert.equal(forced.data.template.key, 'generic');
    assert.equal(forced.data.template.matched, false);
    assert.equal(forced.data.items.length, 2);
    for (const item of forced.data.items) {
      assert.equal(item.status, 'ok');
      assertValidRecordContent(item.content, `generic 第 ${item.seqNo} 份`);
    }
  });

  it('B05 count 越界 / 非法 templateKey / 批量保存空数据 → 2001', async (t) => {
    const tooFew = await admin.post('/api/records/generate-batch', { patientId: patient.id, count: 1 });
    assert.equal(tooFew.code, 2001, 'count=1 应返回 2001');
    assert.equal(tooFew.status, 400);

    const tooMany = await admin.post('/api/records/generate-batch', { patientId: patient.id, count: 31 });
    assert.equal(tooMany.code, 2001, 'count=31 应返回 2001');

    if (LLM_MOCK) {
      const badKey = await admin.post('/api/records/generate-batch', {
        patientId: patient.id,
        count: 2,
        templateKey: 'not-a-template',
      });
      assert.equal(badKey.code, 2001, '非法 templateKey 应返回 2001');
    } else {
      t.diagnostic('非 Mock 模式无 Key，非法 templateKey 会被 6001 前置拦截，跳过该断言');
    }

    const emptyBatch = await admin.post('/api/records/batch', { patientId: patient.id, records: [] });
    assert.equal(emptyBatch.code, 2001, '批量保存空数组应返回 2001');

    const emptyContent = await admin.post('/api/records/batch', {
      patientId: patient.id,
      records: [{ content: '' }],
    });
    assert.equal(emptyContent.code, 2001, '批量保存空正文应返回 2001');

    const badDate = await admin.post('/api/records/batch', {
      patientId: patient.id,
      records: [{ content: '正文', recordDate: '2026/11/24' }],
    });
    assert.equal(badDate.code, 2001, '非法 recordDate 应返回 2001');
  });

  it('B06 textSimilarity：归一化去空白标点，重复判定阈值为 90%', () => {
    assert.equal(normalize('患者 情绪稳定。'), normalize('患者情绪稳定'));
    assert.equal(normalize('A B，C！'), 'abc');
    assert.equal(similarityPercent('患者情绪稳定', '患者情绪稳定'), 100);
    assert.equal(similarityPercent('', ''), 100);
    assert.equal(similarityPercent('患者情绪稳定', ''), 0);
    assert.ok(similarityPercent('患者情绪稳定，睡眠可', '患者情绪稳定，睡眠差') < 90);
    assert.ok(isDuplicate('患者情绪稳定，睡眠一般。', '患者情绪稳定 睡眠一般！'));
    assert.ok(!isDuplicate('患者情绪稳定，睡眠一般。', '患者冲动外走，需加强看护。'));
  });
});
