/**
 * 站点公共只读接口（/api/public）。
 *
 * 供静态站页面兜底/排障使用：后端未运行时页面读静态文件，后端在时可核对。
 * 注意：这里不暴露编辑态与任何账号信息。
 */
import { Router } from 'express';
import { ok } from '../utils/response.js';
import { buildPayloads } from '../services/site/sitePublish.js';
import * as feedbackService from '../services/site/feedbackService.js';
import { getWeather } from '../services/site/weatherService.js';

const router = Router();

// GET /api/public/rss-demo.xml —— 内置示例 RSS（供 Demo 订阅源使用）
router.get('/rss-demo.xml', (req, res) => {
  const items = [
    {
      title: '医院信息系统例行维护通知',
      date: 'Sat, 06 Dec 2026 09:00:00 +0800',
      summary: '本周日 22:00–24:00 进行 HIS 例行维护，期间部分查询功能可能短暂不可用。',
      link: 'http://localhost:3001/',
    },
    {
      title: 'AI 辅助病历书写使用提示',
      date: 'Fri, 05 Dec 2026 15:30:00 +0800',
      summary: 'AI 生成内容仅作参考，须由具备资质的医师审核后使用，不得直接作为最终病历。',
      link: 'http://localhost:3001/',
    },
    {
      title: '检验报告查询流程更新',
      date: 'Thu, 04 Dec 2026 10:20:00 +0800',
      summary: '检验报告查询入口保持不变；建议使用患者管理中的统一「检验检查分析」入口。',
      link: 'http://localhost:3001/',
    },
    {
      title: '影像报告补拉功能说明',
      date: 'Wed, 03 Dec 2026 08:45:00 +0800',
      summary: '检查报告正文未获取时，系统会在分析前自动补拉；补拉失败的报告会在结果中说明。',
      link: 'http://localhost:3001/',
    },
  ];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>系统示例资讯</title>
    <link>http://localhost:3001/</link>
    <description>用于演示 RSS 订阅阅读功能的内置示例源</description>
    <language>zh-CN</language>
    ${items
      .map(
        (item) => `<item>
      <title><![CDATA[${item.title}]]></title>
      <link>${item.link}</link>
      <guid isPermaLink="false">rss-demo-${Buffer.from(item.title).toString('hex').slice(0, 16)}</guid>
      <pubDate>${item.date}</pubDate>
      <description><![CDATA[${item.summary}]]></description>
    </item>`,
      )
      .join('\n    ')}
  </channel>
</rss>`;
  res.type('application/rss+xml').send(xml);
});

// GET /api/public/notes —— 已发布提示（与站点 data/notes.json 同源）
router.get('/notes', (req, res, next) => {
  try {
    const payload = buildPayloads(['notes']);
    return ok(res, payload.notes || []);
  } catch (err) {
    return next(err);
  }
});

// GET /api/public/site-meta —— 发布元信息（后台地址/发布时间）
router.get('/site-meta', (req, res, next) => {
  try {
    const payload = buildPayloads(['meta']);
    return ok(res, payload.meta || {});
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------------------
// 以下接口供静态主页直接消费，返回 tips 兼容的原始结构（不套 {code,message,data}）
// ---------------------------------------------------------------------------

// GET /api/public/weather —— 主页天气胶囊
router.get('/weather', async (req, res, next) => {
  try {
    return res.json(await getWeather(req.query.refresh === '1'));
  } catch (err) {
    return next(err);
  }
});

// GET /api/public/feedback —— 主页「问题反馈」最近留言
router.get('/feedback', (req, res, next) => {
  try {
    return res.json(feedbackService.listPublic(req.query.limit));
  } catch (err) {
    return next(err);
  }
});

// POST /api/public/feedback —— 提交留言（限流 60 秒/客户端）
router.post('/feedback', (req, res, next) => {
  try {
    return res.json(feedbackService.submitPublic(req.body || {}, req));
  } catch (err) {
    // 静态主页按 r.ok / detail 判断，这里直接返回可读错误
    if (err && err.isAppError) {
      return res.status(err.httpStatus || 400).json({ ok: false, detail: err.message });
    }
    return next(err);
  }
});

export default router;
