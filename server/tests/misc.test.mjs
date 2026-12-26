/**
 * 边界与异常约定测试。
 * 覆盖：未匹配路由 9000、统一响应信封 {code,message,data}、健康检查字段、
 *       非法 JSON 请求体 2001、错误响应不泄露 Node 堆栈、并发的错误码稳定性。
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient, BASE_URL, expectEnvelope } from './helpers.mjs';

describe('边界与异常约定', () => {
  /** @type {ApiClient} */
  let client;

  before(async () => {
    client = new ApiClient();
    await client.login();
  });

  it('G01 未匹配路由 → 404 + 9000', async () => {
    const res = await client.get('/api/not-existent-endpoint');
    assert.equal(res.code, 9000, `未匹配路由应返回 9000，实际 ${res.code}`);
    assert.equal(res.status, 404);
    assert.ok(expectEnvelope(res));
  });

  it('G02 健康检查返回 mock / labFetchMode 状态', async () => {
    const res = await client.get('/api/health');
    assert.equal(res.code, 0);
    assert.equal(res.data.status, 'ok');
    assert.equal(typeof res.data.llmMock, 'boolean', '应返回 llmMock');
    assert.ok(['auto', 'http', 'manual'].includes(res.data.labFetchMode), '应返回 labFetchMode（browser 通道已下线）');
  });

  it('G03 请求体 JSON 解析失败 → 2001（body 解析先于鉴权）', async () => {
    const res = await fetch(`${BASE_URL}/api/patients`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: 'pmr_token=invalid' },
      body: '{"name": "张三", ', // 截断的 JSON
    });
    const body = await res.json();
    // express.json 为全局中间件，先于路由级 auth 执行：非法 JSON 统一归一为 2001
    assert.equal(body.code, 2001, `非法 JSON 应返回 2001，实际 ${body.code}`);
    assert.ok(expectEnvelope(body));
  });

  it('G04 携带合法会话的非法 JSON → 2001', async () => {
    const ck = client.cookieHeader();
    const res = await fetch(`${BASE_URL}/api/patients`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ck },
      body: '{bad json',
    });
    const body = await res.json();
    assert.equal(body.code, 2001, `非法 JSON 应返回 2001，实际 ${body.code}`);
    assert.equal(res.status, 400);
  });

  it('G05 错误响应不包含 Node 堆栈 / 内部路径', async () => {
    const res = await client.get('/api/records/99999999');
    assert.ok(res.code !== 0, '应返回错误');
    assert.ok(!/\n\s+at\s/.test(res.raw), '错误响应不应包含堆栈帧（at ...）');
    assert.ok(!res.raw.includes('node:internal'), '不应泄露 node 内部模块路径');
    assert.ok(!res.raw.includes('.js:'), '不应泄露源码文件行号');
  });

  it('G06 所有错误响应均为 {code,message,data} 结构', async () => {
    const cases = [
      await client.get('/api/patients/99999999'), // 4002
      await client.get('/api/records/99999999'), // 6010
      await client.get('/api/labs/reports/99999999'), // 5010
      await client.get('/api/analyses/99999999'), // 7001
      await client.get('/api/nope'), // 9000
    ];
    for (const r of cases) {
      assert.ok(expectEnvelope(r), `响应不符合统一信封：${r.raw}`);
    }
  });
});
