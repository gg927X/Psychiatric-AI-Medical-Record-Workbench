/**
 * 影像报告入库幂等性测试（QA 缺陷 D1 / D3 回归）。
 *
 * 为什么单独一套：这两类问题只能在「服务层 + 真实数据库」上证伪——接口层被 RIS 不可达
 * （测试期 RIS_BASE_URL 指向 127.0.0.1:9）挡住了，没法通过 HTTP 复现「拉取 → 取正文 → 再拉取」。
 * 因此这里直接调用 imagingService 的入库/回写方法，用独立的测试库（qa-test.db）。
 *
 * 环境约定：**必须在导入任何 src 模块之前**把 DB_PATH 指向测试库，
 * 否则 db/connection.js 会打开开发库（server/data/app.db），污染真实数据。
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { resolveDbPath } from './helpers.mjs';

const DB_FILE = resolveDbPath();
// 关键：src/config 在模块初始化时读取 DB_PATH，故先设环境变量，再动态 import
process.env.DB_PATH = DB_FILE;

/** @type {typeof import('../src/services/imaging/imagingService.js').imagingService} */
let imagingService;
/** @type {() => void} */
let closeDb;
let patientId;
/** 造数用户 id（单份/批量取正文的归属校验需要真实 userId） */
let userId;

/** 打开测试库（独立连接，仅用于断言与造数） */
function openDb() {
  const db = new Database(DB_FILE);
  db.pragma('foreign_keys = ON');
  // 该库同时被被测服务进程使用：不等锁会直接 SQLITE_BUSY，把别的用例连坐成 500
  db.pragma('busy_timeout = 10000');
  return db;
}

/** 直接读库里的影像行（按 id 升序） */
function readRows(pid) {
  const db = openDb();
  try {
    return db
      .prepare('SELECT * FROM imaging_reports WHERE patient_id = ? ORDER BY id ASC')
      .all(pid);
  } finally {
    db.close();
  }
}

/** 清空某患者的影像数据（每个用例从干净状态开始，互不干扰） */
function resetRows(pid) {
  const db = openDb();
  try {
    db.prepare('DELETE FROM imaging_reports WHERE patient_id = ?').run(pid);
  } finally {
    db.close();
  }
}

/** 构造与解析器输出同形的列表行（dupIndex 为「同元组内」出现序号） */
function listRow(over = {}) {
  return {
    ctlIndex: 2,
    seq: 0,
    dupIndex: 0,
    examDate: '2026-09-09',
    examType: 'CT',
    bodyPart: '胸部',
    examMethod: '平扫',
    examDept: '放射科',
    hospitalName: '院内医院',
    patientIdRaw: '0000000',
    patientName: '患者A',
    patientType: '住院',
    birthDate: '1980-01-01',
    ...over,
  };
}

describe('影像报告入库幂等性（QA D1/D3 防回退）', () => {
  before(async () => {
    ({ imagingService } = await import('../src/services/imaging/imagingService.js'));
    ({ closeDb } = await import('../src/db/connection.js'));

    const db = openDb();
    try {
      // 造一个独立用户 + 患者（不依赖 admin，避免与接口测试互相影响）
      const username = 'qa_imaging_d1';
      let user = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
      if (!user) {
        const info = db
          .prepare(
            `INSERT INTO users (username, password_hash, display_name, role)
             VALUES (?, ?, ?, 'user')`,
          )
          .run(username, 'not-a-real-hash', '影像幂等测试');
        user = { id: Number(info.lastInsertRowid) };
      }
      const mrn = 'IMD1TEST0001';
      let patient = db
        .prepare('SELECT id FROM patients WHERE user_id = ? AND medical_record_no = ?')
        .get(user.id, mrn);
      if (!patient) {
        const info = db
          .prepare(
            `INSERT INTO patients (user_id, name, medical_record_no, admission_time)
             VALUES (?, ?, ?, ?)`,
          )
          .run(user.id, '影像测试患者', mrn, '2026-09-15 09:00:00');
        patient = { id: Number(info.lastInsertRowid) };
      }
      patientId = patient.id;
      userId = user.id;
    } finally {
      db.close();
    }
  });

  after(() => {
    resetRows(patientId);
    closeDb();
  });

  it('用例① D1：取过正文后再拉一次列表 → 行数不变、不产生重复行', () => {
    resetRows(patientId);
    const rows = [
      listRow(),
      listRow({ ctlIndex: 3, examDate: '2026-09-05', examType: 'MR', bodyPart: '头颅' }),
    ];

    imagingService._persist(patientId, rows, null);
    const first = readRows(patientId);
    assert.equal(first.length, 2, `首次入库应为 2 行，实际 ${first.length}`);

    // 模拟「取正文」：历史实现会把 row_key 改成 req:*，导致下次列表刷新插重复行
    const keptId = imagingService._applyDetail(first[0].id, {
      requisitionId: '2026090910000969',
      title: '胸部CT平扫',
      finding: '双肺纹理增多，双肺下叶见少许斑片状模糊影。',
      impression: '双肺下叶少许炎症；建议结合临床。',
      sourceUrl: 'http://127.0.0.1:9/ViewPDF.aspx?requisitionid=2026090910000969',
    });
    assert.equal(keptId, first[0].id, '键恒定后回写不应改变行 id');

    const afterDetail = readRows(patientId);
    assert.equal(afterDetail.length, 2, '取正文不应改变行数');
    assert.equal(afterDetail[0].row_key, first[0].row_key, 'row_key 应保持不变（不得升级为 req:*）');
    assert.match(afterDetail[0].row_key, /^meta:/, 'row_key 必须始终是 meta 键');
    assert.equal(afterDetail[0].detail_status, 'ok');
    assert.match(afterDetail[0].finding, /双肺纹理增多/);

    // 再次拉取同一份列表（QA 复现的关键一步）
    imagingService._persist(patientId, rows, null);
    const reloaded = readRows(patientId);
    assert.equal(reloaded.length, 2, `重复拉取后仍应为 2 行，实际 ${reloaded.length}（出现重复即 D1 回归）`);
    assert.deepEqual(
      reloaded.map((r) => r.id),
      first.map((r) => r.id),
      '重复拉取应更新原行而非新建行',
    );
    assert.equal(reloaded[0].detail_status, 'ok', '列表刷新不得把已取正文的状态回退为 pending');
    assert.match(reloaded[0].finding, /双肺纹理增多/, '列表刷新不得清空已取到的正文');
    assert.equal(reloaded[0].requisition_id, '2026090910000969', '申请单号不得被列表刷新清空');
  });

  it('用例② D3：列表最前面多一条记录 → 既有行的 row_key 完全不变', () => {
    resetRows(patientId);
    const original = [
      listRow(),
      listRow({ ctlIndex: 3, examDate: '2026-03-20', bodyPart: '鼻窦' }),
    ];
    imagingService._persist(patientId, original, null);
    const before = readRows(patientId);
    const keyByDate = new Map(before.map((r) => [r.exam_date, r.row_key]));
    assert.equal(before.length, 2);

    // 院内最新加了一条（排在最前），既有报告的**全局行号**因此整体后移（seq 0/1 → 1/2）
    const withNew = [
      listRow({ ctlIndex: 2, seq: 0, examDate: '2026-09-15', bodyPart: '腰椎' }),
      listRow({ ctlIndex: 3, seq: 1, examDate: '2026-09-09' }),
      listRow({ ctlIndex: 4, seq: 2, examDate: '2026-03-20', bodyPart: '鼻窦' }),
    ];
    imagingService._persist(patientId, withNew, null);
    const after = readRows(patientId);

    assert.equal(after.length, 3, `应新增 1 行、总数 3 行，实际 ${after.length}`);
    for (const date of ['2026-09-09', '2026-03-20']) {
      const row = after.find((r) => r.exam_date === date);
      assert.equal(
        row.row_key,
        keyByDate.get(date),
        `${date} 的 row_key 发生漂移（全局行号进了键 → D3 回归）`,
      );
    }
  });

  it('用例③：同日同元组的两份检查 → 各自独立成行，重复拉取仍为 2 行', () => {
    resetRows(patientId);
    const twin = [listRow({ dupIndex: 0 }), listRow({ ctlIndex: 3, seq: 1, dupIndex: 1 })];
    imagingService._persist(patientId, twin, null);
    const rows = readRows(patientId);
    assert.equal(rows.length, 2, '同日同元组的两份检查必须各自成行（靠 dupIndex 区分）');
    assert.notEqual(rows[0].row_key, rows[1].row_key, 'dupIndex 不同则键必须不同');

    imagingService._persist(patientId, twin, null);
    assert.equal(readRows(patientId).length, 2, '重复拉取不得把两份合并、也不得变成 4 行');
  });

  it('用例④：取正文只更新正文列，绝不触碰 row_key（D1 的直接防线）', () => {
    resetRows(patientId);
    imagingService._persist(patientId, [listRow()], null);
    const [before] = readRows(patientId);

    imagingService._applyDetail(before.id, {
      requisitionId: 'R-7777',
      finding: '影像描述',
      impression: '影像结论',
    });
    const [after] = readRows(patientId);

    assert.equal(after.row_key, before.row_key, 'row_key 是内容身份，不应被正文回写改变');
    assert.equal(after.requisition_id, 'R-7777', 'requisition_id 只是信息列，应被回填');
    assert.equal(after.detail_status, 'ok');
  });

  it('用例⑤：同日同元组的两份检查 → 补正文时各自命中不同的院内行（不串份）', async () => {
    const { matchListRow } = await import('../src/services/imaging/imagingService.js');

    // 院内列表：同一天、同类型、同部位、同方法的两条 tr，只有 ctlIndex 不同
    const listRows = [
      {
        ctlIndex: 2,
        examDate: '2026-09-09',
        examType: 'CT',
        bodyPart: '胸部',
        examMethod: '平扫',
        examDept: '放射科',
      },
      {
        ctlIndex: 3,
        examDate: '2026-09-09',
        examType: 'CT',
        bodyPart: '胸部',
        examMethod: '平扫',
        examDept: '放射科',
      },
    ];
    /** 库里的两行（字段口径为 snake_case） */
    const target = {
      exam_date: '2026-09-09',
      exam_type: 'CT',
      body_part: '胸部',
      exam_method: '平扫',
    };

    const used = new Set();
    const first = matchListRow(listRows, target, used);
    used.add(first.ctlIndex);
    const second = matchListRow(listRows, target, used);

    assert.equal(first.ctlIndex, 2);
    assert.equal(second.ctlIndex, 3, '第二份必须命中下一条院内行，否则两份报告会拿到同一份正文');
    assert.notEqual(first.ctlIndex, second.ctlIndex);

    // 语义关键：wantDup 指定「同元组内第几条」。
    // 单份取正文每次 used 都是空集合（ensureDetail 只传 1 个目标），只靠 used 排他
    // 会让第 2 份永远命中列表第一条 tr → 正文串份。故必须由 dupIndex 决定归属。
    const withDup = listRows.map((r, i) => ({ ...r, dupIndex: i }));
    assert.equal(matchListRow(withDup, target, null, 0).ctlIndex, 2, 'wantDup=0 命中第 1 条');
    assert.equal(matchListRow(withDup, target, null, 1).ctlIndex, 3, 'wantDup=1 必须直接命中第 2 条');
    assert.equal(
      matchListRow(withDup, target, new Set([3]), 1).ctlIndex,
      2,
      'wantDup 那条已被认领时顺延到其它未认领行（并发兜底）',
    );

    // 反证：不传 used 时会重复命中同一条（这正是修复前的行为）
    assert.equal(matchListRow(listRows, target).ctlIndex, matchListRow(listRows, target).ctlIndex);
  });

  it('用例⑥：残留的申请单号唯一索引 → migrateSchema 启动即清理，同号两行可正常写入', async () => {
    const { migrateSchema } = await import('../src/db/seed.js');
    resetRows(patientId);

    // 1) 模拟「跑过中间构建」的库：手工建回那个已被源码删除的唯一索引
    const db = openDb();
    try {
      db.exec(
        'CREATE UNIQUE INDEX IF NOT EXISTS uq_imaging_reports_req ' +
          'ON imaging_reports(patient_id, requisition_id)',
      );
      const names = db
        .prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='imaging_reports'")
        .all()
        .map((r) => r.name);
      assert.ok(names.includes('uq_imaging_reports_req'), '前置条件：索引应已建出');
    } finally {
      db.close();
    }

    // 2) 残留索引确实会拦住「两行同一申请单号」——先证明故障真实存在
    const insertSql =
      `INSERT INTO imaging_reports (patient_id, row_key, requisition_id, exam_date, exam_type)
       VALUES (?, ?, ?, ?, ?)`;
    const probe = openDb();
    try {
      probe.prepare(insertSql).run(patientId, 'meta:probe-a', 'REQ-DUP', '2026-09-09', 'CT');
      assert.throws(
        () => probe.prepare(insertSql).run(patientId, 'meta:probe-b', 'REQ-DUP', '2026-09-09', 'CT'),
        /UNIQUE constraint failed/,
        '残留索引下同申请单号第二行必须写入失败（否则该用例失去意义）',
      );
    } finally {
      probe.prepare("DELETE FROM imaging_reports WHERE row_key LIKE 'meta:probe-%'").run();
      probe.close();
    }

    // 3) 启动迁移（等价于服务重启）→ 索引必须被清掉
    migrateSchema();
    const check = openDb();
    try {
      const names = check
        .prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='imaging_reports'")
        .all()
        .map((r) => r.name);
      assert.ok(
        !names.includes('uq_imaging_reports_req'),
        `migrateSchema 应清理遗留唯一索引，实际仍存在：${names.join(',')}`,
      );
      // 普通索引不得被误删
      assert.ok(names.includes('idx_imaging_req'), 'idx_imaging_req（普通索引）必须保留');

      // 4) 清理后同申请单号两行可正常写入（服务侧 UPDATE 不再 500）
      check.prepare(insertSql).run(patientId, 'meta:dup-1', 'REQ-DUP2', '2026-09-10', 'CT');
      check.prepare(insertSql).run(patientId, 'meta:dup-2', 'REQ-DUP2', '2026-09-10', 'CT');
      const count = check
        .prepare('SELECT COUNT(*) AS c FROM imaging_reports WHERE patient_id = ? AND requisition_id = ?')
        .get(patientId, 'REQ-DUP2').c;
      assert.equal(count, 2, '清理后同申请单号的两行应能共存');
    } finally {
      check.prepare('DELETE FROM imaging_reports WHERE patient_id = ?').run(patientId);
      check.close();
    }
  });

  it('用例⑦：单份取正文按 dupIndex 定位院内行 → 两份同日同元组检查不串份', async () => {
    const { risClient } = await import('../src/services/imaging/risClient.js');
    resetRows(patientId);

    // 真实形态的样本（与 QA 在患者 18 上复现的一致）：
    // 同一天、同类型、同部位、同方法的两份检查，列表里是两条 tr，只有 dupIndex / ctlIndex 不同
    const TUPLE = {
      examDate: '2025-05-02',
      examType: 'CT',
      bodyPart: '头颅CT平扫',
      examMethod: '平扫',
      examDept: '放射科(二院)',
    };
    const REQ_OF_CTL = { 20: '202505021000011', 22: '202505021000486' };
    const risRows = [
      { ctlIndex: 20, seq: 0, dupIndex: 0, ...TUPLE },
      { ctlIndex: 22, seq: 1, dupIndex: 1, ...TUPLE },
    ];

    // 桩掉院内系统：列表返回上面两条，取正文按 ctlIndex 返回对应申请单号
    const originQuery = risClient.query;
    const originFetch = risClient.fetchReport;
    risClient.query = async () => ({ session: {}, rows: risRows, totalCount: risRows.length });
    risClient.fetchReport = async ({ ctlIndex }) => {
      const requisitionId = REQ_OF_CTL[ctlIndex];
      return {
        ok: true,
        requisitionId,
        title: '头颅CT平扫',
        // 正文直接带申请单号，便于断言归属（真实数据里两行正文可能几乎一样）
        finding: `影像描述-${requisitionId}`,
        impression: `影像结论-${requisitionId}`,
        sourceUrl: `http://127.0.0.1:9/ViewPDF.aspx?requisitionid=${requisitionId}`,
      };
    };

    try {
      imagingService._persist(
        patientId,
        [listRow({ ...TUPLE, dupIndex: 0, ctlIndex: 20, seq: 0 }), listRow({ ...TUPLE, dupIndex: 1, ctlIndex: 22, seq: 1 })],
        null,
      );
      const inserted = readRows(patientId);
      assert.equal(inserted.length, 2, '同日同元组两份检查应各自成行');
      assert.notEqual(inserted[0].row_key, inserted[1].row_key);
      const firstId = inserted[0].id;
      const secondId = inserted[1].id;

      // 反证（证明本用例确实能抓到回归）：按修复前的调用形式（不传 wantDup）定位「第 2 份」，
      // 只会拿回列表第一条 tr —— 这正是串份的成因，单份路径下 used 集合永远是空的，挡不住。
      const { matchListRow } = await import('../src/services/imaging/imagingService.js');
      assert.equal(
        matchListRow(risRows, inserted[1]).ctlIndex,
        20,
        '不传 wantDup 时会命中第 1 条；本用例的正面断言因此具备诊断力',
      );

      // ── 单份路径（UI 上「获取正文」按钮走的就是这条）──
      // 先只取第二份：修复前它会命中列表第一条 tr，把第一份的申请单号/正文写进来
      const detailOfSecond = await imagingService.ensureDetail(userId, secondId);
      assert.equal(
        detailOfSecond.requisitionId,
        REQ_OF_CTL[22],
        '单份取第 2 份必须命中 dupIndex=1 的院内行（串份回归点）',
      );
      assert.match(detailOfSecond.finding, /486/, '正文必须是第 2 份的');

      // 再取第一份：仍应命中 dupIndex=0
      const detailOfFirst = await imagingService.ensureDetail(userId, firstId);
      assert.equal(
        detailOfFirst.requisitionId,
        REQ_OF_CTL[20],
        '单份取第 1 份必须命中 dupIndex=0 的院内行',
      );
      assert.match(detailOfFirst.finding, /011/, '正文必须是第 1 份的');

      const afterSingle = readRows(patientId);
      assert.deepEqual(
        afterSingle.map((r) => [r.id, r.requisition_id]),
        [
          [firstId, REQ_OF_CTL[20]],
          [secondId, REQ_OF_CTL[22]],
        ],
        '库里两行的申请单号必须与院内一一对应（串份即医疗数据错配）',
      );

      // ── 批量路径（AI 综合评估内联补正文走这条）──
      // 清空正文后一次补两份：并发度无论为 1 还是 >1，归属都必须稳定，不能靠 worker 抢跑顺序
      resetRows(patientId);
      imagingService._persist(
        patientId,
        [listRow({ ...TUPLE, dupIndex: 0, ctlIndex: 20, seq: 0 }), listRow({ ...TUPLE, dupIndex: 1, ctlIndex: 22, seq: 1 })],
        null,
      );
      const again = readRows(patientId);
      const outcome = await imagingService.ensureDetails(userId, patientId, again.map((r) => r.id), {
        max: 10,
      });
      assert.equal(outcome.failed.length, 0, `批量取正文不应有失败：${JSON.stringify(outcome.failed)}`);
      assert.equal(outcome.fetched, 2);

      const afterBatch = readRows(patientId);
      assert.deepEqual(
        afterBatch.map((r) => [r.id, r.requisition_id]),
        [
          [again[0].id, REQ_OF_CTL[20]],
          [again[1].id, REQ_OF_CTL[22]],
        ],
        '批量补正文同样必须一一对应（修复前会随机互换）',
      );

      // ── 老库兜底：raw_payload 里没有 dupIndex 时，按同元组兄弟行的 id 序推算 ──
      const wipe = openDb();
      try {
        wipe
          .prepare(
            `UPDATE imaging_reports
                SET raw_payload = '{}', finding = '', impression = '',
                    detail_status = 'pending', requisition_id = NULL
              WHERE patient_id = ?`,
          )
          .run(patientId);
      } finally {
        wipe.close();
      }
      const detailLegacy = await imagingService.ensureDetail(userId, again[1].id);
      assert.equal(
        detailLegacy.requisitionId,
        REQ_OF_CTL[22],
        'raw_payload 缺 dupIndex 的老库，也必须按兄弟行序定位到第 2 条',
      );
    } finally {
      risClient.query = originQuery;
      risClient.fetchReport = originFetch;
      resetRows(patientId);
    }
  });
});
