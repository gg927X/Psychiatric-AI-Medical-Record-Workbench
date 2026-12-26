/**
 * 管理台接口测试：GET /api/admin/overview
 *
 * 覆盖：
 *   G01 未登录 → 1002
 *   G02 普通用户 → 1005（管理页面只对管理员开放，接口是第一道闸门）
 *   G03 管理员 → code 0，结构完整（totals / today / trend 7 天 / recentUsers / runtime）
 *   G04 响应体不含密码哈希、密钥、数据库路径等敏感字段
 *
 * 约定：不写入任何患者数据，纯读取；普通用户经接口创建（ensureSecondUser → POST /api/users），
 *      绝不直连 SQLite（历史上曾因此把测试账号写进生产库）。
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient, USER2, ensureSecondUser } from './helpers.mjs';

/** totals 里必须存在的字段 */
const TOTALS_FIELDS = [
  'users',
  'admins',
  'usersWithKey',
  'patients',
  'records',
  'labReports',
  'imagingReports',
  'analyses',
  'announcements',
  'announcementsEnabled',
];

describe('管理台 /api/admin/overview', () => {
  /** @type {ApiClient} */
  let admin;
  /** 普通用户客户端 */
  /** @type {ApiClient} */
  let plain;
  /** @type {ApiClient} */
  let guest;

  before(async () => {
    admin = new ApiClient();
    const login = await admin.login();
    assert.equal(login.code, 0, '管理员前置登录失败');

    await ensureSecondUser(admin);
    plain = new ApiClient();
    const plainLogin = await plain.login(USER2.username, USER2.password);
    assert.equal(plainLogin.code, 0, '普通用户前置登录失败');

    guest = new ApiClient();
  });

  it('G01 未登录读取总览返回 1002', async () => {
    const res = await guest.get('/api/admin/overview');
    assert.equal(res.status, 401);
    assert.equal(res.code, 1002, '未登录应返回 1002');
    // 统一信封里 data 恒为 null（不是 undefined），越权时不应带任何统计数据
    assert.equal(res.data, null, '未登录不应拿到任何统计数据');
  });

  it('G02 普通用户读取总览返回 1005', async () => {
    const res = await plain.get('/api/admin/overview');
    assert.equal(res.status, 403);
    assert.equal(res.code, 1005, '非管理员应返回 1005');
    assert.equal(res.data, null, '越权时不应回传统计数据');
  });

  it('G03 管理员可读取总览，结构与字段完整', async () => {
    const res = await admin.get('/api/admin/overview');
    assert.equal(res.status, 200);
    assert.equal(res.code, 0);

    const d = res.data;
    assert.ok(d && typeof d === 'object', '应返回对象');

    // totals：全部为非负整数
    for (const key of TOTALS_FIELDS) {
      assert.equal(typeof d.totals[key], 'number', `totals.${key} 应为数字`);
      assert.ok(d.totals[key] >= 0, `totals.${key} 不应为负`);
    }
    // 逻辑自洽：管理员数不超过账号总数；启用公告数不超过公告总数
    assert.ok(d.totals.admins <= d.totals.users, '管理员数不应超过账号总数');
    assert.ok(d.totals.announcementsEnabled <= d.totals.announcements);

    // today：四个计数同为非负整数
    for (const key of ['users', 'patients', 'records', 'analyses']) {
      assert.equal(typeof d.today[key], 'number', `today.${key} 应为数字`);
      assert.ok(d.today[key] >= 0);
    }

    // trend：固定 7 天、按日期升序、无缺口（后端用递归 CTE 补齐）
    assert.equal(d.trend.length, 7, '趋势应固定返回 7 天');
    d.trend.forEach((row, i) => {
      assert.match(row.date, /^\d{4}-\d{2}-\d{2}$/, '日期应为 YYYY-MM-DD');
      assert.match(row.label, /^\d{2}-\d{2}$/, '横轴标签应为 MM-DD');
      for (const k of ['patients', 'records', 'analyses']) {
        assert.equal(typeof row[k], 'number');
        assert.ok(row[k] >= 0);
      }
      if (i > 0) {
        assert.ok(row.date > d.trend[i - 1].date, '趋势日期必须严格升序且连续');
      }
    });

    // recentUsers：最多 5 条，字段齐全
    assert.ok(Array.isArray(d.recentUsers));
    assert.ok(d.recentUsers.length <= 5, '最近账号最多 5 条');
    for (const u of d.recentUsers) {
      assert.equal(typeof u.userNo, 'string');
      assert.equal(typeof u.username, 'string');
      assert.ok(u.role === 'admin' || u.role === 'user');
      assert.equal(typeof u.createdAt, 'string');
      assert.equal(typeof u.hasApiKey, 'boolean');
    }

    // recentAnnouncements：最多 5 条
    assert.ok(Array.isArray(d.recentAnnouncements));
    assert.ok(d.recentAnnouncements.length <= 5);

    // runtime：只描述「怎么连的」
    assert.equal(typeof d.runtime.llmMock, 'boolean');
    assert.equal(typeof d.runtime.labFetchMode, 'string');
    assert.equal(typeof d.runtime.risConfigured, 'boolean');
    assert.ok(d.runtime.dbSizeBytes >= 0);
    assert.ok(!Number.isNaN(Date.parse(d.runtime.generatedAt)), 'generatedAt 应为可解析时间');
  });

  it('G04 响应体不含密码哈希、密钥与数据库路径', async () => {
    const res = await admin.get('/api/admin/overview');
    assert.equal(res.code, 0);
    const raw = res.raw;

    for (const forbidden of [
      'password_hash',
      'passwordHash',
      'deepseek_api_key',
      'custom_api_key',
      'dbPath',
      'db_path',
    ]) {
      assert.ok(!raw.includes(forbidden), `响应体不应出现 ${forbidden}`);
    }
    // 只允许出现「是否已配置 Key」的布尔，不允许出现任何形似密钥的长串
    assert.ok(!/sk-[A-Za-z0-9]{10,}/.test(raw), '响应体不应出现疑似密钥字符串');
  });
});
