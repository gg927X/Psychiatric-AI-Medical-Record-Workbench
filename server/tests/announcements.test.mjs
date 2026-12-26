/**
 * 系统公告接口测试。
 * 覆盖：公开读取（登录页免登录）/ 管理员增删改 / 停用后不再展示 / 排序 / 参数校验 / 越权拦截。
 * 约定：所有公告标题带 QA 前缀，用例结束后自行清理，不影响其它套件。
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient, USER2, ensureSecondUser } from './helpers.mjs';

const PREFIX = 'QA公告';

describe('系统公告 /api/announcements', () => {
  /** @type {ApiClient} */
  let admin;
  /** 本套件创建的公告 id，用于收尾清理 */
  const created = [];

  /** 公开客户端（不带登录态） */
  let guest;

  before(async () => {
    admin = new ApiClient();
    const login = await admin.login();
    assert.equal(login.code, 0, '前置登录失败');
    await ensureSecondUser(admin);
    guest = new ApiClient();
  });

  after(async () => {
    // 清理：删除本套件创建的所有公告（失败不影响结论）
    for (const id of created) {
      await admin.del(`/api/announcements/${id}`);
    }
  });

  it('F01 未登录也能读取启用中的公告（登录页需要）', async () => {
    const res = await guest.get('/api/announcements/active');
    assert.equal(res.status, 200);
    assert.equal(res.code, 0, '公开接口不应要求登录');
    assert.ok(Array.isArray(res.data), '应返回数组');
  });

  it('F02 未登录不能读取管理列表，也不能新建', async () => {
    const list = await guest.get('/api/announcements');
    assert.equal(list.code, 1002, '管理列表应要求登录');

    const post = await guest.post('/api/announcements', {
      title: `${PREFIX}-越权`,
      content: '不应成功',
    });
    assert.equal(post.code, 1002, '未登录不得新建公告');
  });

  it('F03 管理员新建后，公开接口立即可见且字段完整', async () => {
    const res = await admin.post('/api/announcements', {
      title: `${PREFIX}-值班安排`,
      content: '本周六上午 8:30 全员参加交接班。\n请提前十分钟到岗。',
      level: 'important',
      sortOrder: 10,
    });
    assert.equal(res.code, 0, '新建应成功');
    assert.equal(res.data.title, `${PREFIX}-值班安排`);
    assert.equal(res.data.level, 'important');
    assert.equal(res.data.enabled, true);
    assert.equal(res.data.sortOrder, 10);
    created.push(res.data.id);

    const active = await guest.get('/api/announcements/active');
    const hit = active.data.find((a) => a.id === res.data.id);
    assert.ok(hit, '启用中的公告应出现在公开列表');
    assert.ok(hit.content.includes('交接班'), '正文应完整返回');
  });

  it('F04 公开接口不返回管理字段，且只含启用项', async () => {
    const draft = await admin.post('/api/announcements', {
      title: `${PREFIX}-草稿`,
      content: '暂不发布',
      enabled: false,
      sortOrder: 20,
    });
    assert.equal(draft.code, 0);
    created.push(draft.data.id);

    const active = await guest.get('/api/announcements/active');
    assert.ok(!active.data.some((a) => a.id === draft.data.id), '停用的公告不应出现在公开列表');
    assert.ok(!('createdBy' in active.data[0]), '公开接口不应暴露作者字段');
  });

  it('F05 排序：sortOrder 小的排前面', async () => {
    const first = await admin.post('/api/announcements', {
      title: `${PREFIX}-排前`,
      content: 'sort -5',
      sortOrder: -5,
    });
    const last = await admin.post('/api/announcements', {
      title: `${PREFIX}-排后`,
      content: 'sort 99',
      sortOrder: 99,
    });
    created.push(first.data.id, last.data.id);

    const active = await guest.get('/api/announcements/active');
    const iFirst = active.data.findIndex((a) => a.id === first.data.id);
    const iLast = active.data.findIndex((a) => a.id === last.data.id);
    assert.ok(iFirst >= 0 && iLast > iFirst, '排序值小的应排在前面');
  });

  it('F06 PATCH 局部更新：只改启用状态，正文保持不变', async () => {
    const item = await admin.post('/api/announcements', {
      title: `${PREFIX}-局部更新`,
      content: '原始正文',
      sortOrder: 30,
    });
    created.push(item.data.id);

    const patched = await admin.patch(`/api/announcements/${item.data.id}`, { enabled: false });
    assert.equal(patched.code, 0);
    assert.equal(patched.data.enabled, false);
    assert.equal(patched.data.content, '原始正文', '未提供的字段必须保持原值');
    assert.equal(patched.data.title, `${PREFIX}-局部更新`);

    // 重新启用后公开接口再次出现
    const back = await admin.patch(`/api/announcements/${item.data.id}`, { enabled: true });
    assert.equal(back.data.enabled, true);
    const active = await guest.get('/api/announcements/active');
    assert.ok(active.data.some((a) => a.id === item.data.id), '重新启用后应再次展示');
  });

  it('F07 参数校验：空标题 / 超长正文 / 非法级别', async () => {
    const emptyTitle = await admin.post('/api/announcements', { title: '   ', content: 'x' });
    assert.equal(emptyTitle.code, 2001, '空标题应被拒绝');

    const longContent = await admin.post('/api/announcements', {
      title: `${PREFIX}-超长`,
      content: 'x'.repeat(2001),
    });
    assert.equal(longContent.code, 2001, '正文超长应被拒绝');

    const badLevel = await admin.post('/api/announcements', {
      title: `${PREFIX}-级别`,
      content: 'x',
      level: 'urgent',
    });
    assert.equal(badLevel.code, 2001, '非法级别应被拒绝');

    const emptyPatch = await admin.patch('/api/announcements/1', {});
    assert.equal(emptyPatch.code, 2001, '空 PATCH 应被拒绝');
  });

  it('F08 普通用户不能新建 / 修改 / 删除公告', async () => {
    const user = new ApiClient();
    const login = await user.login(USER2.username, USER2.password);
    assert.equal(login.code, 0, '第二账号登录失败');

    const item = await admin.post('/api/announcements', {
      title: `${PREFIX}-越权2`,
      content: '仅管理员可改',
      sortOrder: 40,
    });
    created.push(item.data.id);

    const list = await user.get('/api/announcements');
    assert.equal(list.code, 1005, '普通用户读管理列表应 1005');

    const patch = await user.patch(`/api/announcements/${item.data.id}`, { enabled: false });
    assert.equal(patch.code, 1005, '普通用户修改应 1005');

    const del = await user.del(`/api/announcements/${item.data.id}`);
    assert.equal(del.code, 1005, '普通用户删除应 1005');
  });

  it('F09 删除后公开列表与管理列表都不再出现，重复删除返回 8001', async () => {
    const item = await admin.post('/api/announcements', {
      title: `${PREFIX}-待删除`,
      content: '删除用例',
      sortOrder: 50,
    });
    const id = item.data.id;

    const removed = await admin.del(`/api/announcements/${id}`);
    assert.equal(removed.code, 0);

    const active = await guest.get('/api/announcements/active');
    assert.ok(!active.data.some((a) => a.id === id), '公开列表不应再有该公告');

    const list = await admin.get('/api/announcements');
    assert.ok(!list.data.some((a) => a.id === id), '管理列表不应再有该公告');

    const again = await admin.del(`/api/announcements/${id}`);
    assert.equal(again.code, 8001, '重复删除应返回 8001');
    assert.equal(again.status, 404);
  });
});
