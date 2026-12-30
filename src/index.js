import { createApp } from './app.js';
import { config } from './config.js';
import { createPool, initDatabase } from './db.js';
import { createLlm } from './llm.js';

const pool = createPool(config.databaseUrl, { max: 10 });
// Окремий пул для замків: інакше повідомлення із замком могло б не дочекатися з'єднання для своїх запитів.
const lockPool = createPool(config.databaseUrl, {
  max: config.maxActiveTurns,
  connectionTimeoutMillis: 10_000,
  lock_timeout: config.lockWaitMs,
});

const count = await initDatabase(pool);
if (!config.llm.apiKey || !config.llm.model) {
  console.warn('LLM_API_KEY або LLM_MODEL не задано: повідомлення повертатимуть 503 llm_not_configured');
}

const server = createApp({ pool, lockPool, llm: createLlm(config.llm), config }).listen(config.port, () => {
  console.log(`Сервіс слухає порт ${config.port}, авто в базі: ${count}, модель: ${config.llm.model || '—'}`);
});

const shutdown = () => {
  server.close(async () => {
    await Promise.all([pool.end(), lockPool.end()]);
    process.exit(0);
  });
  server.closeIdleConnections();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
