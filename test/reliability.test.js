import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import { ApiError } from '../src/errors.js';
import { call, createTestDatabase, fakeLlm, forever, ids, say, sendAndLeave, startApp } from './helpers.js';

let db;
let app;
const llm = fakeLlm();
before(async () => {
  db = await createTestDatabase();
  app = await startApp(db, llm, { lockWaitMs: 1500 });
});
after(async () => {
  await app.close();
  await db.close();
});

const slow = (ms, reply) => async () => {
  await sleep(ms);
  return reply;
};
const texts = async (chat) => (await chat.messages()).map((m) => m.text);
// Відповідь збережено, хоча клієнт її не дочекався. Через API не питаємо: прочитаний діалог означав би, що її побачили.
const stored = async ({ id }) => {
  while (!(await db.pool.query('SELECT 1 FROM turns WHERE conversation_id = $1', [id])).rowCount) await sleep(10);
};

test('та сама копія, поки перша обробляється: одна відповідь на обидві', async () => {
  const chat = await app.newChat();
  llm.script(slow(200, say('Яке авто шукаєте?')));
  const [a, b] = await Promise.all([chat.send('Привіт'), chat.send('Привіт')]);
  assert.deepEqual(a.body, b.body);
  assert.equal([a, b].filter((r) => r.headers.get('idempotent-replay') === 'true').length, 1);
  assert.equal((await chat.messages()).length, 2);
});

test('клієнт розірвав з\'єднання й повторив: отримує готову відповідь, модель вдруге не викликаємо', async () => {
  // Повтор до і після того, як перша обробка закінчилася. Перед повтором клієнт міг і перечитати діалог.
  for (const [isStored, isRead] of [[false, false], [true, false], [true, true]]) {
    const chat = await app.newChat();
    llm.script(slow(200, say('Яке авто шукаєте?')));
    await sendAndLeave(chat, llm, 'Привіт');
    if (isStored) await stored(chat);
    if (isRead) assert.equal((await chat.messages()).length, 2);
    const retry = await chat.send('Привіт');
    assert.equal(retry.body.message.text, 'Яке авто шукаєте?');
    assert.equal(retry.headers.get('idempotent-replay'), 'true');
    assert.equal(llm.requests.length, 1);
    assert.equal((await chat.messages()).length, 2);
    // Відповідь дійшла, тому ще одне «Привіт» — уже нове повідомлення.
    llm.script(say('І знову вітаю!'));
    assert.equal((await chat.send('Привіт')).body.message.text, 'І знову вітаю!');
  }
});

test('«перший» — з видачі, яку користувач бачив, а не з тієї, що до нього не дійшла', async () => {
  const model = forever(async ({ messages }) => {
    await sleep(100);
    const { role, content } = messages.at(-1);
    if (role === 'tool') return say('Ось.');
    return content.includes('перший') ? call(['get_car', { position: 1 }]) : call(['search_cars', { brand: 'Audi', model: 'A6' }]);
  });
  const chatWithX5 = async () => {
    const chat = await app.newChat();
    llm.script(call(['search_cars', { brand: 'BMW', model: 'X5', price_to: 20000 }]), say('Ось BMW X5.'));
    assert.equal(ids(await chat.send('BMW X5 до 20 тисяч'))[0], 102);
    llm.script(model);
    return chat;
  };

  for (const pause of [0, 400]) { // наступне повідомлення до і після того, як втрачена відповідь збереглася
    const lost = await chatWithX5();
    await sendAndLeave(lost, llm, 'А тепер Audi A6');
    await sleep(pause);
    const res = await lost.send('Покажи детальніше перший');
    assert.deepEqual([ids(res), res.body.filters.model], [[102], 'a6']); // авто з екрана, а умови ті, що назвав користувач
  }

  // Після обриву клієнт перечитав діалог або повторив повідомлення: нова видача вже на екрані.
  for (const restore of [(chat) => chat.messages(), (chat) => chat.send('А тепер Audi A6')]) {
    const restored = await chatWithX5();
    await sendAndLeave(restored, llm, 'А тепер Audi A6');
    while ((await db.pool.query('SELECT 1 FROM turns WHERE conversation_id = $1', [restored.id])).rowCount < 2) await sleep(10);
    await restore(restored);
    assert.deepEqual(ids(await restored.send('Покажи детальніше перший')), [109]);
  }

  // Обидва повідомлення надіслано разом: на екрані досі стара видача.
  const both = await chatWithX5();
  const [audi, shown] = await Promise.all([both.send('А тепер Audi A6'), both.send('Покажи детальніше перший')]);
  assert.deepEqual([ids(audi)[0], ids(shown)], [109, [102]]);
  assert.deepEqual(ids(await both.send('Тепер перший')), [109]); // нову видачу вже видно
});

test('клієнт скасував зайву копію: наступне таке саме повідомлення не губиться', async () => {
  const chat = await app.newChat();
  let release = llm.hold();
  llm.script(say('Раз.'));
  const first = chat.send('покажи ще');
  await llm.called;
  await chat.leave('покажи ще', AbortSignal.timeout(50));
  release();
  assert.equal((await first).body.message.text, 'Раз.'); // відповідь на першу копію дійшла
  llm.script(say('Два.'));
  assert.equal((await chat.send('покажи ще')).body.message.text, 'Два.');

  // Скасовано обидві копії: відповіді ніхто не бачив, тому третя отримує її ж.
  const lost = await app.newChat();
  release = llm.hold();
  llm.script(say('Три.'));
  await sendAndLeave(lost, llm, 'покажи ще');
  await lost.leave('покажи ще', AbortSignal.timeout(50));
  release();
  await stored(lost);
  await sleep(50); // друга копія дочекалася замка
  assert.equal((await lost.send('покажи ще')).body.message.text, 'Три.');
});

test('однакове повідомлення після отриманої відповіді не губиться', async () => {
  const chat = await app.newChat();
  llm.script(call(['search_cars', {}]), say('Ось перші.'));
  const first = await chat.send('покажи ще');
  llm.script(call(['search_cars', { show_more: true }]), say('Ось наступні.'));
  const second = await chat.send('покажи ще');
  assert.equal(second.headers.get('idempotent-replay'), null);
  assert.notDeepEqual(ids(first), ids(second));
  assert.equal((await chat.messages()).length, 4);
});

test('Idempotency-Key: той самий ключ повторює відповідь, інший — нове повідомлення', async () => {
  const chat = await app.newChat();
  const withKey = (key) => ({ headers: { 'idempotency-key': key } });
  llm.script(say('Раз.'), say('Два.'));
  const a = await chat.send('Привіт', withKey('k1'));
  assert.deepEqual((await chat.send('Привіт', withKey('k1'))).body, a.body);
  assert.equal((await chat.send('Привіт', withKey('k2'))).body.message.text, 'Два.');
  const reused = await chat.send('Інше', withKey('k1'));
  assert.deepEqual([reused.status, reused.body.error.code], [422, 'idempotency_key_reused']);
});

test('два різні повідомлення одночасно: обробляємо по черзі, жодне не губиться', async () => {
  const chat = await app.newChat();
  // Відповідь залежить від повідомлення, бо порядок наперед невідомий.
  llm.script(forever(async ({ messages }) => {
    await sleep(50);
    if (messages.at(-1).role === 'tool') return say('Готово.');
    return call(['search_cars', messages.at(-1).content.includes('BMW') ? { brand: 'BMW' } : { price_to: 20000 }]);
  }));
  const results = await Promise.all([chat.send('Лише BMW'), chat.send('До 20 тисяч')]);
  assert.deepEqual(results.map((r) => r.status), [200, 200]);
  // Друге повідомлення бачить фільтри першого.
  assert.ok(results.some((r) => r.body.filters.brand === 'bmw' && r.body.filters.price_to === 20000));
  const roles = (await chat.messages()).map((m) => m.role);
  assert.deepEqual(roles, ['user', 'assistant', 'user', 'assistant']);
});

test('id діалогу великими літерами — той самий діалог і той самий замок', async () => {
  const chat = await app.newChat();
  llm.script(slow(200, say('Вітаю!')), say('Знову вітаю!'));
  const send = (id) => app.request('POST', `/conversations/${id}/messages`, { body: { text: 'Привіт' } });
  const [a, b] = await Promise.all([send(chat.id), send(chat.id.toUpperCase())]);
  assert.deepEqual(a.body, b.body);
});

test('різні діалоги не чекають один на одного', async () => {
  const chats = await Promise.all(Array.from({ length: 8 }, () => app.newChat()));
  llm.script(forever(slow(200, say('Вітаю!'))));
  const startedAt = Date.now();
  await Promise.all(chats.map((chat) => chat.send('Привіт')));
  assert.ok(Date.now() - startedAt < 1600, `${Date.now() - startedAt} мс`); // по черзі було б щонайменше 8 × 200 мс
});

test('попереднє повідомлення обробляється надто довго: 409, а не вічне очікування', async () => {
  const chat = await app.newChat();
  llm.script(slow(2200, say('Нарешті.')));
  const first = chat.send('Привіт');
  await llm.called;
  const second = await chat.send('Агов');
  assert.deepEqual([second.status, second.body.error.code], [409, 'conversation_busy']);
  assert.equal((await first).status, 200);
});

test('один діалог не займає всю чергу: зайві його повідомлення отримують 409', async () => {
  const [busy, other] = [await app.newChat(), await app.newChat()];
  // Перше повідомлення обробляємо, доки зайвим не відмовили, а сусідньому діалогу не відповіли. Від швидкості машини тест не залежить.
  const free = Promise.withResolvers();
  llm.script(forever(async ({ messages }) => {
    if (messages.at(-1).content !== 'Привіт') await free.promise;
    return say('Гаразд.');
  }));
  const statuses = [];
  const refused = Promise.withResolvers();
  const all = Array.from({ length: 8 }, async (_, i) => {
    statuses.push((await busy.send(`Повідомлення ${i}`)).status);
    if (statuses.length === 3) refused.resolve();
  });
  await refused.promise;
  assert.equal((await other.send('Привіт')).status, 200);
  free.resolve();
  await Promise.all(all);
  assert.deepEqual(statuses, [409, 409, 409, 200, 200, 200, 200, 200]);
  assert.equal((await busy.send('Агов')).status, 200); // черга звільнилася
});

test('обрив з\'єднання із замком не зупиняє сервіс', async (t) => {
  t.mock.method(console, 'error', () => {});
  const chat = await app.newChat();
  llm.script(async () => {
    await db.pool.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND query LIKE '%pg_advisory_lock%' AND pid <> pg_backend_pid()");
    await sleep(100);
    return say('Вітаю!');
  });
  assert.equal((await chat.send('Привіт')).status, 200);
  llm.script(say('Слухаю.'));
  assert.equal((await chat.send('Ти тут?')).status, 200);
});

test('збій провайдера: клієнт бачить код, стан не змінюється, повтор працює', async () => {
  const chat = await app.newChat();
  llm.script(call(['search_cars', { brand: 'BMW' }]), () => { throw new ApiError(503, 'llm_unavailable', 'Недоступний', { retryAfter: 10 }); });
  const failed = await chat.send('Знайди BMW');
  assert.deepEqual([failed.status, failed.body.error.code, failed.headers.get('retry-after')], [503, 'llm_unavailable', '10']);
  assert.deepEqual(await chat.messages(), []);
  assert.equal((await chat.steps()).length, 2); // але в трейсі видно, що встигли зробити

  llm.script(call(['search_cars', { price_to: 20000 }]), say('Готово.'));
  assert.deepEqual((await chat.send('До 20 тисяч')).body.filters, { price_to: 20000 }); // BMW зі збійного ходу не лишився
});

test('діалог на 200 повідомлень: контекст не росте, стан не губиться', async () => {
  const chat = await app.newChat();
  llm.script(call(['search_cars', { brand: 'BMW', model: 'X5', price_to: 20000 }]), say('Є чотири BMW X5.'));
  await chat.send('Знайди BMW X5 до 20 тисяч');
  await db.pool.query(
    `INSERT INTO messages (id, conversation_id, role, text, context_text)
     SELECT gen_random_uuid(), $1, CASE WHEN n % 2 = 1 THEN 'user' ELSE 'assistant' END, 'Повідомлення ' || n, repeat('текст ', 1000)
     FROM generate_series(1, 198) AS n`,
    [chat.id],
  );
  llm.script(call(['get_car', { position: 2 }]), say('Другий власник.'));
  const res = await chat.send('Покажи другий');
  assert.deepEqual([ids(res), res.body.filters.price_to], [[101], 20000]);
  const [request] = llm.requests;
  assert.equal(request.messages.length, 1 + 8 + 1); // правила зі станом, 8 останніх, нове
  assert.ok(JSON.stringify(request.messages).length < 20_000);
  assert.match(request.messages[0].content, /2\. id=101 BMW X5, 2013/);
  assert.equal((await chat.messages()).length, 202);
});

test('порядок повідомлень в історії', async () => {
  const chat = await app.newChat();
  llm.script(say('Раз.'), say('Два.'));
  await chat.send('1');
  await chat.send('2');
  assert.deepEqual(await texts(chat), ['1', 'Раз.', '2', 'Два.']);
});
