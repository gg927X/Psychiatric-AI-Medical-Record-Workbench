/**
 * 趋势对齐单元测试（纯函数，无需后端/数据库）。
 * 覆盖真缺陷：趋势序列不得把「同英文缩写、不同样本类型/单位」的检验项目合并。
 * 数据全部为虚构（样例数值），不涉及任何真实患者信息。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { trendService } from '../src/services/trendService.js';
import { sampleCategoryOf } from '../src/services/lab/normalize/sampleCategory.js';
import { dictionary } from '../src/services/lab/normalize/dictionary.js';

/** 构造一条报告 */
function rep(id, reportTime, reportType, items) {
  return { id, reportTime, reportNo: `NO-${id}`, reportType, items };
}

/** 构造一个指标（详情接口回填后的形态） */
function item(itemName, itemKey, unit, numericValue, abnormalFlag = 'N') {
  return { itemName, itemKey, unit, numericValue, resultValue: String(numericValue ?? ''), abnormalFlag };
}

/** 带参考区间的指标 */
function itemRef(itemName, itemKey, unit, numericValue, refRange, abnormalFlag = 'N') {
  return { ...item(itemName, itemKey, unit, numericValue, abnormalFlag), refRange };
}

describe('趋势对齐：复合键（itemKey + 样本类别 + 单位）', () => {
  it('同缩写不同样本类型/单位 → 拆成独立序列（血液 RBC/WBC 与尿液镜检 RBC/WBC 不再串台）', () => {
    const reports = [
      rep(1, '2026-01-07 00:00:00', '血液分析+CRP', [
        item('红细胞计数', 'RBC', '10^12/L', 5.06),
        item('白细胞计数', 'WBC', '10^9/L', 7),
      ]),
      rep(2, '2026-03-26 00:00:00', '尿液分析', [
        item('镜检红细胞', 'RBC', '个/HP', 5, 'H'),
        item('镜检白细胞', 'WBC', '个/HP', 6, 'H'),
      ]),
      rep(3, '2026-04-28 00:00:00', '血液分析', [
        item('红细胞计数', 'RBC', '10^12/L', 4.42),
        item('白细胞计数', 'WBC', '10^9/L', 6.74),
      ]),
    ];
    const { series } = trendService.alignReports(reports);

    const rbc = series.filter((s) => s.itemKey === 'RBC');
    const wbc = series.filter((s) => s.itemKey === 'WBC');
    assert.equal(rbc.length, 2, 'RBC 应拆为血液、尿液两条独立序列');
    assert.equal(wbc.length, 2, 'WBC 应拆为血液、尿液两条独立序列');

    const bloodRbc = rbc.find((s) => s.sampleCategory === '血');
    const urineRbc = rbc.find((s) => s.sampleCategory === '尿');
    assert.ok(bloodRbc && urineRbc, '应同时存在血液与尿液 RBC 序列');
    assert.equal(bloodRbc.unit, '10^12/L');
    assert.equal(urineRbc.unit, '个/HP');
    // 血液 RBC 合并了 1、3 两次（3 个报告时间轴中 report2 为空）
    const bloodRbcVals = bloodRbc.points.map((p) => p.value);
    assert.deepEqual(bloodRbcVals, [5.06, null, 4.42], '同类型同单位跨日期应合并，缺失以 null 占位');
    const urineRbcVals = urineRbc.points.map((p) => p.value);
    assert.deepEqual(urineRbcVals, [null, 5, null], '尿液 RBC 只来自尿液报告');
  });

  it('同单位但样本类别不同 → 仍拆成两条（覆盖「单位相同、样本不同」的残留组合）', () => {
    const reports = [
      rep(1, '2026-01-01 00:00:00', '血液分析', [item('某指标', 'XX', 'U', 1)]),
      rep(2, '2026-02-01 00:00:00', '尿液分析', [item('某指标', 'XX', 'U', 2)]),
    ];
    const { series } = trendService.alignReports(reports);
    assert.equal(series.length, 2, '单位相同但样本不同也必须拆开');
    assert.notEqual(series[0].seriesKey, series[1].seriesKey);
  });

  it('同类型同单位跨日期 → 合并为 1 条', () => {
    const reports = [
      rep(1, '2026-01-07 00:00:00', '血液分析', [item('红细胞计数', 'RBC', '10^12/L', 5.06)]),
      rep(2, '2026-03-26 00:00:00', '血液分析', [item('红细胞计数', 'RBC', '10^12/L', 4.42)]),
      rep(3, '2026-04-28 00:00:00', '血液分析+CRP', [item('红细胞计数', 'RBC', '10^12/L', 4.60)]),
    ];
    const { series } = trendService.alignReports(reports);
    assert.equal(series.length, 1, '同类型+同单位应合并为一条（血液分析/血液分析+CRP 同桶）');
    assert.deepEqual(
      series[0].points.map((p) => p.value),
      [5.06, 4.42, 4.6],
    );
  });

  it('每条序列内部单位唯一、样本类别唯一；异常标记随点带出', () => {
    const reports = [
      rep(1, '2026-01-07 00:00:00', '血液分析', [
        item('红细胞计数', 'RBC', '10^12/L', 5.06),
        item('白细胞计数', 'WBC', '10^9/L', 7, 'H'),
      ]),
      rep(2, '2026-03-26 00:00:00', '尿液分析', [item('镜检红细胞', 'RBC', '个/HP', 5, 'H')]),
      rep(3, '2026-04-28 00:00:00', '血液分析', [item('红细胞计数', 'RBC', '10^12/L', 4.42)]),
    ];
    const { series } = trendService.alignReports(reports);
    for (const s of series) {
      const units = new Set(
        s.points.filter((p) => p.value !== null).map(() => s.unit),
      );
      assert.equal(units.size, 1, `序列 ${s.seriesKey} 内部单位应唯一`);
      assert.equal(typeof s.sampleCategory, 'string');
      assert.ok(s.seriesKey.includes(s.sampleCategory), 'seriesKey 应含样本类别');
    }
    // 异常标记随点带出
    const wbcBlood = series.find((s) => s.itemKey === 'WBC');
    const idx = reports.findIndex((r) => r.id === 1);
    assert.equal(wbcBlood.points[idx].abnormalFlag, 'H');
    // 时间轴按报告顺序
    const { timeline } = trendService.alignReports(reports);
    assert.deepEqual(
      timeline.map((t) => t.reportId),
      [1, 2, 3],
    );
  });

  it('未命中字典的项目用原名对齐，同样叠加样本类别与单位', () => {
    const reports = [
      rep(1, '2026-01-01 00:00:00', '血液分析', [item('未知项目甲', null, 'x', 3)]),
      rep(2, '2026-01-02 00:00:00', '血液分析', [item('未知项目甲', null, 'x', 4)]),
    ];
    const { series } = trendService.alignReports(reports);
    assert.equal(series.length, 1);
    assert.equal(series[0].itemKey, null);
    assert.equal(series[0].itemName, '未知项目甲');
  });
});

describe('指标筛选：按 selected 指标出图（趋势分析按指标选取）', () => {
  const reports = [
    rep(1, '2026-01-01 08:00:00', '血常规', [
      itemRef('白细胞计数', 'WBC', '10^9/L', 12.5, '3.5-9.5', 'H'),
      itemRef('血红蛋白', 'HGB', 'g/L', 108, '115-150', 'L'),
      itemRef('血小板计数', 'PLT', '10^9/L', 210, '125-350'),
    ]),
    rep(2, '2026-01-08 08:00:00', '血常规', [
      itemRef('白细胞计数', 'WBC', '10^9/L', 8.6, '3.5-9.5'),
      itemRef('血红蛋白', 'HGB', 'g/L', 119, '115-150'),
      itemRef('血小板计数', 'PLT', '10^9/L', 205, '125-350'),
    ]),
  ];

  it('序列带出参考区间与统计（有值次数 / 异常次数），供指标选择器排序', () => {
    const { series } = trendService.alignReports(reports);
    const wbc = series.find((s) => s.itemKey === 'WBC');
    assert.equal(wbc.refRange, '3.5-9.5');
    assert.equal(wbc.numericCount, 2);
    assert.equal(wbc.abnormalCount, 1);
    const plt = series.find((s) => s.itemKey === 'PLT');
    assert.equal(plt.abnormalCount, 0, '无异常标记时异常计数为 0');
    // 每个点也带出当次参考区间，便于逐点核对
    assert.equal(wbc.points[0].refRange, '3.5-9.5');
  });

  it('只保留勾选的指标，时间轴不变、顺序不变', () => {
    const trend = trendService.alignReports(reports);
    const picked = trendService.filterSeries(trend, ['HGB|血|g/L']);
    assert.equal(picked.series.length, 1);
    assert.equal(picked.series[0].itemName, '血红蛋白');
    assert.equal(picked.timeline.length, 2, '筛选指标不应影响时间轴');
    assert.deepEqual(picked.series[0].points.map((p) => p.value), [108, 119]);
  });

  it('多选时保持用户勾选顺序', () => {
    const trend = trendService.alignReports(reports);
    const picked = trendService.filterSeries(trend, ['PLT|血|10^9/L', 'WBC|血|10^9/L']);
    assert.deepEqual(
      picked.series.map((s) => s.itemName),
      ['血小板计数', '白细胞计数'],
    );
  });

  it('空数组 / 全不匹配 / 非数组 → 原样返回（避免选空导致整页空白）', () => {
    const trend = trendService.alignReports(reports);
    assert.equal(trendService.filterSeries(trend, []).series.length, 3);
    assert.equal(trendService.filterSeries(trend, undefined).series.length, 3);
    assert.equal(trendService.filterSeries(trend, ['不存在的键|血|x']).series.length, 3);
  });
});

describe('样本类别归一 sampleCategoryOf', () => {
  it('血液分析 / 血液分析+CRP → 血；尿液分析 → 尿；凝血 → 凝血；生化面板 → 生化', () => {
    assert.equal(sampleCategoryOf('血液分析'), '血');
    assert.equal(sampleCategoryOf('血液分析+CRP'), '血');
    assert.equal(sampleCategoryOf('尿液分析'), '尿');
    assert.equal(sampleCategoryOf('凝血常规四项,血浆D-二聚体（D-Dimer）'), '凝血');
    assert.equal(sampleCategoryOf('肝功能九项,肾功能四项（含GFR）,心肌酶谱三项（缺AST),血脂四项,电解质三项'), '生化');
    assert.equal(sampleCategoryOf('*血清药物浓度测定（奥氮平）'), '药物浓度');
    assert.equal(sampleCategoryOf('血清泌乳素测定'), '内分泌');
    assert.equal(sampleCategoryOf(''), '其他');
    assert.equal(sampleCategoryOf(null), '其他');
  });

  it('未识别报告名按前缀归桶，且同一前缀稳定', () => {
    assert.equal(sampleCategoryOf('粪便常规+隐血'), '粪便常规+隐血'); // 无分隔符 → 原样
    assert.equal(sampleCategoryOf('粪便常规,隐血'), '粪便常规');
  });
});

describe('字典：镜检/尿液项目不误归血常规', () => {
  it('镜检白细胞/镜检红细胞 不做字典归一（返回 null）', () => {
    assert.equal(dictionary.normalizeKey('镜检白细胞'), null);
    assert.equal(dictionary.normalizeKey('镜检红细胞'), null);
  });

  it('血常规项目仍正常归一', () => {
    assert.equal(dictionary.normalizeKey('白细胞计数'), 'WBC');
    assert.equal(dictionary.normalizeKey('红细胞计数'), 'RBC');
    assert.equal(dictionary.normalizeKey('血红蛋白'), 'HGB');
  });
});
