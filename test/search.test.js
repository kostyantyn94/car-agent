import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createCarRepository } from '../src/cars.js';
import { initDatabase } from '../src/db.js';
import { emptyAdvice } from '../src/render.js';
import { createTestDatabase } from './helpers.js';

let db;
let cars;
before(async () => {
  db = await createTestDatabase();
  cars = createCarRepository(db.pool);
});
after(() => db.close());

const search = async (filters, options = {}) => {
  const found = await cars.search(filters, { sort: 'newest', page: 1, ...options });
  return { ...found, ids: found.cars.map((car) => car.id) };
};

test('BMW X5 до 20000: знаходимо всі написання, продане авто не показуємо', async () => {
  const { ids, total } = await search({ brand: 'bmw', model: 'x5', price_to: 20000 });
  assert.deepEqual(ids, [102, 101, 103, 106]); // X5 (F15), X5, «БМВ Х5», X5; без проданого 104
  assert.equal(total, 4);
});

test('A6 знаходить і a6, і A6 Allroad, але не проданий 113', async () => {
  assert.deepEqual((await search({ brand: 'audi', model: 'a6', price_to: 20000 })).ids.sort(), [108, 109, 110, 111]);
  assert.deepEqual((await search({ brand: 'audi', model: 'a6 allroad' })).ids, [111]);
});

test('марки з різним написанням', async () => {
  assert.deepEqual((await search({ brand: 'volkswagen', model: 'passat' })).ids, [126, 125]); // VW і Volkswagen
  assert.deepEqual((await search({ brand: 'skoda', model: 'octavia' })).ids, [122, 121, 123]); // Škoda, Skoda, Шкода
  assert.deepEqual((await search({ brand: 'mercedes-benz', model: 'e220' })).ids, [129, 130]);
  assert.deepEqual((await search({ brand: 'honda', model: 'cr-v' })).ids, [132]);
});

test('жодне продане авто не потрапляє у видачу', async () => {
  const all = [];
  for (let page = 1; page <= 8; page += 1) all.push(...(await search({}, { page })).ids);
  assert.equal(all.length, 38);
  assert.equal(new Set(all).size, 38);
  assert.ok(!all.includes(104) && !all.includes(113));
});

test('mileage_to: авто без пробігу і з суперечливим пробігом не показуємо, але рахуємо', async () => {
  const audi = await search({ brand: 'audi', model: 'a6', mileage_to: 210000 });
  assert.deepEqual(audi.ids, [112, 109, 111]); // 108 має 221 тис., у 110 пробіг не вказано
  assert.equal(audi.uncertain, 1);

  const honda = await search({ brand: 'honda', mileage_to: 100000 }); // 62 тис. у полі, 162 тис. в описі
  assert.deepEqual([honda.ids, honda.uncertain], [[], 1]);
  assert.deepEqual((await search({ brand: 'honda', mileage_to: 170000 })).ids, [132]);
  assert.equal((await search({ brand: 'honda' })).uncertain, 0);
});

test('рік, пальне, діапазон цін і порядок', async () => {
  assert.deepEqual((await search({ fuel: 'electric' })).ids, [138, 137]);
  assert.deepEqual((await search({ brand: 'toyota', year_from: 2017, year_to: 2018 })).ids, [120, 115, 119]);
  const cheapest = await search({}, { sort: 'cheapest' });
  assert.deepEqual([cheapest.ids, cheapest.total], [[139, 123, 136, 127, 118], 38]);
  assert.equal((await search({ price_from: 30000 }, { sort: 'most_expensive' })).ids[0], 112);
});

test('порожня видача пояснює, яку умову послабити', async () => {
  const advice = async (filters) => emptyAdvice(filters, await cars.explainEmpty(filters));
  assert.equal(
    await advice({ brand: 'bmw', model: 'x5', year_from: 2015, price_to: 20000 }),
    'Скільки авто знайдеться, якщо прибрати одну умову: марка — 21, модель — 1, рік від — 4, ціна до — 1.',
  );
  assert.equal(await advice({ brand: 'porsche', model: '911', price_to: 5000 }), 'Марки Porsche серед оголошень немає. Найдешевше авто інших марок коштує $8 900. Щоб шукати серед них, напишіть «будь-яка марка».');
  assert.equal(await advice({ brand: 'bmw', model: 'x7' }), 'Моделі X7 серед оголошень BMW немає. Є: 520, X5, X5 (F15).');
  assert.equal(await advice({ fuel: 'electric', price_to: 5000, year_from: 2021 }), 'Щоб щось знайти, треба послабити кілька умов одразу.');
});

test('марку можна визначити за моделлю', async () => {
  assert.deepEqual(await cars.brandsOfModel('А6'), ['audi']);
  assert.deepEqual(await cars.brandsOfModel('911'), []);
});

test('повторний старт нічого не дублює і не повертає продане авто', async () => {
  await db.pool.query("UPDATE cars SET status = 'sold' WHERE id = 101");
  await Promise.all([initDatabase(db.pool), initDatabase(db.pool)]);
  const { rows } = await db.pool.query("SELECT count(*)::int AS n, count(*) FILTER (WHERE status = 'sold')::int AS sold FROM cars");
  assert.deepEqual(rows[0], { n: 40, sold: 3 });
});
