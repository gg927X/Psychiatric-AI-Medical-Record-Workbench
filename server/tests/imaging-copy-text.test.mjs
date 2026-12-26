/**
 * 「结构化降级时复制仍可用」的自动化验证（QA 缺陷 D7 回归，用例④）。
 *
 * 前端的「复制全文 / 复制」按钮调用的就是 `web/src/utils/imagingText.ts` 里的纯文本构造函数：
 * 结构化可用时走 `buildImagingPlainText`，不可用时走 `buildImagingFallbackText`。
 * 这里直接对这两个函数做断言——只要降级路径能产出非空、带免责句、含原文的文本，
 * 按钮「可用」才有意义（按钮禁用状态本身由 TypeScript + 代码审查保证）。
 *
 * 实现说明：web 侧没有测试框架（且本机禁止 vite dev），因此用 Node 22 的
 * `--experimental-strip-types` 在子进程里直接 import 该 .ts 模块，
 * 不引入任何新依赖、也不改前端构建配置。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UTIL_URL = pathToFileURL(
  path.resolve(__dirname, '../../web/src/utils/imagingText.ts'),
).href;

/**
 * 在子进程里加载前端 TS 工具模块并执行一段表达式。
 * @param {string} expression 以 `mod` 为前提的表达式（返回可 JSON 化的值）
 * @returns {unknown}
 */
function runInModule(expression) {
  const code = `
const mod = await import(${JSON.stringify(UTIL_URL)});
const __value = ${expression};
process.stdout.write(JSON.stringify(__value));
`;
  const result = spawnSync(
    process.execPath,
    ['--experimental-strip-types', '--no-warnings', '--input-type=module', '--eval', code],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, `子进程执行失败：${result.stderr}`);
  return JSON.parse(result.stdout);
}

describe('影像纯文本导出（D7：降级态也能复制）', () => {
  it('用例④ 降级路径：原文 + 降级原因 + 免责句齐全，且内容非空', () => {
    const text = runInModule(`
      mod.buildImagingFallbackText('影像所见：双肺纹理增多。建议复查。', {
        modelName: 'deepseek-chat',
        createdAt: '2026-10-23 10:00:00',
        parseWarning: 'AI 输出结构不符合约定（keyFindings.0.severity），已按文本展示',
      })
    `);

    assert.equal(typeof text, 'string');
    assert.ok(text.trim().length > 0, '降级时复制出来的文本不能为空（否则按钮可用也没意义）');
    assert.match(text, /双肺纹理增多/, '必须包含模型原文，医生才能带走内容');
    assert.match(text, /结构不符合约定/, '应带上降级原因，便于医生判断可信度');
    assert.match(text, /需具备资质的医师审核确认/, '脱离系统后仍必须能看出这是 AI 生成内容');
  });

  it('结构化路径：五个板块都能导出，且末尾带免责句', () => {
    const text = runInModule(`
      mod.buildImagingPlainText({
        schemaVersion: '1.0',
        mode: 'single',
        headline: '颈椎退行性变',
        keyFindings: [{ category: 'degenerative', location: '颈椎', statement: '椎体缘骨质增生', severity: 'attention', sourceReportIds: [] }],
        psychiatricRelevance: [],
        suggestedExams: [{ item: '颈椎MRI', reason: '评估突出程度', priority: 'soon', timing: '1-2 周' }],
        followUpPlan: { interval: '1-2 周', items: ['监测肢体麻木'], note: '' },
        riskAlerts: [{ level: 'warning', text: '出现肢体无力需及时就诊' }],
        limitations: ['仅基于影像报告文本'],
        coverage: null,
        reportDigest: [],
        disclaimer: 'AI 模拟分析，需具备资质的医师审核确认',
      }, { modelName: 'deepseek-chat', createdAt: '2026-10-23 10:00:00' })
    `);

    for (const heading of ['一、影像要点归纳', '三、建议进一步检查', '四、随访建议', '五、风险提示']) {
      assert.ok(text.includes(heading), `缺少板块：${heading}`);
    }
    assert.ok(text.trimEnd().endsWith(mod_disclaimer()), '纯文本导出必须以免责句结尾');
    assert.equal(/[*#]/.test(text), false, '导出的文本不得含 Markdown 符号');
  });
});

/** 免责句字面量（与模块内常量保持一致，避免重复定义出错） */
function mod_disclaimer() {
  return runInModule('mod.IMAGING_DISCLAIMER');
}
