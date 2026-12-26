/**
 * T03 患者导入与隔离测试。
 * 覆盖：Excel 导入（≥2 行）、列名别名容错、错误行逐行容错（failCount/errors[].row/reason）、
 *       重复策略 skip/overwrite、跨用户数据隔离（不同账号互不可见）、越权访问 4002。
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  ApiClient,
  USER2,
  randomMrn,
  ensureSecondUser,
  importXlsx,
  createPatient,
} from './helpers.mjs';
import { formatDateTime } from '../src/utils/datetime.js';

/** 按病历号查找患者（借助 keyword 搜索） */
async function findByMrn(client, mrn) {
  const res = await client.get(`/api/patients?keyword=${encodeURIComponent(mrn)}`);
  assert.equal(res.code, 0);
  return res.data.list.find((p) => p.medicalRecordNo === mrn) || null;
}

/** 按姓名查找患者（导入患者初始无病历号） */
async function findByName(client, name) {
  const res = await client.get(`/api/patients?keyword=${encodeURIComponent(name)}&size=100`);
  assert.equal(res.code, 0);
  return res.data.list.find((p) => p.name === name) || null;
}

const IMPORT_HEADERS = ['床号', '姓名', '性别', '年龄', '入院时间', '诊断', '住院流水号'];
let importSeq = 0;
function uniqName(prefix) {
  importSeq += 1;
  return `${prefix}${Date.now()}${importSeq}`;
}
function uniqSerial(prefix) {
  return `${prefix}-${Date.now()}-${importSeq}-${Math.random().toString(36).slice(2, 6)}`;
}

describe('患者导入 /api/patients', () => {
  /** @type {ApiClient} */
  let admin;
  /** @type {ApiClient} */
  let user2;

  before(async () => {
    admin = new ApiClient();
    assert.equal((await admin.login()).code, 0, 'admin 登录失败');
    await ensureSecondUser(admin);
    user2 = new ApiClient();
    const l = await user2.login(USER2.username, USER2.password);
    assert.equal(l.code, 0, '第二账号登录失败（是否已通过 ensureSecondUser 创建？）');
  });

  it('C01 导入标准病人列表——跳过标题行，至少 2 行成功，病历号初始为空', async () => {
    const name1 = uniqName('导入标准甲');
    const name2 = uniqName('导入标准乙');
    const res = await importXlsx(admin, [
      ['病人列表'],
      IMPORT_HEADERS,
      ['101', name1, '男', '40岁', '2026-09-20 09:00:00', '精神分裂症', uniqSerial('C1')],
      ['102', name2, '女', '50岁', '2026-09-22 10:30:00', '抑郁障碍', uniqSerial('C1')],
    ]);
    assert.equal(res.code, 0, `导入失败：${res.message}`);
    assert.equal(res.data.createdCount, 2);
    assert.equal(res.data.failCount, 0);

    const p1 = await findByName(admin, name1);
    assert.ok(p1, '导入后应能按姓名查到 name1');
    assert.equal(p1.medicalRecordNo, '', '导入患者初始病历号应为空');
    assert.equal(p1.bedNo, '101');
    assert.equal(p1.gender, '男');
    assert.equal(p1.age, 40);
    assert.equal(p1.currentDiagnosis, '精神分裂症');
  });

  it('C02 列名别名容错 + 列顺序打乱 + 空值保留/更新', async () => {
    const name = uniqName('别名测试');
    const serial = uniqSerial('C2');
    const res = await importXlsx(admin, [
      ['住院时间', '住院流水号', '姓名', '性别', '年龄', '床号', '诊断'],
      ['2026-10-01 08:00:00', serial, name, '男', '60岁', '0008', '焦虑障碍'],
    ]);
    assert.equal(res.code, 0, `别名列识别失败：${res.message}`);
    assert.equal(res.data.createdCount, 1);
    const p = await findByName(admin, name);
    assert.ok(p);
    assert.equal(p.bedNo, '0008', '床号必须保留前导零');
    assert.equal(p.age, 60);
    assert.equal(p.admissionTime, '2026-10-01 08:00:00');
    assert.equal(p.currentDiagnosis, '焦虑障碍');
  });

  it('C03 错误行容错：空姓名、非法日期、重复流水号；合法行仍成功', async () => {
    const okName = uniqName('错误容错合法');
    const dupSerial = uniqSerial('C3DUP');
    const res = await importXlsx(admin, [
      IMPORT_HEADERS,
      ['201', okName, '男', '40岁', '2026-09-20 09:00:00', '精神分裂症', uniqSerial('C3')],
      ['202', '', '男', '40岁', '2026-09-26 11:00:00', '精神分裂症', uniqSerial('C3')],
      ['203', uniqName('错误容错日期'), '女', '40岁', '不是日期', '精神分裂症', uniqSerial('C3')],
      ['204', uniqName('错误容错重复甲'), '男', '40岁', '2026-09-26 11:00:00', '精神分裂症', dupSerial],
      ['205', uniqName('错误容错重复乙'), '女', '40岁', '2026-09-26 11:00:00', '精神分裂症', dupSerial],
    ]);
    assert.equal(res.code, 0);
    assert.equal(res.data.failCount, 4, `应有 4 个失败行，实际 ${res.data.failCount}`);
    assert.ok(Array.isArray(res.data.errors) && res.data.errors.length > 0);
    for (const e of res.data.errors) {
      assert.equal(typeof e.row, 'number');
      assert.ok(e.reason && typeof e.reason === 'string');
    }
    assert.match(res.data.errors.map((e) => e.reason).join('|'), /姓名|日期|格式|重复/);
    assert.equal(res.data.createdCount, 1, '合法行仍应成功');
    assert.ok(await findByName(admin, okName));
  });

  it('C04 同名同性别（年龄不同）直接更新现有患者', async () => {
    const name = uniqName('同名更新');
    const serial = uniqSerial('C4');
    const first = await importXlsx(admin, [
      IMPORT_HEADERS,
      ['301', name, '男', '40岁', '2026-09-20 09:00:00', '精神分裂症', serial],
    ]);
    assert.equal(first.data.createdCount, 1);

    const second = await importXlsx(admin, [
      IMPORT_HEADERS,
      ['302', name, '男', '41岁', '2026-09-25 09:00:00', '抑郁障碍；其他诊断', serial],
    ]);
    assert.equal(second.code, 0);
    assert.equal(second.data.needsConfirmation, false);
    assert.equal(second.data.createdCount, 0);
    assert.equal(second.data.updatedCount, 1);
    const p = await findByName(admin, name);
    assert.equal(p.bedNo, '302');
    assert.equal(p.age, 41);
    assert.equal(p.admissionTime, '2026-09-25 09:00:00');
    assert.equal(p.currentDiagnosis, '抑郁障碍', '只取导入诊断的第一段替换系统第一诊断');
  });

  it('C05 同名但性别不同 → 冲突提示；导入时姓名加 2，重复上传更新第二名', async () => {
    const name = uniqName('同名冲突');
    await importXlsx(admin, [
      IMPORT_HEADERS,
      ['401', name, '女', '50岁', '2026-09-20 09:00:00', '焦虑障碍', uniqSerial('C5')],
    ]);
    const conflictFile = [
      IMPORT_HEADERS,
      ['402', name, '男', '60岁', '2026-09-21 09:00:00', '抑郁障碍', uniqSerial('C5')],
    ];
    const first = await importXlsx(admin, conflictFile);
    assert.equal(first.code, 0);
    assert.equal(first.data.needsConfirmation, true);
    assert.equal(first.data.conflicts.length, 1);
    assert.equal(first.data.conflicts[0].imported.name, name);
    assert.equal(first.data.createdCount, 0, '冲突确认前不应写库');
    assert.equal(await findByName(admin, `${name}2`), null, '冲突确认前不应创建第二个患者');

    const row = first.data.conflicts[0].row;
    const confirmed = await importXlsx(admin, conflictFile, { [row]: 'import' });
    assert.equal(confirmed.code, 0);
    assert.equal(confirmed.data.createdCount, 1);
    assert.equal(confirmed.data.needsConfirmation, false);
    const second = await findByName(admin, `${name}2`);
    assert.ok(second, '选择导入后姓名应添加后缀 2');
    assert.equal(second.gender, '男');
    assert.equal(second.age, 60);
    assert.equal(second.medicalRecordNo, '');

    const reupload = await importXlsx(admin, conflictFile);
    assert.equal(reupload.data.needsConfirmation, false, '重复上传应匹配已存在的同名后缀患者');
    assert.equal(reupload.data.createdCount, 0);
    assert.equal(reupload.data.updatedCount, 1);
    assert.ok(await findByName(admin, name));
    assert.ok(await findByName(admin, `${name}2`));
  });

  it('C06 缺少必需列 → 4011', async () => {
    const res = await importXlsx(admin, [
      ['姓名', '入院时间'],
      ['张三', '2026-09-20 09:00:00'],
    ]);
    assert.equal(res.code, 4011, `缺少必需列应返回 4011，实际 ${res.code}`);
  });

  it('C07 非 Excel 扩展名 → 4010', async () => {
    const res = await importXlsx(
      admin,
      [
        IMPORT_HEADERS,
        ['501', uniqName('扩展名'), '男', '40岁', '2026-09-20 09:00:00', '精神分裂症', uniqSerial('C7')],
      ],
      null,
      'patients.csv',
    );
    assert.equal(res.code, 4010, `非 xlsx/xls 应返回 4010，实际 ${res.code}`);
  });

  it('C08 数据隔离：不同账号看不到彼此的患者', async () => {
    const adminMrn = randomMrn('C8');
    await createPatient(admin, { name: '管理员患者', medicalRecordNo: adminMrn });

    // user2 应看不到 admin 的患者
    const user2List = await user2.get('/api/patients');
    assert.equal(user2List.code, 0);
    const leaked = user2List.data.list.find((p) => p.medicalRecordNo === adminMrn);
    assert.equal(leaked, undefined, 'user2 不应看到 admin 的患者');

    // user2 自己创建一个，admin 也看不到
    const u2Mrn = randomMrn('C8U');
    await createPatient(user2, { name: '第二账号患者', medicalRecordNo: u2Mrn });
    const adminList = await admin.get(`/api/patients?keyword=${encodeURIComponent(u2Mrn)}`);
    assert.equal(adminList.data.total, 0, 'admin 不应看到 user2 的患者');
  });

  it('C09 越权访问他用户患者 → 4002', async () => {
    const p = await createPatient(admin, { name: '越权目标', medicalRecordNo: randomMrn('C9') });
    const res = await user2.get(`/api/patients/${p.id}`);
    assert.equal(res.code, 4002, `越权访问应返回 4002，实际 ${res.code}`);
    assert.equal(res.status, 404);
  });

  it('C10 访问不存在的患者 → 4002', async () => {
    const res = await admin.get('/api/patients/99999999');
    assert.equal(res.code, 4002);
  });

  it('C11 手工新增重复病历号 → 4001', async () => {
    const mrn = randomMrn('C11');
    await createPatient(admin, { name: '重复测试', medicalRecordNo: mrn });
    const dup = await admin.post('/api/patients', {
      name: '重复测试2',
      medicalRecordNo: mrn,
      admissionTime: '2026-09-20 09:00:00',
    });
    assert.equal(dup.code, 4001, `重复病历号应返回 4001，实际 ${dup.code}`);
    assert.equal(dup.status, 409);
  });

  it('C12 新增时带六项病情资料，详情可完整取回', async () => {
    const mrn = randomMrn('C12');
    const clinical = {
      chiefComplaint: '自语自笑 2 年',
      presentIllness: '两年前无明显诱因起病，逐渐加重',
      pastHistory: '高血压病史 5 年',
      currentDiagnosis: '精神分裂症（偏执型）',
      mentalExam: '可引出被害妄想与幻听',
      currentMedication: '奥氮平 10mg qn',
    };
    const created = await admin.post('/api/patients', {
      name: '病情资料测试',
      medicalRecordNo: mrn,
      admissionTime: '2026-09-25 08:00:00',
      ...clinical,
    });
    assert.equal(created.code, 0, `新增失败：${created.message}`);
    for (const [key, value] of Object.entries(clinical)) {
      assert.equal(created.data[key], value, `新增返回缺少 ${key}`);
    }

    const detail = await admin.get(`/api/patients/${created.data.id}`);
    assert.equal(detail.code, 0);
    for (const [key, value] of Object.entries(clinical)) {
      assert.equal(detail.data[key], value, `详情缺少 ${key}（病历生成/检验分析依赖该字段）`);
    }
  });

  it('C13 更新病情资料：只改传入字段，空串清空，超长拒绝', async () => {
    const p = await createPatient(admin, { name: '病情更新测试', medicalRecordNo: randomMrn('C13') });

    const first = await admin.put(`/api/patients/${p.id}`, {
      currentDiagnosis: '双相情感障碍',
      pastHistory: '糖尿病 3 年',
    });
    assert.equal(first.code, 0);
    assert.equal(first.data.currentDiagnosis, '双相情感障碍');
    assert.equal(first.data.pastHistory, '糖尿病 3 年');

    // 只改一项：另一项必须保留（不能因为没传就被清空）
    const second = await admin.put(`/api/patients/${p.id}`, { mentalExam: '意识清，定向力完整' });
    assert.equal(second.code, 0);
    assert.equal(second.data.mentalExam, '意识清，定向力完整');
    assert.equal(second.data.currentDiagnosis, '双相情感障碍', '未传入的字段不应被清空');

    // 空串 = 清空该字段（后端统一归一为空串，前端无需处理 null）
    const third = await admin.put(`/api/patients/${p.id}`, { pastHistory: '' });
    assert.equal(third.code, 0);
    assert.equal(third.data.pastHistory, '', '空串应清空该字段');
    assert.equal(third.data.currentDiagnosis, '双相情感障碍');

    // 超长内容 → 2001
    const tooLong = await admin.put(`/api/patients/${p.id}`, { mentalExam: 'x'.repeat(2001) });
    assert.equal(tooLong.code, 2001, `超长内容应返回 2001，实际 ${tooLong.code}`);
  });
});

/**
 * 患者基本信息/入院时间编辑专项：「修改基本信息」入口依赖这一组规则。
 * 归一格式 / 姓名 / 病历号唯一性 → 只改一个字段 → 拒绝非法/未来/过早 → 列表回读 → 越权 → 住院天数联动。
 */
describe('患者入院时间编辑 /api/patients/:id', () => {
  /** @type {ApiClient} */
  let admin;
  /** @type {ApiClient} */
  let user2;

  before(async () => {
    admin = new ApiClient();
    assert.equal((await admin.login()).code, 0, 'admin 登录失败');
    await ensureSecondUser(admin);
    user2 = new ApiClient();
    const l = await user2.login(USER2.username, USER2.password);
    assert.equal(l.code, 0, '第二账号登录失败（是否已通过 ensureSecondUser 创建？）');
  });

  it('A01 合法格式归一：2026/9/8 7:5 → 2026-09-08 07:05:00 且持久化', async () => {
    const p = await createPatient(admin, {
      name: '入院时间归一',
      medicalRecordNo: randomMrn('A1'),
      admissionTime: '2026-09-01 08:00:00',
    });

    const res = await admin.put(`/api/patients/${p.id}`, { admissionTime: '2026/9/8 7:5' });
    assert.equal(res.code, 0, `修改入院时间失败：${res.message}`);
    assert.equal(
      res.data.admissionTime,
      '2026-09-08 07:05:00',
      `应归一为 YYYY-MM-DD HH:mm:ss，实际 ${res.data.admissionTime}`,
    );

    const detail = await admin.get(`/api/patients/${p.id}`);
    assert.equal(detail.code, 0);
    assert.equal(detail.data.admissionTime, '2026-09-08 07:05:00', '详情应读到归一后的值（已落库）');
  });

  it('A02 只改入院时间不影响其他字段', async () => {
    const p = await createPatient(admin, { name: '字段不变', medicalRecordNo: randomMrn('A2') });

    const res = await admin.put(`/api/patients/${p.id}`, { admissionTime: '2026-09-10' });
    assert.equal(res.code, 0, `修改失败：${res.message}`);
    assert.equal(res.data.admissionTime, '2026-09-10 00:00:00', '只给日期时应补 00:00:00');
    assert.equal(res.data.name, p.name, '姓名不应被改动');
    assert.equal(res.data.medicalRecordNo, p.medicalRecordNo, '病历号不应被改动');
  });

  it('A03 非法格式（进位日期 / 纯中文）→ 2001', async () => {
    const p = await createPatient(admin, { name: '非法格式', medicalRecordNo: randomMrn('A3') });

    const badDate = await admin.put(`/api/patients/${p.id}`, { admissionTime: '2026-13-45 10:00' });
    assert.equal(badDate.code, 2001, `进位日期应返回 2001，实际 ${badDate.code}`);

    const badText = await admin.put(`/api/patients/${p.id}`, { admissionTime: '去年入的院' });
    assert.equal(badText.code, 2001, `无法识别的文本应返回 2001，实际 ${badText.code}`);

    // 失败请求不应污染已有数据
    const detail = await admin.get(`/api/patients/${p.id}`);
    assert.equal(detail.data.admissionTime, p.admissionTime, '校验失败时入院时间应保持原值');
  });

  it('A04 未来时间 → 2001', async () => {
    const p = await createPatient(admin, { name: '未来时间', medicalRecordNo: randomMrn('A4') });
    const tomorrow = formatDateTime(new Date(Date.now() + 86400000));

    const res = await admin.put(`/api/patients/${p.id}`, { admissionTime: tomorrow });
    assert.equal(res.code, 2001, `未来时间应返回 2001（${tomorrow}），实际 ${res.code}`);
  });

  it('A05 早于 1950-01-01 → 2001', async () => {
    const p = await createPatient(admin, { name: '过早时间', medicalRecordNo: randomMrn('A5') });

    const res = await admin.put(`/api/patients/${p.id}`, { admissionTime: '1949-12-31 00:00:00' });
    assert.equal(res.code, 2001, `早于 1950 应返回 2001，实际 ${res.code}`);
  });

  it('A06 列表回读：keyword 搜索到的记录带新入院时间', async () => {
    const mrn = randomMrn('A6');
    const p = await createPatient(admin, { name: '列表回读', medicalRecordNo: mrn });

    const updated = await admin.put(`/api/patients/${p.id}`, { admissionTime: '2026-09-12 14:30' });
    assert.equal(updated.code, 0, `修改失败：${updated.message}`);

    const listed = await findByMrn(admin, mrn);
    assert.ok(listed, '列表中应能按病历号查到该患者');
    assert.equal(listed.admissionTime, '2026-09-12 14:30:00', '列表应返回新的入院时间');
  });

  it('A07 越权修改他用户患者 → 4002', async () => {
    const p = await createPatient(admin, { name: '越权修改目标', medicalRecordNo: randomMrn('A7') });

    const res = await user2.put(`/api/patients/${p.id}`, { admissionTime: '2026-09-09 09:00:00' });
    assert.equal(res.code, 4002, `越权修改应返回 4002，实际 ${res.code}`);
    assert.equal(res.status, 404);

    // 原值未被改动
    const detail = await admin.get(`/api/patients/${p.id}`);
    assert.equal(detail.data.admissionTime, p.admissionTime, '越权请求不应修改到数据');
  });

  it('A08 住院天数联动：入院日为今天时收敛为 1', async () => {
    const p = await createPatient(admin, { name: '住院天数联动', medicalRecordNo: randomMrn('A8') });

    // 用今天 00:00:00：既不晚于当前时间，也保证「入院日 = 今天」
    const todayStart = `${formatDateTime(new Date()).slice(0, 10)} 00:00:00`;
    const res = await admin.put(`/api/patients/${p.id}`, { admissionTime: todayStart });
    assert.equal(res.code, 0, `修改失败：${res.message}`);
    assert.equal(res.data.admissionTime, todayStart);

    const detail = await admin.get(`/api/patients/${p.id}`);
    assert.equal(detail.code, 0);
    assert.equal(
      detail.data.stats.hospitalDays,
      1,
      `入院日为今天时住院天数应为 1，实际 ${detail.data.stats.hospitalDays}`,
    );
  });

  it('A09 基本信息三项同时修改：姓名 / 病历号 / 入院时间', async () => {
    const oldMrn = randomMrn('A9');
    const p = await createPatient(admin, {
      name: '基本信息旧姓名',
      medicalRecordNo: oldMrn,
      admissionTime: '2026-09-01 08:00:00',
    });
    const newMrn = randomMrn('A9N');

    const res = await admin.put(`/api/patients/${p.id}`, {
      name: '基本信息新姓名',
      medicalRecordNo: newMrn,
      admissionTime: '2026-09-03 10:30',
    });
    assert.equal(res.code, 0, `基本信息修改失败：${res.message}`);
    assert.equal(res.data.name, '基本信息新姓名');
    assert.equal(res.data.medicalRecordNo, newMrn);
    assert.equal(res.data.admissionTime, '2026-09-03 10:30:00');

    // 列表按新病历号可查，旧病历号不再指向该患者
    const byNew = await findByMrn(admin, newMrn);
    assert.ok(byNew, '应能按新病历号查到患者');
    assert.equal(byNew.name, '基本信息新姓名');
    const byOld = await findByMrn(admin, oldMrn);
    assert.equal(byOld, null, '旧病历号不应再指向该患者');
  });

  it('A10 病历号与其他患者重复 → 4001，且原值不变', async () => {
    const mrn1 = randomMrn('A10');
    const mrn2 = randomMrn('A10');
    const p1 = await createPatient(admin, { name: '重复病历号甲', medicalRecordNo: mrn1 });
    await createPatient(admin, { name: '重复病历号乙', medicalRecordNo: mrn2 });

    const res = await admin.put(`/api/patients/${p1.id}`, { medicalRecordNo: mrn2 });
    assert.equal(res.code, 4001, `病历号重复应返回 4001，实际 ${res.code}`);
    assert.equal(res.status, 409);

    const detail = await admin.get(`/api/patients/${p1.id}`);
    assert.equal(detail.data.medicalRecordNo, mrn1, '失败时病历号必须保持原值');
  });

  it('A11 病历号保持自身原值不误判；空姓名/病历号 → 2001', async () => {
    const mrn = randomMrn('A11');
    const p = await createPatient(admin, { name: '基本信息校验', medicalRecordNo: mrn });

    const same = await admin.put(`/api/patients/${p.id}`, { medicalRecordNo: mrn });
    assert.equal(same.code, 0, '病历号改为自身原值不应被判重复');

    const emptyName = await admin.put(`/api/patients/${p.id}`, { name: '   ' });
    assert.equal(emptyName.code, 2001, '空姓名应返回 2001');

    const emptyMrn = await admin.put(`/api/patients/${p.id}`, { medicalRecordNo: '   ' });
    assert.equal(emptyMrn.code, 2001, '空病历号应返回 2001');
  });
});
