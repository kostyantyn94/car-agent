import { randomUUID } from 'node:crypto';
import { runAgent } from './agent.js';
import { isConfirmation, isRejection } from './confirmation.js';
import { transaction } from './db.js';
import { ApiError } from './errors.js';
import { createTrace } from './trace.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value) => typeof value === 'string' && UUID.test(value);

const MAX_CONTEXT_CHARS = 1500;

export async function getConversation(db, id) {
  const { rows } = isUuid(id) ? await db.query('SELECT * FROM conversations WHERE id = $1', [id]) : { rows: [] };
  if (!rows[0]) throw new ApiError(404, 'conversation_not_found', 'Діалог не знайдено');
  return rows[0];
}

// Один діалог обробляє одне повідомлення за раз. Замок тримає з'єднання з PostgreSQL,
// тому він діє між кількома екземплярами сервісу і зникає сам, якщо процес упав.
async function withConversationLock(lockPool, conversationId, waitMs, fn) {
  let client;
  try {
    client = await lockPool.connect();
  } catch {
    throw new ApiError(503, 'overloaded', 'Забагато одночасних повідомлень. Спробуйте пізніше.', { retryAfter: 5 });
  }
  let broken;
  try {
    await client.query("SELECT set_config('lock_timeout', $1, false)", [String(waitMs)]);
    try {
      await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [conversationId]);
    } catch (err) {
      if (err.code === '55P03') {
        throw new ApiError(409, 'conversation_busy', 'Агент ще відповідає на попереднє повідомлення.', { retryAfter: 5 });
      }
      throw err;
    }
    try {
      return await fn();
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [conversationId]).catch((err) => {
        broken = err;
      });
    }
  } finally {
    client.release(broken); // зламане з'єднання закриваємо, разом із ним зникає і замок
  }
}

const lastTurnId = async (db, conversationId) => {
  const { rows } = await db.query('SELECT max(id) AS id FROM turns WHERE conversation_id = $1', [conversationId]);
  return rows[0].id ?? 0;
};

// Повтор — це те саме повідомлення, на яке клієнт не отримав відповіді:
//  1) той самий Idempotency-Key, якщо клієнт його надсилає;
//  2) такий самий текст, поки перша копія ще оброблялася;
//  3) такий самий текст, якщо з'єднання обірвалося раніше, ніж ми відповіли.
// Однаковий текст після доставленої відповіді — нове повідомлення («дешевше», «так»).
async function findReplay(db, { conversationId, text, key, seenTurnId }) {
  if (key) {
    const { rows } = await db.query('SELECT * FROM turns WHERE conversation_id = $1 AND idempotency_key = $2', [conversationId, key]);
    if (rows[0] && rows[0].user_text !== text) {
      throw new ApiError(422, 'idempotency_key_reused', 'Цей Idempotency-Key уже використано з іншим текстом');
    }
    return rows[0];
  }
  const { rows } = await db.query(
    `SELECT * FROM turns t
     WHERE conversation_id = $1 AND user_text = $2 AND idempotency_key IS NULL
       AND (id > $3 OR (NOT delivered AND id = (SELECT max(id) FROM turns WHERE conversation_id = $1)))
     ORDER BY id DESC LIMIT 1`,
    [conversationId, text, seenTurnId],
  );
  return rows[0];
}

async function loadTurn(pool, cars, conversationId, text, historyLimit) {
  const conversation = await getConversation(pool, conversationId);
  const [history, requests, digits, previousTurnId, lastResults] = await Promise.all([
    pool.query(
      `SELECT role, left(context_text, ${MAX_CONTEXT_CHARS}) AS text FROM messages
       WHERE conversation_id = $1 ORDER BY seq DESC LIMIT $2`,
      [conversationId, historyLimit],
    ),
    pool.query('SELECT car_id, phone FROM viewing_requests WHERE conversation_id = $1 ORDER BY created_at', [conversationId]),
    pool.query(
      `SELECT string_agg(regexp_replace(text, '\\D', '', 'g'), ' ') AS digits FROM messages
       WHERE conversation_id = $1 AND role = 'user'`,
      [conversationId],
    ),
    lastTurnId(pool, conversationId),
    cars.getMany(conversation.last_results),
  ]);

  const pending = isRejection(text) ? null : conversation.pending;
  return {
    history: history.rows.reverse(),
    turn: {
      filters: conversation.filters,
      lastResults,
      pending,
      confirmed: Boolean(pending) && isConfirmation(text, { justAsked: pending.turn_id === previousTurnId }),
      requests: requests.rows,
      userDigits: `${digits.rows[0].digits ?? ''} ${text.replace(/\D/g, '')}`,
      searched: false,
      view: null, // авто, про які йдеться у відповіді
      booking: null, // що сталося із заявкою
    },
  };
}

// Усе, що змінив хід, з'являється в базі разом або не з'являється зовсім.
async function commitTurn(pool, { conversationId, text, key, turn, answer, isDisconnected }) {
  const message = { id: randomUUID(), role: 'assistant', text: answer.text };
  const response = {
    message,
    cars: answer.cars.map(({ id, brand, model, year, price_usd }) => ({ id, brand, model, year, price_usd })),
    filters: turn.filters,
  };
  // Видача оновлюється лише пошуком. Деталі одного авто не змінюють, що таке «другий».
  const showsNewResults = turn.searched && answer.cars.length > 0 && turn.view.type !== 'booking';

  return transaction(pool, async (db) => {
    const { rows } = await db.query(
      `INSERT INTO turns (conversation_id, user_text, idempotency_key, response, delivered)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [conversationId, text, key ?? null, response, !isDisconnected()],
    );
    const turnId = rows[0].id;

    await db.query(
      `INSERT INTO messages (id, conversation_id, role, text, context_text)
       VALUES ($1, $2, 'user', $3, $3)`,
      [randomUUID(), conversationId, text],
    );
    await db.query(
      `INSERT INTO messages (id, conversation_id, role, text, context_text)
       VALUES ($1, $2, 'assistant', $3, $4)`,
      [message.id, conversationId, answer.text, answer.contextText],
    );

    let { pending } = turn;
    if (turn.booking?.status === 'created') {
      await db.query(
        `INSERT INTO viewing_requests (conversation_id, car_id, phone) VALUES ($1, $2, $3)
         ON CONFLICT (conversation_id, car_id, phone) DO NOTHING`,
        [conversationId, turn.booking.car.id, turn.booking.phone],
      );
      pending = null;
    } else if (turn.booking?.status === 'confirm') {
      pending = { car_id: turn.booking.car.id, phone: turn.booking.phone, turn_id: turnId };
    }

    await db.query(
      `UPDATE conversations SET filters = $2, pending = $3,
         last_results = CASE WHEN $4 THEN $5::int[] ELSE last_results END
       WHERE id = $1`,
      [conversationId, turn.filters, pending, showsNewResults, answer.cars.map((c) => c.id)],
    );
    return { turnId, response };
  });
}

export function createMessageHandler({ pool, lockPool, cars, llm, config }) {
  return async function handleMessage({ conversationId, text, key, isDisconnected = () => false }) {
    await getConversation(pool, conversationId);
    const seenTurnId = await lastTurnId(pool, conversationId); // до черги: так видно, що відбулося, поки чекали

    return withConversationLock(lockPool, conversationId, config.lockWaitMs, async () => {
      const replay = await findReplay(pool, { conversationId, text, key, seenTurnId });
      if (replay) {
        if (!isDisconnected()) await markDelivered(pool, replay.id, true);
        return { turnId: replay.id, response: replay.response, replayed: true };
      }

      const { turn, history } = await loadTurn(pool, cars, conversationId, text, config.agent.historyMessages);
      const answer = await runAgent({
        llm,
        cars,
        trace: createTrace(pool, conversationId, randomUUID()),
        turn,
        history,
        userText: text,
        maxSteps: config.agent.maxSteps,
        deadline: Date.now() + config.agent.turnTimeoutMs,
      });
      const saved = await commitTurn(pool, { conversationId, text, key, turn, answer, isDisconnected });
      return { ...saved, replayed: false };
    });
  };
}

export const markDelivered = (pool, turnId, delivered) =>
  pool.query('UPDATE turns SET delivered = $2 WHERE id = $1', [turnId, delivered]);
