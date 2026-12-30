import { randomUUID } from 'node:crypto';
import { runAgent } from './agent.js';
import { isConfirmation, isRefusal } from './confirmation.js';
import { transaction } from './db.js';
import { ApiError } from './errors.js';
import { currentResults } from './tools.js';
import { createTrace } from './trace.js';

const MAX_CONTEXT_CHARS = 1500;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const isUuid = (value) => typeof value === 'string' && UUID.test(value);

export async function getConversation(db, id) {
  const { rows } = isUuid(id) ? await db.query('SELECT * FROM conversations WHERE id = $1', [id]) : { rows: [] };
  if (!rows[0]) throw new ApiError(404, 'conversation_not_found', 'Діалог не знайдено');
  return rows[0];
}

export function createMessageHandler({ pool, lockPool, cars, llm, config }) {
  return async function handleMessage({ conversationId, text, key }) {
    await getConversation(pool, conversationId);
    const seenTurnId = await lastTurnId(pool, conversationId); // до черги: далі видно, що сталося, поки чекали

    return withConversationLock(lockPool, conversationId, async () => {
      const repeated = await findRepeated(pool, { conversationId, text, key, seenTurnId });
      if (repeated) {
        await setDelivered(pool, repeated.id, true);
        return { turnId: repeated.id, response: repeated.response, repeated: true };
      }

      const { turn, history } = await loadTurn(pool, cars, conversationId, text, config.agent.historyMessages);
      const answer = await runAgent({
        llm, cars, turn, history,
        userText: text,
        trace: createTrace(pool, conversationId, randomUUID()),
        maxSteps: config.agent.maxSteps,
        deadline: Date.now() + config.agent.turnTimeoutMs,
      });
      return commitTurn(pool, { conversationId, text, key, turn, answer });
    });
  };
}

// Один діалог обробляє одне повідомлення за раз. Замок живе у з'єднанні з PostgreSQL, тому діє
// між кількома екземплярами сервісу і зникає сам, якщо процес упав.
async function withConversationLock(lockPool, conversationId, fn) {
  const client = await lockPool.connect().catch(() => {
    throw new ApiError(503, 'overloaded', 'Забагато одночасних повідомлень. Спробуйте пізніше.', { retryAfter: 5 });
  });
  try {
    await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [conversationId]).catch((err) => {
      if (err.code !== '55P03') throw err; // lock_not_available: вийшов lock_timeout
      throw new ApiError(409, 'conversation_busy', 'Агент ще відповідає на попереднє повідомлення.', { retryAfter: 5 });
    });
    return await fn();
  } finally {
    client.release(true); // закриваємо з'єднання, разом із ним гарантовано зникає замок
  }
}

async function lastTurnId(db, conversationId) {
  const { rows } = await db.query('SELECT max(id) AS id FROM turns WHERE conversation_id = $1', [conversationId]);
  return rows[0].id ?? 0;
}

// Повтор — це те саме повідомлення, на яке клієнт не дочекався відповіді:
//  1) той самий Idempotency-Key, якщо клієнт його надсилає;
//  2) такий самий текст прийшов, поки ми обробляли першу копію;
//  3) такий самий текст, а відповідь на попередній не дійшла: клієнт розірвав з'єднання.
// Однаковий текст після доставленої відповіді — нове повідомлення («покажи ще», «так»).
async function findRepeated(db, { conversationId, text, key, seenTurnId }) {
  if (key) {
    const { rows } = await db.query('SELECT * FROM turns WHERE conversation_id = $1 AND idempotency_key = $2', [conversationId, key]);
    if (rows[0] && rows[0].user_text !== text) {
      throw new ApiError(422, 'idempotency_key_reused', 'Цей Idempotency-Key уже використано з іншим текстом');
    }
    return rows[0];
  }
  const { rows } = await db.query(
    `SELECT * FROM turns
     WHERE conversation_id = $1 AND user_text = $2 AND idempotency_key IS NULL
       AND (id > $3 OR (NOT delivered AND id = (SELECT max(id) FROM turns WHERE conversation_id = $1)))
     ORDER BY id DESC LIMIT 1`,
    [conversationId, text, seenTurnId],
  );
  return rows[0];
}

export const setDelivered = (db, turnId, delivered) => db.query('UPDATE turns SET delivered = $2 WHERE id = $1', [turnId, delivered]);

// Збирає робочий стан ходу з бази. Джерело правди — БД, а не історія повідомлень.
async function loadTurn(pool, cars, conversationId, text, historyMessages) {
  const conversation = await getConversation(pool, conversationId);
  const [history, requests, digits, previousTurnId, lastCars, pending] = await Promise.all([
    pool.query(
      `SELECT role, left(context_text, ${MAX_CONTEXT_CHARS}) AS text FROM messages
       WHERE conversation_id = $1 ORDER BY seq DESC LIMIT $2`,
      [conversationId, historyMessages],
    ),
    pool.query('SELECT car_id, phone FROM viewing_requests WHERE conversation_id = $1 ORDER BY created_at', [conversationId]),
    pool.query(
      `SELECT string_agg(regexp_replace(text, '\\D', '', 'g'), ' ') AS digits FROM messages
       WHERE conversation_id = $1 AND role = 'user'`,
      [conversationId],
    ),
    lastTurnId(pool, conversationId),
    cars.getMany(conversation.last_search?.ids ?? []),
    isRefusal(text) ? null : loadPending(cars, conversation),
  ]);

  return {
    history: history.rows.reverse(),
    turn: {
      filters: conversation.filters,
      lastSearch: conversation.last_search,
      lastCars,
      pending,
      confirmed: pending !== null && isConfirmation(text, { ...pending, justAsked: pending.turnId === previousTurnId }),
      requests: requests.rows,
      userDigits: `${digits.rows[0].digits ?? ''} ${text.replace(/\D/g, '')}`, // щоб звірити телефон
      view: null, // авто, про які йдеться у відповіді: { type: 'search' | 'details', cars, … }
      booking: null, // що сталося із заявкою: { status, car, phone }
    },
  };
}

async function loadPending(cars, { pending, last_search: lastSearch }) {
  if (!pending) return null;
  const [car] = await cars.getMany([pending.car_id]);
  const position = (lastSearch?.ids ?? []).indexOf(pending.car_id) + 1;
  return { car, phone: pending.phone, position, turnId: pending.turn_id };
}

// Усе, що змінив хід, з'являється в базі разом або не з'являється зовсім. Тому після збою
// клієнт може просто надіслати повідомлення ще раз.
async function commitTurn(pool, { conversationId, text, key, turn, answer }) {
  const message = { id: randomUUID(), role: 'assistant', text: answer.text };
  const response = {
    message,
    cars: answer.cars.map(({ id, brand, model, year, price_usd }) => ({ id, brand, model, year, price_usd })),
    filters: turn.filters,
  };

  return transaction(pool, async (db) => {
    const { rows } = await db.query(
      `INSERT INTO turns (conversation_id, user_text, idempotency_key, response) VALUES ($1, $2, $3, $4) RETURNING id`,
      [conversationId, text, key, response],
    );
    const turnId = rows[0].id;

    await db.query(
      `INSERT INTO messages (id, conversation_id, role, text, context_text)
       VALUES ($1, $3, 'user', $4, $4), ($2, $3, 'assistant', $5, $6)`,
      [randomUUID(), message.id, conversationId, text, answer.text, answer.contextText],
    );

    const { booking } = turn;
    if (booking?.status === 'created') {
      await db.query(
        `INSERT INTO viewing_requests (conversation_id, car_id, phone) VALUES ($1, $2, $3)
         ON CONFLICT (conversation_id, car_id, phone) DO NOTHING`,
        [conversationId, booking.car.id, booking.phone],
      );
    }
    const kept = turn.pending && { car_id: turn.pending.car.id, phone: turn.pending.phone, turn_id: turn.pending.turnId };
    const asked = booking?.status === 'confirm' && { car_id: booking.car.id, phone: booking.phone, turn_id: turnId };
    const pending = booking ? asked || null : kept;

    await db.query('UPDATE conversations SET filters = $2, last_search = $3, pending = $4 WHERE id = $1', [
      conversationId, turn.filters, currentResults(turn), pending,
    ]);
    return { turnId, response, repeated: false };
  });
}
