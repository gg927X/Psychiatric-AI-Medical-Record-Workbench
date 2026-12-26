/**
 * LLM 错误归一化测试（纯单元测试，不依赖服务端进程与真实 DeepSeek）。
 *
 * 覆盖本次修复的 4 个真实缺陷：
 *  1) 上游 503「服务繁忙」不得再被当成 3004「超时」并对外返回 504 → 应为 3005 / HTTP 503；
 *  2) 500/502/503 → 3005；504 → 3004；401/403 → 3001；402 → 3002；429 → 3003；
 *  3) 上游原始响应体与 request_id 必须被保留在 err.data 中（此前被完全丢弃，生产不可诊断）；
 *  4) 响应体异常（非 JSON / 缺 choices / content 为空）必须给出**可区分的具体原因**并归 3006，
 *     而不是此前笼统的一句「返回内容为空或格式异常」。
 */
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { ErrorCode } from '../src/utils/errors.js';
import {
  RETRYABLE_LLM_CODES,
  extractUpstreamError,
  mapHttpStatus,
} from '../src/services/llm/errors.js';
import { deepseekClient } from '../src/services/llm/deepseekClient.js';

/** DeepSeek 实测返回过的 503 报文（原样，用于断言真实场景） */
const BODY_503 =
  '{"error":{"message":"Service is too busy. We advise users to temporarily switch to alternative LLM API service providers. (request_id: dfdd88e0-217e-4cb9-ae04-2eb40e6abc3d)","type":"service_unavailable_error","param":null,"code":"service_unavailable"}}';

const BODY_401 =
  '{"error":{"message":"Authentication Fails, Your api key: ****55b5 is invalid (request_id: 176526d3-9329-4ab4-acec-4eed94c7e38c)","type":"authentication_error","param":null,"code":"invalid_request_error"}}';

describe('LLM 错误归一化 mapHttpStatus', () => {
  it('503 服务繁忙 → 3005 / HTTP 503（不再谎称超时与 504）', () => {
    const e = mapHttpStatus(503, BODY_503);
    assert.equal(e.code, ErrorCode.DEEPSEEK_SERVICE_BUSY, '503 应归 3005');
    assert.equal(e.httpStatus, 503, '对外 HTTP 应为 503 而非 504');
    assert.notEqual(e.code, ErrorCode.DEEPSEEK_TIMEOUT, '503 不得被归为超时');
    assert.match(e.message, /服务暂时不可用/, '提示应说明是上游服务问题');
  });

  it('503 报文中的上游原文与 request_id 必须被保留', () => {
    const e = mapHttpStatus(503, BODY_503);
    assert.equal(e.data.status, 503);
    assert.equal(e.data.requestId, 'dfdd88e0-217e-4cb9-ae04-2eb40e6abc3d', 'request_id 应被提取');
    assert.ok(e.data.detail && e.data.detail.length > 0, '原始响应体应保留在 data.detail');
    assert.ok(e.data.detail.includes('Service is too busy'), 'detail 应含上游原文');
    assert.match(e.message, /request_id/, 'message 应带 request_id 便于用户反馈');
  });

  it('message 中的 request_id 只出现一次（上游原文已含时不得重复追加）', () => {
    const e = mapHttpStatus(401, BODY_401);
    const rid = '176526d3-9329-4ab4-acec-4eed94c7e38c';
    const hits = e.message.split(rid).length - 1;
    assert.equal(hits, 1, `request_id 应恰好出现 1 次，实际 ${hits} 次：${e.message}`);
    assert.doesNotMatch(e.message, /request_id[^)）]*[)）]\s*[（(]request_id/, '不得出现连续两次 request_id');
  });

  it('上游报文不含 request_id 时，不得拼出空的 request_id 提示', () => {
    // 5xx 网关 HTML 错误页：无结构化 error 字段，也无 request_id
    const e = mapHttpStatus(500, '<html><body>502 Bad Gateway</body></html>');
    assert.equal(e.data.requestId, null);
    assert.doesNotMatch(e.message, /request_id/);
  });

  it('500 / 502 也归 3005（上游不可用，可重试）', () => {
    assert.equal(mapHttpStatus(500, 'boom').code, ErrorCode.DEEPSEEK_SERVICE_BUSY);
    assert.equal(mapHttpStatus(502, 'bad gateway').code, ErrorCode.DEEPSEEK_SERVICE_BUSY);
  });

  it('504 才是真正的超时 → 3004 / HTTP 504', () => {
    const e = mapHttpStatus(504, '{"error":{"message":"gateway timeout"}}');
    assert.equal(e.code, ErrorCode.DEEPSEEK_TIMEOUT);
    assert.equal(e.httpStatus, 504);
  });

  it('401 / 403 → 3001 且提示核对 Key', () => {
    const e = mapHttpStatus(401, BODY_401);
    assert.equal(e.code, ErrorCode.DEEPSEEK_INVALID_KEY);
    assert.equal(e.httpStatus, 400);
    assert.equal(e.data.requestId, '176526d3-9329-4ab4-acec-4eed94c7e38c');
    assert.match(e.message, /Key 是否复制完整/, '应给出可操作提示');
  });

  it('402 余额不足 / 429 限流', () => {
    assert.equal(mapHttpStatus(402, '').code, ErrorCode.DEEPSEEK_INSUFFICIENT_BALANCE);
    const e = mapHttpStatus(429, '{"error":{"message":"rate limit"}}');
    assert.equal(e.code, ErrorCode.DEEPSEEK_RATE_LIMIT);
    assert.equal(e.httpStatus, 429);
  });

  it('非 JSON 响应体（如网关 HTML 错误页）不应抛异常', () => {
    const e = mapHttpStatus(502, '<html><body>502 Bad Gateway</body></html>');
    assert.equal(e.code, ErrorCode.DEEPSEEK_SERVICE_BUSY);
    assert.ok(e.data.detail.includes('502 Bad Gateway'));
  });

  it('可重试码集合正确：限流/超时/服务繁忙/响应异常可重试，认证与余额不可', () => {
    for (const c of [
      ErrorCode.DEEPSEEK_RATE_LIMIT,
      ErrorCode.DEEPSEEK_TIMEOUT,
      ErrorCode.DEEPSEEK_SERVICE_BUSY,
      ErrorCode.DEEPSEEK_BAD_RESPONSE,
    ]) {
      assert.ok(RETRYABLE_LLM_CODES.has(c), `${c} 应可重试`);
    }
    for (const c of [ErrorCode.DEEPSEEK_INVALID_KEY, ErrorCode.DEEPSEEK_INSUFFICIENT_BALANCE]) {
      assert.ok(!RETRYABLE_LLM_CODES.has(c), `${c} 不应重试`);
    }
  });

  it('extractUpstreamError 对异常输入必须安全（不抛错）', () => {
    assert.deepEqual(extractUpstreamError(''), {
      message: '',
      type: '',
      code: '',
      requestId: '',
    });
    assert.doesNotThrow(() => extractUpstreamError(null));
    assert.doesNotThrow(() => extractUpstreamError('{{{ 不是 JSON'));
    assert.doesNotThrow(() => extractUpstreamError('[]'));
  });
});

describe('DeepSeek 客户端：响应体异常必须可区分且保留原始内容', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  /** 用一个假响应替换 fetch */
  function stubFetch(status, bodyText) {
    globalThis.fetch = async () =>
      new Response(bodyText, { status, headers: { 'content-type': 'application/json' } });
  }

  const call = () =>
    deepseekClient.chat([{ role: 'user', content: 'ping' }], {
      apiKey: 'sk-test-not-a-real-key',
      modelName: 'deepseek-chat',
      retry: 0, // 不重试，聚焦单次失败原因
    });

  it('HTTP 200 但响应不是 JSON → 3006，且 detail 保留原文', async () => {
    stubFetch(200, '<html>proxy intercepted</html>');
    const e = await call().catch((x) => x);
    assert.equal(e.code, ErrorCode.DEEPSEEK_BAD_RESPONSE);
    assert.match(e.message, /不是合法 JSON/);
    assert.ok(e.data.detail.includes('proxy intercepted'), '原始响应体必须保留');
  });

  it('HTTP 200 但缺少 choices → 3006，原因可区分', async () => {
    stubFetch(200, '{"id":"x","object":"chat.completion"}');
    const e = await call().catch((x) => x);
    assert.equal(e.code, ErrorCode.DEEPSEEK_BAD_RESPONSE);
    assert.match(e.message, /缺少 choices/);
  });

  it('HTTP 200 但 content 为空且 finish_reason=length → 提示被长度截断', async () => {
    stubFetch(200, JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '' } }] }));
    const e = await call().catch((x) => x);
    assert.equal(e.code, ErrorCode.DEEPSEEK_BAD_RESPONSE);
    assert.match(e.message, /截断|finish_reason=length/);
  });

  it('HTTP 200 但只返回 reasoning_content → 提示未返回正文', async () => {
    stubFetch(
      200,
      JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '', reasoning_content: '思考中' } }] }),
    );
    const e = await call().catch((x) => x);
    assert.equal(e.code, ErrorCode.DEEPSEEK_BAD_RESPONSE);
    assert.match(e.message, /推理内容/);
  });

  it('HTTP 200 且 content 正常 → 正常返回（回归保护）', async () => {
    stubFetch(
      200,
      JSON.stringify({ model: 'deepseek-chat', choices: [{ message: { content: '正常' } }], usage: { total_tokens: 3 } }),
    );
    const r = await call();
    assert.equal(r.content, '正常');
    assert.equal(r.model, 'deepseek-chat');
  });

  it('HTTP 503 → 3005（经客户端整链路）', async () => {
    stubFetch(503, BODY_503);
    const e = await call().catch((x) => x);
    assert.equal(e.code, ErrorCode.DEEPSEEK_SERVICE_BUSY);
    assert.equal(e.httpStatus, 503);
    assert.equal(e.data.requestId, 'dfdd88e0-217e-4cb9-ae04-2eb40e6abc3d');
  });

  it('HTTP 401 → 3001，且不得重试（retry>0 时也只调用一次）', async () => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response(BODY_401, { status: 401 });
    };
    const e = await deepseekClient
      .chat([{ role: 'user', content: 'ping' }], {
        apiKey: 'sk-test-not-a-real-key',
        retry: 3, // 显式给多次重试机会
      })
      .catch((x) => x);
    assert.equal(e.code, ErrorCode.DEEPSEEK_INVALID_KEY);
    assert.equal(calls, 1, '认证类错误不得重试');
  });
});
