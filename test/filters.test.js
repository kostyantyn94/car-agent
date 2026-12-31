import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cancelledByUser, mergeFilters, notAsked } from '../src/filters.js';

const merge = (current, changes, clear) => mergeFilters(current, changes, clear).filters;
const x5 = { brand: 'bmw', model: 'x5', price_to: 20000 };

test('X5 до 20000 → Audi A6 → бюджет 15000', () => {
  const first = merge({}, { brand: 'BMW', model: 'X5', price_to: 20000 });
  assert.deepEqual(first, x5);
  const second = merge(first, { brand: 'Audi', model: 'A6' });
  assert.deepEqual(second, { brand: 'audi', model: 'a6', price_to: 20000 });
  assert.deepEqual(merge(second, { price_to: 15000 }), { brand: 'audi', model: 'a6', price_to: 15000 });
});

const ignored = (userText, changes, earlier = 'Знайди BMW X5 до 20 тисяч') => notAsked(changes, x5, { userText, userTexts: [earlier, userText] });

test('повідомлення не про межі їх не змінює, що б не передала модель', () => {
  for (const [text, brand, model] of [
    ['А тепер Audi A6', 'Audi', 'A6'], ['Покажи Mazda CX-5', 'Mazda'], ['Який з них найдешевший?'], ['У яких містах вони продаються?'], ['Тоді що порадиш?'], ['А дизельні є?'],
    ['Давай тепер Audi A6', 'Audi', 'A6'], ['Ок, покажи Audi A6', 'Audi', 'A6'], ['Добре, а шкода октавія?', 'Skoda', 'Octavia'], // не згода, а новий запит
    ['Покажи знову Audi A6', 'Audi', 'A6'], ['Що є сьогодні?'], ['Наступний крок?'], ['Audi A6 у центрі Києва', 'Audi', 'A6'], ['Оціни Audi A6', 'Audi', 'A6'], // «знову», а не «нове»
    ['А тепер Mazda 6', 'Mazda', '6'], ['Tesla Model 3', 'Tesla', 'Model 3'], ['Порше 911', 'Porsche', '911'], ['Mercedes C 200', 'Mercedes', 'C200'], // число в назві
    ['Порівняй 1 і 3'], ['Audi A6 2.0 дизель', 'Audi', 'A6'], ['Запиши на Audi A6, мій номер 0501234567', 'Audi', 'A6'],
  ]) {
    const changes = { ...(brand && { brand }), ...(model && { model }), fuel: 'diesel' };
    assert.deepEqual(ignored(text, { ...changes, price_to: 13899, year_from: 2012 }), ['year_from', 'price_to'], text);
    assert.deepEqual(ignored(text, { ...changes, price_to: 20000 }), [], text); // повторила діюче значення
  }
});

test('межу, про яку йдеться, модель може визначити сама', () => {
  for (const text of [
    'Дай щось дешевше', 'Щось подешевше', 'Покажи недорогі', 'Это дорого', 'Збільш бюджет', 'Близько 14000', 'Audi A6 близько 14000', 'До 13,9 тис.', 'X5 до13899',
    'до чотирнадцяти тисяч', 'до пятнадцати тысяч', 'Не старше 10 років', 'Розшир пошук', 'Послаб умови', 'Підніми трохи',
    'Так, давай', 'Давайте', 'Окей', 'Ага', 'Хорошо', '+', // погодився на пропозицію агента
  ]) assert.deepEqual(ignored(text, { brand: 'Audi', model: 'A6', price_to: 13899 }), [], text);

  // Слово дозволяє змінити лише свою межу.
  const all = { price_to: 13899, year_from: 2012, mileage_to: 90000 };
  for (const [text, rejected] of [
    ['Дай щось дешевше', ['year_from', 'mileage_to']], ['Поновіше є?', ['price_to', 'mileage_to']], ['З меншим пробігом', ['year_from', 'price_to']],
    ['Новіше й дешевше', ['mileage_to']], ['Новий пошук: Audi A6', ['price_to', 'mileage_to']],
  ]) assert.deepEqual(ignored(text, all), rejected, text);

  // Суму назвали раніше.
  for (const earlier of ['Авто до 13 899 доларів', 'Маю 13.899$', 'до 13,899к']) assert.deepEqual(ignored('Audi A6', { price_to: 13899 }, earlier), [], earlier);
});

test('повідомлення про межі не повертає авто, від якого користувач уже пішов', () => {
  const rejected = (texts, changes, current = { brand: 'audi', model: 'a6' }) => notAsked(changes, current, { userText: texts.at(-1), userTexts: texts });
  const car = { brand: 'BMW', model: 'X5' };

  assert.deepEqual(rejected(['Знайди БМВ х5', 'А тепер Audi A6', 'Зроби бюджет до 15 тисяч'], car), ['brand', 'model']);
  assert.deepEqual(rejected(['X5', 'А тепер 520d', 'до 15 тисяч'], car, { brand: 'bmw', model: '520' }), ['brand', 'model']);
  assert.deepEqual(rejected(['BMW X5', 'Покажи всі BMW', 'до 15 тисяч'], car, { brand: 'bmw' }), ['brand', 'model']);
  for (const same of [{}, { brand: 'Audi' }, { model: 'A6' }]) assert.deepEqual(rejected(['Audi', 'А тепер A6', 'до 15 тисяч'], same), []); // нічого не змінила
  for (const texts of [
    ['BMW X5', 'А тепер Audi A6', 'А X5 до 15 тисяч є?'], // назвав зараз
    ['BMW X5', 'А тепер Audi A6', 'А BMW до 15 тисяч?'],
    ['Audi A6', 'Тепер BMW X5', 'До 15 тисяч'], // назвав останнім, але пошуку ще не було
    ['BMW X5', 'А тепер Audi A6', 'Так, до 15 тисяч'], // погодився на пропозицію
    ['BMW X5', 'А тепер Audi A6', 'Повернись до першого пошуку'],
    ['Audi A6', 'бєха до 15 тисяч'], // такого слова код не знає: довіряємо моделі
  ]) assert.deepEqual(rejected(texts, car), [], texts.at(-1));
  const octavia = { brand: 'Skoda', model: 'Octavia' };
  for (const text of ['А якщо октавію до 12 тисяч?', 'Шкоду до 12 тисяч']) assert.deepEqual(rejected(['Шкода Октавія', 'А тепер Audi A6', text], octavia), [], text);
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

test('пряме скасування словами користувача', () => {
  const price = ['price_from', 'price_to'];
  const year = ['year_from', 'year_to'];
  for (const [text, keys] of [
    ['Тепер ауді а6, пробіг до 200 тисяч, ціна будь-яка', price], ['Будь-яка ціна', price], ['бюджет не важливий', price],
    ['Бюджет: необмежений', price], ['прибери обмеження по ціні', price], ['Без обмежень за ціною', price], ['цена любая', price],
    ['рік випуску неважливий', year], ['будь-якого року', year], ['зніми фільтр за роком', year], ['скасуй рік', year],
    ['пробіг без різниці', ['mileage_to']], ['Прибери пробіг', ['mileage_to']], ['Пальне не має значення', ['fuel']], ['будь-яке паливо', ['fuel']],
    ['Марка не важлива, рік теж', ['brand']], ['будь-яка модель BMW', ['model']], ['ціна і рік будь-які', year],
    // нічого не скасовано
    ['до 20 тисяч', []], ['Ціна важлива', []], ['авто без пробігу по Україні', []], ['будь-який BMW до 20 тисяч', []], ['люблю модель X5', []],
    ['не важливо що, аби ціна до 15 тисяч', []], ['будь-яка, рік від 2015', []], ['прибери дорогі, ціна до 15 тисяч', []],
  ]) assert.deepEqual(cancelledByUser(text), keys, text);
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
