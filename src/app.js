import { bodyParser } from '@koa/bodyparser';
import Router from '@koa/router';
import Koa from 'koa';
import { createCarRepository } from './cars.js';
import { createMessageHandler, getConversation, isUuid } from './conversations.js';
import { ApiError } from './errors.js';
import { cleanString } from './json.js';
import { readTrace } from './trace.js';

const MAX_TEXT_LENGTH = 2000;
const MAX_KEY_LENGTH = 200;

function readText(body) {
  const text = typeof body?.text === 'string' ? cleanString(body.text).trim() : '';
  if (!text) throw new ApiError(400, 'invalid_request', 'Поле text має бути непорожнім рядком');
  if (text.length > MAX_TEXT_LENGTH) throw new ApiError(400, 'text_too_long', `Повідомлення довше за ${MAX_TEXT_LENGTH} символів`);
  return text;
}

function readKey(ctx) {
  const key = ctx.get('Idempotency-Key');
  if (key.length > MAX_KEY_LENGTH) throw new ApiError(400, 'invalid_request', `Idempotency-Key довший за ${MAX_KEY_LENGTH} символів`);
  return key || null;
}

// Усі помилки виходять у форматі контракту: { "error": { "code", "message" } }.
async function handleErrors(ctx, next) {
  try {
    await next();
    if (ctx.status === 404 && !ctx.body) throw new ApiError(404, 'not_found', 'Такого шляху немає');
    if (ctx.status === 405 || ctx.status === 501) throw new ApiError(405, 'method_not_allowed', 'Метод не підтримується');
  } catch (err) {
    let error = err;
    if (!(err instanceof ApiError)) {
      const isClientError = err.status >= 400 && err.status < 500; // зламаний JSON, завелике тіло
      if (!isClientError) console.error(err);
      error = isClientError
        ? new ApiError(err.status, 'invalid_request', 'Некоректне тіло запиту')
        : new ApiError(500, 'internal_error', 'Внутрішня помилка сервісу');
    }
    if (error.retryAfter) ctx.set('Retry-After', String(error.retryAfter));
    ctx.status = error.status;
    ctx.body = { error: { code: error.code, message: error.message } };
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
    ctx.body = { id: rows[0].id };
  });

  router.post('/conversations/:id/messages', async (ctx) => {
    const { response, repeated } = await handleMessage({
      conversationId: ctx.params.id,
      text: readText(ctx.request.body),
      key: readKey(ctx),
      clientGone: () => ctx.res.closed,
    });
    if (repeated) ctx.set('Idempotent-Replay', 'true');
    ctx.body = response;
  });

  router.get('/conversations/:id/messages', async (ctx) => {
    const { id } = await getConversation(pool, ctx.params.id);
    // Після обриву клієнт перечитує діалог. Тепер він бачить і відповіді, які до нього не дійшли, тож «перший» — уже з них.
    await pool.query('UPDATE turns SET delivered = true WHERE conversation_id = $1 AND NOT delivered', [id]);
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
  app.use(bodyParser({
    enableTypes: ['json'],
    jsonLimit: '64kb',
    onError: (err) => { throw Object.assign(err, { status: err.status ?? 400 }); }, // наприклад, зіпсований gzip
  }));
  app.use(router.routes());
  app.use(router.allowedMethods());
  return app;
}
