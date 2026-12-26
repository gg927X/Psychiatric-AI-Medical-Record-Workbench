/**
 * 登录安全测试：失败限流（loginGuard）+ 令牌吊销（token_version）。
 *
 * 限流口径（与 loginGuard.js 一致，环境未注入 LOGIN_* 时为默认值）：
 *   同 IP + 同用户名连续失败 5 次 → 锁定 15 分钟，锁定期内即使密码正确也返回 1006（HTTP 429）；
 *   登录成功即清零；不同用户名互不影响。
 *
 * 吊销口径：
 *   管理员重置密码（PATCH /api/users/:id）→ token_version + 1 → 该账号旧 JWT 立即 1002；
 *   只改 displayName / role 不吊销；改密后用新密码登录正常。
 *
 * 注意：限流用例使用专属账号 qa_guard，**不要改用 admin**——锁定状态在进程内共享，
 * 会连带影响同轮后续套件的管理员登录。
 */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient } from './helpers.mjs';

let admin = null;

/** 专属测试账号（与其它套件隔离，避免锁定状态串扰） */
const GUARD_USER = { username: 'qa_guard', password: 'qa_guard_p1' };
const REVOKE_USER = { username: 'qa_revoke', password: 'qa_revoke_p1' };

before(async () => {
  admin = new ApiClient();
  const login = await admin.login();
  assert.equal(login.code, 0, '管理员登录失败，前置数据无法准备');
});

/**
 * 幂等创建/规整普通账号，返回 id。
 * 注意：run-all 的两轮（LLM_MOCK 0/1）共享同一个测试库——第一轮的改密用例会把
 * REVOKE_USER 的密码改掉，因此「已存在」时必须把密码重置回已知值，保证第二轮可复现。
 */
async function ensureUser({ username, password }) {
  const res = await admin.post('/api/users', {
    username,
    password,
    displayName: `QA ${username}`,
    role: 'user',
  });
  if (res.code === 0) return res.data.id;
  if (res.code === 1003) {
    // 已存在：找到 id 并把密码重置回已知值（R02 改密用例会让账号带着新密码进入下一轮）
    const list = await admin.get('/api/users');
    assert.equal(list.code, 0, '获取用户列表失败');
    const found = (list.data || []).find((u) => u.username === username);
    assert.ok(found, `账号 ${username} 应已存在`);
    const reset = await admin.patch(`/api/users/${found.id}`, { password });
    assert.equal(reset.code, 0, `重置 ${username} 密码失败：${reset.message}`);
    return found.id;
  }
  throw new Error(`创建账号 ${username} 失败：${res.code} ${res.message}`);
}

test('G01 登录成功返回 200 且不产生失败计数', async () => {
  await ensureUser(GUARD_USER);
  const c = new ApiClient();
  const res = await c.post('/api/auth/login', {
    username: GUARD_USER.username,
    password: GUARD_USER.password,
  });
  assert.equal(res.code, 0, `正确密码应登录成功：${res.message}`);
});

test('G02 未达上限的失败仍返回 1001（4 次不锁）', async () => {
  const c = new ApiClient();
  for (let i = 1; i <= 4; i += 1) {
    const res = await c.post('/api/auth/login', {
      username: GUARD_USER.username,
      password: 'definitely-wrong',
    });
    assert.equal(res.code, 1001, `第 ${i} 次失败应返回 1001 而非锁定`);
  }
});

test('G03 达到上限后再试：即使密码正确也返回 1006（HTTP 429）', async () => {
  const c = new ApiClient();
  // 第 5 次失败触发锁定（响应仍是 1001）
  const fifth = await c.post('/api/auth/login', {
    username: GUARD_USER.username,
    password: 'definitely-wrong',
  });
  assert.equal(fifth.code, 1001, '第 5 次失败本身应仍是 1001（锁定在响应后生效）');
  // 锁定期内正确密码也被拒绝
  const locked = await c.post('/api/auth/login', {
    username: GUARD_USER.username,
    password: GUARD_USER.password,
  });
  assert.equal(locked.code, 1006, '锁定后正确密码应返回 1006');
  assert.equal(locked.status, 429, '锁定响应应为 HTTP 429');
  const retryMin = locked.data?.retryAfterMinutes;
  assert.ok(
    typeof retryMin === 'number' && retryMin >= 1 && retryMin <= 15,
    `data.retryAfterMinutes 应在 1~15 之间，实际 ${JSON.stringify(locked.data)}`,
  );
  assert.match(locked.message, /锁定/, '提示文案应说明已锁定');
});

test('G04 锁定只作用于该用户名：admin 同 IP 登录不受影响', async () => {
  const c = new ApiClient();
  const res = await c.login(); // admin，同 IP 但不同用户名
  assert.equal(res.code, 0, '其它用户名的登录不应被连带锁定');
});

test('R01 改密前旧令牌可用（基线）', async () => {
  await ensureUser(REVOKE_USER);
  const c = new ApiClient();
  const login = await c.post('/api/auth/login', {
    username: REVOKE_USER.username,
    password: REVOKE_USER.password,
  });
  assert.equal(login.code, 0, '初始密码应能登录');
  const me = await c.get('/api/auth/me');
  assert.equal(me.code, 0, '改密前令牌应有效');
});

test('R02 管理员重置密码后旧令牌立即失效（1002）', async () => {
  const userId = await ensureUser(REVOKE_USER);
  const c = new ApiClient();
  const login = await c.post('/api/auth/login', {
    username: REVOKE_USER.username,
    password: REVOKE_USER.password,
  });
  assert.equal(login.code, 0, '旧密码登录应成功（重置前）');
  // 管理员重置密码
  const reset = await admin.patch(`/api/users/${userId}`, { password: 'qa_revoke_p2' });
  assert.equal(reset.code, 0, `重置密码应成功：${reset.message}`);
  // 旧令牌 → 1002
  const me = await c.get('/api/auth/me');
  assert.equal(me.code, 1002, '改密后旧 JWT 应被吊销');
  assert.match(me.message, /密码已变更/, '提示应说明密码已变更');
  // 新密码可登录，且新令牌可用
  const relogin = await c.post('/api/auth/login', {
    username: REVOKE_USER.username,
    password: 'qa_revoke_p2',
  });
  assert.equal(relogin.code, 0, '新密码应能登录');
  const me2 = await c.get('/api/auth/me');
  assert.equal(me2.code, 0, '新令牌应有效');
});

test('R03 只改 displayName 不吊销令牌（版本只随密码变更）', async () => {
  const userId = await ensureUser(REVOKE_USER); // 顺带把密码规整回 p1（R02 可能已改成 p2）
  const c = new ApiClient();
  const login = await c.post('/api/auth/login', {
    username: REVOKE_USER.username,
    password: REVOKE_USER.password,
  });
  assert.equal(login.code, 0, '用当前密码登录应成功');
  const update = await admin.patch(`/api/users/${userId}`, { displayName: 'QA 改名不改密' });
  assert.equal(update.code, 0, `改名应成功：${update.message}`);
  const me = await c.get('/api/auth/me');
  assert.equal(me.code, 0, '改名不应吊销已登录会话');
});
