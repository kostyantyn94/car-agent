import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from '../src/app.js';
import { config as defaults } from '../src/config.js';
import { createPool, initDatabase } from '../src/db.js';

// Кожен файл тестів отримує власну базу, тому файли йдуть паралельно й не чіпають робочі дані.
export async function createTestDatabase() {
  const name = `test_${randomBytes(6).toString('hex')}`;
  const url = new URL(defaults.databaseUrl);
  const admin = createPool(url.href, { max: 1 });
  await admin.query(`CREATE DATABASE ${name}`);
  url.pathname = `/${name}`;
  const pool = createPool(url.href, { max: 10 });
  await initDatabase(pool);
  return {
    url: url.href,
    pool,
    async close() {
      await pool.end();
      await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.end();
    },
  };
}

// Справжній HTTP-сервер із підміненою моделлю.
export async function startApp(db, llm, overrides = {}) {
  const config = { ...defaults, ...overrides, agent: { ...defaults.agent, ...overrides.agent } };
  const lockPool = createPool(db.url, { max: config.maxActiveTurns, lock_timeout: config.lockWaitMs });
  const server = createApp({ pool: db.pool, lockPool, llm, config }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const open = new Set(); // запити без відповіді, з'єднання яких сервер вважає живими
  server.on('request', (req, res) => {
    open.add(res);
    res.on('close', () => open.delete(res));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  const request = async (method, path, { body, ...options } = {}) => {
    const res = await fetch(base + path, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      ...options,
      headers: { 'content-type': 'application/json', ...options.headers },
    });
    return { status: res.status, headers: res.headers, body: await res.json() };
  };

  return {
    base,
    request,
    async newChat() {
      const { body } = await request('POST', '/conversations');
      return {
        id: body.id,
        send: (text, options) => request('POST', `/conversations/${body.id}/messages`, { body: { text }, ...options }),
        messages: async () => (await request('GET', `/conversations/${body.id}/messages`)).body.messages,
        steps: async () => (await request('GET', `/conversations/${body.id}/trace`)).body.steps,
        requests: async () => (await request('GET', `/viewing-requests?conversation_id=${body.id}`)).body.items,
        // Клієнт надсилає повідомлення й іде без відповіді. Чекаємо, доки обрив помітить і сервер.
        async leave(text, signal) {
          const before = open.size;
          await assert.rejects(this.send(text, { signal }));
          while (open.size > before) await sleep(5);
        },
      };
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await lockPool.end();
    },
  };
}

// Репліки моделі.
export const say = (content) => ({ role: 'assistant', content });
export const call = (...calls) => ({
  role: 'assistant',
  content: null,
  tool_calls: calls.map(([name, args], i) => ({
    id: `call_${i}`,
    type: 'function',
    function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) },
  })),
});

// Підмінений клієнт моделі: віддає репліки по черзі. Репліка-функція отримує запит і може кинути помилку.
export function fakeLlm() {
  const queue = [];
  const requests = [];
  const holds = new Set();
  let called = Promise.withResolvers();
  return {
    model: 'fake',
    requests,
    script(...replies) {
      queue.length = 0;
      requests.length = 0;
      queue.push(...replies);
      called = Promise.withResolvers();
    },
    // Модель викликали: повідомлення вже обробляється. Пауза на око цього не гарантує, на завантаженій машині воно могло ще не дійти.
    get called() {
      return called.promise;
    },
    // Модель мовчить, доки не викличуть повернуту функцію.
    hold() {
      const { promise, resolve } = Promise.withResolvers();
      holds.add(promise);
      return () => resolve(holds.delete(promise));
    },
    get left() {
      return queue.length;
    },
    async chat(request) {
      requests.push({ messages: structuredClone(request.messages), toolChoice: request.toolChoice });
      called.resolve();
      if (!queue.length) throw new Error('Сценарій моделі закінчився');
      const next = queue[0].forever ? queue[0].forever : queue.shift();
      const message = typeof next === 'function' ? await next(request) : next;
      while (holds.size) await Promise.all(holds);
      await request.onAttempt({ output: message, usage: { prompt_tokens: 100, completion_tokens: 10 }, durationMs: 1 });
      return { message };
    },
  };
}
export const forever = (reply) => ({ forever: reply });

// Клієнт розриває з'єднання, коли повідомлення вже обробляється. Доки сервер цього не помітить, модель мовчить:
// інакше на завантаженій машині відповідь устигла б раніше й вважалася б доставленою.
export async function sendAndLeave(chat, llm, text) {
  const release = llm.hold();
  const client = new AbortController();
  const left = chat.leave(text, client.signal);
  await llm.called;
  client.abort();
  await left;
  release();
}
export const ids = (response) => response.body.cars.map((car) => car.id);
