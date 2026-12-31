import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, beforeEach, test } from 'node:test';
import { createLlm, MalformedResponse } from '../src/llm.js';

// Справжній клієнт проти локального сервера, який грає роль провайдера.
let server;
let replies; // [(req, res) => void]
let received;
let llm;
let attempts;
before(async () => {
  server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received.push({ url: req.url, headers: req.headers, body: JSON.parse(body) });
    (replies.length > 1 ? replies.shift() : replies[0])(req, res);
  }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
});
after(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  received = [];
  attempts = [];
  llm = createLlm({ baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'secret', model: 'm1', timeoutMs: 100, maxAttempts: 3, retryBaseMs: 5 });
});

const status = (code, body = '{}', headers = {}) => (_req, res) => res.writeHead(code, headers).end(body);
const ok = status(200, JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Привіт' } }], usage: { prompt_tokens: 7, completion_tokens: 3 } }));
const silence = () => {};
const chat = (deadlineMs = 5000) =>
  llm.chat({ messages: [{ role: 'user', content: 'x' }], tools: [], deadline: Date.now() + deadlineMs, onAttempt: async (a) => attempts.push(a) });

test('запит містить лише обов\'язкові параметри', async () => {
  replies = [ok];
  const { message } = await chat();
  assert.equal(message.content, 'Привіт');
  assert.equal(received[0].url, '/v1/chat/completions');
  assert.equal(received[0].headers.authorization, 'Bearer secret');
  assert.deepEqual(Object.keys(received[0].body), ['model', 'messages', 'tools', 'tool_choice']);
  assert.deepEqual(attempts[0].usage, { prompt_tokens: 7, completion_tokens: 3 });
});

test('модель не приймає temperature: повторюємо без неї і більше не надсилаємо', async () => {
  llm = createLlm({ baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'secret', model: 'm1', temperature: 0, timeoutMs: 100, maxAttempts: 3, retryBaseMs: 5 });
  replies = [ok, status(400, '{"error":{"message":"Unsupported value: \'temperature\' does not support 0 with this model."}}'), ok];
  for (let i = 0; i < 3; i += 1) assert.equal((await chat()).message.content, 'Привіт');
  assert.deepEqual(received.map((r) => r.body.temperature), [0, 0, undefined, undefined]);
  assert.match(attempts[1].error, /^HTTP 400/); // відмову видно в трейсі
});

test('після таймауту повторюємо без temperature, бо з нулем модель може застрягти там само', async () => {
  llm = createLlm({ baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'secret', model: 'm1', temperature: 0, timeoutMs: 100, maxAttempts: 3, retryBaseMs: 5 });
  replies = [silence, ok, status(500), ok];
  await chat();
  await chat(); // наступний запит знову з нею, і збій сервера цього не змінює
  assert.deepEqual(received.map((r) => r.body.temperature), [0, undefined, 0, 0]);
});

test('429, 5xx і мовчання повторюємо; кожна спроба є в трейсі', async () => {
  replies = [status(429), status(500), ok];
  assert.equal((await chat()).message.content, 'Привіт');
  assert.deepEqual(attempts.map((a) => a.error?.slice(0, 8)), ['HTTP 429', 'HTTP 500', undefined]);
  attempts = [];
  replies = [silence, ok];
  assert.equal((await chat()).message.content, 'Привіт');
  assert.equal(attempts[0].error, 'timeout');
});

test('спроби вичерпано: статус і код показують причину', async () => {
  for (const [reply, code, error, tries] of [
    [status(429), 503, 'llm_rate_limited', 3],
    [status(503), 503, 'llm_unavailable', 3],
    [silence, 504, 'llm_timeout', 3],
    [(req) => req.socket.destroy(), 503, 'llm_unavailable', 3],
    [status(401), 502, 'llm_request_rejected', 1], // неправильний ключ: повторювати марно
    [status(400), 502, 'llm_request_rejected', 1],
  ]) {
    received = [];
    replies = [reply];
    await assert.rejects(chat(), { status: code, code: error });
    assert.equal(received.length, tries, error);
  }
});

test('збій провайдера зі статусом 200 — теж збій, а не погана відповідь моделі', async () => {
  for (const [body, code] of [
    [{ error: { code: 429, message: 'Rate limit exceeded' } }, 'llm_rate_limited'], // так відповідає OpenRouter
    [{ error: { message: 'Provider returned error' } }, 'llm_unavailable'],
    [{ choices: [{ error: { code: 502 }, message: { content: '' } }] }, 'llm_unavailable'],
  ]) {
    received = [];
    replies = [status(200, JSON.stringify(body))];
    await assert.rejects(chat(), { code });
    assert.equal(received.length, 3);
  }
  assert.match(attempts[0].error, /429.*Rate limit exceeded/);
});

test('заголовки прийшли, а тіло зависло: таймаут діє і тут', async () => {
  replies = [(_req, res) => res.writeHead(200).write('{"choices":')];
  await assert.rejects(chat(), { code: 'llm_timeout' });
});

test('загальний ліміт часу важливіший за кількість спроб', async () => {
  replies = [silence];
  const startedAt = Date.now();
  await assert.rejects(chat(150), { status: 504, code: 'llm_timeout' });
  assert.ok(Date.now() - startedAt < 400);
  await assert.rejects(chat(-1), { code: 'llm_timeout' });
});

test('Retry-After: короткий чекаємо, довгий одразу передаємо клієнту', async () => {
  replies = [status(429, '{}', { 'retry-after': '0' }), ok];
  assert.equal((await chat()).message.content, 'Привіт');
  received = [];
  replies = [status(429, '{}', { 'retry-after': '120' })];
  await assert.rejects(chat(), { code: 'llm_rate_limited', retryAfter: 120 });
  assert.equal(received.length, 1);
});

test('непридатна відповідь — це не збій провайдера', async () => {
  for (const body of ['<html>', '{}', '{"choices":[]}', 'null', '{"choices":[{"message":"x"}]}']) {
    received = [];
    replies = [status(200, body)];
    await assert.rejects(chat(), MalformedResponse, body);
    assert.equal(received.length, 1);
  }
  replies = [status(400, '{"error":{"code":"tool_use_failed"}}')];
  await assert.rejects(chat(), MalformedResponse);
  assert.match(attempts.at(-1).output, /tool_use_failed/); // у трейсі видно, що саме прийшло
});

test('без ключа або моделі: зрозуміла помилка без запиту', async () => {
  llm = createLlm({ baseUrl: 'http://127.0.0.1:1', apiKey: '', model: '', timeoutMs: 100, maxAttempts: 3, retryBaseMs: 5 });
  await assert.rejects(chat(), { status: 503, code: 'llm_not_configured' });
});
