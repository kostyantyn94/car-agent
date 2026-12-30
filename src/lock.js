import { ApiError } from './errors.js';

const MAX_PER_CONVERSATION = 5; // одне повідомлення обробляємо, решта чекає

const busy = () => new ApiError(409, 'conversation_busy', 'Агент ще відповідає на попередні повідомлення.', { retryAfter: 5 });

// Один діалог обробляє одне повідомлення за раз. Замок живе у з'єднанні з PostgreSQL, тому діє
// між кількома екземплярами сервісу і зникає сам, якщо процес упав.
export function createConversationLock(pool) {
  const inWork = new Map(); // id діалогу → скільки його повідомлень зараз у роботі

  return async function withLock(conversationId, fn) {
    // Кожне повідомлення в черзі тримає з'єднання. Один діалог не повинен зайняти їх усі.
    const count = inWork.get(conversationId) ?? 0;
    if (count >= MAX_PER_CONVERSATION) throw busy();
    inWork.set(conversationId, count + 1);
    try {
      return await runLocked(conversationId, fn);
    } finally {
      const left = inWork.get(conversationId) - 1;
      if (left) inWork.set(conversationId, left);
      else inWork.delete(conversationId);
    }
  };

  async function runLocked(conversationId, fn) {
    const client = await pool.connect().catch(() => {
      throw new ApiError(503, 'overloaded', 'Забагато одночасних повідомлень. Спробуйте пізніше.', { retryAfter: 5 });
    });
    try {
      await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [conversationId]).catch((err) => {
        throw err.code === '55P03' ? busy() : err; // lock_not_available: вийшов lock_timeout
      });
      return await fn();
    } finally {
      client.release(true); // закриваємо з'єднання, разом із ним гарантовано зникає замок
    }
  }
}
