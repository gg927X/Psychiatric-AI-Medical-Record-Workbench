/**
 * QA 测试共享工具。
 * 职责：
 *  - ApiClient：带 Cookie Jar 的极简 HTTP 客户端（模拟浏览器登录态），封装统一响应解析。
 *  - 测试数据工厂：随机病历号、虚构患者、样例 Excel（含错误行）。
 *  - 工具方法：断言响应信封 {code,message,data}、创建第二账号（用于隔离/越权用例）。
 *
 * 约定：所有测试数据均为虚构（张三/MR…），不涉及任何真实患者信息。
 * 运行环境变量：
 *  - QA_BASE_URL     后端地址，默认 http://127.0.0.1:3001
 *  - QA_LLM_MOCK     '1' 表示后端处于 Mock 模式（据此选择正/负向断言）
 *  - QA_DB_PATH      后端 SQLite 路径（仅 imaging 套件直插影像数据时需要），默认 ./data/app.db
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(__dirname, '..');

/** 后端基址 */
export const BASE_URL = process.env.QA_BASE_URL || 'http://127.0.0.1:3001';
/** 后端是否处于 LLM Mock 模式 */
export const LLM_MOCK = process.env.QA_LLM_MOCK === '1';

/** 测试管理员账号：由测试环境提供，不在源码中写死真实密码 */
export const ADMIN = {
  username: process.env.QA_ADMIN_USERNAME || process.env.INIT_ADMIN_USER || 'admin',
  password: process.env.QA_ADMIN_PASSWORD || process.env.INIT_ADMIN_PASSWORD || 'qa-test-password',
};
/** 第二账号（由测试创建，用于数据隔离/越权验证） */
export const USER2 = { username: 'qa_user2', password: 'qa_user2_pass' };

/** 解析被测数据库的绝对路径 */
export function resolveDbPath() {
  const p = process.env.QA_DB_PATH || './data/app.db';
  return path.isAbsolute(p) ? p : path.resolve(SERVER_ROOT, p);
}

/**
 * 带 Cookie Jar 的 HTTP 客户端。
 * 每个实例维护独立会话，便于验证「不同账号看不到彼此数据」与「登出后 1002」。
 */
export class ApiClient {
  /**
   * @param {string} [base]
   * @param {object} [cookies] 初始 cookie 映射
   */
  constructor(base = BASE_URL, cookies = {}) {
    this.base = base;
    this.cookies = new Map(Object.entries(cookies));
  }

  /** 生成 Cookie 请求头 */
  cookieHeader() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  /** 手动注入一个 cookie（用于构造非法 token 场景） */
  setCookie(name, value) {
    this.cookies.set(name, value);
    return this;
  }

  /** 从响应中吸收/清理 Set-Cookie（模拟浏览器行为） */
  storeCookies(res) {
    /** @type {string[]} */
    const setCookies =
      typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const sc of setCookies) {
      const pair = sc.split(';')[0] || '';
      const idx = pair.indexOf('=');
      if (idx < 0) continue;
      const name = pair.slice(0, idx).trim();
      const value = pair.slice(idx + 1).trim();
      const expired = /expires=thu,\s*01\s*jan\s*1970/i.test(sc) || /max-age=0/i.test(sc);
      if (!value || expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  /**
   * 发起请求并返回原始 Response。
   * @param {string} method
   * @param {string} urlPath
   * @param {{body?:object, form?:FormData, headers?:object, timeoutMs?:number}} [opts]
   */
  async raw(method, urlPath, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    const ck = this.cookieHeader();
    if (ck) headers.Cookie = ck;
    let body;
    if (opts.form) {
      body = opts.form; // 让 fetch 自动设置 multipart boundary
    } else if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 60000);
    try {
      return await fetch(`${this.base}${urlPath}`, {
        method,
        headers,
        body,
        redirect: 'manual',
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 发起请求并解析统一响应信封。
   * @returns {Promise<{status:number, code:number|undefined, message:string, data:any, raw:string, headers:Headers}>}
   */
  async req(method, urlPath, opts = {}) {
    const res = await this.raw(method, urlPath, opts);
    this.storeCookies(res);
    const raw = await res.text();
    let parsed = null;
    try {
      parsed = raw ? JSON.parse(raw) : null;
    } catch {
      parsed = null;
    }
    return {
      status: res.status,
      code: parsed?.code,
      message: parsed?.message,
      data: parsed?.data,
      raw,
      headers: res.headers,
    };
  }

  get(urlPath, opts) {
    return this.req('GET', urlPath, opts);
  }

  post(urlPath, body, opts) {
    return this.req('POST', urlPath, { body, ...(opts || {}) });
  }

  put(urlPath, body, opts) {
    return this.req('PUT', urlPath, { body, ...(opts || {}) });
  }

  patch(urlPath, body, opts) {
    return this.req('PATCH', urlPath, { body, ...(opts || {}) });
  }

  del(urlPath, opts) {
    return this.req('DELETE', urlPath, opts);
  }

  /** 登录并把会话写入 Cookie Jar */
  async login(username = ADMIN.username, password = ADMIN.password) {
    return this.post('/api/auth/login', { username, password });
  }
}

/** 生成随机病历号，保证多次运行互不冲突 */
export function randomMrn(prefix = 'QA') {
  const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `${prefix}${Date.now().toString(36).toUpperCase()}${rand}`;
}

/**
 * 通过 API 创建一个虚构患者。
 * @param {ApiClient} client
 * @param {{name?:string, medicalRecordNo?:string, admissionTime?:string}} [over]
 * @returns {Promise<object>} 患者对象
 */
export async function createPatient(client, over = {}) {
  const payload = {
    name: over.name || '张三',
    medicalRecordNo: over.medicalRecordNo || randomMrn(),
    admissionTime: over.admissionTime || '2026-09-20 09:00:00',
  };
  const res = await client.post('/api/patients', payload);
  if (res.code !== 0) {
    throw new Error(`创建患者失败: code=${res.code} ${res.message}`);
  }
  return res.data;
}

/**
 * 构造样例 Excel 缓冲区。
 * @param {any[][]} rows 二维数组（含表头）
 * @returns {Promise<{buffer:Buffer, filename:string}>}
 */
export async function buildXlsx(rows) {
  const XLSX = await import('xlsx');
  const ws = XLSX.utils.aoa_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '患者');
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  return { buffer, filename: 'qa-patients.xlsx' };
}

/**
 * 通过 multipart 上传「病人列表」导入。
 * @param {ApiClient} client
 * @param {any[][]} rows 二维数组（含表头，可含标题行）
 * @param {Record<string, 'import'|'skip'>|null} [decisions] 同名冲突决定
 * @param {string} [filename]
 */
export async function importXlsx(client, rows, decisions = null, filename = 'qa-patients.xlsx') {
  const { buffer } = await buildXlsx(rows);
  const form = new FormData();
  if (decisions && typeof decisions === 'object') {
    form.append('conflictDecisions', JSON.stringify(decisions));
  }
  form.append('file', new Blob([buffer]), filename);
  return client.post('/api/patients/import', undefined, { form });
}

/**
 * 准备「第二账号」用于越权用例（幂等）。
 *
 * 必须走被测实例的 admin API，**不要直连 SQLite 文件**：
 * 直连时用的是 config.dbPath（默认 ./data/app.db），与 QA_BASE_URL 指向的实例无关，
 * 只设 QA_BASE_URL 跑单套件时会把测试账号写进生产库（2026-11-03 已发生过一次）。
 *
 * @param {ApiClient} admin 已登录的管理员客户端
 * @returns {Promise<void>}
 */
export async function ensureSecondUser(admin) {
  const res = await admin.post('/api/users', {
    username: USER2.username,
    password: USER2.password,
    displayName: 'QA 第二账号',
    role: 'user',
  });
  // 1003 = 用户名已被占用 → 幂等场景，视为成功
  if (res.code === 0 || res.code === 1003) return;
  throw new Error(`第二账号准备失败：${res.code} ${res.message}`);
}

/** 极简断言辅助：断言响应信封字段 */
export function expectEnvelope(res) {
  return (
    res &&
    typeof res.code === 'number' &&
    typeof res.message === 'string' &&
    Object.prototype.hasOwnProperty.call(res, 'data')
  );
}

/* ============================ zip 构造（更新中心测试用） ============================ */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * 构造 store（无压缩）zip Buffer，供更新中心检测/上传测试使用。
 * @param {Array<{name:string, data?:Buffer|string, dir?:boolean}>} entries
 * @returns {Buffer}
 */
export function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const data = entry.dir
      ? Buffer.alloc(0)
      : Buffer.isBuffer(entry.data)
        ? entry.data
        : Buffer.from(String(entry.data), 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 文件名
    local.writeUInt16LE(0, 8); // method=store
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, ...centrals, eocd]);
}
