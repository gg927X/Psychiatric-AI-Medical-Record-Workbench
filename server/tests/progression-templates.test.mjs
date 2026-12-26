/**
 * 病种管理（record_progression_templates）后端测试。
 *
 * 覆盖：
 *  - 默认 7 个内置模板（含 prompt / keywords / builtin / enabled）；
 *  - 管理员 CRUD：自定义病种创建（key 自动生成）、关键词多分隔符归一、部分更新、删除；
 *  - 内置模板可编辑 prompt 且批量附加指令立即使用 DB 最新内容（buildInstruction 走 DB）；
 *  - 内置模板不可删除；reset 恢复文件默认；自定义不可 reset；
 *  - generic（通用模板）始终可用：enabled=false 被强制保持启用，列表 / 6011 options 必含；
 *  - 停用自定义模板后不再参与自动匹配；删除后 match 返回 null；
 *  - 非管理员访问 → 1005；zod 参数校验 → 2001；
 *  - Mock 模式下：6011 后选择自定义 templateKey 可批量生成（批次使用 DB 模板）。
 *
 * 说明：本进程内直接 import 的 service 通过 DB_PATH 指向测试服务同一个 SQLite（QA_DB_PATH），
 *       用于验证「DB 优先」链路；不写库（写操作全部走测试服务的后台 API）。
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  ApiClient,
  LLM_MOCK,
  USER2,
  createPatient,
  ensureSecondUser,
  randomMrn,
  resolveDbPath,
} from './helpers.mjs';

// 让本进程内的 recordProgressionService 读取与测试服务相同的测试库（必须在 import 前设置）
process.env.DB_PATH = resolveDbPath();
const { recordProgressionService: service } = await import('../src/services/recordProgressionService.js');
const builtins = await import('../src/prompts/progressionBuiltins.js');

const BUILTIN_KEYS = ['schizophrenia', 'bipolar', 'depression', 'anxiety', 'dementia', 'parkinson', 'generic'];
const KEY_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
const SEGMENT_KEYWORDS = ['患者近期精神', '模拟病情变化', '生命体征模拟', '精神检查', '处理方案'];

/** 断言一份 Mock 正文满足 180-260 字 + 五段关键词按序 */
function assertRecordContent(content, label) {
  assert.equal(typeof content, 'string', `${label} 正文应为字符串`);
  assert.ok(content.length >= 180 && content.length <= 260, `${label} 字数应在 180-260，实际 ${content.length}`);
  let cursor = -1;
  for (const kw of SEGMENT_KEYWORDS) {
    const idx = content.indexOf(kw);
    assert.ok(idx >= 0, `${label} 缺少段落关键词「${kw}」`);
    assert.ok(idx > cursor, `${label} 段落关键词「${kw}」顺序错误`);
    cursor = idx;
  }
}

describe('病种管理 /api/system/progression-templates', () => {
  /** @type {ApiClient} */
  let admin;
  /** @type {object} 诊断未被任何内置模板命中的患者（用于 6011） */
  let unmatchedPatient;
  /** @type {string[]} 本测试创建的自定义模板 key（用于清理） */
  const createdKeys = [];
  /** 清理时需恢复的内置模板 key */
  const touchedBuiltins = new Set();

  before(async () => {
    admin = new ApiClient();
    assert.equal((await admin.login()).code, 0, 'admin 登录失败');
    await ensureSecondUser(admin);
    unmatchedPatient = await createPatient(admin, {
      name: '张三',
      medicalRecordNo: randomMrn('P'),
      admissionTime: '2026-09-20 09:00:00',
    });
    const upd = await admin.put(`/api/patients/${unmatchedPatient.id}`, {
      currentDiagnosis: '未匹配病种测试诊断',
      presentIllness: '患者近三个月睡眠差，情绪不稳。',
    });
    assert.equal(upd.code, 0, `更新患者诊断失败：${upd.message}`);
    unmatchedPatient = upd.data;
  });

  after(async () => {
    if (!admin) return;
    // 恢复本测试改过的内置模板，删除创建的自定义模板（best-effort，避免污染后续套件）
    for (const key of touchedBuiltins) {
      try {
        await admin.post(`/api/system/progression-templates/${key}/reset`);
      } catch {
        /* ignore */
      }
    }
    for (const key of createdKeys) {
      try {
        await admin.del(`/api/system/progression-templates/${key}`);
      } catch {
        /* ignore */
      }
    }
  });

  it('P01 默认 7 个内置模板：含 prompt/keywords/builtin/enabled，且 generic 在列表与选项中', async () => {
    const res = await admin.get('/api/system/progression-templates');
    assert.equal(res.code, 0, `获取病种模板失败：${res.message}`);
    const items = res.data.items;
    assert.ok(Array.isArray(items), 'data.items 应为数组');
    for (const key of BUILTIN_KEYS) {
      const item = items.find((x) => x.key === key);
      assert.ok(item, `缺少内置模板 ${key}`);
      assert.equal(item.builtin, true, `${key} 应为内置`);
      assert.equal(item.enabled, true, `${key} 默认应启用`);
      assert.ok(Array.isArray(item.keywords), `${key}.keywords 应为字符串数组`);
      assert.ok(typeof item.prompt === 'string' && item.prompt.length > 0, `${key} 应返回 prompt 全文`);
      assert.ok('updatedAt' in item, `${key} 应返回 updatedAt`);
    }
    // 内置模板的 prompt 默认来自文件
    const sch = items.find((x) => x.key === 'schizophrenia');
    assert.equal(sch.prompt, builtins.readBuiltinPrompt('schizophrenia'));

    // 生成侧选项（/api/records/progression-templates）包含全部内置 key，generic 始终在
    const opts = await admin.get('/api/records/progression-templates');
    assert.equal(opts.code, 0);
    const keys = opts.data.options.map((o) => o.key);
    for (const key of BUILTIN_KEYS) assert.ok(keys.includes(key), `生成侧选项缺少 ${key}`);
    assert.equal(keys[keys.length - 1], 'generic', 'generic 应排在选项最后');

    // 同进程 service 读取同一 DB：内置匹配语义保持
    assert.equal(service.match('帕金森病伴抑郁').key, 'parkinson');
    assert.equal(service.match('双相情感障碍，目前为抑郁发作').key, 'bipolar');
    assert.equal(service.match('阿尔茨海默病性痴呆').key, 'dementia');
    assert.equal(service.match('未匹配病种测试诊断'), null);
    assert.equal(service.getProgressionText('schizophrenia'), builtins.readBuiltinPrompt('schizophrenia'));
  });

  it('P02 非管理员访问病种管理 → 1005', async () => {
    const user = new ApiClient();
    assert.equal((await user.login(USER2.username, USER2.password)).code, 0, '第二账号登录失败');
    const read = await user.get('/api/system/progression-templates');
    assert.equal(read.code, 1005, `普通用户读取应 1005，实际 ${read.code}`);
    const write = await user.post('/api/system/progression-templates', {
      label: '越权',
      prompt: '越权',
    });
    assert.equal(write.code, 1005, `普通用户创建应 1005，实际 ${write.code}`);
  });

  it('P03 创建自定义病种：key 自动生成、关键词归一化、match/getProgressionText 命中', async () => {
    const prompt = '自定义进展参考：早期以测试病种A症状为主，随后逐渐缓解，护理重点为安全观察。';
    const res = await admin.post('/api/system/progression-templates', {
      label: '测试自定义病种',
      keywords: ' 测试病种A、测试病种B， 测试病种C ,测试病种D ',
      prompt,
      enabled: true,
    });
    assert.equal(res.code, 0, `创建自定义病种失败：${res.message}`);
    const item = res.data;
    createdKeys.push(item.key);
    assert.match(item.key, KEY_RE, `自定义 key 应合法：${item.key}`);
    assert.match(item.key, /^custom-\d+-[a-z0-9]+$/, '自定义 key 应形如 custom-<timestamp>-<rand>');
    assert.deepEqual(item.keywords, ['测试病种A', '测试病种B', '测试病种C', '测试病种D']);
    assert.equal(item.builtin, false);
    assert.equal(item.enabled, true);

    // 同进程 service 立即命中（DB 优先）
    const matched = service.match('测试病种B相关障碍');
    assert.ok(matched, '应为自定义关键词命中');
    assert.equal(matched.key, item.key);
    assert.equal(matched.label, '测试自定义病种');
    assert.equal(service.getProgressionText(item.key), prompt);

    // 管理列表 & 生成侧选项同步可见
    const list = await admin.get('/api/system/progression-templates');
    assert.ok(list.data.items.some((x) => x.key === item.key), '管理列表应包含自定义病种');
    const opts = await admin.get('/api/records/progression-templates');
    assert.ok(opts.data.options.some((o) => o.key === item.key), '生成侧选项应包含启用中的自定义病种');
  });

  it('P04 更新内置 prompt 后 buildInstruction 立即使用 DB 内容；reset 恢复文件默认', async () => {
    touchedBuiltins.add('schizophrenia');
    const marker = `数据库最新进展MARKER-${Date.now()}`;
    const newPrompt = `${marker}：本段用于验证批量生成读取数据库最新提示词，而非内置文件。`;
    const upd = await admin.put('/api/system/progression-templates/schizophrenia', {
      prompt: newPrompt,
      label: '精神分裂症（后台改名）',
    });
    assert.equal(upd.code, 0, `更新内置模板失败：${upd.message}`);
    assert.equal(upd.data.prompt, newPrompt);
    assert.equal(upd.data.label, '精神分裂症（后台改名）');
    assert.ok(upd.data.updatedAt, '更新后应返回 updatedAt');

    // 测试进程 service 读取 DB 最新内容
    assert.equal(service.getProgressionText('schizophrenia'), newPrompt);
    const instruction = service.buildInstruction({
      index: 2,
      count: 3,
      recordDate: '2026-11-27',
      intervalDays: 3,
      template: { key: 'schizophrenia', label: upd.data.label },
      priorRecords: ['第一份正文'],
      attempt: 1,
    });
    assert.ok(instruction.includes(marker), '批量附加指令应使用 DB 最新 prompt');
    assert.ok(!instruction.includes('# 病种：精神分裂症'), '不应再使用内置文件旧内容');
    assert.ok(instruction.includes('第 2 份') && instruction.includes('2026-11-27'));
    assert.ok(instruction.includes('必须更换症状组合'), '重试时应加强去重要求');

    // reset 恢复文件默认
    const reset = await admin.post('/api/system/progression-templates/schizophrenia/reset');
    assert.equal(reset.code, 0, `恢复默认失败：${reset.message}`);
    assert.equal(reset.data.prompt, builtins.readBuiltinPrompt('schizophrenia'));
    assert.equal(reset.data.label, '精神分裂症');
    assert.equal(reset.data.enabled, true);
    assert.equal(service.getProgressionText('schizophrenia'), builtins.readBuiltinPrompt('schizophrenia'));
  });

  it('P05 generic 始终可用：禁止停用（强制启用）、列表/6011 options 必含', async (t) => {
    touchedBuiltins.add('generic');
    const upd = await admin.put('/api/system/progression-templates/generic', {
      enabled: false,
      prompt: '通用模板自定义进展：用于验证通用模板不可停用。',
    });
    assert.equal(upd.code, 0, `更新 generic 失败：${upd.message}`);
    assert.equal(upd.data.enabled, true, 'generic 不允许停用，应被强制保持启用');
    assert.equal(upd.data.prompt, '通用模板自定义进展：用于验证通用模板不可停用。');

    // 管理列表 / 生成侧选项 / service 列表都仍含 generic
    const list = await admin.get('/api/system/progression-templates');
    const generic = list.data.items.find((x) => x.key === 'generic');
    assert.ok(generic && generic.enabled === true);
    const opts = await admin.get('/api/records/progression-templates');
    assert.ok(opts.data.options.some((o) => o.key === 'generic'), '生成侧选项必含 generic');
    assert.ok(service.listTemplates().some((o) => o.key === 'generic'), 'service 列表必含 generic');

    // 6011 兜底 options 必含 generic（Mock 模式才能走到模板匹配分支）
    if (LLM_MOCK) {
      const res = await admin.post('/api/records/generate-batch', {
        patientId: unmatchedPatient.id,
        count: 2,
      });
      assert.equal(res.code, 6011, `无匹配应 6011，实际 ${res.code}`);
      const optionKeys = res.data.options.map((o) => o.key);
      assert.ok(optionKeys.includes('generic'), '6011 data.options 必含 generic');
    } else {
      t.diagnostic('非 Mock 且无 Key，6011 需真实 Key 才能走到模板匹配分支；generic 已在列表接口验证');
    }

    const reset = await admin.post('/api/system/progression-templates/generic/reset');
    assert.equal(reset.code, 0);
    assert.equal(reset.data.enabled, true);
    assert.equal(service.getProgressionText('generic'), builtins.readBuiltinPrompt('generic'));
  });

  it('P06 Mock 模式下：6011 后按自定义 templateKey 批量生成（批次使用 DB 模板）', async (t) => {
    if (!LLM_MOCK) {
      t.skip('非 Mock 模式且无 Key，批量生成会先返回 6001');
      return;
    }
    const customKey = createdKeys[0];
    assert.ok(customKey, '依赖 P03 创建的自定义病种');
    const res = await admin.post('/api/records/generate-batch', {
      patientId: unmatchedPatient.id,
      count: 2,
      templateKey: customKey,
      history: '患者近三个月睡眠差，情绪不稳。',
    });
    assert.equal(res.code, 0, `按自定义模板批量生成失败：${res.message}`);
    assert.equal(res.data.template.key, customKey);
    assert.equal(res.data.template.label, '测试自定义病种');
    assert.equal(res.data.template.matched, false, '显式指定属非自动匹配');
    assert.equal(res.data.items.length, 2);
    assert.deepEqual(res.data.summary, { requested: 2, succeeded: 2, failed: 0 });
    for (const item of res.data.items) {
      assert.equal(item.status, 'ok');
      assertRecordContent(item.content, `自定义模板第 ${item.seqNo} 份`);
    }
  });

  it('P07 参数校验：label/prompt 越界、空 patch、非法 key、未知 key → 2001', async () => {
    const emptyLabel = await admin.post('/api/system/progression-templates', { label: ' ', prompt: '内容' });
    assert.equal(emptyLabel.code, 2001, '空病种名应 2001');
    const longLabel = await admin.post('/api/system/progression-templates', {
      label: '病'.repeat(51),
      prompt: '内容',
    });
    assert.equal(longLabel.code, 2001, '超长病种名应 2001');
    const emptyPrompt = await admin.post('/api/system/progression-templates', { label: '病种', prompt: ' ' });
    assert.equal(emptyPrompt.code, 2001, '空提示词应 2001');
    const longPrompt = await admin.post('/api/system/progression-templates', {
      label: '病种',
      prompt: 'a'.repeat(20001),
    });
    assert.equal(longPrompt.code, 2001, '超长提示词应 2001');

    const emptyPatch = await admin.put('/api/system/progression-templates/schizophrenia', {});
    assert.equal(emptyPatch.code, 2001, '空 patch 应 2001');
    const badKey = await admin.put('/api/system/progression-templates/Bad_Key', { label: 'x' });
    assert.equal(badKey.code, 2001, '非法 key 应 2001');
    const unknownKey = await admin.put('/api/system/progression-templates/custom-not-exist', { label: 'x' });
    assert.equal(unknownKey.code, 2001, '未知 key 应 2001');
    const unknownReset = await admin.post('/api/system/progression-templates/custom-not-exist/reset');
    assert.equal(unknownReset.code, 2001, '未知 key reset 应 2001');
    const customReset = await admin.post(`/api/system/progression-templates/${createdKeys[0]}/reset`);
    assert.equal(customReset.code, 2001, '自定义模板不可 reset');
  });

  it('P08 自定义可停用/删除；内置不可删除；停用后不再自动匹配', async () => {
    // 内置删除一律拒绝（含 generic）
    for (const key of ['schizophrenia', 'generic']) {
      const del = await admin.del(`/api/system/progression-templates/${key}`);
      assert.equal(del.code, 2001, `内置模板 ${key} 不应可删除`);
    }

    // 新建一个带数组关键词的自定义模板（验证数组入参 + 停用语义）
    const created = await admin.post('/api/system/progression-templates', {
      label: '可停用病种',
      keywords: ['可停用关键词A', '可停用关键词B'],
      prompt: '可停用病种进展参考：用于验证停用后不参与自动匹配。',
      enabled: true,
    });
    assert.equal(created.code, 0, `创建可停用病种失败：${created.message}`);
    const key = created.data.key;
    createdKeys.push(key);
    assert.deepEqual(created.data.keywords, ['可停用关键词A', '可停用关键词B']);
    assert.equal(service.match('可停用关键词A').key, key);

    // 停用后：不再匹配、不出现在生成侧选项，但后台列表仍可见（enabled=false）
    const disabled = await admin.put(`/api/system/progression-templates/${key}`, { enabled: false });
    assert.equal(disabled.code, 0, `停用失败：${disabled.message}`);
    assert.equal(disabled.data.enabled, false);
    assert.equal(service.match('可停用关键词A'), null, '停用后不应再自动匹配');
    const opts = await admin.get('/api/records/progression-templates');
    assert.ok(!opts.data.options.some((o) => o.key === key), '停用模板不应出现在生成侧选项');
    const adminList = await admin.get('/api/system/progression-templates');
    const listed = adminList.data.items.find((x) => x.key === key);
    assert.ok(listed, '后台列表应仍能看到停用模板');
    assert.equal(listed.enabled, false);

    // 删除自定义 → 删除后不可再匹配、读取 prompt 报 2001
    const del = await admin.del(`/api/system/progression-templates/${key}`);
    assert.equal(del.code, 0, `删除自定义模板失败：${del.message}`);
    assert.equal(del.data, null);
    assert.equal(service.match('可停用关键词A'), null);
    const listAfter = await admin.get('/api/system/progression-templates');
    assert.ok(!listAfter.data.items.some((x) => x.key === key), '删除后管理列表不应再包含');
    assert.throws(() => service.getProgressionText(key), /病种进展模板不存在/);
    // 清理记录，避免 after() 重复删除
    createdKeys.splice(createdKeys.indexOf(key), 1);

    // 删除不存在的自定义 key → 2001
    const delUnknown = await admin.del('/api/system/progression-templates/custom-not-exist');
    assert.equal(delUnknown.code, 2001, '删除不存在的 key 应 2001');
  });
});
