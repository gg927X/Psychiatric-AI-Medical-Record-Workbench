/**
 * T05 用户配置安全测试。
 * 覆盖：GET /api/settings 绝不泄露明文 Key、PUT 保存即时生效且仍不泄露、
 *       POST /api/settings/test 在未配置/无效 Key 时返回 3001（Mock 模式下返回可用）。
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient, LLM_MOCK } from './helpers.mjs';

const SECRET = 'sk-qa-fake-secret-0123456789abcdef';

describe('用户配置 /api/settings', () => {
  /** @type {ApiClient} */
  let client;

  before(async () => {
    client = new ApiClient();
    const login = await client.login();
    assert.equal(login.code, 0, '前置登录失败');
    // 起始状态：清除 Key，保证用例可重复
    await client.put('/api/settings', { apiKey: '' });
  });

  after(async () => {
    // 还原：清除测试写入的 Key
    if (client) await client.put('/api/settings', { apiKey: '' });
  });

  it('B01 GET /api/settings 不含 apiKey 字段', async () => {
    const res = await client.get('/api/settings');
    assert.equal(res.code, 0);
    assert.ok(!('apiKey' in res.data), '响应体不得出现 apiKey 字段');
    assert.ok(!('deepseekApiKey' in res.data), '响应体不得出现 deepseekApiKey 字段');
    assert.equal(typeof res.data.hasApiKey, 'boolean', '应返回 hasApiKey 布尔值');
    assert.ok(!/apiKey"\s*:/.test(res.raw), '原始报文不得包含 apiKey 键');
  });

  it('B02 PUT 保存 Key 后 GET 仍不泄露明文且 hasApiKey=true', async () => {
    const put = await client.put('/api/settings', { apiKey: SECRET, modelName: 'deepseek-chat' });
    assert.equal(put.code, 0, '保存应成功');
    assert.equal(put.data.hasApiKey, true, '保存后 hasApiKey 应为 true');
    assert.ok(!put.raw.includes(SECRET), '保存响应不得回显明文 Key');

    const get = await client.get('/api/settings');
    assert.equal(get.code, 0);
    assert.equal(get.data.hasApiKey, true, '再次读取应即时生效');
    assert.ok(!get.raw.includes(SECRET), 'GET 响应不得泄露明文 Key');
  });

  it('B03 PUT 空字符串清除 Key', async () => {
    const put = await client.put('/api/settings', { apiKey: '' });
    assert.equal(put.code, 0);
    assert.equal(put.data.hasApiKey, false, '空字符串应视为清除');
    const get = await client.get('/api/settings');
    assert.equal(get.data.hasApiKey, false);
  });

  it('B04 POST /api/settings/test —— Mock 模式视为可用', async (t) => {
    if (!LLM_MOCK) {
      t.skip('后端非 Mock 模式，跳过（Mock 专用断言）');
      return;
    }
    const res = await client.post('/api/settings/test', {});
    assert.equal(res.code, 0, 'Mock 模式应返回成功');
    assert.equal(res.data.mock, true, '响应应标记 mock=true');
  });

  it('B05 POST /api/settings/test —— 未配置 Key 返回 3001', async (t) => {
    if (LLM_MOCK) {
      t.skip('后端为 Mock 模式，无法验证 3001（Mock 直接返回成功）');
      return;
    }
    // 确保清除 Key
    await client.put('/api/settings', { apiKey: '' });
    const res = await client.post('/api/settings/test', {});
    assert.equal(res.code, 3001, `未配置 Key 应返回 3001，实际 ${res.code}`);
  });

  it('B06 POST /api/settings/test —— 无效 Key 返回 3001（无外网时记 BLOCKED）', async (t) => {
    if (LLM_MOCK) {
      t.skip('后端为 Mock 模式，无法验证 3001');
      return;
    }
    const res = await client.post('/api/settings/test', { apiKey: 'sk-invalid-key-000' });
    if (res.code === 3001) {
      assert.equal(res.code, 3001);
      return;
    }
    if (res.code === 3004) {
      t.diagnostic('BLOCKED：运行机无法访问 api.deepseek.com，无效 Key 归为超时 3004，未能验证 3001');
      return;
    }
    assert.fail(`无效 Key 应返回 3001（或网络不可达 3004），实际 ${res.code} ${res.message}`);
  });
});
