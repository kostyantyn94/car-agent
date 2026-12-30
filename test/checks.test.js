import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unknownAmounts } from '../src/answer.js';

const cars = [
  { price_usd: 17900, mileage_km: 214000 },
  { price_usd: 15400, mileage_km: 239000 },
];
const seen = [JSON.stringify(cars), '{"year":2013,"seller_description":"заміна ланцюга ГРМ на 160 тис."}', 'до 20 тисяч'];
const unknown = (text) => unknownAmounts(text, seen, cars);

test('числа з даних, округлення й різниці між показаними авто дозволено', () => {
  for (const text of [
    'BMW X5 2013 $17 900', '$17,900 або 17.900 $', '17,9 тис. доларів', 'близько $18 000', '214 тис. км', '239000км', '214 тисяч кілометрів',
    'до $20 000', 'дешевший на $2 500, пробіг більший на 25 000 км', 'ланцюг ГРМ замінено на 160 тис. км',
    'витрата 6 л/100 км', '2013 рік, 3.0 л, X5 214 000 км', 'id 101, позиція 2',
  ]) assert.deepEqual(unknown(text), [], text);
});

test('вигадані ціни й пробіги знаходимо в будь-якому записі', () => {
  for (const text of ['пробіг 90 000 км', '90 тис. км', '90 тисяч кілометрів', 'ціна $9 500', 'BMW X5 2013 $9 900', '25000 доларів', '750 000 грн']) {
    assert.equal(unknown(text).length, 1, text);
  }
});
