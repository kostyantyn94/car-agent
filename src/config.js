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
  // Скільки повідомлень обробляємо одночасно: кожне тримає одне з'єднання із замком діалогу.
  maxActiveTurns: num('MAX_ACTIVE_TURNS', 30),
  // Скільки друге повідомлення чекає, поки агент закінчить перше.
  lockWaitMs: num('LOCK_WAIT_MS', 60_000),
  llm: {
    baseUrl: (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
    apiKey: process.env.LLM_API_KEY || '',
    model: process.env.LLM_MODEL || '',
    timeoutMs: num('LLM_TIMEOUT_MS', 20_000),
    maxAttempts: num('LLM_MAX_ATTEMPTS', 3),
    retryBaseMs: num('LLM_RETRY_BASE_MS', 500),
  },
  agent: {
    maxSteps: num('AGENT_MAX_STEPS', 6),
    turnTimeoutMs: num('AGENT_TURN_TIMEOUT_MS', 45_000),
    historyMessages: num('AGENT_HISTORY_MESSAGES', 8),
  },
};
