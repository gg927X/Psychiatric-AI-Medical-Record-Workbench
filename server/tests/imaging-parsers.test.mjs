/**
 * 影像（RIS）协议层纯函数测试。
 * 覆盖：隐藏字段抽取、记录总数/空态、11 列数据行解析（含列数异常 5102）、日期归一、
 *       GB2312 表单编码/解码（R1 风险点）、报告页 URL 提取与正文归一。
 * 全部为纯函数断言，不发起任何网络请求，也不接触数据库。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  extractHiddenFields,
  parseSummary,
  parseRows,
  formatExamDate,
} from '../src/services/imaging/parsers/risListParser.js';
import {
  extractReportUrl,
  parseReport,
  normalizeReportText,
} from '../src/services/imaging/parsers/risReportParser.js';
import { encodeGbkForm, decodeGbk } from '../src/services/imaging/risClient.js';
import {
  LIMITS,
  parseImagingResult,
  normalizeImagingPayload,
} from '../src/services/imaging/aiResultSchema.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const readFixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');

const LIST_HTML = readFixture('ris-list.html');
const REPORT_OPEN_HTML = readFixture('ris-report-open.html');
const REPORT_HTML = readFixture('ris-report.html');

describe('影像列表页解析 risListParser', () => {
  it('extractHiddenFields：取到 form#form1 的全部隐藏字段（含 __VIEWSTATE）', () => {
    const hidden = extractHiddenFields(LIST_HTML);
    const names = Object.keys(hidden);
    assert.deepEqual(
      names.sort(),
      [
        '__EVENTARGUMENT',
        '__EVENTTARGET',
        '__SCROLLPOSITIONX',
        '__SCROLLPOSITIONY',
        '__VIEWSTATE',
        '__VIEWSTATEGENERATOR',
      ].sort(),
      `隐藏字段集合不符，实际 ${names.join(',')}`,
    );
    assert.ok(hidden.__VIEWSTATE.length > 20, '__VIEWSTATE 应非空');
    // 空值字段必须保留：__EVENTTARGET 为空串但提交时不能缺失
    assert.equal(hidden.__EVENTTARGET, '');
  });

  it('extractHiddenFields：非 HTML 输入返回空对象（不抛错）', () => {
    assert.deepEqual(extractHiddenFields(''), {});
    assert.deepEqual(extractHiddenFields(null), {});
  });

  it('parseSummary：共20条记录 → totalCount=20、非空态', () => {
    const summary = parseSummary(LIST_HTML);
    assert.equal(summary.totalCount, 20);
    assert.equal(summary.empty, false);
    assert.match(summary.raw, /共20条记录/);
  });

  it('parseSummary：无相关数据 → totalCount=0 且 empty=true', () => {
    const html = '<html><body><span id="lblWarning">无相关数据</span></body></html>';
    const summary = parseSummary(html);
    assert.equal(summary.totalCount, 0);
    assert.equal(summary.empty, true);
  });

  it('parseSummary：文案缺失时 totalCount=null（区分「没数据」与「没解析到」）', () => {
    const summary = parseSummary('<html><body></body></html>');
    assert.equal(summary.totalCount, null);
    assert.equal(summary.empty, false);
  });

  it('parseRows：20 行、11 列映射正确、ctlIndex 从 02 起', () => {
    const rows = parseRows(LIST_HTML);
    assert.equal(rows.length, 20, `应解析出 20 行，实际 ${rows.length}`);

    const first = rows[0];
    assert.equal(first.ctlIndex, 2);
    assert.equal(first.examDate, '2026-09-09');
    assert.equal(first.examType, 'CT');
    assert.equal(first.bodyPart, '胸部');
    assert.equal(first.examMethod, '平扫');
    assert.equal(first.examDept, '放射科');
    assert.equal(first.hospitalName, '院内医院');
    assert.equal(first.patientIdRaw, '0000000');
    assert.equal(first.patientName, '患者A');
    assert.equal(first.seq, 0, 'seq 用于派生 meta 幂等键，从 0 起');

    const last = rows[rows.length - 1];
    assert.equal(last.ctlIndex, 21);
    assert.equal(last.examDate, '2026-03-20');
    assert.equal(last.examType, 'CT');
    assert.equal(last.bodyPart, '鼻窦');
    assert.equal(last.seq, 19, 'seq 是整表行号，仅用于展示/排障');
    // 夹具 20 行的元组各不相同 → 每行的「同元组出现序号」都是 0
    assert.equal(last.dupIndex, 0, 'dupIndex 才是幂等键的一部分');
    assert.equal(first.seq, 0);
    assert.equal(first.dupIndex, 0);
  });

  it('parseRows：同日同元组的重复检查 → dupIndex 递增 0/1/2；不同元组互不影响', () => {
    const cell = (date, part) =>
      `<tr><td>院内医院</td><td>0000000</td><td>患者A</td><td>住院</td><td>1980-01-01</td>
       <td>放射科</td><td>${date}</td><td>CT</td><td>${part}</td><td>平扫</td>
       <td><input type="submit" name="GridViewRptList$ctl02$ID_ViewReport" value="RIS报告" /></td></tr>`;
    const html = `<table id="GridViewRptList">
      <tr><th>表头</th></tr>
      ${cell('20260909', '胸部')}
      ${cell('20260909', '胸部')}
      ${cell('20260909', '胸部')}
      ${cell('20260909', '头颅')}
    </table>`;
    const rows = parseRows(html);
    assert.deepEqual(
      rows.map((r) => r.dupIndex),
      [0, 1, 2, 0],
      `dupIndex 序列不符：${rows.map((r) => r.dupIndex)}`,
    );
    // seq 仍是整表行号，与 dupIndex 语义不同
    assert.deepEqual(rows.map((r) => r.seq), [0, 1, 2, 3]);
  });

  it('parseRows：列表最前面插入一条新检查 → 既有报告的 dupIndex 不变（键不漂移，QA D3）', () => {
    const cell = (date, part) =>
      `<tr><td>院内医院</td><td>0000000</td><td>患者A</td><td>住院</td><td>1980-01-01</td>
       <td>放射科</td><td>${date}</td><td>CT</td><td>${part}</td><td>平扫</td>
       <td><input type="submit" name="GridViewRptList$ctl02$ID_ViewReport" value="RIS报告" /></td></tr>`;
    const wrap = (body) => `<table id="GridViewRptList"><tr><th>表头</th></tr>${body}</table>`;

    const before = parseRows(wrap(cell('20260909', '胸部') + cell('20260320', '鼻窦')));
    // 院内新增了一条更新的检查（排在最前）+ 一条同元组的重复检查
    const after = parseRows(
      wrap(cell('20260915', '腰椎') + cell('20260909', '胸部') + cell('20260320', '鼻窦')),
    );

    const pickIndex = (rows, date) => rows.filter((r) => r.examDate === date).map((r) => r.dupIndex);
    const pickSeq = (rows, date) => rows.filter((r) => r.examDate === date).map((r) => r.seq);

    assert.deepEqual(pickIndex(before, '2026-09-09'), [0]);
    assert.deepEqual(pickIndex(after, '2026-09-09'), [0], '前面插入新行不得改变既有行的 dupIndex');
    assert.deepEqual(pickIndex(before, '2026-03-20'), [0]);
    assert.deepEqual(pickIndex(after, '2026-03-20'), [0], '前面插入新行不得改变既有行的 dupIndex');

    // 反证：全局行号确实变了——这正是它不能进幂等键的原因
    assert.notDeepEqual(pickSeq(before, '2026-03-20'), pickSeq(after, '2026-03-20'));
  });

  it('parseRows：数据行列数不是 11 → 抛 5102（整批拒绝入库，宁可不入库不可错位）', () => {
    const broken = `
      <table id="GridViewRptList">
        <tr><th>医院名称</th><th>病人ID</th></tr>
        <tr>
          <td>院内医院</td><td>0000000</td><td>患者A</td><td>住院</td><td>1980-01-01</td>
          <td>放射科</td><td>20260909</td><td>CT</td><td>胸部</td><td>平扫</td>
        </tr>
      </table>`;
    assert.throws(
      () => parseRows(broken),
      (err) => {
        assert.equal(err.code, 5102, `应抛 5102，实际 ${err.code}`);
        assert.match(err.message, /10/);
        return true;
      },
    );
  });

  it('parseRows：表格不存在（无数据页）→ 返回空数组，不抛错', () => {
    assert.deepEqual(parseRows('<html><body><span id="lblWarning">无相关数据</span></body></html>'), []);
  });

  it('parseRows：缺少「RIS报告」按钮的行被跳过，其余行照常解析', () => {
    const html = `
      <table id="GridViewRptList">
        <tr><th>表头</th></tr>
        <tr>
          <td>院内医院</td><td>0000000</td><td>患者A</td><td>住院</td><td>1980-01-01</td>
          <td>放射科</td><td>20260909</td><td>CT</td><td>胸部</td><td>平扫</td><td>—</td>
        </tr>
        <tr>
          <td>院内医院</td><td>0000000</td><td>患者A</td><td>住院</td><td>1980-01-01</td>
          <td>放射科</td><td>20260905</td><td>MR</td><td>头颅</td><td>平扫</td>
          <td><input type="submit" name="GridViewRptList$ctl03$ID_ViewReport" value="RIS报告" /></td>
        </tr>
      </table>`;
    const rows = parseRows(html);
    assert.equal(rows.length, 1, '只有带按钮的行可入库');
    assert.equal(rows[0].ctlIndex, 3);
    assert.equal(rows[0].examDate, '2026-09-05');
  });

  it('formatExamDate：yyyyMMdd → YYYY-MM-DD，兼容带分隔符，非法返回空串', () => {
    assert.equal(formatExamDate('20260909'), '2026-09-09');
    assert.equal(formatExamDate('2026-09-09'), '2026-09-09');
    assert.equal(formatExamDate('2026/9/9'), '2026-09-09');
    assert.equal(formatExamDate(''), '');
    assert.equal(formatExamDate('2026年09月09日'), '');
  });
});

describe('影像报告页解析 risReportParser', () => {
  it('extractReportUrl：从 window.open 提取并绝对化', () => {
    const relative = extractReportUrl(REPORT_OPEN_HTML);
    assert.ok(relative, '应提取到 URL');
    assert.match(relative, /^ViewPDF\.aspx\?requisitionid=2026090900000001/);
    assert.equal(relative.includes('&amp;'), false, 'HTML 实体应被还原');

    const absolute = extractReportUrl(REPORT_OPEN_HTML, 'http://127.0.0.1:9/');
    assert.ok(absolute.startsWith('http://127.0.0.1:9/ViewPDF.aspx?'), `绝对化失败：${absolute}`);
    assert.match(absolute, /requisitionid=2026090900000001/);
  });

  it('extractReportUrl：无 window.open → null', () => {
    assert.equal(extractReportUrl('<html><body>无内容</body></html>'), null);
    assert.equal(extractReportUrl(''), null);
  });

  it('parseReport：取到标题、影像描述、影像结论，且保留换行', () => {
    const report = parseReport(REPORT_HTML);
    assert.equal(report.structureOk, true);
    assert.equal(report.title, '胸部CT平扫');
    assert.match(report.finding, /双肺纹理增多/);
    assert.match(report.finding, /双侧胸腔未见积液/);
    assert.equal(report.impression, '双肺下叶少许炎症；建议结合临床，必要时复查。');
    // 换行保留（描述是分条叙述，压成一行会让医生难以核对原文）
    assert.ok(report.finding.includes('\n'), '影像描述应保留换行');
    assert.equal(report.finding.includes('\u00a0'), false, 'nbsp 应被替换为普通空格');
  });

  it('parseReport：两个正文字段都不存在 → structureOk=false（页面改版，按失败处理）', () => {
    const report = parseReport('<html><body><div id="other">改版后的页面</div></body></html>');
    assert.equal(report.structureOk, false);
    assert.equal(report.finding, '');
    assert.equal(report.impression, '');
  });

  it('normalizeReportText：去行尾空白、连续空行压成 1 个空行', () => {
    assert.equal(normalizeReportText('a  \n\n\n\nb\n'), 'a\n\nb');
    assert.equal(normalizeReportText('\u00a0\u00a0x\u00a0'), 'x');
    assert.equal(normalizeReportText(''), '');
  });
});

describe('影像结构化输出容错 parseImagingResult（QA 缺陷 D2/D4 回归）', () => {
  /** 构造一份合法结果，供各用例按需破坏某一处 */
  const baseResult = (over = {}) => ({
    schemaVersion: '1.0',
    mode: 'single',
    headline: '颈椎退行性变，椎间盘突出',
    keyFindings: [
      {
        category: 'degenerative',
        location: '颈椎',
        statement: '颈椎生理曲度变浅，颈3-7椎体缘骨质增生',
        severity: 'attention',
        sourceReportIds: [1],
      },
    ],
    psychiatricRelevance: [],
    suggestedExams: [
      { item: '颈椎MRI', reason: '评估椎间盘突出程度', priority: 'soon', timing: '1-2 周' },
    ],
    followUpPlan: { interval: '1-2 周', items: ['监测肢体麻木'], note: '' },
    riskAlerts: [{ level: 'warning', text: '若出现肢体无力需及时就诊' }],
    limitations: ['仅基于影像报告文本'],
    coverage: null,
    reportDigest: [],
    disclaimer: 'AI 模拟分析，需具备资质的医师审核确认',
    ...over,
  });

  it('severity 用了 riskAlerts 的词（info/warning/critical）→ 映射为 attention/urgent，不整份降级', () => {
    const text = JSON.stringify(
      baseResult({
        keyFindings: [
          { ...baseResult().keyFindings[0], severity: 'info' },
          { ...baseResult().keyFindings[0], statement: '椎间盘突出压迫硬膜囊', severity: 'critical' },
        ],
      }),
    );
    const { result, parseWarning } = parseImagingResult(text);
    assert.equal(parseWarning, null, `不应降级：${parseWarning}`);
    assert.deepEqual(result.keyFindings.map((f) => f.severity), ['attention', 'urgent']);
  });

  it('keyFindings 超过上限（10 份综合评估常见 9-14 条）→ 截断而非整份拒绝（QA D4）', () => {
    const many = Array.from({ length: LIMITS.KEY_FINDING_MAX + 5 }, (_, i) => ({
      ...baseResult().keyFindings[0],
      statement: `影像要点 ${i + 1}`,
    }));
    const text = JSON.stringify(baseResult({ keyFindings: many }));
    const { result, parseWarning } = parseImagingResult(text);
    assert.equal(parseWarning, null, `不应降级：${parseWarning}`);
    assert.equal(result.keyFindings.length, LIMITS.KEY_FINDING_MAX);
    assert.equal(LIMITS.KEY_FINDING_MAX, 20, '上限放宽到 20（10 份综合评估实测 9 条以上）');
    assert.equal(result.keyFindings[0].statement, '影像要点 1', '截断应保留靠前的要点');
  });

  it('JSON 被截断（最后一个字段写一半）→ 补全括号后仍能解析出可用结果', () => {
    const full = JSON.stringify(baseResult());
    const truncated = full.slice(0, full.length - 40); // 砍掉结尾，模拟 max_tokens 边界
    const { result, parseWarning } = parseImagingResult(truncated);
    assert.equal(parseWarning, null, `截断修复失败：${parseWarning}`);
    assert.ok(result, '应解析出结构化结果');
    assert.equal(result.mode, 'single');
    assert.ok(result.headline.length > 0);
  });

  it('多余逗号 / 代码围栏 / 前后解释文字都能被吸收', () => {
    const fenced = '好的，下面是结果：\n```json\n' + JSON.stringify(baseResult()).replace('}]', '},]') + '\n```';
    const { result, parseWarning } = parseImagingResult(fenced);
    assert.equal(parseWarning, null, `不应降级：${parseWarning}`);
    assert.equal(result.mode, 'single');
  });

  it('comprehensive 缺 coverage / mode 写错 → 服务端强制纠正，不整份降级', () => {
    const text = JSON.stringify(baseResult({ mode: 'single', coverage: undefined }));
    const { result } = parseImagingResult(text, { mode: 'comprehensive' });
    assert.ok(result, '应解析出结构化结果');
    assert.equal(result.mode, 'comprehensive');
    assert.ok(result.coverage, 'coverage 应被补成占位对象（真实数值随后由服务端覆盖）');
  });

  it('完全不是 JSON → result=null 且给出可读原因（走文本降级）', () => {
    const { result, parseWarning } = parseImagingResult('影像所见：双肺纹理增多。建议复查。');
    assert.equal(result, null);
    assert.match(parseWarning, /JSON/);
  });

  it('normalizeImagingPayload：非法枚举一律收敛到安全值并记录说明', () => {
    const { payload, notes } = normalizeImagingPayload({
      mode: 'single',
      headline: '结论',
      keyFindings: [{ category: '肿瘤', statement: 'x', severity: '危急' }],
      suggestedExams: [{ item: 'a', reason: 'b', priority: '紧急' }],
      riskAlerts: [{ level: 'attention', text: 'c' }],
      psychiatricRelevance: [{ topic: 't', detail: 'd', confidence: 'very-high' }],
      limitations: [],
    });
    assert.equal(payload.keyFindings[0].category, 'other');
    assert.equal(payload.keyFindings[0].severity, 'attention');
    assert.equal(payload.suggestedExams[0].priority, 'routine');
    assert.equal(payload.riskAlerts[0].level, 'warning');
    assert.equal(payload.psychiatricRelevance[0].confidence, 'low');
    assert.equal(payload.limitations.length, 1, '局限性为空时应补默认说明');
    assert.ok(notes.length >= 5, `应记录每处修正：${notes.join('；')}`);
  });

  it('用例③：三种真实观测到的坏输出（未知 severity / 数组超长 / JSON 不完整）都不得整份降级', () => {
    const full = baseResult();
    /** 三种坏输出，逐一断言 result !== null */
    const cases = {
      '未知 severity（模型套用了 riskAlerts 的 level 词表）': JSON.stringify({
        ...full,
        keyFindings: [
          { ...full.keyFindings[0], severity: 'info' },
          { ...full.keyFindings[0], statement: '第二条要点', severity: 'warning' },
          { ...full.keyFindings[0], statement: '第三条要点', severity: 'critical' },
        ],
      }),
      '数组超长（keyFindings 25 条，10 份综合评估常见）': JSON.stringify({
        ...full,
        keyFindings: Array.from({ length: 25 }, (_, i) => ({
          ...full.keyFindings[0],
          statement: `要点 ${i + 1}`,
        })),
      }),
      'JSON 不完整（max_tokens 边界上最后一个字段写一半）': (() => {
        const text = JSON.stringify(full);
        return text.slice(0, text.length - 40);
      })(),
    };

    for (const [name, text] of Object.entries(cases)) {
      const { result, parseWarning } = parseImagingResult(text);
      assert.equal(parseWarning, null, `「${name}」不应整份降级：${parseWarning}`);
      assert.ok(result, `「${name}」应拿到结构化结果`);
      assert.ok(result.keyFindings.length > 0, `「${name}」应保留影像要点`);
      assert.ok(
        result.keyFindings.length <= LIMITS.KEY_FINDING_MAX,
        `「${name}」要点数应被裁剪到上限内`,
      );
    }
  });
});

describe('GB2312 表单编解码（设计 §9.1 R1 风险点）', () => {
  it('ASCII 键值原样保留，空串字段不丢', () => {
    const text = decodeGbk(encodeGbkForm({ __EVENTTARGET: '', txtPatientID: '0000000' }));
    assert.equal(text, '__EVENTTARGET=&txtPatientID=0000000');
  });

  it('中文按 GB2312 字节百分号编码，与 UTF-8 百分号编码必须不同', () => {
    const text = decodeGbk(encodeGbkForm({ btnSearch: '查询' }));
    assert.equal(text, 'btnSearch=%B2%E9%D1%AF', `GB2312 编码不符：${text}`);

    // 真实院内页面提交的是 %B2%E9%D1%AF（gb2312）；URLSearchParams 会给 UTF-8 的 %E6%9F%A5%E8%AF%A2
    const utf8Encoded = new URLSearchParams({ btnSearch: '查询' }).toString();
    assert.notEqual(text, utf8Encoded, '若两者相同则说明编码方向搞反（查询会恒为空）');

    // 把 %XX 还原成字节，再用 decodeGbk 解回中文——证明字节序列确实是 GB2312
    const bytes = text
      .split('=')[1]
      .match(/%[0-9A-F]{2}/g)
      .map((hex) => Number.parseInt(hex.slice(1), 16));
    assert.equal(decodeGbk(Buffer.from(bytes)), '查询');
  });

  it('值里的特殊字符被正确转义（& = + %）', () => {
    const text = decodeGbk(encodeGbkForm({ __VIEWSTATE: 'a+b/c=' }));
    assert.equal(text, '__VIEWSTATE=a%2Bb%2Fc%3D');
  });

  it('undefined / null 值被丢弃，0 与空串保留', () => {
    const text = decodeGbk(encodeGbkForm({ a: undefined, b: null, c: 0, d: '' }));
    assert.equal(text, 'c=0&d=');
  });

  it('decodeGbk 能吃 Buffer 与 ArrayBuffer', () => {
    const buf = Buffer.from([0xb2, 0xe9, 0xd1, 0xaf]); // 「查询」的 GB2312 字节
    assert.equal(decodeGbk(buf), '查询');
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    assert.equal(decodeGbk(ab), '查询');
  });
});
