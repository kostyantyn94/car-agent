import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { MalformedResponse } from '../src/llm.js';
import { call, createTestDatabase, fakeLlm, forever, ids, say, startApp } from './helpers.js';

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

const X5 = { brand: 'BMW', model: 'X5', price_to: 20000 };
// Діалог, у якому користувач уже бачить видачу: 102, 101, 103, 106.
async function chatWithResults() {
  const chat = await app.newChat();
  llm.script(call(['search_cars', X5]), say('Є чотири BMW X5.'));
  const res = await chat.send('Знайди BMW X5 до 20 тисяч');
  assert.deepEqual(ids(res), [102, 101, 103, 106]);
  return chat;
}
const errorsOf = (steps) => steps.filter((s) => s.type === 'tool').map((s) => s.output.error?.code ?? null);

test('фільтри накопичуються між повідомленнями, модель передає лише зміни', async () => {
  const chat = await chatWithResults();
  llm.script(call(['search_cars', { brand: 'Audi', model: 'A6' }]), say('Ось Audi A6.'));
  let res = await chat.send('А тепер Audi A6');
  assert.deepEqual(res.body.filters, { brand: 'audi', model: 'a6', price_to: 20000 });
  llm.script(call(['search_cars', { price_to: 15000 }]), say('До 15 тисяч.'));
  res = await chat.send('Зроби бюджет до 15 тисяч');
  assert.deepEqual(res.body.filters, { brand: 'audi', model: 'a6', price_to: 15000 });
  assert.deepEqual(ids(res), [108, 110]);
  llm.script(call(['search_cars', { clear_filters: ['price_to'] }]), say('Без бюджету.'));
  res = await chat.send('Бюджет не важливий');
  assert.deepEqual(res.body.filters, { brand: 'audi', model: 'a6' });
});

test('назвали лише модель: марка перемикається сама', async () => {
  const chat = await chatWithResults();
  llm.script(call(['search_cars', { model: 'A6' }]), say('Ось A6.'));
  assert.deepEqual((await chat.send('А тепер A6')).body.filters, { brand: 'audi', model: 'a6', price_to: 20000 });
});

test('null замість «не вказано» не скасовує фільтр, модель про це дізнається', async () => {
  const chat = await chatWithResults();
  llm.script(call(['search_cars', { fuel: 'дизель', price_to: null, brand: '', city: 'Київ' }]), say('Дизельні.'));
  const res = await chat.send('Лише дизель');
  assert.deepEqual(res.body.filters, { brand: 'bmw', model: 'x5', price_to: 20000, fuel: 'diesel' });
  const { output } = (await chat.steps()).filter((s) => s.type === 'tool').at(-1);
  assert.match(output.ignored.join(), /price_to: фільтр діє далі.*city: такого параметра немає/);
});

test('модель заповнила всі поля нулями й порожніми рядками: це «не вказано», а не нові умови', async () => {
  const chat = await chatWithResults();
  // Так справді робить gpt-oss-20b.
  const blank = { brand: '', model: '', year_from: 0, year_to: 0, price_from: 0, mileage_to: 0, fuel: '', clear_filters: [], show_more: false, sort: '' };
  llm.script(call(['search_cars', { ...blank, price_to: 15000 }]), say('До 15 тисяч є одне.'));
  assert.deepEqual((await chat.send('До 15 тисяч')).body.filters, { brand: 'bmw', model: 'x5', price_to: 15000 });
  llm.script(call(['get_car', { id: 0, position: 1 }]), say('Ось перший.'));
  assert.deepEqual(ids(await chat.send('Покажи перший')), [106]);
});

test('список авто друкує код: порядок у тексті збігається з cars, список моделі прибрано', async () => {
  const chat = await app.newChat();
  llm.script(call(['search_cars', X5]), say('Знайшов:\n1. BMW X5 за $13 900\n- BMW X5\n\nОберіть авто.'));
  const { body } = await chat.send('Знайди BMW X5 до 20 тисяч');
  assert.equal(body.message.text.match(/^\d\. /gm).length, 4);
  assert.match(body.message.text, /^Знайшов:\n\nОберіть авто\.\n\n1\. BMW X5 \(F15\), 2014 — \$19 800/);
  assert.match(body.message.text, /Умови пошуку: BMW X5, ціна до \$20 000\. Знайдено: 4\./);

  llm.script(call(['search_cars', { brand: 'Toyota' }]), say('Є шість Toyota. Перша — Camry, третя — RAV4. Показати деталі?')); // RAV4 насправді четверта
  assert.match((await chat.send('А Toyota?')).body.message.text, /^Є шість Toyota\. Показати деталі\?\n\n1\. /);
});

test('«перший» і «третій» беруться зі збереженої видачі', async () => {
  const chat = await chatWithResults();
  llm.script(call(['get_car', { position: 1 }]), say('Пневмопідвіску ззаду замінили.'));
  assert.deepEqual(ids(await chat.send('Покажи детальніше перший')), [102]);
  // Перегляд одного авто не змінює, що таке «третій».
  llm.script(call(['get_car', { position: 1 }], ['get_car', { position: 3 }]), say('Перший новіший.'));
  const res = await chat.send('Порівняй перший і третій');
  assert.deepEqual(ids(res), [102, 103]);
  assert.match(res.body.message.text, /187 000 км[\s\S]*239 000 км/);
});

test('номера немає у видачі або видачі ще не було', async () => {
  const chat = await chatWithResults();
  llm.script(call(['get_car', { position: 6 }]), say('У видачі лише чотири авто.'));
  const res = await chat.send('Покажи шостий');
  assert.deepEqual([res.status, ids(res)], [200, []]);
  assert.match((await chat.steps()).at(-2).error, /position_not_found: В останній видачі лише 4 авто/);

  const empty = await app.newChat();
  llm.script(call(['get_car', { position: 1 }]), say('Спершу знайдімо авто. Яке шукаєте?'));
  assert.deepEqual(ids(await empty.send('Покажи перший')), []);
  assert.match((await empty.steps())[1].error, /Видачі ще не було/);
});

test('порожній пошук не стирає видачу, яку бачив користувач', async () => {
  const chat = await chatWithResults();
  llm.script(call(['search_cars', { price_to: 13899 }]), say('Дешевших немає.'));
  const res = await chat.send('Дай щось дешевше');
  assert.deepEqual([ids(res), res.body.filters.price_to], [[], 13899]);
  assert.match(res.body.message.text, /Знайдено: 0/);
  llm.script(call(['get_car', { position: 2 }]), say('Ось другий.'));
  assert.deepEqual(ids(await chat.send('Покажи другий')), [101]);
});

test('«покажи ще» гортає видачу в тому самому порядку, номери рахуються від нової сторінки', async () => {
  const chat = await app.newChat();
  llm.script(call(['search_cars', { sort: 'cheapest' }]), say('Найдешевші.'));
  assert.deepEqual(ids(await chat.send('Найдешевші авто')), [139, 123, 136, 127, 118]);
  llm.script(call(['search_cars', { show_more: true }]), say('Ще варіанти.'));
  const next = await chat.send('покажи ще');
  assert.deepEqual(ids(next), [110, 137, 121, 108, 106]);
  assert.match(next.body.message.text, /показано 6–10/);
  llm.script(call(['search_cars', { show_more: true, fuel: 'electric' }]), say('Електро.'));
  assert.deepEqual(ids(await chat.send('ще, але електро')), [137, 138]); // умови змінилися: перша сторінка
  llm.script(call(['search_cars', { show_more: true }]), say('Це все.'));
  assert.match((await chat.send('покажи ще')).body.message.text, /Більше авто за цими умовами немає/);
});

test('погані аргументи: модель бачить помилку й виправляється, фільтри не псуються', async () => {
  const chat = await chatWithResults();
  llm.script(
    call(['search_cars', { price_to: 'багато' }]),
    call(['search_cars', '{"price_to": 150']),
    call(['search_cars', '[1]'], ['search_cars', { price_from: 9000, price_to: 5000 }], ['get_car', {}], ['get_car', { id: 101, position: 1 }]),
    call(['search_cars', { price_to: '15 000' }]),
    say('До 15 тисяч є одне авто.'),
  );
  const res = await chat.send('Трохи дешевше');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.filters, { brand: 'bmw', model: 'x5', price_to: 15000 });
  assert.deepEqual(errorsOf(await chat.steps()).slice(1), [
    'invalid_arguments', 'invalid_json', 'invalid_arguments', 'invalid_arguments', 'invalid_arguments', 'invalid_arguments', null,
  ]);
  // Зламаний JSON не повертаємо провайдеру: деякі відповідають на нього 400.
  for (const m of llm.requests.at(-1).messages) for (const c of m.tool_calls ?? []) JSON.parse(c.function.arguments);
});

test('неіснуючий інструмент, вигаданий id, продане авто', async () => {
  const chat = await app.newChat();
  llm.script(call(['delete_all', {}], ['toString', {}]), call(['get_car', { id: 999 }], ['get_car', { id: 104 }]), say('Такого авто немає.'));
  const res = await chat.send('Покажи авто 999');
  assert.deepEqual([res.status, ids(res)], [200, []]);
  assert.deepEqual(errorsOf(await chat.steps()), ['unknown_tool', 'unknown_tool', 'car_not_found', 'car_sold']);
});

test('нескінченні виклики зупиняє ліміт, користувач отримує вже знайдене', async () => {
  const chat = await app.newChat();
  llm.script(forever(call(['search_cars', X5])));
  const res = await chat.send('Знайди BMW X5 до 20 тисяч');
  assert.equal(res.status, 200);
  assert.deepEqual(ids(res), [102, 101, 103, 106]);
  assert.equal(llm.requests.length, 6);
  assert.equal(llm.requests.at(-1).toolChoice, 'none'); // на останньому кроці просимо відповідь
  assert.equal((await chat.steps()).at(-1).name, 'gave_up');
});

test('за один крок виконуємо не більше п\'яти викликів', async () => {
  const chat = await app.newChat();
  llm.script(call(...Array.from({ length: 50 }, () => ['get_car', { id: 101 }])), say('Ось авто.'));
  assert.equal((await chat.send('Покажи 101')).status, 200);
  assert.equal(errorsOf(await chat.steps()).length, 5);
});

test('сміття від моделі не стає помилкою 500', async () => {
  const garbage = [
    say(''), say(null), say(42), {}, { tool_calls: 'x' }, { content: { a: 1 } },
    say('<tool_call>{"name": "search_cars"}</tool_call>'), say('<think>думаю'),
    () => { throw new MalformedResponse('не JSON'); },
  ];
  for (const reply of garbage) {
    const chat = await app.newChat();
    llm.script(reply, reply);
    const res = await chat.send('Привіт');
    assert.equal(res.status, 200, JSON.stringify(reply));
    assert.match(res.body.message.text, /Не вдалося сформувати відповідь/);
    assert.equal(llm.requests.length, 2);
  }
  // Одне сміття модель може виправити.
  const chat = await app.newChat();
  llm.script(say(''), say('Яке авто шукаєте?'));
  assert.equal((await chat.send('asdf 123')).body.message.text, 'Яке авто шукаєте?');
  // Дивні виклики теж не ламають хід.
  llm.script({ tool_calls: [null, {}, { function: { name: 'get_car', arguments: { id: 101 } } }] }, say('Ось авто.'));
  assert.deepEqual(ids(await chat.send('Покажи 101')), [101]);
});

test('вигадані ціна й пробіг не доходять до користувача', async () => {
  const chat = await chatWithResults();
  llm.script(call(['get_car', { position: 2 }]), say('Пробіг лише 90 000 км, ціна $9 500.'), say('Другий власник, є скол на склі.'));
  const fixed = await chat.send('Розкажи про другий');
  assert.match(fixed.body.message.text, /^Другий власник/);
  assert.doesNotMatch(fixed.body.message.text, /90 000|9 500/);
  assert.match(llm.requests.at(-1).messages.at(-1).content, /90 000 км, \$9 500/);

  llm.script(call(['get_car', { position: 2 }]), say('Пробіг 90 000 км.'), say('Кажу ж, 90 000 км.'));
  const stubborn = await chat.send('А який пробіг?');
  assert.match(stubborn.body.message.text, /^Дані з оголошення:\n• BMW X5, 2013 — \$17 900, 214 000 км/);

  llm.script(say('Він коштує $99 000.'), say('Точно $99 000.')); // відповідь без жодного інструмента
  assert.match((await chat.send('Скільки коштує?')).body.message.text, /^Не можу підтвердити/);
});

test('про невідомий і суперечливий пробіг код каже сам', async () => {
  const chat = await app.newChat();
  llm.script(call(['get_car', { id: 132 }], ['get_car', { id: 110 }]), say('Обидва варті уваги.'));
  const { text } = (await chat.send('Порівняй 132 і 110')).body.message;
  assert.match(text, /пробіг суперечливий \(62 000 км у полі, 162 000 км в описі\)/);
  assert.match(text, /Audi A6, 2012 — \$12 300, пробіг не вказано/);
  llm.script(call(['search_cars', { brand: 'Mazda', mileage_to: 200000 }]), say('Не знайшов.'));
  assert.match((await chat.send('Mazda до 200 тисяч пробігу')).body.message.text, /Ще 1 авто не показано: пробіг не вказано/);
});

test('відповідь по пам\'яті: ціни, пробіги й результати пошуку приймаємо лише від інструментів цього ходу', async () => {
  const chat = await chatWithResults();
  llm.script(say('Найдешевший — BMW X5 за $13 900.'), call(['get_car', { position: 4 }]), say('Найдешевший — за $13 900.'));
  const res = await chat.send('Який найдешевший?');
  assert.deepEqual(ids(res), [106]); // cars відповідає тексту
  llm.script(say('Нічого не знайдено.'), call(['search_cars', { price_to: 13899 }]), say('Дешевших немає.'));
  assert.equal((await chat.send('Дай дешевше')).body.filters.price_to, 13899);
  llm.script(say('Ваш бюджет до $13 899, а яка марка?')); // фільтри й слова користувача повторювати можна
  assert.match((await chat.send('Який у мене бюджет?')).body.message.text, /^Ваш бюджет/);
});

test('загальне запитання про модель не змінює пошук', async () => {
  const chat = await chatWithResults();
  llm.script(call(['get_model_summary', { brand: 'Toyota', model: 'Camry' }]), say('У наших оголошеннях: бензин 2.5 і гібрид 2.5.'));
  const res = await chat.send('Які двигуни бувають у Toyota Camry?');
  assert.deepEqual([ids(res), res.body.filters], [[], { brand: 'bmw', model: 'x5', price_to: 20000 }]);
  const { output } = (await chat.steps()).at(-2);
  assert.deepEqual(output.variants.map((v) => [v.fuel, v.engine_l, v.listings]), [['hybrid', 2.5, 1], ['petrol', 2.5, 3]]);
});

test('символи, які не зберігає PostgreSQL, не стають помилкою 500', async () => {
  const chat = await app.newChat();
  llm.script(call(['search_cars', '{"brand": "BM\\u0000W\\ud800"}']), say('Нічого.'));
  assert.equal((await chat.send('шукай \u0000 \ud800 BMW')).status, 200);
});

test('трейс: модель, вхід, вихід, токени, тривалість, помилка — у порядку виконання', async () => {
  const chat = await app.newChat();
  llm.script(call(['search_cars', { price_to: 'багато' }]), say('Який у вас бюджет?'));
  await chat.send('Знайди щось');
  const steps = await chat.steps();
  assert.deepEqual(steps.map((s) => s.type), ['llm', 'tool', 'llm']);
  assert.deepEqual(steps[0].tokens, { prompt: 100, completion: 10 });
  assert.equal(steps[0].model, 'fake');
  assert.equal(steps[0].input.messages.at(-1).content, 'Знайди щось');
  assert.equal(steps[0].output.tool_calls[0].function.name, 'search_cars');
  assert.deepEqual([steps[1].name, steps[1].input], ['search_cars', '{"price_to":"багато"}']);
  assert.match(steps[1].error, /^invalid_arguments: price_to/);
  for (const step of steps) assert.ok(Number.isInteger(step.duration_ms));
  assert.equal(new Set(steps.map((s) => s.request_id)).size, 1);
});
