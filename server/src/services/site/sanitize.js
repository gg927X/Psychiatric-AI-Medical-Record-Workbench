/**
 * 站点提示条目 HTML 白名单清洗（对齐 主站/services/tips/app/sanitize.py）。
 *
 * 为什么需要：提示正文最终注入静态主页；普通编辑提交的内容必须去脚本/事件/伪协议。
 * 实现用 cheerio（项目已有依赖，无需新增包）：解析片段 → 递归清洗 → 序列化。
 */
import * as cheerio from 'cheerio';

/** 整段丢弃（含内容）的标签 */
const DROP_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'form', 'input',
  'link', 'meta', 'svg', 'math', 'template', 'noscript',
]);

/** 允许保留的标签 */
const ALLOWED_TAGS = new Set([
  'p', 'br', 'hr', 'div', 'span',
  'ol', 'ul', 'li', 'dl', 'dt', 'dd',
  'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins', 'mark', 'small',
  'sub', 'sup', 'code', 'pre', 'kbd', 'samp',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'blockquote', 'cite', 'q', 'abbr',
  'a', 'img',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'colgroup', 'col',
]);

/** 允许保留的属性 */
const ALLOWED_ATTRS = new Set([
  'href', 'target', 'rel', 'title',
  'style', 'class', 'id',
  'src', 'alt', 'width', 'height',
  'colspan', 'rowspan', 'align', 'valign',
]);

/** 危险 URL 协议 */
const BAD_URL = /^\s*(javascript|vbscript|data)\s*:/i;
/** style 里的危险写法 */
const BAD_STYLE = /(expression\s*\(|javascript\s*:|behavior\s*:|@import)/i;

/** 清理 style 值（去注释 + 危险写法） */
function cleanStyle(value) {
  if (BAD_STYLE.test(value)) return '';
  return String(value).replace(/\/\*[\s\S]*?\*\//g, '').trim();
}

/** 清洗单个元素属性（原地修改） */
function cleanAttrs($, el) {
  const attribs = el.attribs || {};
  for (const name of Object.keys(attribs)) {
    const lower = name.toLowerCase();
    if (lower.startsWith('on') || !ALLOWED_ATTRS.has(lower)) {
      delete el.attribs[name];
      continue;
    }
    const value = attribs[name] == null ? '' : String(attribs[name]);
    if ((lower === 'href' || lower === 'src') && BAD_URL.test(value)) {
      delete el.attribs[name];
      continue;
    }
    if (lower === 'style') {
      const cleaned = cleanStyle(value);
      if (!cleaned) delete el.attribs[name];
      else el.attribs[name] = cleaned;
      continue;
    }
    if (lower === 'width' || lower === 'height') {
      if (!/^\d{1,4}%?$/.test(value.trim())) delete el.attribs[name];
    }
  }
  // 外链统一补 noopener
  if (el.name === 'a' && el.attribs.href && !el.attribs.rel) {
    el.attribs.rel = 'noopener noreferrer';
  }
}

/** 递归清洗节点树 */
function walk($, node) {
  const children = Array.isArray(node.children) ? node.children.slice() : [];
  for (const child of children) {
    if (!child) continue;
    // cheerio/domhandler 里 <script>/<style> 的节点类型是 'script'/'style'，不是 'tag'
    if (child.type !== 'tag' && child.type !== 'script' && child.type !== 'style') continue;
    const tag = String(child.name || '').toLowerCase();
    if (DROP_TAGS.has(tag)) {
      $(child).remove();
      continue;
    }
    walk($, child);
    if (!ALLOWED_TAGS.has(tag)) {
      // 未在白名单：去壳保留子内容
      $(child).replaceWith($(child).contents());
      continue;
    }
    cleanAttrs($, child);
  }
}

/**
 * 清洗提示正文 HTML。
 * @param {string} raw
 * @returns {string}
 */
export function sanitizeNoteHtml(raw) {
  if (!raw) return '';
  const $ = cheerio.load(String(raw), { decodeEntities: true }, false);
  walk($, $.root()[0]);
  let html = $.root().html() || '';
  // 折叠 3 个以上连续 <br>
  html = html.replace(/(?:<br\s*\/?>\s*){3,}/gi, '<br><br>');
  return html.trim();
}

/**
 * 标题清洗：纯文本、去标签、限长。
 * @param {string} raw
 * @param {number} [limit=60]
 * @returns {string}
 */
export function cleanNoteTitle(raw, limit = 60) {
  if (!raw) return '';
  const $ = cheerio.load(String(raw), { decodeEntities: true }, false);
  const text = ($.root().text() || '').replace(/\s+/g, ' ').trim();
  return text.slice(0, limit);
}

export default { sanitizeNoteHtml, cleanNoteTitle };
