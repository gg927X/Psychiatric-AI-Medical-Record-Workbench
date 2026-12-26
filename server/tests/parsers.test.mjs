/**
 * 检验解析器与日期工具单元测试（纯函数，无需后端）。
 * 覆盖真实数据实测确认的形态：
 *  - WCF 内层长整数保护（SECTIONNO 19 位裸数字，JSON.parse 不得丢精度）；
 *  - 列表接口解析（斜杠 + 不补零日期归一为 YYYY-MM-DD HH:mm:ss）；
 *  - 明细接口二维数组（报告分组 × 明细行）扁平化 + 元数据行过滤 + 字段映射 + 按 ReportFormID 归类；
 *  - http 通道明细「批量单次请求」（全部 ReportFormID/SectionType 一次传入）；
 *  - 异常标记 ↑/↓/空 归一；datetime 对 2026/9/30 0:00:00 等不补零形态的兼容。
 * 说明：所有数据均为虚构（张三 / RF-* / 样例数值），不涉及任何真实患者信息。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { fixBigInts, parseEnvelopeValue } from '../src/services/lab/parsers/wcf.js';
import { jsonReportParser } from '../src/services/lab/parsers/jsonReportParser.js';
import { jsonDetailParser } from '../src/services/lab/parsers/jsonDetailParser.js';
import { previewReportParser } from '../src/services/lab/parsers/previewReportParser.js';
import { httpAdapter, buildDetailBody } from '../src/services/lab/adapters/httpAdapter.js';
import { parseDateTime } from '../src/utils/datetime.js';
import { flag } from '../src/services/lab/normalize/flag.js';

/** 列表接口 response 段（来自 lab-page.http.json） */
const LIST_RESPONSE = {
  envelope: { dataPath: 'ResultDataValue', successPath: 'success', errorPath: 'ErrorInfo' },
  itemsPath: 'rows',
  fieldMapping: {
    reportTime: 'RECEIVEDATE',
    reportType: 'ItemName',
    reportNo: ['SAMPLENO', 'Serialno', 'FormNo'],
    patientName: 'CNAME',
    reportFormId: 'ReportFormID',
    sectionType: 'SectionType',
    sectionNo: 'SECTIONNO',
    pageName: 'PageName',
  },
  sourceUrl: 'http://intranet.local/SelectReportSort',
};

/** 明细接口 response 段（来自 lab-page.http.json 的 detail.response） */
const DETAIL_RESPONSE = {
  envelope: { dataPath: 'ResultDataValue', successPath: 'success', errorPath: 'ErrorInfo' },
  itemsPath: '',
  fieldMapping: {
    itemName: 'ItemCname',
    itemKey: 'ItemEname',
    resultValue: ['ItemValue', 'ReportValue'],
    unit: 'ItemUnit',
    abnormalFlag: 'ResultStatus',
    reportFormId: 'ReportFormID',
    itemNo: 'ItemNo',
    sectionName: 'SectionName',
  },
  refRange: null,
  columns: null,
};

/** 包裹为 WCF 双层信封（内层以「字符串」传递，模拟院内接口） */
const wcf = (innerJsonString) => ({
  ResultDataFormatType: 'JSON',
  success: true,
  ErrorInfo: '',
  ResultDataValue: innerJsonString,
});

describe('WCF 长整数保护 / 列表解析', () => {
  it('fixBigInts：≥16 位裸数字加引号，字符串内数字不误伤', () => {
    assert.equal(fixBigInts('{"a":4778339708379101157}'), '{"a":"4778339708379101157"}');
    // 字符串字面量内的长数字保持原样
    assert.equal(fixBigInts('{"a":"4778339708379101157"}'), '{"a":"4778339708379101157"}');
    // 短数字不动
    assert.equal(fixBigInts('{"a":20010,"b":-5}'), '{"a":20010,"b":-5}');
    // 转义引号不被破坏
    const escaped = '{"v":"a\\"b"}';
    assert.equal(fixBigInts(escaped), escaped);
  });

  it('parseEnvelopeValue：内层 19 位 SECTIONNO 精度完整保留', () => {
    const inner = '{"total":1,"rows":[{"SECTIONNO":4778339708379101157}]}';
    const parsed = parseEnvelopeValue(inner);
    assert.equal(String(parsed.rows[0].SECTIONNO), '4778339708379101157');
  });

  it('jsonReportParser：斜杠+不补零日期归一，SECTIONNO 无精度丢失，带出 reportFormId/sectionType', () => {
    // 内层以字符串构造（避免 JS 数字字面量先行丢精度）
    const inner =
      '{"total":2,"rows":[' +
      '{"RECEIVEDATE":"2026/09/30 00:00:00","ItemName":"血液分析","SAMPLENO":"S1","CNAME":"张三","ReportFormID":"RF-A","SectionType":"1","SECTIONNO":4778339708379101157,"PageName":"p.html"},' +
      '{"RECEIVEDATE":"2026/9/30 0:00:00","ItemName":"尿液分析","FormNo":"F2","CNAME":"张三","ReportFormID":"RF-B","SectionType":"1","SECTIONNO":"99","PageName":"p.html"}' +
      ']}';
    const reports = jsonReportParser.parse(wcf(inner), LIST_RESPONSE);
    assert.equal(reports.length, 2);
    assert.equal(reports[0].reportTime, '2026-09-30 00:00:00');
    assert.equal(reports[1].reportTime, '2026-09-30 00:00:00');
    assert.equal(reports[0].sectionNo, '4778339708379101157', 'SECTIONNO 应为完整字符串');
    assert.equal(reports[0].reportFormId, 'RF-A');
    assert.equal(reports[0].sectionType, '1');
    assert.deepEqual(reports[0].items, [], '列表接口不含逐项 → items 为空');
  });

  it('jsonReportParser：success=false 抛出解析失败（不伪造）', () => {
    assert.throws(
      () => jsonReportParser.parse({ success: false, ErrorInfo: '会话失效', ResultDataValue: '' }, LIST_RESPONSE),
      /接口返回失败/,
    );
  });
});

describe('明细解析（二维数组 → 扁平化 → 过滤 → 映射）', () => {
  it('jsonDetailParser：分组扁平化、过滤元数据行、字段映射、按 ReportFormID 带出', () => {
    const inner = JSON.stringify([
      // 分组 1：首行为元数据行（无 ItemCname/ItemEname）应被过滤
      [
        { CName: '张三', SectionName: '血液分析', ReportFormID: 'RF-A' },
        { ItemNo: '20010', ItemCname: '白细胞计数', ItemEname: 'WBC', ItemValue: '12.5', ReportValue: '12.5', ItemUnit: '10^9/L', ResultStatus: '↑', ReportFormID: 'RF-A', SectionName: '血液分析' },
        { ItemNo: '20011', ItemCname: '血红蛋白', ItemEname: 'HGB', ItemValue: '110', ItemUnit: 'g/L', ResultStatus: '↓', ReportFormID: 'RF-A', SectionName: '血液分析' },
      ],
      // 分组 2：正常行
      [
        { ItemNo: '30001', ItemCname: '丙氨酸转氨酶', ItemEname: 'ALT', ItemValue: '58', ItemUnit: 'U/L', ResultStatus: '', ReportFormID: 'RF-B', SectionName: '肝功能' },
      ],
      // 分组 3：空分组
      [],
    ]);
    const items = jsonDetailParser.parse(wcf(inner), DETAIL_RESPONSE);
    assert.equal(items.length, 3, '元数据行应被过滤，只保留 3 行有效指标');

    const wbc = items.find((i) => i.itemName === '白细胞计数');
    assert.equal(wbc.itemKey, 'WBC', 'itemKey 应直接用 ItemEname');
    assert.equal(wbc.numericValue, 12.5);
    assert.equal(wbc.unit, '10^9/L');
    assert.equal(wbc.abnormalFlag, 'H', '↑ 应归一为 H');
    assert.equal(wbc.refRange, null, '院内未提供参考区间 → null（不伪造）');
    assert.equal(wbc.reportFormId, 'RF-A', '应带出行上的 ReportFormID 供归类');
    assert.equal(wbc.itemNo, '20010');

    assert.equal(items.find((i) => i.itemName === '血红蛋白').abnormalFlag, 'L');
    const alt = items.find((i) => i.itemName === '丙氨酸转氨酶');
    assert.equal(alt.itemKey, 'ALT');
    assert.equal(alt.abnormalFlag, 'N', 'ResultStatus 空 → 正常（不做区间推断）');
  });

  it('jsonDetailParser：无数据 "[[]]" → 空数组', () => {
    assert.deepEqual(jsonDetailParser.parse(wcf('[[]]'), DETAIL_RESPONSE), []);
  });

  it('异常标记归一：↑→H、↓→L、空→N', () => {
    assert.equal(flag.resolve('↑', null, null), 'H');
    assert.equal(flag.resolve('↓', null, null), 'L');
    assert.equal(flag.resolve('', 5, null), 'N');
  });
});

describe('http 通道明细：批量单次请求 + 按 ReportFormID 回填', () => {
  it('buildDetailBody：数组占位符原样注入为 JSON 数组', () => {
    const body = buildDetailBody(
      { ReportFormID: '{{reportFormIds}}', SectionType: '{{sectionTypes}}', PatNO: '{{patientNo}}' },
      { reportFormIds: ['RF-A', 'RF-B'], sectionTypes: [1, 1], patientNo: '000000' },
    );
    assert.deepEqual(body, { ReportFormID: ['RF-A', 'RF-B'], SectionType: [1, 1], PatNO: '000000' });
  });

  it('_attachDetails：一次 POST 传入全部 ReportFormID，并按行 ReportFormID 归类回填', async () => {
    const calls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, opts) => {
      calls.push({ url, opts });
      const inner = JSON.stringify([
        [
          { CName: '张三', SectionName: '血液分析', ReportFormID: 'RF-A' }, // 元数据行
          { ItemCname: '白细胞计数', ItemEname: 'WBC', ItemValue: '9.1', ItemUnit: '10^9/L', ResultStatus: '', ReportFormID: 'RF-A' },
        ],
        [
          { ItemCname: '丙氨酸转氨酶', ItemEname: 'ALT', ItemValue: '58', ItemUnit: 'U/L', ResultStatus: '↑', ReportFormID: 'RF-B' },
        ],
      ]);
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({ ResultDataFormatType: 'JSON', success: true, ErrorInfo: '', ResultDataValue: inner }),
      };
    };
    try {
      const tpl = {
        detail: {
          enabled: true,
          request: {
            url: 'http://intranet.local/ResultMhistory',
            method: 'POST',
            headers: { zhifang: 'true', 'Content-Type': 'application/json; charset=utf-8' },
            payload: { ReportFormID: '{{reportFormIds}}', SectionType: '{{sectionTypes}}', PatNO: '{{patientNo}}' },
          },
          response: DETAIL_RESPONSE,
        },
      };
      const reports = [
        { reportFormId: 'RF-A', sectionType: '1', items: [] },
        { reportFormId: 'RF-B', sectionType: '1', items: [] },
        { reportFormId: 'RF-C', sectionType: '1', items: [] }, // 无明细回填 → items 保持空
      ];
      const out = await httpAdapter._attachDetails(tpl, reports, { medicalRecordNo: '000000', vars: {} });

      assert.equal(calls.length, 1, '批量：只应发一次明细请求');
      const sentBody = JSON.parse(calls[0].opts.body);
      assert.deepEqual(sentBody.ReportFormID, ['RF-A', 'RF-B', 'RF-C'], '应一次性传入全部 ReportFormID');
      assert.deepEqual(sentBody.SectionType, [1, 1, 1]);
      assert.equal(sentBody.PatNO, '000000');

      assert.equal(out[0].items.length, 1);
      assert.equal(out[0].items[0].itemName, '白细胞计数');
      assert.equal(out[1].items.length, 1);
      assert.equal(out[1].items[0].itemKey, 'ALT');
      assert.equal(out[2].items.length, 0, '无对应明细的报告 items 应为空');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('_attachDetails：请求失败不影响主流程（items 保持空）', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      throw new Error('network down');
    };
    try {
      const tpl = {
        detail: {
          enabled: true,
          request: { url: 'http://intranet.local/ResultMhistory', method: 'POST', headers: {}, payload: { PatNO: '{{patientNo}}' } },
          response: DETAIL_RESPONSE,
        },
      };
      const reports = [{ reportFormId: 'RF-A', sectionType: '1', items: [] }];
      const out = await httpAdapter._attachDetails(tpl, reports, { medicalRecordNo: '000000', vars: {} });
      assert.equal(out.length, 1);
      assert.deepEqual(out[0].items, []);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('参考区间：PreviewReport HTML 解析与合并', () => {
  /** 虚构的 PreviewReport 内层 HTML（结构照抄院内结果表，数据全为编造） */
  const PREVIEW_HTML = `
    <html><body>
      <table id="yishu"><tr><td>姓名：张三</td><td>病历号：MR-0001</td></tr></table>
      <table id="normalxsl" class="normitem">
        <tr>
          <td><input type="checkbox"/></td><td>序号</td><td>检验项目</td><td>英文名称</td>
          <td>结果</td><td>状态</td><td>单位</td><td>参考值</td><td>临床意义</td>
        </tr>
        <tr id="tr_1">
          <td><input type="checkbox"/></td>
          <td>1<table><tr style="display:none"><td>111</td></tr></table></td>
          <td>白细胞计数</td><td>WBC</td><td>9.74</td><td>↑</td><td>10^9/L</td><td>3.5-9.5</td>
          <td><button>查看</button></td>
        </tr>
        <tr id="tr_2">
          <td><input type="checkbox"/></td><td>2</td>
          <td>尿蛋白</td><td>PRO</td><td>-</td><td></td><td></td><td>阴性</td>
          <td><button>查看</button></td>
        </tr>
      </table>
    </body></html>`;

  it('parse：按表头文字定位列，取出项目名/英文名/结果/单位/参考值', () => {
    const rows = previewReportParser.parse(PREVIEW_HTML);
    assert.equal(rows.length, 2, '只应解析出 2 条指标（表头与嵌套表行被跳过）');
    assert.deepEqual(rows[0], {
      itemName: '白细胞计数',
      itemKey: 'WBC',
      resultValue: '9.74',
      unit: '10^9/L',
      refRange: '3.5-9.5',
      abnormalFlag: '↑',
    });
    assert.equal(rows[1].refRange, '阴性', '定性结果同样有参考值');
  });

  it('parse：无结果表时返回空数组（不抛错）', () => {
    assert.deepEqual(previewReportParser.parse('<html><body>无表格</body></html>'), []);
    assert.deepEqual(previewReportParser.parse(''), []);
  });

  it('mergeInto：优先按英文缩写对齐，缺失再按项目名；不新增指标、不覆盖已有值', () => {
    const rows = previewReportParser.parse(PREVIEW_HTML);
    const items = [
      { itemName: '白细胞计数(五分类)', itemKey: 'wbc', resultValue: '9.74', refRange: null },
      { itemName: '尿蛋白', itemKey: 'PRO', resultValue: '-', refRange: null },
      { itemName: '编造指标', itemKey: 'NOPE', resultValue: '1', refRange: null },
      { itemName: '已带区间', itemKey: 'OLD', resultValue: '2', refRange: '0-1' },
    ];
    const filled = previewReportParser.mergeInto(items, rows);
    assert.equal(items[0].refRange, '3.5-9.5', '英文缩写大小写不敏感');
    assert.equal(items[1].refRange, '阴性');
    assert.equal(items[2].refRange, null, '匹配不到就保持空，绝不猜测');
    assert.equal(items[3].refRange, '0-1', '已有参考值不被覆盖');
    assert.equal(filled, 2);
    assert.equal(items.length, 4, '不新增指标');
  });

  it('_attachRefRanges：逐份请求 PreviewReport 并按 ReportFormID 补区间，失败则跳过', async () => {
    const calls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      calls.push(url);
      if (url.includes('RF-BAD')) throw new Error('timeout');
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({ ResultDataFormatType: 'HTML', success: true, ErrorInfo: '', ResultDataValue: PREVIEW_HTML }),
      };
    };
    try {
      const tpl = {
        refRange: {
          enabled: true,
          limit: 5,
          request: { url: 'http://intranet.local/PreviewReport?ReportFormID={{reportFormId}}&SectionType={{sectionType}}', method: 'GET', headers: { zhifang: 'true' } },
          response: { tableSelector: 'table#normalxsl' },
        },
      };
      const reports = [
        { reportFormId: 'RF-A', sectionType: '1', items: [{ itemName: '白细胞计数', itemKey: 'WBC', refRange: null }] },
        { reportFormId: 'RF-BAD', sectionType: '1', items: [{ itemName: '白细胞计数', itemKey: 'WBC', refRange: null }] },
        { reportFormId: 'RF-C', sectionType: '1', items: [{ itemName: '白细胞计数', itemKey: 'WBC', refRange: '1-2' }] },
      ];
      const out = await httpAdapter._attachRefRanges(tpl, reports, { vars: {} });

      assert.equal(calls.length, 2, '只为「有指标但缺区间」的报告发请求（RF-C 已有区间，跳过）');
      assert.ok(calls[0].includes('ReportFormID=RF-A'));
      assert.equal(out[0].items[0].refRange, '3.5-9.5');
      assert.equal(out[1].items[0].refRange, null, '请求失败的报告保持原样');
      assert.equal(out[2].items[0].refRange, '1-2');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('_attachRefRanges：未配置 refRange 段时原样返回（零请求）', async () => {
    const originalFetch = globalThis.fetch;
    let called = 0;
    globalThis.fetch = async () => {
      called += 1;
      throw new Error('不应被调用');
    };
    try {
      const reports = [{ reportFormId: 'RF-A', items: [{ itemName: 'X', itemKey: 'X', refRange: null }] }];
      const out = await httpAdapter._attachRefRanges({}, reports, { vars: {} });
      assert.equal(called, 0);
      assert.equal(out[0].items[0].refRange, null);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('日期解析：兼容斜杠与不补零', () => {
  it('parseDateTime 支持 2026/9/30 0:00:00 等形态', () => {
    assert.equal(parseDateTime('2026/9/30 0:00:00'), '2026-09-30 00:00:00');
    assert.equal(parseDateTime('2026/09/30 00:00:00'), '2026-09-30 00:00:00');
    assert.equal(parseDateTime('2026/09/30 11:08:05'), '2026-09-30 11:08:05');
    assert.equal(parseDateTime('2026-09-30 00:00:00'), '2026-09-30 00:00:00');
    assert.equal(parseDateTime('2026/9/30'), '2026-09-30 00:00:00');
  });

  it('parseDateTime 拒绝非法日期（不回滚）', () => {
    assert.equal(parseDateTime('2026-13-45 00:00:00'), null);
    assert.equal(parseDateTime('not-a-date'), null);
  });
});
