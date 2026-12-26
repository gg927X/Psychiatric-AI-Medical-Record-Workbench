/**
 * 自助注册接口测试（POST /api/auth/register、GET /api/auth/register-status）。
 *
 * 覆盖：
 *   - R01 register-status 返回是否开放注册（默认开放）；
 *   - R02 注册成功：code=0、下发 HttpOnly Cookie（注册即登录）、用户ID为 8 位纯数字；
 *   - R03 密码不做复杂度限制：1 位密码即可注册；空密码 / 超长（>72 字节）被拒；
 *   - R04 用户名非法 / 重复 → 2001 / 1003；
 *   - R05 提权防护：请求体夹带 role:'admin' 无效，注册账号恒为 user，且访问 /api/users 返回 1005；
 *   - R06 数据隔离：注册用户看到的患者列表与管理员互不可见；
 *   - R07 注册后可用同一密码正常登录，登出后受保护接口回到 1002。
 *
 * 说明：测试全部使用虚构账号，跑完自动删除。
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient, createPatient, randomMrn } from './helpers.mjs';

/** 生成唯一用户名（3~32 位，仅字母数字下划线） */
function uniqueUsername(prefix = 'qa_reg') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

describe('自助注册 /api/auth/register', () => {
  /** @type {ApiClient} */
  let admin;
  /** 待清理的账号 { id, username, password } */
  const created = [];

  before(async () => {
    admin = new ApiClient();
    assert.equal((await admin.login()).code, 0, 'admin 登录失败');
    const status = await new ApiClient().get('/api/auth/register-status');
    assert.equal(status.code, 0, 'register-status 应可匿名访问');
    assert.equal(status.data.enabled, true, '测试环境应开放注册（ALLOW_REGISTRATION 未关闭）');
  });

  after(async () => {
    for (const u of created) {
      try {
        await admin.del(`/api/users/${u.id}`);
      } catch {
        /* ignore：清理失败不掩盖真实断言 */
      }
    }
  });

  it('R01 register-status 可匿名访问且返回 enabled + 密码策略', async () => {
    const res = await new ApiClient().get('/api/auth/register-status');
    assert.equal(res.code, 0, `应返回 200，实际 ${res.code} ${res.message}`);
    assert.equal(typeof res.data.enabled, 'boolean', 'data.enabled 应为布尔');
    assert.equal(res.data.passwordPolicy, 'none', '密码策略应为 none（不做复杂度限制）');
  });

  it('R02 注册成功：下发 HttpOnly Cookie，注册即登录，用户ID 8 位', async () => {
    const username = uniqueUsername();
    const client = new ApiClient();
    const res = await client.raw('POST', '/api/auth/register', {
      body: { username, password: '1', displayName: '注册测试' },
    });
    const body = await res.json();
    assert.equal(res.status, 200, `HTTP 应为 200，实际 ${res.status}`);
    assert.equal(body.code, 0, `注册应成功，实际 ${body.code} ${body.message}`);

    const user = body.data.user;
    created.push({ id: user.id, username });
    assert.equal(user.username, username);
    assert.equal(user.role, 'user', '自助注册的账号必须是普通用户');
    assert.equal(user.displayName, '注册测试', '显示名应写入');
    assert.match(String(user.userNo), /^\d{8}$/, `用户ID应为 8 位纯数字，实际「${user.userNo}」`);
    assert.equal(Number(user.userNo), 10000000 + user.id, '用户ID应 = 10000000 + id');

    const cookies = res.headers.getSetCookie();
    const tokenCookie = cookies.find((c) => c.startsWith('pmr_token='));
    assert.ok(tokenCookie, '注册成功应下发 pmr_token Cookie（注册即登录）');
    assert.match(tokenCookie, /HttpOnly/i, '注册下发的 Cookie 也必须 HttpOnly');

    // 同一个会话立刻可访问受保护接口（raw 不自带 Cookie 落库，这里按浏览器行为手动吸收）
    client.storeCookies(res);
    const me = await client.get('/api/auth/me');
    assert.equal(me.code, 0, '注册后当前会话应已登录');
    assert.equal(me.data.username, username);
  });

  it('R03 密码不做复杂度限制：1 位密码可注册，空密码与超长密码被拒', async () => {
    // 1 位纯数字密码
    const one = uniqueUsername('qa_pwd1');
    const client = new ApiClient();
    const okRes = await client.post('/api/auth/register', {
      username: one,
      password: '1',
    });
    assert.equal(okRes.code, 0, `1 位密码应被接受，实际 ${okRes.code} ${okRes.message}`);
    created.push({ id: okRes.data.user.id, username: one });

    // 纯特殊字符、含空格的密码同样允许
    const weird = uniqueUsername('qa_pwd2');
    const weirdRes = await new ApiClient().post('/api/auth/register', {
      username: weird,
      password: '  !@#  ',
    });
    assert.equal(weirdRes.code, 0, `特殊字符密码应被接受，实际 ${weirdRes.code} ${weirdRes.message}`);
    created.push({ id: weirdRes.data.user.id, username: weird });

    // 空密码拒绝
    const empty = await new ApiClient().post('/api/auth/register', {
      username: uniqueUsername('qa_pwd3'),
      password: '',
    });
    assert.equal(empty.code, 2001, `空密码应返回 2001，实际 ${empty.code}`);

    // 超过 bcrypt 有效长度（72 字节）拒绝，而不是静默截断
    const tooLong = await new ApiClient().post('/api/auth/register', {
      username: uniqueUsername('qa_pwd4'),
      password: 'x'.repeat(73),
    });
    assert.equal(tooLong.code, 2001, `超长密码应返回 2001，实际 ${tooLong.code}`);
  });

  it('R04 用户名非法 / 重复 → 2001 / 1003', async () => {
    const bad = await new ApiClient().post('/api/auth/register', {
      username: 'bad name!',
      password: '1',
    });
    assert.equal(bad.code, 2001, `非法用户名应返回 2001，实际 ${bad.code}`);

    const short = await new ApiClient().post('/api/auth/register', {
      username: 'ab',
      password: '1',
    });
    assert.equal(short.code, 2001, `过短用户名应返回 2001，实际 ${short.code}`);

    const dup = await new ApiClient().post('/api/auth/register', {
      username: 'admin',
      password: '1',
    });
    assert.equal(dup.code, 1003, `与既有账号重名应返回 1003，实际 ${dup.code}`);
    assert.equal(dup.status, 409);
  });

  it('R05 提权防护：请求体夹带 role=admin 无效', async () => {
    const username = uniqueUsername('qa_esc');
    const client = new ApiClient();
    const res = await client.post('/api/auth/register', {
      username,
      password: '1',
      role: 'admin',
      // 同时试试伪造 userNo，注册接口不应接受
      userNo: '99999999',
    });
    assert.equal(res.code, 0, `注册应成功，实际 ${res.code} ${res.message}`);
    created.push({ id: res.data.user.id, username });
    assert.equal(res.data.user.role, 'user', '夹带 role=admin 不得生效');
    assert.notEqual(String(res.data.user.userNo), '99999999', '夹带 userNo 不得生效');

    const forbidden = await client.get('/api/users');
    assert.equal(forbidden.code, 1005, `注册用户访问用户管理应返回 1005，实际 ${forbidden.code}`);
  });

  it('R06 数据隔离：注册用户与管理员互不可见对方患者', async () => {
    const username = uniqueUsername('qa_iso');
    const client = new ApiClient();
    const reg = await client.post('/api/auth/register', { username, password: '1' });
    assert.equal(reg.code, 0, `注册应成功，实际 ${reg.code} ${reg.message}`);
    created.push({ id: reg.data.user.id, username });

    const mine = await createPatient(client, { medicalRecordNo: randomMrn('QAR') });

    // 注册用户看不到 admin 的既有患者（取 admin 列表第一条）
    const adminPatients = await admin.get('/api/patients?page=1&pageSize=1');
    assert.equal(adminPatients.code, 0);
    if (adminPatients.data.list.length > 0) {
      const foreignId = adminPatients.data.list[0].id;
      const denied = await client.get(`/api/patients/${foreignId}`);
      assert.equal(denied.code, 4002, `访问他人患者应返回 4002，实际 ${denied.code}`);
    }

    // admin 也看不到注册用户新建的患者
    const adminView = await admin.get(`/api/patients/${mine.id}`);
    assert.equal(adminView.code, 4002, `admin 不应看到注册用户的患者，实际 ${adminView.code}`);
  });

  it('R07 注册后可用同一密码登录；登出后受保护接口回到 1002', async () => {
    const username = uniqueUsername('qa_login');
    const password = '1';
    const reg = await new ApiClient().post('/api/auth/register', { username, password });
    assert.equal(reg.code, 0, `注册应成功，实际 ${reg.code} ${reg.message}`);
    created.push({ id: reg.data.user.id, username });

    const fresh = new ApiClient();
    const login = await fresh.login(username, password);
    assert.equal(login.code, 0, `注册账号应能用 1 位密码登录，实际 ${login.code} ${login.message}`);
    assert.equal(login.data.user.role, 'user');

    const logout = await fresh.post('/api/auth/logout');
    assert.equal(logout.code, 0);
    fresh.cookies.clear();
    const after = await fresh.get('/api/auth/me');
    assert.equal(after.code, 1002, `登出后应返回 1002，实际 ${after.code}`);
  });
});
