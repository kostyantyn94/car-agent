import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { call, createTestDatabase, fakeLlm, say, startApp } from './helpers.js';

let db;
let app;
const llm = fakeLlm();
before(async () => {
  db = await createTestDatabase();
  app = await startApp(db, llm);
});
after(async () => {
  await app.close();
  await db.close();
});

test('відповіді мають точно ті поля, що в завданні', async () => {
  const created = await app.request('POST', '/conversations');
  assert.equal(created.status, 200);
  assert.deepEqual(Object.keys(created.body), ['id']);

  const chat = await app.newChat();
  llm.script(call(['search_cars', { brand: 'BMW', model: 'X5', price_to: 20000 }]), say('Ось що є до $20 000.'));
  const { status, body } = await chat.send('Знайди BMW X5 до 20 тисяч');
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(body), ['message', 'cars', 'filters']);
  assert.deepEqual(Object.keys(body.message), ['id', 'role', 'text']);
  assert.equal(body.message.role, 'assistant');
  assert.deepEqual(body.cars[1], { id: 101, brand: 'BMW', model: 'X5', year: 2013, price_usd: 17900 });
  assert.deepEqual(body.filters, { brand: 'bmw', model: 'x5', price_to: 20000 });

  const messages = await chat.messages();
  assert.deepEqual(messages.map((m) => [Object.keys(m).join(), m.role]), [['id,role,text', 'user'], ['id,role,text', 'assistant']]);
  assert.deepEqual(messages[1], body.message);

  assert.deepEqual((await app.request('GET', `/viewing-requests?conversation_id=${chat.id}`)).body, { items: [] });
  assert.deepEqual(Object.keys((await app.request('GET', `/conversations/${chat.id}/trace`)).body), ['steps']);
});

test('новий діалог: порожні списки', async () => {
  const chat = await app.newChat();
  assert.deepEqual([await chat.messages(), await chat.steps(), await chat.requests()], [[], [], []]);
});

test('помилки мають формат { error: { code, message } } і відповідний статус', async () => {
  const { id } = await app.newChat();
  const unknown = '00000000-0000-4000-8000-000000000000';
  const post = (body) => ['POST', `/conversations/${id}/messages`, { body }];
  for (const [status, code, method, path, options] of [
    [404, 'conversation_not_found', 'POST', `/conversations/${unknown}/messages`, { body: { text: 'x' } }],
    [404, 'conversation_not_found', 'GET', '/conversations/abc/messages'],
    [404, 'conversation_not_found', 'GET', `/conversations/${unknown}/trace`],
    [404, 'not_found', 'GET', '/unknown'],
    [405, 'method_not_allowed', 'DELETE', '/conversations'],
    [405, 'method_not_allowed', 'PROPFIND', '/conversations'],
    [400, 'invalid_request', 'GET', '/viewing-requests'],
    [400, 'invalid_request', 'GET', '/viewing-requests?conversation_id=abc'],
    [400, 'invalid_request', ...post({})],
    [400, 'invalid_request', ...post({ text: '   ' })],
    [400, 'invalid_request', ...post({ text: 5 })],
    [400, 'invalid_request', ...post({ text: '\u0000' })],
    [400, 'invalid_request', ...post([])],
    [400, 'text_too_long', ...post({ text: 'x'.repeat(2001) })],
    [413, 'invalid_request', ...post({ text: 'x'.repeat(100_000) })],
  ]) {
    const res = await app.request(method, path, options);
    assert.deepEqual([res.status, res.body.error?.code], [status, code], `${method} ${path} ${JSON.stringify(options)?.slice(0, 60)}`);
    assert.deepEqual(Object.keys(res.body), ['error']);
    assert.equal(typeof res.body.error.message, 'string');
  }
  const gzip = await app.request('POST', `/conversations/${id}/messages`, { body: { text: 'x' }, headers: { 'content-encoding': 'gzip' } });
  assert.deepEqual([gzip.status, gzip.body.error.code], [400, 'invalid_request']);
  const longKey = await app.request('POST', `/conversations/${id}/messages`, { body: { text: 'x' }, headers: { 'idempotency-key': 'k'.repeat(201) } });
  assert.deepEqual([longKey.status, longKey.body.error.code], [400, 'invalid_request']);
  const broken = await fetch(`${app.base}/conversations/${id}/messages`, { method: 'POST', body: '{"text":', headers: { 'content-type': 'application/json' } });
  assert.deepEqual([broken.status, (await broken.json()).error.code], [400, 'invalid_request']);
});

test('внутрішня помилка не розкриває подробиць', async (t) => {
  t.mock.method(console, 'error', () => {});
  const chat = await app.newChat();
  llm.script(() => { throw new Error('пароль від бази'); });
  const res = await chat.send('Привіт');
  assert.deepEqual([res.status, res.body], [500, { error: { code: 'internal_error', message: 'Внутрішня помилка сервісу' } }]);
});
