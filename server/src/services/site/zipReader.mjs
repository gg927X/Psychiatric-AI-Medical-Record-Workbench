/**
 * 极简 zip 读取器（零依赖，仅用 node:zlib）。
 *
 * 为什么自己写：部署器要能在「完全离线、未安装任何 npm 包」的服务器上运行，
 * 而 Windows 自带的 Expand-Archive 对中文文件名与大包不稳定，tar 也不一定在 PATH。
 * zip 格式足够简单，自己解析反而更可控。
 *
 * 支持：store(0) / deflate(8)、UTF-8 文件名、目录条目、data descriptor（标志位 bit 3）。
 * 不支持：zip64（>4GB 或 >65535 条目）、加密、分卷——本项目的包远达不到这些上限。
 *
 * 用法：
 *   const zip = openZip(buf);
 *   for (const e of zip.entries) if (!e.isDir) fs.writeFileSync(dest, zip.read(e));
 */
import zlib from 'node:zlib';

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;

/**
 * 从尾部向前查找 EOCD（End Of Central Directory）。
 * 注释区最长 65535 字节，因此只需回扫这么远。
 * @param {Buffer} buf
 * @returns {number} EOCD 起始偏移，找不到返回 -1
 */
function findEocd(buf) {
  if (buf.length < 22) return -1;
  const lowerBound = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= lowerBound; i -= 1) {
    if (buf.readUInt32LE(i) === SIG_EOCD) return i;
  }
  return -1;
}

/**
 * 规范化条目名，并做 zip-slip 防护。
 * 目录条目的尾部 '/' 会被去掉，因此返回值是「纯相对路径」。
 * @param {string} raw
 * @returns {string|null} 安全相对路径（'/' 分隔）；不安全时返回 null
 */
function safeName(raw) {
  const unified = raw.replace(/\\/g, '/').replace(/^\/+/, '');
  const name = unified.replace(/\/+$/, ''); // 目录条目 "a/b/" → "a/b"
  if (!name) return null;
  const parts = name.split('/');
  if (parts.some((p) => p === '..' || p === '')) return null;
  if (/^[a-zA-Z]:/.test(name)) return null; // 绝对路径（C:/...）
  return name;
}

/**
 * 打开 zip（只解析中央目录，不立刻解压）。
 * @param {Buffer} buf
 * @returns {{entries: Array<{name:string,isDir:boolean,size:number,method:number,compSize:number,dataOffset:number}>, read:(e:object)=>Buffer}}
 */
export function openZip(buf) {
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error('不是有效的 zip 文件（未找到中央目录）');

  const total = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);

  if (total === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new Error('该 zip 为 zip64 格式（>4GB 或条目数过多），暂不支持');
  }
  if (cdOffset + cdSize > buf.length) throw new Error('zip 文件已损坏（中央目录越界）');

  /** @type {any[]} */
  const entries = [];
  let p = cdOffset;

  for (let i = 0; i < total; i += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== SIG_CENTRAL) {
      throw new Error(`zip 文件已损坏（第 ${i + 1} 个中央目录项无效）`);
    }
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const rawName = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;

    const name = safeName(rawName);
    if (!name) continue; // 跳过不安全/异常条目

    if (localOffset + 30 > buf.length) throw new Error(`zip 已损坏（条目 ${name} 的本地头越界）`);
    // 本地头里的文件名/扩展域长度可能与中央目录不同，必须按本地头计算数据起点
    const lhNameLen = buf.readUInt16LE(localOffset + 26);
    const lhExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataOffset = localOffset + 30 + lhNameLen + lhExtraLen;
    if (dataOffset + compSize > buf.length) throw new Error(`zip 已损坏（条目 ${name} 的数据越界）`);

    entries.push({
      name,
      isDir: /[\\/]$/.test(rawName),
      size,
      method,
      compSize,
      dataOffset,
    });
  }

  /**
   * 解压单个条目。
   * @param {{method:number,compSize:number,size:number,dataOffset:number,name:string}} e
   * @returns {Buffer}
   */
  function read(e) {
    const raw = buf.subarray(e.dataOffset, e.dataOffset + e.compSize);
    let out;
    if (e.method === 0) {
      out = raw;
    } else if (e.method === 8) {
      out = zlib.inflateRawSync(raw);
    } else {
      throw new Error(`条目 ${e.name} 使用了不支持的压缩方式（method=${e.method}）`);
    }
    if (out.length !== e.size) {
      throw new Error(`条目 ${e.name} 解压后大小不符（期望 ${e.size}，实际 ${out.length}）`);
    }
    return out;
  }

  return { entries, read };
}
