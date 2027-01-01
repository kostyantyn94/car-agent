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

test('порівняння рахує код, переліки моделі до користувача не доходять', async () => {
  const chat = await chatWithResults();
  llm.script(
    call(['get_car', { position: 1 }], ['get_car', { position: 3 }]),
    say('**Порівняння:**\n- Перший: $19 800, Одеса\n- Найдешевше: BMW X5, 2012 р. ($15 400).\n\n**Висновок:**\nПерший дешевший за третій. Обидва з автоматом. Показати ще дешевші?'),
  );
  const { body } = await chat.send('Порівняй перший і третій');
  assert.deepEqual(body.cars.map((car) => car.id), [102, 103]);
  const [first, second] = (await chat.steps()).filter((s) => s.name === 'get_car').map((s) => s.output.comparison);
  assert.deepEqual([first, second.slice(0, 35)], [undefined, 'Найдешевше: BMW X5, 2012 ($15 400).']); // модель отримує висновок готовим
  assert.ok(body.message.text.startsWith(`Обидва з автоматом. Показати ще дешевші?

Найдешевше: BMW X5, 2012 ($15 400). Найновіше: BMW X5 (F15), 2014. Найменший пробіг: BMW X5 (F15), 2014 (187 000 км).

Дані з оголошення:
• BMW X5 (F15), 2014`)); // дешевший третій, а не перший, як каже модель

  // Від слів моделі нічого не лишилося. В історії видно, про які авто була відповідь, але текстів продавців там немає.
  llm.script(call(['get_car', { position: 1 }], ['get_car', { position: 3 }]), say('Перший має більший пробіг, але новіший.'));
  assert.match((await chat.send('Порівняй їх ще раз')).body.message.text, /^Найдешевше: BMW X5, 2012/);
  llm.script(call(['get_car', { id: 108 }], ['get_car', { id: 110 }]), say('Ось обидва.'));
  const unknown = (await chat.send('Порівняй 108 і 110')).body.message.text; // у 110 пробігу немає: переможця за пробігом теж немає
  assert.match(unknown, /\n\nНайдешевше: Audi A6, 2012 \(\$12 300\)\. Найновіше: Audi A6, 2013\.\n\n/);
  assert.equal(llm.requests[0].messages.at(-2).content, 'Показано докладно: BMW X5 (F15), 2014 і BMW X5, 2012.');

  // Не порівняння: корінь усередині іншого слова або чесне «не можу сказати».
  const honest = 'Для далеких подорожей підходять обидва, і ваш бюджет вони не перевищують. Більшість таких авто на дизелі. Не можу сказати, який дешевший в обслуговуванні.';
  llm.script(call(['get_car', { id: 108 }], ['get_car', { id: 110 }]), say(`${honest} Подешевше буде перший. Найстаріший — другий. Перший дорожчий. Нижчий пробіг у першого. Ціна вища в першого. Менше проїхав перший. Новіший перший.`));
  assert.equal((await chat.send('Який з них дешевший в обслуговуванні?')).body.message.text.split('\n')[0], honest);

  llm.script(call(['get_car', { id: 131 }], ['get_car', { id: 132 }]), say('Ось обидва.'));
  const doubtful = (await chat.send('Порівняй 131 і 132')).body.message.text; // 132: 62 000 км у полі, 162 000 км в описі
  assert.match(doubtful, /\n\nНайдешевше: Honda CR-V, 2016 \(\$17 300\)\.\n\n/);
});

test('«він» і «вони»: модель бачить, про які авто щойно йшлося', async () => {
  const discussed = async (chat, text) => {
    llm.script(say('Уточніть, будь ласка?'));
    await chat.send(text);
    return llm.requests[0].messages[0].content.match(/^Щойно йшлося про: (.*)$/m)?.[1];
  };
  assert.equal(await discussed(await app.newChat(), 'Вітаю'), undefined);
  const chat = await chatWithResults();
  assert.equal(await discussed(chat, 'Дякую'), undefined); // показали лише видачу, а вона в стані вже є
  llm.script(call(['get_car', { position: 1 }], ['get_car', { id: 110 }]), say('Ось обидва.'));
  await chat.send('Порівняй перший з Audi 110');
  const both = 'id=102 BMW X5 (F15), 2014; id=110 Audi A6, 2012';
  assert.deepEqual([await discussed(chat, 'У яких містах вони?'), await discussed(chat, 'Ви ще тут?')], [both, both]); // репліка без авто нічого не змінює
  // Розмова перейшла на інше: порівняні авто — вже не «вони».
  llm.script(call(['get_model_summary', { brand: 'Toyota', model: 'Camry' }]), say('Ось які двигуни є.'));
  await chat.send('Які двигуни бувають у Toyota Camry?');
  assert.equal(await discussed(chat, 'А скільки вони коштують?'), undefined);

  // Пошук — лише крок до відповіді. «Вони» — дві порівняні машини, «він» — авто із заявки, а не вся видача, яку показали поруч.
  const other = await chatWithResults();
  llm.script(call(['search_cars', { brand: 'Audi', model: 'A6', sort: 'cheapest' }]), call(['get_car', { id: 102 }], ['get_car', { id: 110 }]), say('Ось обидва.'));
  assert.deepEqual(ids(await other.send('Порівняй перший з найдешевшою Audi A6')), [110, 108, 109, 111, 102]);
  assert.equal(await discussed(other, 'У яких містах вони?'), both);
  assert.equal(llm.requests[0].messages.at(-2).content, 'Ось обидва. Показано докладно: BMW X5 (F15), 2014 і Audi A6, 2012.'); // «перший» тепер інший
  llm.script(call(['search_cars', X5]), call(['create_viewing_request', { car_id: 101, phone: '+380501234567' }]));
  assert.equal(ids(await other.send('Запиши мене на BMW X5 2013, +380501234567')).length, 4);
  assert.equal(await discussed(other, 'А де він?'), 'id=101 BMW X5, 2013');
});

test('бюджет і марку змінює користувач, а не модель', async () => {
  const chat = await chatWithResults();
  llm.script(call(['search_cars', { brand: 'Audi', model: 'A6', price_to: 13899 }]), say('Ось Audi A6.'));
  const res = await chat.send('А тепер Audi A6');
  assert.deepEqual([res.body.filters, ids(res).length], [{ brand: 'audi', model: 'a6', price_to: 20000 }, 4]);
  assert.doesNotMatch(llm.requests[0].messages[0].content, /«Дешевше» = /); // звідти модель це число і взяла
  llm.script(forever(say('Audi A6 за $12 300.')));
  await chat.send('Який самий дешевий?');
  assert.doesNotMatch(llm.requests[0].messages[0].content, /«Дешевше» = /); // найдешевший із цих, а не дешевше за них
  const { output } = (await chat.steps()).filter((s) => s.type === 'tool').at(-1);
  assert.deepEqual(output.notes, ['price_to не застосовано: користувач цього не просив']);

  llm.script(call(['search_cars', { brand: 'Mazda', model: '6', price_to: 13899 }]), say('Ось Mazda 6.')); // «ок» і число в назві — не дозвіл
  assert.deepEqual((await chat.send('Ок, покажи Mazda 6')).body.filters, { brand: 'mazda', model: '6', price_to: 20000 });
  llm.script(call(['search_cars', { brand: 'Audi', model: 'A6', clear_filters: ['brand', 'model', 'price_to'] }]), say('Ось Audi A6.')); // скасувала бюджет сама
  assert.deepEqual((await chat.send('Давай знову Audi A6')).body.filters, { brand: 'audi', model: 'a6', price_to: 20000 });

  // Модель шукає X5, від якого користувач пішов. Видачу Audi вона прийняла б за «BMW X5 у базі немає», тому такого пошуку не буде.
  llm.script(call(['search_cars', { ...X5, clear_filters: ['all'], sort: 'cheapest' }]), say('BMW X5 до 20 тисяч не знайдено.'), call(['get_car', { id: 102 }]), say('У Львові.'));
  const cities = await chat.send('У яких містах вони продаються?');
  assert.deepEqual([cities.body.filters, ids(cities)], [{ brand: 'audi', model: 'a6', price_to: 20000 }, [102]]);
  assert.match(cities.body.message.text, /^У Львові\./);
  const { error } = (await chat.steps()).filter((s) => s.type === 'tool').at(-2).output;
  assert.equal(error.code, 'search_not_asked');
  assert.match(error.message, /id=109 Audi A6, 2015; id=111 Audi A6 Allroad, 2014/);

  llm.script(call(['search_cars', { ...X5, price_to: 15000 }]), say('Ось що є до 15 тисяч.')); // повернулася до X5
  assert.deepEqual((await chat.send('Зроби бюджет до 15 тисяч')).body.filters, { brand: 'audi', model: 'a6', price_to: 15000 });

  llm.script(call(['search_cars', { price_to: 12299 }]), say('Дешевших немає.'));
  assert.equal((await chat.send('Дай щось дешевше')).body.filters.price_to, 12299);
  assert.match(llm.requests[0].messages[0].content, /«Дешевше» = price_to 12299/);

  const other = await app.newChat();
  llm.script(say('Яку марку шукаєте?'));
  await other.send('Потрібне авто до 20 тисяч');
  llm.script(call(['search_cars', { brand: 'BMW', price_to: 20000 }]), say('Ось BMW. Підняти бюджет до 25 тисяч?')); // суму назвали раніше
  assert.equal((await other.send('BMW')).body.filters.price_to, 20000);
  llm.script(call(['search_cars', { price_to: 25000, year_from: 2015 }]), say('Ось BMW.')); // суму запропонував агент, а рік — ні
  assert.deepEqual((await other.send('Давайте')).body.filters, { brand: 'bmw', price_to: 25000 });
  llm.script(call(['search_cars', { price_to: 30000 }]), say('Ось BMW.')); // цього разу агент нічого не пропонував
  assert.equal((await other.send('Давайте')).body.filters.price_to, 25000);
});

test('пошук авто, про яке вже не йдеться: порожня видача і «покажи ще»', async () => {
  const chat = await app.newChat();
  llm.script(call(['search_cars', { brand: 'Toyota', price_to: 3000 }]), say('Такого немає.'));
  await chat.send('Знайди Toyota до 3 тисяч');
  llm.script(call(['search_cars', { brand: 'BMW', model: 'X5' }]), say('І такого немає.'));
  await chat.send('А BMW X5?');
  llm.script(call(['search_cars', { brand: 'Toyota' }]), say('Поки що нічого немає.')); // жодного авто ще не показали, відкривати нема чого
  assert.deepEqual((await chat.send('А в яких вони містах?')).body.filters, { brand: 'bmw', model: 'x5', price_to: 3000 });
  assert.deepEqual(errorsOf(await chat.steps()), [null, null, null]);

  // «Спершу дешевші» — теж пошук, хоч модель і назвала в ньому попереднє авто: діють нинішні умови.
  const sorted = await chatWithResults();
  llm.script(call(['search_cars', { brand: 'Audi', model: 'A6' }]), say('Ось Audi A6.'));
  await sorted.send('А тепер Audi A6');
  llm.script(call(['search_cars', { ...X5, sort: 'cheapest' }]), say('Спершу дешевші.'));
  assert.deepEqual(ids(await sorted.send('Відсортуй за ціною')), [110, 108, 109, 111]);
  llm.script(call(['search_cars', { ...X5, sort: 'cheapest' }]), say('Не знаю.'));
  await sorted.send('У яких містах вони?');
  assert.deepEqual(errorsOf(await sorted.steps()).slice(-1), ['search_not_asked']);

  llm.script(call(['search_cars', { brand: 'Toyota', clear_filters: ['price_to'] }]), say('Ось Toyota.'));
  const first = ids(await chat.send('Тоді Toyota, ціна не важлива'));
  llm.script(call(['search_cars', { ...X5, show_more: true }]), say('Ось ще.'));
  const second = ids(await chat.send('Покажи ще'));
  assert.deepEqual([first.length, second.length > 0, second.some((id) => first.includes(id))], [5, true, false]);
});

test('назвали лише модель: марка перемикається сама', async () => {
  const chat = await chatWithResults();
  llm.script(call(['search_cars', { model: 'A6' }]), say('Ось A6.'));
  assert.deepEqual((await chat.send('А тепер A6')).body.filters, { brand: 'audi', model: 'a6', price_to: 20000 });
  llm.script(call(['search_cars', { brand: 'Audi', model: '520d' }]), say('Ось 520.')); // марка лишилася з попередньої теми
  assert.deepEqual((await chat.send('Хочу 520d')).body.filters, { brand: 'bmw', model: '520', price_to: 20000 });
  llm.script(call(['search_cars', { brand: 'BMW', model: 'A6' }]), say('Такої моделі немає.')); // марку назвав сам користувач
  const { body } = await chat.send('А БМВ А6 є?');
  assert.deepEqual([body.filters.brand, body.filters.model, body.cars], ['bmw', 'a6', []]);
});

test('«усі BMW» після X5: марка без моделі скидає модель, лише якщо марку назвав користувач', async () => {
  const chat = await chatWithResults();
  llm.script(call(['search_cars', { brand: 'BMW', price_to: 15000 }]), say('Ось X5.'));
  assert.deepEqual((await chat.send('До 15 тисяч')).body.filters, { brand: 'bmw', model: 'x5', price_to: 15000 });
  llm.script(call(['search_cars', { brand: 'BMW', model: null }]), say('Ось усі BMW.'));
  assert.deepEqual((await chat.send('Покажи всі БМВ')).body.filters, { brand: 'bmw', price_to: 15000 });
});

test('null замість «не вказано» не скасовує фільтр', async () => {
  const chat = await chatWithResults();
  llm.script(call(['search_cars', { fuel: 'дизель', price_to: null, brand: '', city: 'Київ' }]), say('Дизельні.'));
  const res = await chat.send('Лише дизель');
  assert.deepEqual(res.body.filters, { brand: 'bmw', model: 'x5', price_to: 20000, fuel: 'diesel' });
  const { output } = (await chat.steps()).filter((s) => s.type === 'tool').at(-1);
  assert.deepEqual([output.filters.price_to, output.unknown_parameters], [20000, ['city']]);
});

test('користувач скасував умову словами, а модель передала нуль, вигадану межу або старе значення', async () => {
  for (const price_to of [0, 1_000_000, 20000]) {
    const chat = await chatWithResults();
    llm.script(call(['search_cars', { brand: 'Audi', model: 'A6', price_to }]), say('Ось A6.'));
    assert.deepEqual((await chat.send('Тепер Audi A6, ціна будь-яка')).body.filters, { brand: 'audi', model: 'a6' });
  }
});

test('слова скасування разом із новим числом: це нова межа', async () => {
  const x5 = { brand: 'bmw', model: 'x5' };
  for (const [text, args, filters] of [
    ['Рік не важливий, головне не старше 2012', { year_from: 2012 }, { ...x5, year_from: 2012, price_to: 20000 }],
    ['Ціна не важлива, але до 30 тисяч', { price_to: 30000 }, { ...x5, price_to: 30000 }],
    ['Прибери пробіг більше 200 тисяч', { mileage_to: 200000 }, { ...x5, price_to: 20000, mileage_to: 200000 }],
    ['Прибери ціну до 20 тисяч', { price_to: 20000 }, x5], // число не нове: саме цю межу і скасували
  ]) {
    const chat = await chatWithResults();
    llm.script(call(['search_cars', args]), say('Ось що є.'));
    assert.deepEqual((await chat.send(text)).body.filters, filters, text);
  }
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
  llm.script(call(['search_cars', X5]), say('Знайшов:\n1. BMW X5 за $13 900\n\n**Інші варіанти:**\n- BMW X5\n\nОберіть авто:'));
  const { body } = await chat.send('Знайди BMW X5 до 20 тисяч');
  assert.equal(body.message.text.match(/^\d\. /gm).length, 4);
  assert.match(body.message.text, /^Оберіть авто:\n\n1\. BMW X5 \(F15\), 2014 — \$19 800/);
  assert.match(body.message.text, /Умови пошуку: BMW X5, ціна до \$20 000; спершу новіші\. Знайдено: 4\./);

  llm.script(call(['search_cars', { brand: 'Toyota' }]), say('Є шість Toyota. Перша — Camry, третя — RAV4. Показати деталі?')); // RAV4 насправді четверта
  assert.match((await chat.send('А Toyota?')).body.message.text, /^Є шість Toyota\. Показати деталі\?\n\n1\. /);

  for (const list of [
    '1️⃣ BMW X5 2011, $13 900\n2️⃣ BMW X5 2013, $17 900', '**1.** BMW X5\n**2.** BMW X5', '— BMW X5\n— BMW X5 (F15)',
    'BMW X5 2013, $17 900\nBMW X5 2011, $13 900\nBMW X5 (F15) 2014, $19 800', '| № | Авто |\n|---|---|\n| 1 | BMW X5 2011 |',
  ]) {
    llm.script(call(['search_cars', { clear_filters: ['all'], ...X5 }]), say(`**Зверніть увагу:** фільтра за містом немає.\n2.0 TDI серед них немає.\n${list}`));
    const { text } = (await chat.send('BMW X5 у Києві')).body.message;
    assert.match(text, /^\*\*Зверніть увагу:\*\* фільтра за містом немає\.\n2\.0 TDI серед них немає\.\n\n1\. BMW X5 \(F15\)/, list);
  }
});

// Обидві фрази справді написала gpt-oss-20b: числа в них є в даних, а твердження хибні.
test('поруч зі списком модель не називає цін і пробігів, а про порожню видачу говорить лише код', async () => {
  const chat = await app.newChat();
  llm.script(call(['search_cars', { price_to: 20000 }]), say('Є 31 авто до 20 тисяч. Найдешевше — Nissan Leaf за $12 700. Уточнити марку?'));
  assert.match((await chat.send('Авто до 20 тисяч')).body.message.text, /^Є 31 авто до 20 тисяч\. Уточнити марку\?\n\n1\. /);
  llm.script(call(['search_cars', { brand: 'Porsche', model: '911', price_to: 5000 }]), say('Оголошення цієї марки починаються від $8 900.'));
  assert.equal((await chat.send('Знайди Porsche 911 до 5 тисяч')).body.message.text, `За цими умовами нічого не знайдено.

Умови пошуку: Porsche 911, ціна до $5 000; спершу новіші. Знайдено: 0.

Марки Porsche серед оголошень немає. Найдешевше авто інших марок коштує $8 900. Щоб шукати серед них, напишіть «будь-яка марка».`);
  llm.script(say('Яка марка вас цікавить?'));
  await chat.send('А що є?');
  assert.match(llm.requests[0].messages.at(-2).content, /нічого не знайдено\. Марки Porsche серед оголошень немає/); // модель пам'ятає чому
  llm.script(call(['search_cars', { price_to: 5000 }]), say('Шукаю серед усіх.')); // порада працює, навіть якщо модель забула clear_filters
  assert.deepEqual((await chat.send('Будь-яка марка')).body.filters, { price_to: 5000 });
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

test('просили показати лише названі авто, а модель відкрила всю видачу: зайві не показуємо', async () => {
  const chat = await chatWithResults();
  const open = (text, opened = [1, 2, 3, 4], to = chat) => {
    llm.script(call(...opened.map((position) => ['get_car', { position }])), say('Третій у Львові, найдешевший — четвертий.'));
    return to.send(text);
  };
  const third = await open('Покажи детальніше третій');
  assert.deepEqual(ids(third), [103]);
  // Ні чужих даних, ні порівняння з ними, ні тексту моделі, який міг бути про всі чотири.
  assert.match(third.body.message.text, /^Дані з оголошення:\n• BMW X5, 2012 — [^•]+»$/);
  for (const [text, expected] of [
    ['Покажи перший і четвертий, будь ласка', [102, 106]], ['Расскажи поподробнее про вторую машину', [101]], ['А що там за друге авто?', [101]],
    ['Можна докладніше про третій автомобіль?', [103]], ['Ок, відкрийте тільки третє', [103]], ['А тепер давайте четвёртую', [106]], ['Перша', [102]], ['Покажи більше про третій', [103]], ['Дай дані третього', [103]],
  ]) assert.deepEqual(ids(await open(text)), expected, text);

  const toyota = await app.newChat();
  llm.script(call(['search_cars', { brand: 'Toyota' }]), say('Ось Toyota.'));
  const list = ids(await toyota.send('Знайди Toyota'));
  assert.deepEqual(ids(await open('Розкажи про пʼяту', [1, 2, 3, 4, 5], toyota)), [list[4]]); // третій вид апострофа
  for (const text of ['Покажи першу п’ятірку', "Дай характеристики п'яти авто"]) assert.deepEqual(ids(await open(text, [1, 2, 3, 4, 5], toyota)), list, text);

  // Порівняння може стосуватися й авто, про яке говорили раніше, а «другие» — це «інші». Скільки авто показати, вирішує модель.
  for (const text of [
    'Порівняй з третім', 'А з третім?', 'Порівняй третій', 'Порівняй з першого по третій', 'Чим третій кращий за інші?', 'Перший задорогий, який найдешевший?',
    'Покажи другие', 'Покажи другую машину', 'Давай другой вариант', 'Покажи перші авто', 'Покажи перші два', 'Що порадиш для друга?', 'Покажи всі', 'Не третій, а решту',
    'Покажи третій і ще варіанти', 'Давай по-другому', 'Покажи детальніше',
  ]) assert.deepEqual(ids(await open(text, [1, 2, 3])), [102, 101, 103], text);
  // Третього модель не відкрила: те, що є, не ховаємо.
  assert.deepEqual(ids(await open('Покажи перший і третій', [1, 2])), [102, 101]);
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

test('номер після нового пошуку в тому ж повідомленні неоднозначний: код не вгадує, модель передає id', async () => {
  const chat = await chatWithResults();
  llm.script(
    call(['search_cars', { brand: 'Audi', model: 'A6', sort: 'cheapest' }]), call(['get_car', { position: 1 }]),
    call(['get_car', { id: 102 }], ['get_car', { id: 110 }]), say('Audi дешевша.'),
  );
  const res = await chat.send('Порівняй перший з найдешевшою Audi A6');
  assert.match((await chat.steps()).filter((s) => s.type === 'tool').at(-3).error, /ambiguous_position: .*бачить користувач, — це id 102, а в новому пошуку — id 110/);
  assert.ok([102, 110].every((id) => ids(res).includes(id)));
  assert.match(res.body.message.text, /Дані з оголошення:\n• BMW X5 \(F15\)[\s\S]*• Audi A6, 2012/);

  // Разом з номером модель передала й id: він і каже, котре з двох авто мається на увазі.
  const exact = await chatWithResults();
  llm.script(call(['search_cars', { brand: 'Audi', model: 'A6', sort: 'cheapest' }]), call(['get_car', { id: 110, position: 1 }], ['get_car', { id: 102, position: 1 }]), say('Audi дешевша.'));
  await exact.send('Порівняй перший з найдешевшою Audi A6');
  assert.deepEqual(errorsOf(await exact.steps()).slice(-3), [null, null, null]);
  llm.script(call(['get_car', { id: 110, position: 2 }]), say('Ось вона.')); // а тут id і номер — різні авто
  await exact.send('Покажи другий');
  assert.deepEqual(errorsOf(await exact.steps()).slice(-1), ['invalid_arguments']);

  // Повторений пошук дав той самий список: номер однозначний, показуємо лише те, про що питали.
  const same = await chatWithResults();
  llm.script(call(['search_cars', {}]), call(['get_car', { position: 1 }]), say('Ось перший.'));
  assert.deepEqual(ids(await same.send('Покажи детальніше перший')), [102]);
});

test('одне повідомлення — один набір умов: модель не послаблює їх сама', async () => {
  const chat = await app.newChat();
  llm.script(
    call(['search_cars', { brand: 'Porsche', model: '911', price_to: 5000 }]), call(['search_cars', {}]), // повторила
    call(['search_cars', { clear_filters: ['brand', 'model'], price_to: 10000 }]), say('Таких немає. Що змінити?'),
  );
  const res = await chat.send('Знайди Porsche 911 до 5 тисяч');
  assert.deepEqual([res.body.filters, ids(res)], [{ brand: 'porsche', model: '911', price_to: 5000 }, []]);
  assert.deepEqual(errorsOf(await chat.steps()), [null, null, 'search_already_done']);
  // Додати забуту умову можна.
  llm.script(call(['search_cars', { clear_filters: ['all'], brand: 'BMW' }], ['search_cars', { price_to: 20000 }]), say('Ось BMW.'));
  assert.deepEqual((await chat.send('Інакше: BMW до 20 тисяч')).body.filters, { brand: 'bmw', price_to: 20000 });
  // Спершу модель повторила пошук, який користувач уже бачить. Це ще не пошук за його новим повідомленням.
  llm.script(call(['search_cars', { brand: 'BMW', price_to: 20000 }]), call(['search_cars', { brand: 'Audi', model: 'A6' }]), say('Ось Audi A6.'));
  assert.deepEqual((await chat.send('А тепер Audi A6')).body.filters, { brand: 'audi', model: 'a6', price_to: 20000 });
  llm.script(call(['search_cars', { model: 'A8' }]), say('Такої немає.'));
  await chat.send('А A8 є?');
  llm.script(call(['search_cars', { brand: 'Audi', model: 'A8' }]), call(['search_cars', { brand: 'Honda', model: 'CR-V' }]), say('Ось Honda.')); // повторила порожній пошук
  assert.deepEqual((await chat.send('Тоді Honda CR-V')).body.filters, { brand: 'honda', model: 'cr-v', price_to: 20000 });
  // Нові умови знайшли ті самі авто, іншого порядку чи сторінки попросили: це вже пошук, другого не буде.
  for (const [text, args] of [['А до 20500 є?', { price_to: 20500 }], ['Спершу дешевші', { sort: 'cheapest' }], ['Покажи ще', { show_more: true }]]) {
    const same = await chatWithResults();
    llm.script(call(['search_cars', args]), call(['search_cars', { brand: 'Toyota', model: 'Camry' }]), say('Ось.'));
    assert.equal((await same.send(text)).body.filters.brand, 'bmw', text);
    assert.deepEqual(errorsOf(await same.steps()).slice(-2), [null, 'search_already_done'], text);
  }
});

test('марка й модель в одному полі, "any" замість «не вказано»', async () => {
  const chat = await chatWithResults();
  llm.script(call(['search_cars', { brand: 'Audi A6', fuel: 'any', price_to: 'null' }]), say('Ось Audi.'));
  assert.deepEqual((await chat.send('А тепер Audi A6')).body.filters, { brand: 'audi', model: 'a6', price_to: 20000 });
  llm.script(call(['search_cars', { model: 'constructor' }]), say('Такої моделі немає.'));
  assert.equal((await chat.send('Є constructor?')).status, 200);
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
  assert.match(next.body.message.text, /спершу дешевші\. Знайдено: 38, показано 6–10/);
  llm.script(call(['search_cars', { show_more: true, fuel: 'electric' }]), say('Електро.'));
  assert.deepEqual(ids(await chat.send('ще, але електро')), [137, 138]); // умови змінилися: перша сторінка
  llm.script(call(['search_cars', { show_more: true }]), say('Це все.'));
  assert.match((await chat.send('покажи ще')).body.message.text, /Більше авто за цими умовами немає/);
  llm.script(call(['search_cars', { clear_filters: ['all'], brand: 'BMW' }]), say('Ось BMW.')); // разом з умовами скидається й порядок
  assert.match((await chat.send('Почнімо заново: BMW')).body.message.text, /Умови пошуку: BMW; спершу новіші/);
});

test('модель повторює виклик «покажи ще»: сторінки не пропускаємо', async () => {
  const chat = await app.newChat();
  llm.script(call(['search_cars', { brand: 'Toyota' }]), say('Ось Toyota.')); // шість авто, на екрані п'ять
  await chat.send('Знайди Toyota');
  llm.script(forever(call(['search_cars', { show_more: true }], ['search_cars', { show_more: true }])));
  assert.deepEqual(ids(await chat.send('покажи ще')), [118]);
});

test('порожній пошук разом із деталями: показуємо деталі', async () => {
  const chat = await chatWithResults();
  llm.script(call(['search_cars', { price_to: 5000 }], ['get_car', { id: 106 }]), say('Дешевших немає, ось найдешевший.'));
  const res = await chat.send('Є до 5 тисяч? Якщо ні, покажи найдешевший');
  assert.deepEqual(ids(res), [106]);
  assert.match(res.body.message.text, /Знайдено: 0[\s\S]*Дані з оголошення:\n• BMW X5, 2011/);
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
  const res = await chat.send('Тоді до 15 тисяч');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.filters, { brand: 'bmw', model: 'x5', price_to: 15000 });
  assert.deepEqual(errorsOf(await chat.steps()).slice(1), [
    'invalid_arguments', 'invalid_json', 'invalid_arguments', 'invalid_arguments', 'invalid_arguments', 'invalid_arguments', null,
  ]);
  // Зламаний JSON не повертаємо провайдеру: деякі відповідають на нього 400.
  for (const m of llm.requests.at(-1).messages) for (const c of m.tool_calls ?? []) JSON.parse(c.function.arguments);
});

test('модель загорнула аргументи: {"parameters": {…}}', async () => {
  const chat = await chatWithResults();
  llm.script(call(['get_car', { posible_key: 'get_car', parameters: { position: 3 } }]), say('Бензин.')); // так робить gpt-oss-20b
  assert.deepEqual(ids(await chat.send('Покажи третій')), [103]);
});

test('ім\'я інструмента зіпсоване розміткою: виклик усе одно виконується', async () => {
  for (const name of ['search_cars>{"brand":"BMW"}</commentary', 'search_cars<|channel|>json', 'functions.search_cars']) {
    const chat = await app.newChat();
    llm.script(call([name, X5]), say('Є чотири BMW X5.'));
    assert.deepEqual(ids(await chat.send('Знайди BMW X5 до 20 тисяч')), [102, 101, 103, 106], name);
    assert.equal(llm.requests[1].messages.find((m) => m.tool_calls).tool_calls[0].function.name, 'search_cars'); // модель не бачить свого сміття
  }
});

test('«та, що десь за 15к»: авто з видачі відкриває код, а нову межу ціни не ставить', async () => {
  const chat = await app.newChat();
  const errors = async () => (await chat.steps()).filter((s) => s.name === 'search_cars').map((s) => s.output.error?.code);
  const state = () => llm.requests[0].messages[0].content;
  llm.script(call(['search_cars', X5]), say('Є чотири.'));
  await chat.send('Знайди BMW X5 до 20 тисяч');

  // Дані авто модель має ще до першої відповіді. Шукати з новою межею код не дає, скільки б разів вона не просила.
  const search = call(['search_cars', { brand: 'BMW', price_to: 15000, clear_filters: ['model'] }]);
  llm.script(search, search, say('Гарний варіант.'));
  const res = await chat.send('Мене більше цікавить та BMW, що десь за 15к');
  assert.deepEqual([res.body.filters, ids(res)], [{ brand: 'bmw', model: 'x5', price_to: 20000 }, [103]]);
  assert.match(res.body.message.text, /^Гарний варіант\.\n\nДані з оголошення:\n• BMW X5, 2012 — \$15 400/);
  assert.match(llm.requests[0].messages.at(-1).content, /^Мене більше цікавить та BMW, що десь за 15к\n\n\[Система\] .*get_car уже виконано: \[\{"id":103,/);
  assert.deepEqual((await chat.steps()).filter((s) => s.name === 'get_car').map((s) => s.output.id), [103]);
  assert.deepEqual(await errors(), [undefined, 'search_not_asked', 'search_not_asked']);

  llm.script(say('Перший новіший.'));
  assert.deepEqual(ids(await chat.send('Порівняй ту за 14 тисяч і ту за 18 тисяч')), [106, 101]);
  llm.script(call(['create_viewing_request', { car_id: 103, phone: '0501234567' }]));
  assert.match((await chat.send('Запиши мене на ту, що за 15к, мій номер 0501234567')).body.message.text, /\$15 400 \(id 103\)/);

  // Ціни не назвали: вибирає модель, для цього вона бачить дані авто. В інших повідомленнях вони лише підказали б відповідь без інструмента.
  llm.script(call(['get_car', { id: 103 }]), say('В Одесі.'));
  await chat.send('А в якому місті вона?');
  assert.doesNotMatch(state(), /Одеса/);
  llm.script(call(['search_cars', X5]), call(['get_car', { id: 106 }]), say('Дизель.')); // видачу, яку користувач уже бачить, не повторюємо
  assert.deepEqual(ids(await chat.send('Меня интересует та, что в Харькове')), [106]);
  assert.equal((await errors()).at(-1), 'search_not_asked');
  assert.match(state(), /4\. id=106 BMW X5, 2011 — \$13 900, .*Харків/);
  // Такого авто у видачі немає. Перевірка просить викликати інструмент, тож той самий пошук уже дозволено.
  const absent = say('Немає BMW X5 у Полтаві.');
  llm.script(call(['search_cars', X5]), absent, call(['search_cars', X5]), absent);
  assert.match((await chat.send('Розкажи про ту, що в Полтаві')).body.message.text, /^Немає BMW X5 у Полтаві\.\n\n1\. BMW X5/);
  assert.deepEqual((await errors()).slice(-2), ['search_not_asked', undefined]);
});

test('«яка найдешевша?» після неповного списку: модель знає, що бачить лише його частину', async () => {
  const chat = await app.newChat();
  const state = () => llm.requests[0].messages[0].content;
  llm.script(call(['search_cars', { price_to: 20000 }]), say('Ось перші.'));
  await chat.send('Покажи авто до 20 тисяч');
  llm.script(call(['search_cars', { sort: 'cheapest' }]), say('Ось вони.'));
  assert.equal(ids(await chat.send('Покажи ту, що найдешевша'))[0], 139); // її не було серед показаних
  assert.match(state(), /Це лише частина знайденого.*sort="cheapest"/);
  assert.doesNotMatch(state(), /серед показаних/); // найдешевша з показаних — ще не найдешевша
  // Модель не послухалася й відкриває найдешевшу з показаних. Код не дає, доки вона не пошукає серед усіх.
  const other = await app.newChat();
  llm.script(call(['search_cars', { brand: 'Toyota' }]), say('Ось перші.'));
  const first = ids(await other.send('Знайди Toyota'));
  llm.script(call(['get_car', { position: 2 }]), say('Найдешевша — Toyota Corolla.'), call(['search_cars', { sort: 'cheapest' }]), call(['get_car', { id: 118 }]), say('Вона з Полтави.'));
  assert.deepEqual([first.includes(118), ids(await other.send('А яка найдешевша?'))[0]], [false, 118]);
  const outcomes = async (dialog) => (await dialog.steps()).filter((s) => s.type !== 'llm').map((s) => s.output.error?.code ?? s.name);
  assert.deepEqual(await outcomes(other), ['search_cars', 'sort_needed', 'search_needed', 'search_cars', 'get_car']);
  assert.match((await other.steps()).find((s) => s.output.error?.code === 'sort_needed').output.error.message, /sort="cheapest"/);
  // Авто, яке користувач назвав номером, відкриваємо одразу.
  const compared = await app.newChat();
  llm.script(call(['search_cars', { brand: 'Toyota' }]), say('Ось перші.'));
  await compared.send('Знайди Toyota');
  llm.script(call(['get_car', { position: 1 }], ['get_car', { position: 2 }]), call(['search_cars', { sort: 'cheapest' }]), call(['get_car', { id: 118 }]), say('Ось вони.'));
  await compared.send('Порівняй перший з найдешевшою');
  assert.deepEqual(await outcomes(compared), ['search_cars', 'get_car', 'sort_needed', 'search_cars', 'get_car']);
  llm.script(say('Яке саме авто?'));
  await chat.send('А яка там коробка?');
  assert.doesNotMatch(state(), /частина знайденого/);

  llm.script(call(['search_cars', { ...X5, clear_filters: ['all'] }]), say('Є чотири.'));
  await chat.send('Почнімо заново: BMW X5 до 20 тисяч');
  llm.script(say('Яке саме авто?'));
  await chat.send('А яка найновіша?');
  assert.doesNotMatch(state(), /частина знайденого/); // чотири авто — це все, що знайдено
  assert.match(state(), /^Перше в порядку newest серед показаних: id=102 BMW X5 \(F15\), 2014$/m);
  llm.script(say('Яке саме авто?'));
  await chat.send('Порівняй перший з найдешевшою Audi A6');
  assert.doesNotMatch(state(), /серед показаних/); // Audi серед показаних немає
});

test('«запиши мене на найдешевшу» після неповного списку: заявка лише на найдешевшу з усіх', async () => {
  const outcomes = async (dialog) => (await dialog.steps()).filter((s) => s.type !== 'llm').map((s) => s.output.error?.code ?? s.name).slice(1);
  const open = async () => {
    const chat = await app.newChat();
    llm.script(call(['search_cars', { price_to: 20000 }]), say('Ось перші.'));
    await chat.send('Покажи авто до 20 тисяч');
    return chat;
  };
  // Модель записує на найдешевшу з п'яти показаних.
  const chat = await open();
  const phone = '0501234567';
  llm.script(call(['create_viewing_request', { position: 2, phone }]), call(['search_cars', { sort: 'cheapest' }]), call(['create_viewing_request', { car_id: 139, phone }]));
  const asked = await chat.send(`Запиши мене на найдешевшу, ${phone}`);
  assert.match(asked.body.message.text, /Авто: Ford Focus, 2016, \$8 900 \(id 139\)/);
  assert.deepEqual(await outcomes(chat), ['sort_needed', 'search_cars', 'create_viewing_request']);

  // Модель одразу питає телефон. Просимо спершу пошукати, щоб далі йшлося про правильне авто.
  const other = await open();
  llm.script(say('Вкажіть, будь ласка, телефон.'), call(['search_cars', { sort: 'cheapest' }]), say('Вкажіть, будь ласка, телефон.'));
  const answer = await other.send('Запиши мене на найдешевшу');
  assert.deepEqual([ids(answer)[0], answer.body.message.text.startsWith('Вкажіть, будь ласка, телефон.')], [139, true]);
  assert.deepEqual(await outcomes(other), ['search_needed', 'search_cars']);
  assert.match((await other.steps()).find((s) => s.name === 'search_needed').output.message, /sort="cheapest"/);

  // Показано все. Яке авто найдешевше, код знає, навіть якщо модель його не назвала: телефон прийде вже наступним повідомленням.
  const full = await app.newChat();
  llm.script(call(['search_cars', X5]), say('Є чотири.'));
  await full.send('Знайди BMW X5 до 20 тисяч');
  llm.script(say('Вкажіть, будь ласка, телефон.'));
  await full.send('Запиши мене на найдешевшу');
  llm.script(call(['create_viewing_request', { car_id: 106, phone }]));
  await full.send(phone);
  assert.match(llm.requests[0].messages[0].content, /^Щойно йшлося про: id=106 BMW X5, 2011$/m);

  // Не послухалася і вдруге: не сперечаємося.
  const third = await open();
  llm.script(say('Вкажіть, будь ласка, телефон.'), say('Вкажіть, будь ласка, номер телефону.'));
  assert.equal((await third.send('Запиши мене на найдешевшу')).body.message.text, 'Вкажіть, будь ласка, номер телефону.');

  // Відмова get_car — не результат пошуку.
  const denied = await open();
  llm.script(call(['get_car', { position: 2 }]), say('Вкажіть, будь ласка, телефон.'), say('Нічого не знайдено.'));
  assert.match((await denied.send('Запиши мене на найдешевшу')).body.message.text, /^Не вдалося підтвердити/);

  // Зауваження на останньому кроці: виправитися вже ніколи, але порожньої відповіді не буде.
  const last = await open();
  llm.script(...Array(5).fill(call(['get_car', { position: 2 }])), say('Вкажіть, будь ласка, телефон.'));
  assert.match((await last.send('Запиши мене на найдешевшу')).body.message.text, /^Не вдалося підтвердити/);
});

test('«дай щось дешевше»: межу рахує код, а не модель', async () => {
  const chat = await app.newChat();
  const limitAfter = async (text, price_to) => {
    llm.script(call(['search_cars', { price_to }]), say('Ось що є.'));
    return (await chat.send(text)).body.filters.price_to;
  };
  await limitAfter('Авто до 20 тисяч', 20000); // найдешевше з показаних — $12 700
  assert.equal(await limitAfter('Дай щось дешевше', 12700), 12699);
  assert.equal(await limitAfter('Є дешевше за перший?', 11000), 11000); // назвали авто: рахує модель
});

test('слова схожі на вказівку, а потрібен новий пошук', async () => {
  const chat = await app.newChat();
  const filtersAfter = async (text, args) => {
    llm.script(call(['search_cars', args]), say('Ось що є.'));
    return (await chat.send(text)).body.filters;
  };
  assert.deepEqual(await filtersAfter('Де та машина, що за 15 тисяч?', { price_to: 15000 }), { price_to: 15000 }); // видачі ще не було
  await filtersAfter('Почнімо заново: BMW X5 до 20 тисяч', { ...X5, clear_filters: ['all'] });
  assert.deepEqual(await filtersAfter('Ту за 20к не хочу, покажи дешевші', { price_to: 19799 }), { brand: 'bmw', model: 'x5', price_to: 19799 });
  assert.deepEqual(await filtersAfter('Ту саму модель, але за 15 тисяч', { price_to: 15000 }), { brand: 'bmw', model: 'x5', price_to: 15000 });
  // Авто за ціною є, але просять і нове: шукаємо й показуємо обидва. Сама ціна «за 14 тисяч» межею не стає.
  llm.script(call(['search_cars', { brand: 'Audi', model: 'A6', price_to: 14000 }]), say('Ось вони.'));
  const both = await chat.send('Порівняй ту, що за 14 тисяч, з Audi A6');
  assert.deepEqual([both.body.filters, ids(both).at(-1)], [{ brand: 'audi', model: 'a6', price_to: 15000 }, 106]);
  assert.deepEqual(await filtersAfter('А та BMW X5, що за 20 тисяч?', { brand: 'BMW', model: 'X5', price_to: 20000 }), { brand: 'bmw', model: 'x5', price_to: 20000 }); // такої у видачі вже немає

  // Авто не вибрали, або серед показаних його може й не бути: повторити пошук можна.
  for (const [dialog, text, args] of [[chat, 'А є щось у Дніпрі?', X5], [chat, 'Покажи ту, що найдешевша', X5], [await app.newChat(), 'Де та машина, що в Одесі?', {}]]) {
    llm.script(call(['search_cars', args]), say('Ось вони.'));
    await dialog.send(text);
    assert.equal((await dialog.steps()).findLast((s) => s.name === 'search_cars').output.error, undefined, text);
  }

  // «Покажи ще» та інший порядок — теж пошук, хоча фільтри ті самі.
  const all = await app.newChat();
  llm.script(call(['search_cars', { price_to: 20000 }]), say('Ось перші.'));
  await all.send('Авто до 20 тисяч');
  llm.script(call(['search_cars', { show_more: true }]), say('Ось ще.'));
  assert.equal(ids(await all.send('Розкажи про ту, що за 12700, і покажи ще')).length, 6);
  llm.script(call(['search_cars', { sort: 'cheapest' }]), say('Ось вони.'));
  const compared = ids(await all.send('Порівняй ту, що за 13600, з найдешевшою'));
  assert.deepEqual([compared[0], compared.at(-1)], [139, 121]);
});

test('авто знайдено, а модель каже, що їх немає: перепитуємо один раз', async () => {
  const audi = call(['search_cars', { brand: 'Audi', model: 'A6', price_to: 15000 }]);
  for (const text of ['Немає Audi A6 за бюджетом до 15 тис. USD.', 'Нічого не знайдено. Чи можна послабити бюджет?', 'Немає авто за цією ціною.', 'Наразі не знайшлося таких.']) {
    const chat = await app.newChat();
    llm.script(audi, say(text), say('Ось дві Audi A6.'));
    const res = await chat.send('Audi A6 до 15 тисяч');
    assert.match(res.body.message.text, /^Ось дві Audi A6\.\n\n1\. Audi A6/, text);
    assert.match(llm.requests.at(-1).messages.at(-1).content, /знайшов авто \(2\)/);
  }
  // Коробки серед фільтрів немає, тож це може бути правдою: удруге приймаємо.
  const chat = await app.newChat();
  llm.script(audi, say('Немає Audi A6 на механіці.'), say('Немає Audi A6 на механіці.'));
  assert.match((await chat.send('Audi A6 на механіці до 15 тисяч')).body.message.text, /^Немає Audi A6 на механіці\.\n\n1\. /);
  // А без знайдених авто перепитувати нема про що.
  llm.script(call(['search_cars', { brand: 'Porsche', clear_filters: ['all'] }]), say('Немає Porsche.'));
  assert.match((await chat.send('Почнімо заново: Porsche')).body.message.text, /^За цими умовами нічого не знайдено/);
  assert.equal(llm.requests.length, 2);
});

test('виклик не виконався, а модель каже «нічого не знайдено»: це неправда, перепитуємо', async () => {
  for (const broken of [['find_cars', X5], ['search_cars', { price_to: 'багато' }]]) {
    const chat = await app.newChat();
    llm.script(call(broken), say('Нічого не знайдено за заданими параметрами.'), call(['search_cars', X5]), say('Є чотири BMW X5.'));
    assert.deepEqual(ids(await chat.send('Знайди BMW X5 до 20 тисяч')), [102, 101, 103, 106]);
    assert.match(llm.requests[2].messages.at(-1).content, /Спершу виклич інструмент/);
  }
  const chat = await chatWithResults();
  llm.script(call(['get_car', { position: 7 }]), say('Сьомого авто не знайдено: у видачі їх чотири.')); // а тут перевірка справді була
  assert.match((await chat.send('Покажи сьомий')).body.message.text, /^Сьомого авто не знайдено/);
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
  const steps = await chat.steps();
  assert.equal(errorsOf(steps).length, 5);
  assert.deepEqual(steps[1].output, { ignored: 45 }); // решту видно в трейсі
});

test('сміття від моделі не стає помилкою 500', async () => {
  const garbage = [
    say(''), say(null), say(42), {}, { tool_calls: 'x' }, { content: { a: 1 } },
    say('<tool_call>{"name": "search_cars"}</tool_call>'), say('<think>думаю'), say('[search_cars(brand="BMW", price_to=20000)]'),
    say('```json\n{"brand": "BMW"}\n```'), say([{ text: { toString: 1 } }]),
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
  // Одне сміття модель може виправити. Навіть після порожньої відповіді їй кажуть, що не так: на той самий запит вона відповіла б так само.
  const chat = await app.newChat();
  for (const bad of [say(''), () => { throw new MalformedResponse('не JSON'); }, say('<tool_call>{"name": "search_cars"}</tool_call>')]) {
    llm.script(bad, say('Яке авто шукаєте?'));
    assert.equal((await chat.send('asdf 123')).body.message.text, 'Яке авто шукаєте?');
    const [answer, hint] = llm.requests[1].messages.slice(-2);
    assert.deepEqual([answer.role, hint.role], ['assistant', 'user']);
    assert.ok(answer.content); // порожній текст приймають не всі провайдери
    assert.match(hint.content, /^\[Перевірка системи\].*[Вв]иклич потрібний інструмент або/);
  }
  // Дивні виклики теж не ламають хід.
  llm.script({ tool_calls: [null, {}, { id: { toString: 1 }, function: { name: 'get_car', arguments: { id: 101 } } }] }, say('Ось авто.'));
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
  assert.match((await chat.send('Скільки коштує?')).body.message.text, /^Не вдалося підтвердити/);

  llm.script(call(['get_car', { position: 2 }]), say('Так, пробіг 90 000 км.'), say('Ні, у нього 214 000 км.'));
  assert.match((await chat.send('Правда, що в другого пробіг 90 000 км?')).body.message.text, /^Ні, у нього 214 000 км/);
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

test('відповідь по пам\'яті: ціни, роки, пробіги й результати пошуку приймаємо лише від інструментів цього ходу', async () => {
  const chat = await chatWithResults();
  llm.script(say('Найдешевший — BMW X5 за $13 900.'), call(['get_car', { position: 4 }]), say('Найдешевший — за $13 900.'));
  const res = await chat.send('Який найдешевший?');
  assert.deepEqual(ids(res), [106]); // cars відповідає тексту
  // Поруч зі списком cars — лише цей список, навіть якщо модель згадала інше авто.
  const next = await chatWithResults();
  llm.script(call(['search_cars', { brand: 'Audi', model: 'A6' }]), say('Замість BMW X5 (id 102) ось Audi A6.'));
  assert.deepEqual(ids(await next.send('А тепер Audi A6')), [109, 111, 108, 110]);
  llm.script(say('Найновіший — BMW X5 (F15) 2014 року.'), call(['get_car', { position: 1 }]), say('Найновіший — 2014 року.'));
  assert.deepEqual(ids(await chat.send('А який найновіший?')), [102]);
  llm.script(say('Нічого не знайдено.'), call(['search_cars', { price_to: 13899 }]), say('Дешевших немає.'));
  assert.equal((await chat.send('Дай дешевше')).body.filters.price_to, 13899);
  llm.script(say('В оголошеннях місто не вказано.'), call(['get_car', { position: 1 }]), say('Перший продається у Львові.'));
  assert.deepEqual(ids(await chat.send('У якому місті перший?')), [102]);
  llm.script(say('Другий BMW X5 продається у Львові.'), call(['get_car', { position: 2 }]), say('Він у Києві.')); // так помилилася gpt-oss-20b
  assert.deepEqual(ids(await chat.send('А другий де?')), [101]);
  llm.script(say('У третьому — Одеса.'), call(['get_car', { position: 3 }]), say('Він в Одесі.'));
  assert.deepEqual(ids(await chat.send('А третій?')), [103]);
  llm.script(say('Графік роботи в оголошеннях не вказано.')); // а це правда: таких даних у нас немає
  assert.match((await chat.send('А в неділю працюєте?')).body.message.text, /^Графік роботи/);
  llm.script(say('Можу показати й Audi.'), say('Можу показати й Audi.')); // фактів тут немає, тому вдруге приймаємо
  assert.equal((await chat.send('Що ще вмієш?')).body.message.text, 'Можу показати й Audi.');
  assert.equal(llm.left, 0); // але спершу перепитали: назвати марку без інструмента — найчастіше здогад
  llm.script(say('Ваш бюджет до $13 899, а яка марка?')); // фільтри повторювати можна
  assert.match((await chat.send('Який у мене бюджет?')).body.message.text, /^Ваш бюджет/);
});

test('загальне запитання про модель не змінює пошук', async () => {
  const chat = await chatWithResults();
  llm.script(call(['get_model_summary', { brand: 'Toyota', model: 'Camry' }]), say('Є два двигуни:\n| бензин | 2.5 |\n| гібрид | 2.5 |'));
  const res = await chat.send('Які двигуни бувають у Toyota Camry?');
  assert.equal(res.body.message.text, `Що є в наших оголошеннях:
• Toyota Camry, бензин 2.5 л — оголошень: 3, рік 2012–2020, ціна $11 200–$25 800
• Toyota Camry, гібрид 2.5 л — оголошень: 1, рік 2018, ціна $21 500`); // таблицю модель намалювала сама, факти друкує код
  assert.deepEqual([ids(res), res.body.filters], [[], { brand: 'bmw', model: 'x5', price_to: 20000 }]);
  const { output } = (await chat.steps()).at(-2);
  assert.deepEqual(output.variants.map((v) => [v.fuel, v.engine_l, v.listings]), [['petrol', 2.5, 3], ['hybrid', 2.5, 1]]);
  llm.script(call(['get_model_summary', { brand: 'Шкода', model: 'Fabia' }]), say('Fabia немає, є Octavia і Superb.')); // модель бачить, що марка є
  await chat.send('А що скажеш про Шкоду?');
  assert.match(llm.requests[0].messages.at(-2).content, /^Що є в наших оголошеннях:\n• Toyota Camry/); // своїх слів у моделі не лишилося, в історії факти
  assert.match((await chat.steps()).at(-2).error, /^no_listings: Моделі Fabia серед оголошень Skoda немає\. Є: Octavia, Superb/);
});

test('символи, які не зберігає PostgreSQL, не стають помилкою 500', async () => {
  const chat = await app.newChat();
  llm.script(call(['search_cars', '{"brand": "BM\\u0000W\\ud800"}']), say('Нічого.'));
  assert.equal((await chat.send('шукай \u0000 \ud800 BMW')).status, 200);
});

test('трейс: модель, вхід, вихід, токени, тривалість, помилка — у порядку виконання', async () => {
  const chat = await app.newChat();
  llm.script(call(['search_cars', { price_to: 'багато' }]), say('Який у вас бюджет?'));
  const res = await chat.send('Знайди щось');
  const steps = await chat.steps();
  assert.deepEqual(steps.map((s) => s.type), ['llm', 'tool', 'llm']);
  assert.deepEqual(steps[0].tokens, { prompt: 100, completion: 10 });
  assert.equal(steps[0].model, 'fake');
  assert.equal(steps[0].input.messages.at(-1).content, 'Знайди щось');
  assert.ok(steps[0].input.tools.some((t) => t.function.name === 'search_cars')); // вхід повний: разом з описом інструментів
  assert.equal(steps[0].output.tool_calls[0].function.name, 'search_cars');
  assert.deepEqual([steps[1].name, steps[1].input], ['search_cars', '{"price_to":"багато"}']);
  assert.match(steps[1].error, /^invalid_arguments: price_to/);
  for (const step of steps) assert.ok(Number.isInteger(step.duration_ms));
  assert.deepEqual([...new Set(steps.map((s) => s.message_id))], [res.body.message.id]); // від відповіді до її кроків
});

test('трейс: крок, на якому впав код, теж видно', async (t) => {
  t.mock.method(console, 'error', () => {});
  const chat = await app.newChat();
  llm.script(async () => {
    await db.pool.query('ALTER TABLE cars RENAME TO cars_gone');
    return call(['search_cars', { brand: 'BMW' }]);
  });
  const res = await chat.send('Знайди BMW');
  await db.pool.query('ALTER TABLE cars_gone RENAME TO cars');
  assert.equal(res.status, 500);
  const step = (await chat.steps()).at(-1);
  assert.deepEqual([step.type, step.name], ['tool', 'search_cars']);
  assert.match(step.error, /cars/);
});
