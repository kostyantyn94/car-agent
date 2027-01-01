import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bestCars, bestSort, cancelledByUser, carsByPrice, cheaperLimit, choosesCar, isBestHidden, mayPointAtCar, mergeFilters, notAsked } from '../src/filters.js';

const merge = (current, changes, clear) => mergeFilters(current, changes, clear).filters;
const x5 = { brand: 'bmw', model: 'x5', price_to: 20000 };

test('X5 до 20000 → Audi A6 → бюджет 15000', () => {
  const first = merge({}, { brand: 'BMW', model: 'X5', price_to: 20000 });
  assert.deepEqual(first, x5);
  const second = merge(first, { brand: 'Audi', model: 'A6' });
  assert.deepEqual(second, { brand: 'audi', model: 'a6', price_to: 20000 });
  assert.deepEqual(merge(second, { price_to: 15000 }), { brand: 'audi', model: 'a6', price_to: 15000 });
});

const ignored = (userText, changes, { earlier = 'Знайди BMW X5 до 20 тисяч', question } = {}) =>
  notAsked(changes, [], x5, { userText, userTexts: [earlier, userText], question });

test('повідомлення не про межі їх не змінює, що б не передала модель', () => {
  for (const [text, brand, model] of [
    ['А тепер Audi A6', 'Audi', 'A6'], ['Покажи Mazda CX-5', 'Mazda'], ['Який з них найдешевший?'], ['У яких містах вони продаються?'], ['Тоді що порадиш?'], ['А дизельні є?'],
    ['Давай тепер Audi A6', 'Audi', 'A6'], ['Ок, покажи Audi A6', 'Audi', 'A6'], ['Добре, а шкода октавія?', 'Skoda', 'Octavia'], // не згода, а новий запит
    ['Покажи знову Audi A6', 'Audi', 'A6'], ['Що є сьогодні?'], ['Наступний крок?'], ['Audi A6 у центрі Києва', 'Audi', 'A6'], ['Оціни Audi A6', 'Audi', 'A6'], // «знову», а не «нове»
    ['А тепер Mazda 6', 'Mazda', '6'], ['Tesla Model 3', 'Tesla', 'Model 3'], ['Порше 911', 'Porsche', '911'], ['Mercedes C 200', 'Mercedes', 'C200'], // число в назві
    ['Порівняй 1 і 3'], ['Audi A6 2.0 дизель', 'Audi', 'A6'], ['Запиши на Audi A6, мій номер 0501234567', 'Audi', 'A6'],
    ['Так'], ['Ок'], ['Добре, а в якому місті?'], ['Хочу подивитись наживо'], ['Какой самый дешевый?'], ['Покажи більше варіантів'],
  ]) {
    const changes = { ...(brand && { brand }), ...(model && { model }), fuel: 'diesel' };
    assert.deepEqual(ignored(text, { ...changes, price_to: 13899, year_from: 2012 }), ['year_from', 'price_to'], text);
    assert.deepEqual(ignored(text, { ...changes, price_to: 20000 }), [], text); // повторила діюче значення
  }
});

test('межу, про яку йдеться, модель може визначити сама', () => {
  for (const text of [
    'Дай щось дешевше', 'Щось подешевше', 'Покажи недорогі', 'Это дорого', 'Збільш бюджет', 'Близько 14000', 'Audi A6 близько 14000', 'До 13,9 тис.', 'X5 до13899',
    'до чотирнадцяти тисяч', 'до пятнадцати тысяч', 'Не старше 10 років', 'Розшир пошук', 'Послаб умови', 'Підніми трохи', 'Трохи більше можна',
    'Можу додати ще 2000', 'Можу трохи більше, але тільки дизель', 'До мільйона гривень', 'до 1 млн грн', 'до 9к', 'десь 9 тис', 'Задорого для мене', 'Забагато', 'Можу доплатити', 'Расширь поиск', 'Увеличь немного',
  ]) assert.deepEqual(ignored(text, { brand: 'Audi', model: 'A6', price_to: 13899 }), [], text);

  // Слово дозволяє змінити лише свою межу.
  const all = { price_to: 13899, year_from: 2012, mileage_to: 90000 };
  for (const [text, rejected] of [
    ['Дай щось дешевше', ['year_from', 'mileage_to']], ['Поновіше є?', ['price_to', 'mileage_to']], ['З меншим пробігом', ['year_from', 'price_to']],
    ['Новіше й дешевше', ['mileage_to']], ['Новий пошук: Audi A6', ['price_to', 'mileage_to']],
    ['до 5 лет', ['price_to', 'mileage_to']], ['віком до 7 років', ['price_to', 'mileage_to']], ['А молодше є?', ['price_to', 'mileage_to']],
    ['Щоб менше накатано', ['year_from', 'price_to']], ['Кілометраж менший', ['year_from', 'price_to']], ['А з вікном на даху?', ['year_from', 'price_to', 'mileage_to']],
  ]) assert.deepEqual(ignored(text, all), rejected, text);

  // Рік у повідомленні — це рік, а не дозвіл змінити бюджет.
  for (const text of ['Audi A6 від 2013 року', 'А тепер Audi A6 2013', 'Audi A6 2013-2015']) assert.deepEqual(ignored(text, { ...all, brand: 'Audi', model: 'A6' }), ['price_to', 'mileage_to'], text);
  assert.deepEqual(ignored('Audi A6 2013 року, до 14', { ...all, brand: 'Audi', model: 'A6' }), []);

  // Суму назвали раніше.
  for (const earlier of ['Авто до 13 899 доларів', 'Авто до 13\u00a0899 доларів', 'Маю 13.899$', 'до 13,899к']) assert.deepEqual(ignored('Audi A6', { price_to: 13899 }, { earlier }), [], earlier);
  const now = { brand: 'bmw', model: '520', price_to: 20000 };
  assert.deepEqual(notAsked({ price_to: 13899 }, [], now, { userText: 'А де ці 520?', userTexts: ['А де ці 520?'] }), ['price_to']); // число з назви нинішнього авто
  assert.deepEqual(ignored('Audi A6', { price_to: 16100 }, { earlier: 'Авто до 16,1 тисяч' }), []); // 16.1 * 1000 = 16100.000000000002
});

test('умову, про яку не йшлося, модель не скасовує', () => {
  const current = { brand: 'bmw', model: 'x5', year_from: 2015, price_to: 20000, mileage_to: 150000, fuel: 'diesel' };
  const all = Object.keys(current);
  const kept = (userText, { clear = all, changes = {}, question } = {}) => notAsked(changes, clear, current, { userText, userTexts: ['BMW X5', userText], question });
  const audi = { changes: { brand: 'Audi', model: 'A6' } };

  // Так gpt-oss-20b прибрала бюджет у головному діалозі завдання.
  assert.deepEqual(kept('А тепер Audi A6', { ...audi, clear: ['brand', 'model', 'price_to'] }), ['price_to']);
  for (const text of ['А тепер Audi A6', 'Давай тепер Audi A6', 'Audi A6 за тих самих умов', 'Порівняй перший з найдешевшою Audi A6']) {
    assert.deepEqual(kept(text, audi), ['year_from', 'price_to', 'mileage_to', 'fuel'], text);
  }
  assert.deepEqual(kept('А тепер Audi A6', { changes: { ...audi.changes, price_to: 13899 }, clear: ['price_from', 'price_to'] }), ['price_to']); // price_from і не було
  assert.deepEqual(kept('Audi A6 до 15 тисяч', audi), ['year_from', 'price_to', 'mileage_to', 'fuel']); // нову суму модель передасть у price_to
  assert.deepEqual(kept('А тепер Audi A6', { changes: { ...audi.changes, price_to: 20000 }, clear: [] }), []); // повторила діючий бюджет: це не зміна
  assert.deepEqual(kept('Ок, покажи Audi A6', { ...audi, clear: ['price_to'], question: 'Прибрати обмеження за ціною?' }), ['price_to']); // відповідає не на запитання

  for (const [text, clear] of [
    ['Ціна вже не така важлива', ['price_to']], ['Старіші теж підійдуть', ['year_from']], ['Можна й бензин', ['fuel']], ['З більшим пробігом теж', ['mileage_to']],
    ['Розшир пошук', all], ['Послаб умови', all], ['Почнімо заново', all], ['Скинь фільтри', all], ['Прибери все', all], ['Забудь, новий пошук', all],
    ['Покажи всі авто', all], ['Начнём сначала', all], ['Що ще є?', ['brand', 'model']],
  ]) assert.deepEqual(kept(text, { clear }), [], text);
  // Іншого авто не назвав: скасування моделі довіряємо, бо сказати про це можна як завгодно.
  for (const text of ['Можеш прибрати обмеження?', 'Тоді прибрати останню умову', 'Вартість не важлива', 'Давай з початку', 'Покажи всі', 'Отмени все условия', 'Так']) {
    assert.deepEqual(kept(text, { clear: ['price_to'] }), [], text);
  }
  for (const [text, clear, refused] of [
    ['А тепер Audi A6, прибери обмеження по пробігу', ['price_to', 'mileage_to'], ['price_to']], ['Почнімо заново: Audi A6, бюджет не важливий', all, []],
    ['Тепер Audi A6, скинь пробіг', ['price_to', 'mileage_to'], ['price_to']], ['Забудь про BMW, покажи Audi A6', ['price_to'], ['price_to']],
    ['Скинь мені Audi A6', ['price_to'], ['price_to']], ['Скасуй це, краще Audi A6', ['price_to'], ['price_to']], ['Прибери BMW, давай Audi A6', ['price_to'], ['price_to']],
    ['Забудь про все, давай Audi A6', all, []], ['Забудь, що я казав. Audi A6', all, []], ['Скинь усі фільтри і покажи Audi A6', all, []],
  ]) assert.deepEqual(kept(text, { ...audi, clear }), refused, text);
  for (const text of ['Прибрати все й показати Audi A6', 'Відміни умови, цікавить Audi A6', 'Можешь убрать всё? Audi A6', 'Audi A6, вартість не важлива']) {
    assert.deepEqual(kept(text, { ...audi, clear: ['price_to'] }), [], text);
  }
});

test('«так» і «можна» читаємо разом із запитанням агента', () => {
  const all = { price_to: 24000, year_from: 2012, mileage_to: 90000 };
  for (const text of ['Так', 'Так, давай', 'Давайте', 'Окей', '+', 'Можна', 'Не проти', 'Валяй']) {
    assert.deepEqual(ignored(text, all, { question: 'Підняти бюджет до 24 тисяч?' }), ['year_from', 'mileage_to'], text);
    assert.deepEqual(ignored(text, all, { question: 'Показати авто до $24 000?' }), ['year_from', 'mileage_to'], text);
    assert.deepEqual(ignored(text, all, { question: 'Розширити пошук?' }), [], text);
    assert.deepEqual(ignored(text, all, { question: 'Показати ще?' }), ['year_from', 'price_to', 'mileage_to'], text);
  }
  // Назвав авто, отже відповідає не на запитання.
  assert.deepEqual(ignored('Ок, покажи Mazda 6', { brand: 'Mazda', model: '6', price_to: 24000 }, { question: 'Підняти бюджет?' }), ['price_to']);
});

test('модель не повертається до авто, від якого користувач уже пішов', () => {
  const rejected = (texts, changes, current = { brand: 'audi', model: 'a6' }, question) => notAsked(changes, [], current, { userText: texts.at(-1), userTexts: texts, question });
  const car = { brand: 'BMW', model: 'X5' };

  assert.deepEqual(rejected(['Знайди БМВ х5', 'А тепер Audi A6', 'Зроби бюджет до 15 тисяч'], car), ['brand', 'model']);
  assert.deepEqual(rejected(['X5', 'А тепер 520d', 'до 15 тисяч'], car, { brand: 'bmw', model: '520' }), ['brand', 'model']);
  assert.deepEqual(rejected(['BMW X5', 'Покажи всі BMW', 'до 15 тисяч'], car, { brand: 'bmw' }), ['brand', 'model']);
  for (const text of ['У яких містах вони продаються?', 'А дизельні є?', 'Покажи ще', 'Прибери обмеження по пробігу']) assert.deepEqual(rejected(['BMW X5', 'А тепер Audi A6', text], car), ['brand', 'model'], text);
  for (const same of [{}, { brand: 'Audi' }, { model: 'A6' }]) assert.deepEqual(rejected(['Audi', 'А тепер A6', 'до 15 тисяч'], same), []); // нічого не змінила
  for (const texts of [
    ['BMW X5', 'А тепер Audi A6', 'А X5 до 15 тисяч є?'], // назвав зараз
    ['BMW X5', 'А тепер Audi A6', 'А BMW до 15 тисяч?'],
    ['BMW X5', 'А тепер Audi A6', 'А беха до 15 є?'],
    ['BMW X5', 'А тепер Audi A6', 'х-5 до 15 тисяч'],
    ['Audi A6', 'Тепер BMW X5', 'До 15 тисяч'], // назвав останнім, але пошуку ще не було
    ['BMW X5', 'А тепер Audi A6', 'Повернись до першого пошуку, але до 15 тисяч'],
    ['BMW X5', 'А тепер Audi A6', 'Дорого, верни попередні'],
    ['BMW X5', 'А тепер Audi A6', 'Назад до попередньої, вона дешевша'],
    ['BMW X5', 'А тепер Audi A6', 'Ні, ті були кращі, покажи їх знову'],
    ['BMW X5', 'А тепер Audi A6', 'Покажи ще раз ті, що показував раніше'],
    ['BMW X5', 'А тепер Audi A6', 'Повертаємось до першої моделі'],
    ['BMW X5', 'А тепер Audi A6', 'Давай усе ж ті, що були спочатку'],
    ['BMW X5', 'А тепер Audi A6', 'Повтори, будь ласка'],
    ['BMW X5', 'А тепер Audi A6', 'Покажи перший список'],
    ['BMW X5', 'А тепер Audi A6', 'А покажи ті, що були раніше'],
    ['BMW X5', 'А тепер Audi A6', 'Покажи снова те машины'],
    ['BMW X5', 'А тепер Audi A6', 'Возвращаемся к той модели'],
    ['BMW X5', 'А тепер Audi A6', 'Нет, давай обратно те, первые'],
    ['BMW X5', 'А тепер Audi A6', 'А X 5 ще є?'],
    ['BMW X5', 'А тепер Audi A6', 'Прибери Audi'],
    ['Audi A6', 'бімер до 15 тисяч'], // такого слова код не знає: довіряємо моделі
  ]) assert.deepEqual(rejected(texts, car), [], texts.at(-1));
  assert.deepEqual(rejected(['BMW X5', 'А тепер Audi A6', 'Перша дорога, є дешевші?'], car), ['brand', 'model']); // перша в цій видачі
  const agreed = ['BMW X5', 'А тепер Audi A6', 'Так, до 15 тисяч'];
  assert.deepEqual(rejected(agreed, car, undefined, 'Повернутися до BMW X5?'), []); // авто назвав агент
  assert.deepEqual(rejected(agreed, car, undefined, 'Змінити бюджет?'), ['brand', 'model']);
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
  assert.deepEqual(merge(x5, {}, ['brand', 'model', 'price_to']), {});
  assert.deepEqual(merge(x5, { price_to: 9000 }, ['price_to']), { ...x5, price_to: 9000 }); // нове значення важливіше
  // gpt-oss-20b разом зі скасуванням повторює старе значення
  assert.deepEqual(merge({ ...x5, fuel: 'diesel' }, { brand: 'BMW', fuel: 'diesel' }, ['fuel']), x5);
});

test('вказівка на показане авто: «та, що десь за 15к» — не нова межа ціни', () => {
  const car = (id, brand, model, price_usd) => ({ id, brand, model, price_usd });
  const cars = [car(102, 'BMW', 'X5 (F15)', 19800), car(101, 'BMW', 'X5', 17900), car(103, 'BMW', 'X5', 15400), car(106, 'BMW', 'X5', 13900)];
  const ids = (text, list = cars) => carsByPrice(text, list).map(({ id }) => id);
  for (const [text, ...expected] of [
    ['мене більше цікавить машина бмв та що за 21к', 102], ['Мене більше цікавить та BMW, що десь за 15к', 103], ['та, що за 17900', 101], ['А розкажи про ту за 14 тисяч', 106],
    ['А той, що коштує 15400?', 103], ['ту X5, яка в Києві десь за 18 тисяч', 101], ['Запиши на огляд тієї, що за 15к', 103], ['Цікавить ця, що за 15к', 103],
    ['Меня интересует та, которая за $15 000', 103], ['та, що за 17,9 тис.', 101], ['ту за 17 900, мій номер 050 123 45 67', 101], ['ту за 15 400 0671234567', 103],
    ['та шо за 15к', 103], ['ту тачку за 15к покажи', 103], ['який пробіг у тієї за 15 400', 103], ['та, що по ціні 15400', 103],
    ['Порівняй ту за 14 тисяч і ту за 18 тисяч', 106, 101],
    ['Розкажи трохи більше про ту, що за 15к', 103], ['Порівняй ту, що за 15к, з найдешевшою Audi A6', 103],
  ]) assert.deepEqual([ids(text), mayPointAtCar(text)], [expected, true], text);

  // Ціна, якою вказали на авто, новою межею не стає. А число, назване окремо, стає.
  const ignored = (userText, changes) => notAsked(changes, [], { price_to: 20000 }, { userText, userTexts: ['до 20 тисяч', userText], lastCars: cars });
  for (const text of ['Розкажи про ту за 14 тисяч', 'та BMW, що за 14к', 'Цікавить та, що за 14 000$', 'ту, ціною 14 тис. дол.']) assert.deepEqual(ignored(text, { price_to: 14000, price_from: 13000 }), ['price_from', 'price_to'], text);
  for (const text of ['А до 14 тисяч є?', 'Ту саму модель, але за 14 тисяч', 'Порівняй ту, що за 15к, з авто до 14 тисяч']) assert.deepEqual(ignored(text, { price_to: 14000 }), [], text);

  // Список із різних марок: названа марка важливіша за ціну. А якщо ціна однакова, підходять обидва.
  const mixed = [car(121, 'Skoda', 'Octavia', 13600), car(135, 'Kia', 'Sportage', 16200), car(126, 'Volkswagen', 'Passat', 17900), car(101, 'BMW', 'X5', 17900), car(107, 'BMW', '520', 19200)];
  for (const [text, ...expected] of [
    ['та Шкода, що десь за 15к', 121], ['А та Kia, що десь за 17500?', 135], ['та BMW X5, що за 19к', 101], ['цікавить бмв, та що за 19к', 107], ['та, що за 17900', 126, 101],
    ['порівняй ту BMW за 18к і ту Kia за 17200', 101, 135], ['та Audi, що за 17к'],
  ]) assert.deepEqual(ids(text, mixed), expected, text);

  // Вказує на авто, але не ціною.
  for (const text of [
    'Розкажи про ту, що в Одесі', 'Давай по тій, що в Одесі', 'Меня интересует та, что в Харькове', 'Та, що десь 2012 року', 'та, що десь 14-го року', 'Та, що за 40 тисяч', 'Покажи ту, що до 15 тисяч',
    'Той, що проїхав десь 200 тисяч', 'Запиши мене на ту, по 0501234567', 'Запиши мене на ту. За 15 тисяч беру', 'Той дорогий, є щось за 15 тисяч?', 'Ту не хочу, покажи за 15 тисяч',
    'Розкажи про ту, що дорожча за 18к', 'А той дешевший за 15 тисяч?', 'та, що за 15 хвилин їзди від мене', 'та, що за 15 км від Києва',
    'ту за 20к не хочу, покажи дешевші', 'Та, що за 18к, задорога', // про ціну йдеться ще раз: це вже пошук
  ]) assert.deepEqual([ids(text), mayPointAtCar(text)], [[], true], text);

  // Новий пошук: слово «та» тут сполучник або йдеться про інші авто.
  for (const text of [
    'А до 15к є?', 'Покажи BMW за 15 тисяч', 'Дизель та автомат за 15 тисяч', 'BMW та Audi за 15 тисяч', 'Тоді до 30 тисяч', 'Потрібне авто для міста та щоб за 15 тисяч', 'Ні, тому що за 15 тисяч дорого',
    'Ту саму модель, але за 15 тисяч', 'Той же X5, але за 15 тисяч', 'Тот же X5, но за 15 тысяч', 'Є щось дешевше за ту, що за 15к?', 'А щось краще за ту за 15к?', 'Дешевше, ніж та, що за 15к', 'Ця дорога, є щось за 15 тисяч?',
    'Є дорожчі за ту, що за 15к?', 'У ту ціну, за 15к, є Audi?', 'А в тій ціні за 15к?', 'та давай за 15к', 'та є щось за 15 тисяч?', 'таку ж за 15к', 'ту ж саму за 15к',
  ]) assert.deepEqual([ids(text), mayPointAtCar(text)], [[], false], text);

  for (const text of ['Покажи ту, що найдешевша', 'Цікавить та, що з найменшим пробігом', 'Покажи ту, что самая дешевая']) assert.deepEqual([Boolean(bestSort(text)), mayPointAtCar(text)], [true, true], text);
  for (const text of ['Що там з київською?', 'А бензинова яка?', 'Запиши мене на львівську', 'Розкажи про BMW з Одеси', 'А є щось у Дніпрі?', 'Что там с киевской?', 'А винницкая?', 'А бензиновая какая?']) assert.deepEqual([Boolean(bestSort(text)), mayPointAtCar(text)], [false, true], text);
  for (const text of ['У яких містах вони продаються?', 'А дизельні є?', 'Дизель та автомат', 'А яка там коробка?', 'А скільки вона проїхала?', 'Порівняй перший і третій', 'BMW з пробігом до 150 тисяч', 'Дай, будь ласка, дизель', 'Есть с автоматической коробкой?']) assert.equal(mayPointAtCar(text), false, text);

  // Авто вибирають із показаних, нових умов немає.
  for (const text of ['Розкажи про ту, що в Одесі', 'Меня интересует та, что в Харькове', 'Цікавить та, що на автоматі']) assert.equal(choosesCar(text), true, text);
  for (const text of ['Покажи ту, що найдешевша', 'Розкажи про ту, що дорожча за 18к', 'Той, що 2012 року', 'BMW X5 у Києві', 'А є щось у Дніпрі?']) assert.equal(choosesCar(text), false, text);
});

test('«найдешевшої» серед показаних може не бути, а «дешевше» — це дешевше за всі показані', () => {
  for (const [text, sort] of [
    ['А яка найдорожча?', 'most_expensive'], ['Який самий дешевий?', 'cheapest'], ['А самая дешёвая?', 'cheapest'], ['За найнижчою ціною', 'cheapest'], ['Самая новая какая?', 'newest'], ['Есть с наименьшим пробегом?', 'lowest_mileage'],
    ['Мене найбільше цікавить друга'], ['Яка найкраща для родини?'], ['Я сам новий клієнт'], ['Дай щось дешевше'],
  ]) assert.equal(bestSort(text), sort, text);
  const isHidden = (userText, count, page, sort = 'newest') => isBestHidden({ userText, lastCars: Array(count).fill({}), lastSearch: count ? { page, sort } : null });
  for (const shown of [[5, 1], [1, 2], [5, 2, 'cheapest']]) assert.equal(isHidden('А яка найдешевша?', ...shown), true, String(shown));
  for (const shown of [[4, 1], [0], [5, 1, 'cheapest']]) assert.equal(isHidden('А яка найдешевша?', ...shown), false, String(shown)); // показано все або вона перша
  assert.deepEqual([isHidden('А яка найновіша?', 5, 1), isHidden('А яка найновіша?', 2, 2), isHidden('З найменшим пробігом?', 5, 1), isHidden('А яка там коробка?', 5, 1)], [false, true, true, false]);

  const shown = [
    { id: 1, brand: 'BMW', model: 'X5', year: 2014, price_usd: 19800, mileage_km: 187000 },
    { id: 2, brand: 'Skoda', model: 'Octavia', year: 2011, price_usd: 13900, mileage_km: null },
    { id: 3, brand: 'BMW', model: '320d', year: 2014, price_usd: 15400, mileage_km: 62000, mileage_claimed_km: 262000 }, // рахуємо гірший
  ];
  for (const [text, ...best] of [
    ['Запиши мене на найдешевшу', 2], ['Розкажи про найдорожчу', 1], ['А яка найновіша?', 1, 3], ['Та, що з найменшим пробігом', 1],
    ['А який найдешевший BMW?', 3], ['Порівняй перший з найдешевшою Audi A6'], ['А яка там коробка?'],
  ]) assert.deepEqual(bestCars({ userText: text, lastCars: shown, lastSearch: { page: 1, sort: 'newest' } }).map((car) => car.id), best, text);
  assert.deepEqual(bestCars({ userText: 'А яка найдешевша?', lastCars: shown, lastSearch: { page: 2, sort: 'newest' } }), []); // попередньої сторінки тут немає

  const cars = [{ price_usd: 19800 }, { price_usd: 13900 }, { price_usd: 15400 }];
  for (const text of ['Дай щось дешевше', 'А дешевші є?', 'Подешевле есть?', 'дешёвле', 'Трохи дешевше', 'А тепер Audi A6, тільки дешевше']) assert.equal(cheaperLimit(text, cars), 13899, text);
  for (const text of [
    'Є щось дешевше за ту, що за 15к?', 'Дешевше 9к', 'Дешевше 9000 є?', 'Дешевше, до двадцяти тисяч', 'Є дешевше за перший?', // з чим порівнюють, сказано в тексті
    'Який найдешевший?', 'Самый дешевый какой?', 'А тепер Audi A6',
  ]) assert.equal(cheaperLimit(text, cars), null, text);
  assert.equal(cheaperLimit('Дай щось дешевше', []), null);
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
    ['Ціна для мене не важлива', price], ['год вообще не важен', year], ['Пробіг взагалі не важливий', ['mileage_to']],
    // нічого не скасовано
    ['до 20 тисяч', []], ['Ціна важлива', []], ['авто без пробігу по Україні', []], ['будь-який BMW до 20 тисяч', []], ['люблю модель X5', []],
    ['не важливо що, аби ціна до 15 тисяч', []], ['будь-яка, рік від 2015', []], ['прибери дорогі, ціна до 15 тисяч', []],
    ['Якщо не важко ціну скажи', []], ['Можу приїхати в будь-яку годину', []], ['Будь-яка годиться', []],
    ['Мені підійде будь-який бюджетний варіант', []], ['Прибери бюджетні варіанти', []], ['Є якісь цінні поради? Будь-які цінні', []], ['Будь-який центральний район', []],
  ]) assert.deepEqual(cancelledByUser(text), keys, text);
});

test('нова межа скидає стару, якщо вони суперечать', () => {
  const { filters, notes } = mergeFilters({ price_from: 10000, price_to: 20000 }, { price_to: 8000 });
  assert.deepEqual(filters, { price_to: 8000 });
  assert.match(notes[0], /price_from=10000 скинуто/);
  assert.deepEqual(merge({ year_to: 2014 }, { year_from: 2018 }), { year_from: 2018 });
  assert.throws(() => merge({}, { price_from: 9000, price_to: 5000 }), /price_from більше за price_to/);
  for (const [current, changes] of [[{ price_from: 15000 }, { price_from: 5000, price_to: 9000 }], [{ price_to: 5000 }, { price_from: 9000, price_to: 15000 }]]) {
    assert.deepEqual(mergeFilters(current, changes), { filters: changes, notes: [] }); // названо обидві межі: стару не скинуто, а замінено
  }
});

test('вихідний стан не змінюється', () => {
  const current = { ...x5 };
  merge(current, { brand: 'Audi' }, ['price_to']);
  assert.deepEqual(current, x5);
});
