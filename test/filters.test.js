import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeFilters } from '../src/filters.js';

const merge = (current, changes, clear) => mergeFilters(current, changes, clear).filters;
const x5 = { brand: 'bmw', model: 'x5', price_to: 20000 };

test('X5 до 20000 → Audi A6 → бюджет 15000', () => {
  const first = merge({}, { brand: 'BMW', model: 'X5', price_to: 20000 });
  assert.deepEqual(first, x5);
  const second = merge(first, { brand: 'Audi', model: 'A6' });
  assert.deepEqual(second, { brand: 'audi', model: 'a6', price_to: 20000 });
  assert.deepEqual(merge(second, { price_to: 15000 }), { brand: 'audi', model: 'a6', price_to: 15000 });
});

test('рік зберігається, коли змінюється модель', () => {
  assert.deepEqual(merge({ ...x5, year_from: 2015 }, { brand: 'Audi', model: 'A6' }), {
    brand: 'audi', model: 'a6', year_from: 2015, price_to: 20000,
  });
});

test('нова марка без моделі скидає стару модель, та сама марка — ні', () => {
  assert.deepEqual(merge(x5, { brand: 'Audi' }), { brand: 'audi', price_to: 20000 });
  assert.deepEqual(merge(x5, { brand: 'БМВ' }), x5);
  assert.deepEqual(merge(x5, { model: '()' }), x5); // від назви нічого не лишилося
});

test('скасування фільтра', () => {
  assert.deepEqual(merge(x5, {}, ['price_to']), { brand: 'bmw', model: 'x5' });
  assert.deepEqual(merge(x5, {}, ['brand']), { price_to: 20000 }); // модель зникає разом із маркою
  assert.deepEqual(merge(x5, {}, ['all']), {});
  assert.deepEqual(merge(x5, { brand: 'Toyota' }, ['all']), { brand: 'toyota' });
  assert.deepEqual(merge(x5, { price_to: 9000 }, ['price_to']), { ...x5, price_to: 9000 }); // нове значення важливіше
  // gpt-oss-20b разом зі скасуванням повторює старе значення
  assert.deepEqual(merge({ ...x5, fuel: 'diesel' }, { brand: 'BMW', fuel: 'diesel' }, ['fuel']), x5);
  assert.deepEqual(merge(x5, { brand: 'BMW' }, ['all']), { brand: 'bmw' }); // «почнімо заново, BMW»
});

test('нова межа скидає стару, якщо вони суперечать', () => {
  const { filters, notes } = mergeFilters({ price_from: 10000, price_to: 20000 }, { price_to: 8000 });
  assert.deepEqual(filters, { price_to: 8000 });
  assert.match(notes[0], /price_from=10000 скинуто/);
  assert.deepEqual(merge({ year_to: 2014 }, { year_from: 2018 }), { year_from: 2018 });
  assert.throws(() => merge({}, { price_from: 9000, price_to: 5000 }), /price_from більше за price_to/);
});

test('вихідний стан не змінюється', () => {
  const current = { ...x5 };
  merge(current, { brand: 'Audi' }, ['price_to']);
  assert.deepEqual(current, x5);
});
