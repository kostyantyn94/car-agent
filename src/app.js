import { bodyParser } from '@koa/bodyparser';
import Router from '@koa/router';
import Koa from 'koa';
import { createCarRepository } from './cars.js';
import { createMessageHandler, getConversation, isUuid, markDelivered } from './conversations.js';
import { ApiError } from './errors.js';
import { readTrace } from './trace.js';

const MAX_TEXT_LENGTH = 2000;

function readText(body) {
  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  if (!text) throw new ApiError(400, 'invalid_request', 'Поле text має бути непорожнім рядком');
  if (text.length > MAX_TEXT_LENGTH) throw new ApiError(400, 'text_too_long', `Повідомлення довше за ${MAX_TEXT_LENGTH} символів`);
  return text.replaceAll('\u0000', '');
}

async function handleErrors(ctx, next) {
  try {
    await next();
    if (ctx.status === 404 && ctx.body == null) throw new ApiError(404, 'not_found', 'Такого шляху немає');
    if (ctx.status === 405) throw new ApiError(405, 'method_not_allowed', 'Метод не підтримується');
  } catch (err) {
    const known = err instanceof ApiError;
    if (!known && !(err.status >= 400 && err.status < 500)) console.error(err);
    const [status, code, message] = known
      ? [err.status, err.code, err.message]
      : err.status >= 400 && err.status < 500
        ? [err.status, 'invalid_request', 'Некоректне тіло запиту']
        : [500, 'internal_error', 'Внутрішня помилка сервісу'];
    ctx.status = status;
    if (known && err.retryAfter) ctx.set('Retry-After', String(err.retryAfter));
    ctx.body = { error: { code, message } };
  }
}

export function createApp({ pool, lockPool, llm, config }) {
  const handleMessage = createMessageHandler({ pool, lockPool, cars: createCarRepository(pool), llm, config });
  const router = new Router();

  router.get('/health', async (ctx) => {
    await pool.query('SELECT 1');
    ctx.body = { status: 'ok' };
  });

  router.post('/conversations', async (ctx) => {
    const { rows } = await pool.query('INSERT INTO conversations DEFAULT VALUES RETURNING id');
    ctx.status = 201;
    ctx.body = { id: rows[0].id };
  });

  router.post('/conversations/:id/messages', async (ctx) => {
    const text = readText(ctx.request.body);
    const { turnId, response, replayed } = await handleMessage({
      conversationId: ctx.params.id,
      text,
      key: ctx.get('Idempotency-Key').slice(0, 200) || undefined,
      // Клієнт пішов, а ми доробляємо: повтор отримає готову відповідь.
      isDisconnected: () => ctx.res.closed,
    });
    ctx.res.once('close', () => {
      if (!ctx.res.writableFinished) markDelivered(pool, turnId, false).catch((err) => console.error(err.message));
    });
    if (replayed) ctx.set('Idempotent-Replay', 'true');
    ctx.body = response;
  });

  router.get('/conversations/:id/messages', async (ctx) => {
    const { id } = await getConversation(pool, ctx.params.id);
    const { rows } = await pool.query('SELECT id, role, text FROM messages WHERE conversation_id = $1 ORDER BY seq', [id]);
    ctx.body = { messages: rows };
  });

  router.get('/conversations/:id/trace', async (ctx) => {
    const { id } = await getConversation(pool, ctx.params.id);
    ctx.body = { steps: await readTrace(pool, id) };
  });

  router.get('/viewing-requests', async (ctx) => {
    const id = ctx.query.conversation_id;
    if (!isUuid(id)) throw new ApiError(400, 'invalid_request', 'Потрібен параметр conversation_id');
    const { rows } = await pool.query(
      'SELECT id, car_id, phone FROM viewing_requests WHERE conversation_id = $1 ORDER BY created_at',
      [id],
    );
    ctx.body = { items: rows };
  });

  const app = new Koa();
  app.use(handleErrors);
  app.use(bodyParser({ enableTypes: ['json'], jsonLimit: '64kb' }));
  app.use(router.routes());
  app.use(router.allowedMethods());
  return app;
}
