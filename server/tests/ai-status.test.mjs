/**
 * AI 服务状态（DeepSeek 官方 Atom 订阅）测试。
 *
 * 为什么要本地 stub：真实 status.deepseek.com 的内容随时在变，且 CI/客户机未必能访问，
 * 断言「现在官方是不是挂了」既不可复现也没有意义。这里用本地 HTTP 服务产出固定 Atom，
 * 只验证**我们的解析与判定口径**：
 *   resolved          → operational，不拦截
 *   investigating     → outage，拦截，且能带出官方标题/受影响组件/详情链接
 *   monitoring        → degraded，拦截
 *   stub 返回 500     → 沿用上一次结果并标 stale（事故期间不因网络抖动放开）
 *   未登录            → 1002
 *
 * 前置：状态源地址由 run-all.mjs 注入（AI_STATUS_FEED_URL 指向本文件的 stub 端口）。
 * 若当前实例没指向本 stub（例如手工起了服务直接跑单套件），用例会 skip 而不是误报失败。
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { ApiClient } from './helpers.mjs';

/** 与 run-all.mjs 中的 AI_STATUS_STUB_PORT 保持一致 */
const FEED_PORT = 3097;

/** 当前 stub 返回哪种事件：resolved | investigating | monitoring | broken */
let mode = 'resolved';
let stub = null;
let admin = null;

/** 生成一份 Atom（结构对齐官方 feed：summary 内嵌 HTML） */
function buildAtom(kind) {
  // 事件时间必须动态生成：判定口径是「最近 48h 内未 resolved」，写死日期会在
  // 跑测试当天超过 48h 窗口后静默变绿变红（2026-11-10 已实际踩过）。
  // 统一用「10 分钟前」，保证任何一天跑都在窗口内。
  const updated = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const presets = {
    resolved: {
      title: 'DeepSeek 网页/API 部分中断（DeepSeek Web/API Partially Unavailable）',
      status: 'resolved',
      body: '本次问题已解决，服务已恢复。',
      components: 'DeepSeek V4 Pro API服务(API Service), 对话服务(Chatservice)',
      id: 'urn:test:resolved',
    },
    investigating: {
      title: 'DeepSeek API 部分中断（DeepSeek API Partially Unavailable）',
      status: 'investigating',
      body: '我们正在排查 API 服务异常，部分请求可能失败。',
      components: 'DeepSeek V4.1 Flash API服务(API Service)',
      id: 'urn:test:investigating',
    },
    monitoring: {
      title: 'DeepSeek API 性能下降（DeepSeek API Degraded Performance）',
      status: 'monitoring',
      body: '修复已上线，正在观察稳定性。',
      components: 'DeepSeek V4 Pro API服务(API Service)',
      id: 'urn:test:monitoring',
    },
  };
  const p = presets[kind];
  const summary =
    `<p><strong>Status:</strong> ${p.status}</p>` +
    `<p>${p.body}</p>` +
    `<p><strong>Affected components:</strong> ${p.components}</p>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>DeepSeek</title>
  <updated>${updated}</updated>
  <entry>
    <title>${p.title}</title>
    <updated>${updated}</updated>
    <id>${p.id}</id>
    <link href="https://status.deepseek.com/incidents/9999999999999" rel="alternate"></link>
    <summary type="html">${summary}</summary>
  </entry>
</feed>`;
}

before(async () => {
  stub = http.createServer((req, res) => {
    if (mode === 'broken') {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('upstream error');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/atom+xml; charset=utf-8' });
    res.end(buildAtom(mode));
  });
  await new Promise((resolve, reject) => {
    stub.once('error', reject);
    stub.listen(FEED_PORT, '127.0.0.1', resolve);
  });
  admin = new ApiClient();
  await admin.login();
});

after(async () => {
  if (stub) await new Promise((resolve) => stub.close(resolve));
});

/** 取状态；若实例未指向本地 stub 则跳过（避免误报） */
async function fetchStatus(t) {
  const res = await admin.get('/api/ai-status?refresh=1');
  assert.equal(res.code, 0, `接口应返回 0，实际 ${res.code}`);
  if (!String(res.data?.feedUrl || '').includes(`:${FEED_PORT}`)) {
    t.skip('当前实例未把 AI_STATUS_FEED_URL 指向测试 stub，跳过');
    return null;
  }
  return res.data;
}

test('官方已恢复时判定为正常且不拦截', async (t) => {
  mode = 'resolved';
  const data = await fetchStatus(t);
  if (!data) return;
  assert.equal(data.level, 'operational');
  assert.equal(data.blocked, false);
  assert.equal(data.incident, null);
  assert.match(data.message, /正常/);
});

test('进行中的中断判定为异常，并带出官方原文', async (t) => {
  mode = 'investigating';
  const data = await fetchStatus(t);
  if (!data) return;
  assert.equal(data.level, 'outage');
  assert.equal(data.blocked, true, '进行中的事故必须拦截 AI 按钮');
  assert.match(data.message, /官方服务异常/);
  assert.match(data.message, /部分中断/, 'message 要带官方标题，用户一眼知道是官方侧问题');
  assert.equal(data.statusText, '排查中');
  assert.ok(data.incident, '必须返回结构化的官方通告');
  assert.match(data.incident.title, /部分中断/);
  assert.match(data.incident.body, /正在排查/);
  assert.ok(
    data.incident.affectedComponents.some((c) => c.includes('API')),
    '受影响组件要拆成数组',
  );
  assert.match(data.incident.link, /^https:\/\/status\.deepseek\.com\//);
  // Status / Affected components 已结构化，正文里不应重复出现
  assert.doesNotMatch(data.incident.body, /Status:|Affected components/);
});

test('观察中（monitoring）判定为波动但仍拦截', async (t) => {
  mode = 'monitoring';
  const data = await fetchStatus(t);
  if (!data) return;
  assert.equal(data.level, 'degraded');
  assert.equal(data.blocked, true);
  assert.match(data.message, /官方服务波动/);
  assert.equal(data.statusText, '观察中');
});

test('状态源抓取失败时沿用上次结果并标记 stale', async (t) => {
  mode = 'broken';
  const data = await fetchStatus(t);
  if (!data) return;
  assert.equal(data.stale, true, '抓取失败应沿用上次结果');
  assert.ok(data.degradeReason, '要带上失败原因，便于排查');
  // 上一次是 monitoring（官方仍在处理），此时不应因为“抓不到”就放开拦截
  assert.equal(data.blocked, true);
});

test('未登录读取状态返回 1002', async () => {
  const anon = new ApiClient();
  const res = await anon.get('/api/ai-status');
  assert.equal(res.code, 1002);
});
