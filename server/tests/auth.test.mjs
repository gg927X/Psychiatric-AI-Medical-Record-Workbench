/**
 * T02 认证接口测试。
 * 覆盖：登录成功（200 + HttpOnly Cookie）、登录失败（1001）、未登录访问（1002）、
 *       携带会话访问 /me、登出后受保护接口 1002。
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient, ADMIN, BASE_URL, expectEnvelope } from './helpers.mjs';

describe('认证 /api/auth', () => {
  before(async () => {
    // 健康检查，确保后端已就绪
    const ping = await new ApiClient().get('/api/health');
    assert.equal(ping.code, 0, `后端未就绪：${BASE_URL}`);
  });

  it('A01 登录成功：200 + code=0 + HttpOnly Cookie', async () => {
    const client = new ApiClient();
    const res = await client.raw('POST', '/api/auth/login', {
      body: { username: ADMIN.username, password: ADMIN.password },
    });
    const body = await res.json();
    assert.equal(res.status, 200, 'HTTP 状态应为 200');
    assert.equal(body.code, 0, '业务码应为 0');
    assert.equal(body.data.user.username, 'admin');

    const setCookies = res.headers.getSetCookie();
    const tokenCookie = setCookies.find((c) => c.startsWith('pmr_token='));
    assert.ok(tokenCookie, '应下发 pmr_token Cookie');
    assert.match(tokenCookie, /HttpOnly/i, 'Cookie 必须为 HttpOnly');
    assert.match(tokenCookie, /SameSite=Lax/i, 'Cookie 应为 SameSite=Lax');
  });

  it('A02 登录失败：错误密码返回 1001', async () => {
    const client = new ApiClient();
    const res = await client.post('/api/auth/login', { username: 'admin', password: 'wrong-pass' });
    assert.equal(res.code, 1001, '错误密码应返回 1001');
    assert.equal(res.status, 401);
    assert.ok(expectEnvelope(res), '响应须为 {code,message,data}');
  });

  it('A03 登录失败：不存在账号返回 1001', async () => {
    const client = new ApiClient();
    const res = await client.post('/api/auth/login', { username: 'no_such_user', password: 'x' });
    assert.equal(res.code, 1001);
  });

  it('A04 参数校验：空用户名返回 2001', async () => {
    const client = new ApiClient();
    const res = await client.post('/api/auth/login', { username: '', password: 'x' });
    assert.equal(res.code, 2001, '空参数应返回 2001');
    assert.equal(res.status, 400);
  });

  it('A05 未登录访问 /api/auth/me 返回 1002', async () => {
    const client = new ApiClient();
    const res = await client.get('/api/auth/me');
    assert.equal(res.code, 1002);
    assert.equal(res.status, 401);
  });

  it('A06 非法 token 访问受保护接口返回 1002', async () => {
    const client = new ApiClient().setCookie('pmr_token', 'not-a-valid-jwt');
    const res = await client.get('/api/auth/me');
    assert.equal(res.code, 1002);
  });

  it('A07 登录后 /api/auth/me 返回当前用户', async () => {
    const client = new ApiClient();
    const login = await client.login();
    assert.equal(login.code, 0);
    const me = await client.get('/api/auth/me');
    assert.equal(me.code, 0);
    assert.equal(me.data.username, 'admin');
    assert.ok(me.data.id, '应返回用户 id');
  });

  it('A08 登出后受保护接口返回 1002（Cookie 被清除）', async () => {
    const client = new ApiClient();
    await client.login();
    const beforeLogout = await client.get('/api/auth/me');
    assert.equal(beforeLogout.code, 0, '登出前应可访问');

    const logout = await client.post('/api/auth/logout');
    assert.equal(logout.code, 0, '登出接口应返回 0');

    const afterLogout = await client.get('/api/auth/me');
    assert.equal(afterLogout.code, 1002, '登出后应返回 1002');
  });
});
