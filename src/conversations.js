import { randomUUID } from 'node:crypto';
import { runAgent } from './agent.js';
import { questionsIn } from './checks.js';
import { isConfirmation, keepsWaiting } from './confirmation.js';
import { transaction } from './db.js';
import { ApiError } from './errors.js';
import { createConversationLock } from './lock.js';
import { phonesIn } from './normalize.js';
import { searchToRemember } from './tools.js';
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
  const withLock = createConversationLock(lockPool);

  // clientGone() каже, чи клієнт уже розірвав з'єднання й не отримає відповіді.
  return async function handleMessage({ conversationId, text, key, clientGone }) {
    const { id } = await getConversation(pool, conversationId); // id з бази: в адресі він міг бути великими літерами
    const seenTurnId = await lastTurnId(pool, id); // до черги: що користувач міг бачити, коли писав це повідомлення

    return withLock(id, async () => {
      const repeated = await findRepeated(pool, { id, text, key, seenTurnId });
      if (repeated) {
        if (!clientGone()) await pool.query('UPDATE turns SET delivered = true, seen = true WHERE id = $1', [repeated.id]);
        return { response: repeated.response, repeated: true };
      }

      const messageId = randomUUID();
      const { turn, history } = await loadTurn(pool, cars, { id, text, seenTurnId, historyMessages: config.agent.historyMessages });
      const answer = await runAgent({
        llm, cars, turn, history,
        trace: createTrace(pool, id, messageId),
        maxSteps: config.agent.maxSteps,
        deadline: Date.now() + config.agent.turnTimeoutMs,
      });
      const response = await commitTurn(pool, { id, messageId, text, key, turn, answer, delivered: !clientGone() });
      return { response, repeated: false };
    });
  };
}

async function lastTurnId(db, id) {
  const { rows } = await db.query('SELECT max(id) AS id FROM turns WHERE conversation_id = $1', [id]);
  return rows[0].id ?? 0;
}

// Повтор — це те саме повідомлення, на яке клієнт не дочекався відповіді:
//  1) той самий Idempotency-Key, якщо клієнт його надсилає;
//  2) такий самий текст прийшов, поки ми обробляли першу копію;
//  3) такий самий текст, а відповідь на попередній не дійшла: клієнт розірвав з'єднання.
// Однаковий текст після доставленої відповіді — нове повідомлення («покажи ще», «так»).
async function findRepeated(db, { id, text, key, seenTurnId }) {
  if (key) {
    const { rows } = await db.query('SELECT * FROM turns WHERE conversation_id = $1 AND idempotency_key = $2', [id, key]);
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
    [id, text, seenTurnId],
  );
  return rows[0];
}

// Збирає робочий стан ходу з бази. Джерело правди — БД, а не історія повідомлень.
async function loadTurn(pool, cars, { id, text, seenTurnId, historyMessages }) {
  const conversation = await getConversation(pool, id);
  const [history, requests, userMessages, { lastSearch, discussed }, pending] = await Promise.all([
    pool.query(
      `SELECT role, left(context_text, ${MAX_CONTEXT_CHARS}) AS text FROM messages
       WHERE conversation_id = $1 ORDER BY seq DESC LIMIT $2`,
      [id, historyMessages],
    ),
    pool.query(
      `SELECT c.id, c.brand, c.model, c.year, c.price_usd, c.status, r.phone FROM viewing_requests r JOIN cars c ON c.id = r.car_id
       WHERE r.conversation_id = $1 ORDER BY r.created_at`,
      [id],
    ),
    pool.query(`SELECT text FROM messages WHERE conversation_id = $1 AND role = 'user' ORDER BY seq`, [id]),
    loadSeen(pool, { id, seenTurnId }),
    loadPending(pool, cars, conversation),
  ]);

  // Згода діє, лише якщо користувач бачив запитання: воно з'явилося до цього повідомлення й дійшло до нього.
  const wasAsked = pending && pending.turnId <= seenTurnId && pending.seen;
  const userTexts = [...userMessages.rows.map((m) => m.text), text];
  const lastAnswer = history.rows.find((m) => m.role === 'assistant');
  return {
    history: history.rows.reverse(),
    turn: {
      userText: text,
      filters: conversation.filters,
      lastSearch,
      lastCars: await cars.getMany(lastSearch?.ids ?? []),
      discussed: await cars.getMany(discussed ?? []),
      pending,
      confirmed: Boolean(wasAsked) && isConfirmation(text, pending),
      requests: requests.rows.map(({ phone, ...car }) => ({ car, phone })),
      userTexts, // що писав користувач за весь діалог: щоб модель не змінила фільтр сама
      question: questionsIn(lastAnswer?.text ?? ''), // на що він міг відповісти словами «так» чи «можна»
      userPhones: userTexts.flatMap(phonesIn), // його телефони: щоб модель не вигадала номер
      // Що зробили інструменти в цьому повідомленні:
      list: null, // пошук: { cars, total, uncertain, filters, sort, page, first, advice }
      searched: false, // чи був уже новий пошук, а не повтор нинішнього
      askedAgain: false, // чи перепитали вже модель, чи це справді пошук
      details: [], // авто, дані яких запитала модель
      summaries: [], // зведення за моделлю: { name, variants }
      booking: null, // що сталося із заявкою: { status, car, phone }
    },
  };
}

// На що вказують «перший» і «він». Рахуємо лише те, що користувач бачив: відповідь з'явилася до цього повідомлення й дійшла до нього.
async function loadSeen(pool, { id, seenTurnId }) {
  const last = (column) =>
    `(SELECT ${column} FROM turns WHERE conversation_id = $1 AND id <= $2 AND seen AND ${column} IS NOT NULL ORDER BY id DESC LIMIT 1)`;
  const { rows } = await pool.query(`SELECT ${last('last_search')} AS "lastSearch", ${last('discussed')} AS discussed`, [id, seenTurnId]);
  return rows[0];
}

async function loadPending(pool, cars, { id, pending }) {
  if (!pending) return null;
  const [car] = await cars.getMany([pending.car_id]);
  const { rows } = await pool.query(
    'SELECT seen, id = (SELECT max(id) FROM turns WHERE conversation_id = $1) AS is_last FROM turns WHERE id = $2',
    [id, pending.turn_id],
  );
  return { car, phone: pending.phone, turnId: pending.turn_id, seen: rows[0].seen, justAsked: rows[0].is_last };
}

// Заявка, про яку спитали раніше, чекає далі, лише якщо користувач щось уточнив про те саме авто.
// Будь-що інше («краще третій», «ні», показали інші авто) означає, що перед створенням треба спитати ще раз.
function nextPending({ booking, pending }, { text, answer, turnId }) {
  if (booking) return booking.status === 'confirm' ? { car_id: booking.car.id, phone: booking.phone, turn_id: turnId } : null;
  const isAboutSameCar = pending && keepsWaiting(text) && answer.cars.every((car) => car.id === pending.car.id);
  return isAboutSameCar ? { car_id: pending.car.id, phone: pending.phone, turn_id: pending.turnId } : null;
}

// Усе, що змінив хід, з'являється в базі разом або не з'являється зовсім. Тому після збою
// клієнт може просто надіслати повідомлення ще раз.
async function commitTurn(pool, { id, messageId, text, key, turn, answer, delivered }) {
  const response = {
    message: { id: messageId, role: 'assistant', text: answer.text },
    cars: answer.cars.map((car) => ({ id: car.id, brand: car.brand, model: car.model, year: car.year, price_usd: car.price_usd })),
    filters: turn.filters,
  };

  await transaction(pool, async (db) => {
    const { rows } = await db.query(
      `INSERT INTO turns (conversation_id, user_text, idempotency_key, response, last_search, discussed, delivered, seen)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7) RETURNING id`,
      [id, text, key, response, searchToRemember(turn), answer.discussed?.map((car) => car.id), delivered],
    );
    await db.query(
      `INSERT INTO messages (id, conversation_id, role, text, context_text)
       VALUES ($1, $3, 'user', $4, $4), ($2, $3, 'assistant', $5, $6)`,
      [randomUUID(), messageId, id, text, answer.text, answer.contextText],
    );
    if (turn.booking?.status === 'created') {
      await db.query(
        `INSERT INTO viewing_requests (conversation_id, car_id, phone) VALUES ($1, $2, $3)
         ON CONFLICT (conversation_id, car_id, phone) DO NOTHING`,
        [id, turn.booking.car.id, turn.booking.phone],
      );
    }
    await db.query('UPDATE conversations SET filters = $2, pending = $3 WHERE id = $1', [
      id, turn.filters, nextPending(turn, { text, answer, turnId: rows[0].id }),
    ]);
  });
  return response;
}
