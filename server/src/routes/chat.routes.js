/**
 * AI 聊天路由（登录账号使用自己的 API Key）。
 */
import { Router } from 'express';
import { z } from 'zod';
import { auth } from '../middlewares/auth.js';
import { validate } from '../middlewares/validate.js';
import { chatService } from '../services/chatService.js';
import { ok } from '../utils/response.js';

const router = Router();
router.use(auth);

const idSchema = z.object({ id: z.coerce.number().int().positive() });
const createSchema = z.object({
  title: z.string().trim().max(60).optional(),
});
const sendSchema = z.object({
  content: z.string().trim().min(1, '消息不能为空').max(8000, '单条消息最多 8000 字'),
});

router.get('/conversations', (req, res, next) => {
  try {
    return ok(res, chatService.listConversations(req.user.id));
  } catch (err) {
    return next(err);
  }
});

router.post('/conversations', validate({ body: createSchema }), (req, res, next) => {
  try {
    return ok(res, chatService.createConversation(req.user.id, req.body.title), '会话已创建');
  } catch (err) {
    return next(err);
  }
});

router.get('/conversations/:id', validate({ params: idSchema }), (req, res, next) => {
  try {
    return ok(res, chatService.getConversation(req.user.id, req.params.id));
  } catch (err) {
    return next(err);
  }
});

router.delete('/conversations/:id', validate({ params: idSchema }), (req, res, next) => {
  try {
    chatService.removeConversation(req.user.id, req.params.id);
    return ok(res, null, '会话已删除');
  } catch (err) {
    return next(err);
  }
});

router.post(
  '/conversations/:id/messages',
  validate({ params: idSchema, body: sendSchema }),
  async (req, res, next) => {
    try {
      return ok(
        res,
        await chatService.sendMessage(req.user.id, req.params.id, req.body.content),
        '回复完成',
      );
    } catch (err) {
      return next(err);
    }
  },
);

export default router;
