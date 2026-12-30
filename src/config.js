const num = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${name} має бути числом, отримано "${raw}"`);
  return value;
};

export const config = {
  port: num('PORT', 3000),
  databaseUrl: process.env.DATABASE_URL || 'postgres://cars:cars@localhost:5433/cars',
  maxActiveTurns: 30, // повідомлень у роботі одночасно, разом із тими, що чекають у черзі
  lockWaitMs: 60_000, // скільки друге повідомлення діалогу чекає на перше
  llm: {
    baseUrl: (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
    apiKey: process.env.LLM_API_KEY || '',
    model: process.env.LLM_MODEL || '',
    temperature: num('LLM_TEMPERATURE', 0), // вибір інструмента має бути однаковим, а не творчим
    timeoutMs: num('LLM_TIMEOUT_MS', 20_000),
    maxAttempts: num('LLM_MAX_ATTEMPTS', 3),
    retryBaseMs: 500, // пауза перед повтором: 0,5 с, 1 с…
  },
  agent: {
    maxSteps: num('AGENT_MAX_STEPS', 6),
    turnTimeoutMs: num('AGENT_TURN_TIMEOUT_MS', 40_000), // дві повні спроби, якщо провайдер мовчить
    historyMessages: num('AGENT_HISTORY_MESSAGES', 8),
  },
};
