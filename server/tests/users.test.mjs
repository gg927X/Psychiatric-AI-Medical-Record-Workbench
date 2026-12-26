/**
 * 用户管理 API 测试（管理员创建/管理账号）。
 * 覆盖：
 *   - admin 可列出用户，列表含 role 且不泄露 password_hash / 明文 Key；
 *   - 新建普通用户 → 列表可见；新用户登录成功但其访问 /api/users 返回 1005；
 *   - 非法入参（空密码 / 超长密码 / 非法用户名 / 重复用户名）返回预期错误码；
 *   - 密码不做复杂度限制：1 位密码即可建号并登录（策略与自助注册同源）；
 *   - 护栏：删除自己 → 1005；降级最后一个 admin → 1005；
 *   - DELETE 普通用户 → 成功且列表不再包含；
 *   - 用户ID为 8 位纯数字（= 10000000 + id），且删除账号后新建不复用旧编号。
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient } from './helpers.mjs';

/** 生成唯一用户名，避免重复运行冲突 */
function uniqueUsername(prefix = 'qa_u') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

const NEW_PASSWORD = 'qa-pass-123456';

describe('用户管理 /api/users', () => {
  /** @type {ApiClient} */
  let admin;
  /** 当前 admin 的 user id */
  let adminId = 0;
  /** 待清理的测试用户 id */
  const createdIds = [];
  /** 新建的普通账号（供登录测试复用） */
  let normalUsername = '';
  let normalUserId = 0;

  before(async () => {
    admin = new ApiClient();
    assert.equal((await admin.login()).code, 0, 'admin 登录失败');

    const list = await admin.get('/api/users');
    assert.equal(list.code, 0, 'admin 应能读取用户列表');
    const me = list.data.find((u) => u.username === 'admin');
    assert.ok(me, '列表中应包含初始账号 admin');
    adminId = me.id;
  });

  after(async () => {
    // 尽力清理测试创建的账号（不掩盖失败：逐个忽略错误）
    for (const id of createdIds) {
      try {
        await admin.del(`/api/users/${id}`);
      } catch {
        /* ignore */
      }
    }
  });

  it('U01 admin 可列出用户，含 role=admin 且不泄露敏感字段', async () => {
    const res = await admin.get('/api/users');
    assert.equal(res.code, 0);
    assert.ok(Array.isArray(res.data), '列表应为数组');

    const me = res.data.find((u) => u.id === adminId);
    assert.ok(me, '列表应包含当前 admin');
    assert.equal(me.role, 'admin', 'admin 角色的 role 应为 admin');
    assert.equal(typeof me.hasApiKey, 'boolean', '应包含 hasApiKey 布尔字段');
    assert.ok(!res.raw.includes('password_hash'), '响应不得包含 password_hash');
    assert.ok(!res.raw.includes('deepseek_api_key'), '响应不得包含 deepseek_api_key');
  });

  it('U02 创建普通用户 → 列表可见且 hasApiKey=false', async () => {
    normalUsername = uniqueUsername('qa_user');
    const res = await admin.post('/api/users', {
      username: normalUsername,
      password: NEW_PASSWORD,
      displayName: '测试普通用户',
      role: 'user',
    });
    assert.equal(res.code, 0, `创建失败：${res.message}`);
    assert.equal(res.data.username, normalUsername);
    assert.equal(res.data.role, 'user');
    assert.equal(res.data.hasApiKey, false, '新账号默认未配置 Key');
    normalUserId = res.data.id;
    createdIds.push(normalUserId);

    const list = await admin.get('/api/users');
    assert.equal(list.code, 0);
    assert.ok(
      list.data.some((u) => u.id === normalUserId),
      '新用户应出现在列表中',
    );
  });

  it('U03 新用户登录成功，但访问 /api/users 返回 1005/403', async () => {
    const userClient = new ApiClient();
    const login = await userClient.login(normalUsername, NEW_PASSWORD);
    assert.equal(login.code, 0, '新用户应能登录');

    const res = await userClient.get('/api/users');
    assert.equal(res.code, 1005, `非管理员应返回 1005，实际 ${res.code}`);
    assert.equal(res.status, 403, `HTTP 状态应为 403，实际 ${res.status}`);
  });

  it('U04 非法入参：空密码 / 非法用户名 / 重复用户名', async () => {
    const emptyPwd = await admin.post('/api/users', {
      username: uniqueUsername('qa_empty'),
      password: '',
    });
    assert.equal(emptyPwd.code, 2001, `空密码应返回 2001，实际 ${emptyPwd.code}`);

    // 密码策略：**不做复杂度限制** —— 1 位密码也必须能建号、能登录（见 utils/credentialRules.js）
    const shortPwdName = uniqueUsername('qa_short');
    const shortPwd = await admin.post('/api/users', { username: shortPwdName, password: '1' });
    assert.equal(shortPwd.code, 0, `1 位密码应被接受，实际 ${shortPwd.code} ${shortPwd.message}`);
    createdIds.push(shortPwd.data.id);
    const shortClient = new ApiClient();
    assert.equal((await shortClient.login(shortPwdName, '1')).code, 0, '1 位密码账号应能登录');

    // 超过 bcrypt 有效长度（72 字节）的密码应被拒绝，而不是被静默截断
    const tooLong = await admin.post('/api/users', {
      username: uniqueUsername('qa_long'),
      password: 'x'.repeat(73),
    });
    assert.equal(tooLong.code, 2001, `超长密码应返回 2001，实际 ${tooLong.code}`);

    const badName = await admin.post('/api/users', {
      username: 'bad name!',
      password: NEW_PASSWORD,
    });
    assert.equal(badName.code, 2001, `非法用户名应返回 2001，实际 ${badName.code}`);

    const dup = await admin.post('/api/users', {
      username: 'admin',
      password: NEW_PASSWORD,
    });
    assert.equal(dup.code, 1003, `重复用户名应返回 1003，实际 ${dup.code}`);
  });

  it('U05 删除自己 → 拒绝（1005）', async () => {
    const res = await admin.del(`/api/users/${adminId}`);
    assert.equal(res.code, 1005, `删除自己应返回 1005，实际 ${res.code}`);
  });

  it('U06 降级最后一个 admin → 拒绝（1005）', async () => {
    // 前置：确保当前仅有一个管理员
    const admins = (await admin.get('/api/users')).data.filter((u) => u.role === 'admin');
    assert.equal(admins.length, 1, '本用例要求系统中只有一个管理员');

    const res = await admin.req('PATCH', `/api/users/${adminId}`, { body: { role: 'user' } });
    assert.equal(res.code, 1005, `降级最后一个管理员应返回 1005，实际 ${res.code}`);
  });

  it('U07 重置普通用户密码生效', async () => {
    const NEXT = 'qa-pass-654321';
    const res = await admin.req('PATCH', `/api/users/${normalUserId}`, { body: { password: NEXT } });
    assert.equal(res.code, 0, `重置密码失败：${res.message}`);

    const userClient = new ApiClient();
    const login = await userClient.login(normalUsername, NEXT);
    assert.equal(login.code, 0, '应能使用新密码登录');
  });

  it('U08 DELETE 普通用户 → 成功且列表不再包含', async () => {
    const res = await admin.del(`/api/users/${normalUserId}`);
    assert.equal(res.code, 0, `删除失败：${res.message}`);

    const list = await admin.get('/api/users');
    assert.equal(list.code, 0);
    assert.ok(
      !list.data.some((u) => u.id === normalUserId),
      '已删除用户不应再出现在列表中',
    );

    // 该账号清理完成，从待清理队列移除
    const idx = createdIds.indexOf(normalUserId);
    if (idx >= 0) createdIds.splice(idx, 1);
  });

  it('U09 所有账号的用户ID均为 8 位纯数字，且 = 10000000 + id', async () => {
    const res = await admin.get('/api/users');
    assert.equal(res.code, 0);
    assert.ok(res.data.length > 0, '至少应有一个账号');

    for (const u of res.data) {
      assert.match(String(u.userNo), /^\d{8}$/, `用户 ${u.username} 的用户ID应为 8 位纯数字，实际「${u.userNo}」`);
      assert.equal(Number(u.userNo), 10000000 + u.id, `用户 ${u.username} 的用户ID应与主键一一对应`);
    }
  });

  it('U10 新建账号的编号不重复、且不复用已删除账号的编号', async () => {
    const first = await admin.post('/api/users', {
      username: uniqueUsername('qa_no1'),
      password: NEW_PASSWORD,
    });
    assert.equal(first.code, 0, `创建失败：${first.message}`);
    assert.match(String(first.data.userNo), /^\d{8}$/, '新建账号应分配 8 位编号');
    createdIds.push(first.data.id);

    // 删除后新建：编号必须继续增大，不能回收复用
    assert.equal((await admin.del(`/api/users/${first.data.id}`)).code, 0);
    const idx = createdIds.indexOf(first.data.id);
    if (idx >= 0) createdIds.splice(idx, 1);

    const second = await admin.post('/api/users', {
      username: uniqueUsername('qa_no2'),
      password: NEW_PASSWORD,
    });
    assert.equal(second.code, 0, `创建失败：${second.message}`);
    createdIds.push(second.data.id);

    assert.ok(
      Number(second.data.userNo) > Number(first.data.userNo),
      `删除后新建不应复用旧编号：${first.data.userNo} → ${second.data.userNo}`,
    );
  });
});
