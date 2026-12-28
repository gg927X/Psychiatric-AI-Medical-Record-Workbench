/**
 * 构建前清空 web/dist。
 * 产物带内容哈希；旧产物若残留在 dist 中，会被一同打进更新包，导致包体积逐次膨胀。
 * 说明：递归删除使用逐文件 unlink + rmdir 实现，避免部分 Windows/Node 环境下 rmSync 递归删除静默无效。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'web', 'dist');

function removeDir(dir) {
  if (!fs.existsSync(dir)) return;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) removeDir(p);
    else fs.unlinkSync(p);
  }
  fs.rmdirSync(dir);
}

removeDir(dist);
