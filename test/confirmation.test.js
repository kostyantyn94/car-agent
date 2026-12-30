import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isConfirmation, isRefusal } from '../src/confirmation.js';

const pending = { car: { brand_key: 'bmw' }, phone: '+380501234567', position: 2, justAsked: true };
const confirmed = (text, changes) => isConfirmation(text, { ...pending, ...changes });

test('згода', () => {
  for (const text of [
    'Так, підтверджую', 'так', 'Так!', 'ок', '+', '👍', 'Все вірно, записуйте', 'Да, подтверждаю', 'Так, підтверджую другий',
    'Підтверджую, мій номер 050 123 45 67', 'Так, підтверджую, чекаю на дзвінок',
  ]) assert.equal(confirmed(text), true, text);
});

test('не згода: відмова, сумнів, запитання', () => {
  for (const text of ['Ні', 'не треба', 'Я ще не підтверджую', 'так, а яка там коробка?', 'Якщо підтверджую, що далі?', 'Скільки коштує?', 'покажи ще']) {
    assert.equal(confirmed(text), false, text);
  }
});

test('не згода: у повідомленні інше авто або інший телефон', () => {
  for (const text of ['Підтверджую, але краще третій', 'Підтверджую Audi A6', 'Так, мій номер 0671112233', 'Так, але на інший номер']) {
    assert.equal(confirmed(text), false, text);
  }
});

test('коротке «так» діє лише одразу після запитання, «підтверджую» — і пізніше', () => {
  assert.equal(confirmed('так', { justAsked: false }), false);
  assert.equal(confirmed('Так, підтверджую', { justAsked: false }), true);
});

test('відмова від заявки', () => {
  for (const text of ['Ні', 'ні, дякую', 'не треба', 'скасуй заявку', 'я передумала']) assert.equal(isRefusal(text), true, text);
  for (const text of ['не дорожче 15 тисяч', 'так', 'покажи ще']) assert.equal(isRefusal(text), false, text);
});
