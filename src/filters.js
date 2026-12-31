import { startsWithYes } from './confirmation.js';
import { ToolError } from './errors.js';
import { brandKey, mentions, modelName, PHONE_LIKE } from './normalize.js';

export const FILTER_KEYS = ['brand', 'model', 'year_from', 'year_to', 'price_from', 'price_to', 'mileage_to', 'fuel'];

const RANGES = [['year_from', 'year_to'], ['price_from', 'price_to']];

// Пряме скасування словами: «ціна будь-яка», «бюджет не важливий», «прибери обмеження по пробігу».
// Модель інколи передає замість нього price_to: 0, а код не може знати, це скасування чи просто заповнене поле.
// Решту формулювань («покажи всі BMW») розуміє модель і передає clear_filters.
const FILTER_WORDS = [
  ['марк', ['brand']],
  ['модел', ['model']],
  ['рік|рок[уио]|год', ['year_from', 'year_to']],
  ['цін|цен|бюджет', ['price_from', 'price_to']],
  ['пробіг|пробег', ['mileage_to']],
  ['пальн|палив|топлив', ['fuel']],
];
const ANY = '(?:будь-як|люб(?:ий|а|е|і|ой|ая|ое|ые)(?!\\p{L})|не\\s?важ|не\\s?обмежен|без різниці|не має значення)\\p{L}*';
const LIMIT = '(?:обмежен|огранич|ліміт|фільтр|умов)\\p{L}*';
const REMOVE = `(?:(?:прибер|скасу|зніми|убер)\\p{L}*(?:\\s+${LIMIT})?|без\\s+${LIMIT})(?:\\s+(?:по|за|на|щодо))?`;
const CANCELLED = FILTER_WORDS.map(([word, keys]) => ({
  keys,
  pattern: new RegExp(
    `(?<!\\p{L})(?:(?:${ANY}|${REMOVE})\\s+(?:${word})|(?:${word})\\p{L}*[\\s—:-]+(?:(?:випуску|авто|машини|вже|тепер|мені)\\s+)?${ANY})`, 'iu',
  ),
}));

export const cancelledByUser = (text) => CANCELLED.filter(({ pattern }) => pattern.test(text)).flatMap(({ keys }) => keys);

// Фільтри змінює користувач, а не модель. Вона інколи бере бюджет з показаного списку або повертається до авто,
// про яке вже не йдеться. Тому нову межу приймаємо, лише якщо користувач назвав це число або говорить саме про неї
// («дешевше», «не старше 10 років»), а повідомлення про межі не змінює марки.
const LIMITS = ['year_from', 'year_to', 'price_from', 'price_to', 'mileage_to'];
const LIMIT_WORDS = [
  [/(?<!\p{L})(?:бюджет|цін|цен(?!т)|(?:по|не)?(?:дешев|дорог|дорож(?:ч|е(?!й))))/iu, ['price_from', 'price_to']],
  [/(?<!\p{L})(?:р[іо]к|год|(?:по|не)?(?:нов|стар|св[іе]ж))/iu, ['year_from', 'year_to']],
  [/(?<!\p{L})(?:пробіг|пробег)/iu, ['mileage_to']],
  [/т[иы]сяч|десят|дц[ая]т|сорок|(?<!\p{L})(?:збільш|зменш|підн|послаб|розшир)/iu, LIMITS], // число словами, «розшир пошук»
];

// Межі, про які йдеться в повідомленні. Число може бути будь-якою з них, якщо це не телефон, не назва авто
// («Porsche 911») і не одна цифра («Mazda 6», «порівняй 1 і 3», «2.0 дизель»).
function limitsIn(text, models) {
  const inNames = models.flatMap((model) => numbersIn(model ?? ''));
  const numbers = text.replace(PHONE_LIKE, ' ').match(/(?<![\p{L}\d.,-])\d{2,}/gu) ?? [];
  if (numbers.some((number) => !inNames.includes(Number(number)))) return LIMITS;
  return LIMIT_WORDS.filter(([words]) => words.test(text)).flatMap(([, keys]) => keys);
}

// Повертає поля, які модель змінила без прохання користувача.
export function notAsked(changes, current, { userText, userTexts }) {
  const namesCar = mentions(userText, { brand: changes.brand }) || mentions(userText, { model: changes.model });
  if (startsWithYes(userText) && !namesCar) return []; // погодився на пропозицію агента, а в ній могли бути й сума, і марка

  const discussed = limitsIn(userText, [changes.model, current.model]);
  const named = userTexts.flatMap(numbersIn); // суму могли назвати й раніше: «до 20 тисяч» → «Яку марку?» → «BMW»
  const isNamed = (value) => named.some((number) => number === value || number * 1000 === value);
  const ignored = LIMITS.filter((key) => changes[key] && changes[key] !== current[key] && !discussed.includes(key) && !isNamed(changes[key]));
  return discussed.length && !namesCar && isLeftBehind(changes, current, userTexts) ? [...ignored, 'brand', 'model'] : ignored;
}

// BMW X5 → «А тепер Audi A6» → «Зроби бюджет до 15 тисяч»: про X5 говорили раніше, ніж про A6, а зараз не згадали.
function isLeftBehind({ brand, model }, current, userTexts) {
  const lastMention = (car) => userTexts.findLastIndex((text) => mentions(text, car));
  const isSameBrand = !brand || brandKey(brand) === current.brand;
  const asked = lastMention({ brand, model: model ?? (isSameBrand ? current.model : undefined) });
  return asked >= 0 && asked < lastMention(current); // asked = -1: такої назви код у тексті не впізнав, довіряємо моделі
}

// «20 000», «20 тисяч», «20к», «15,5 тис.» → 20000, 20, 20, 15.5.
const numbersIn = (text) =>
  [text, text.replace(/(\d)[\s\u00a0.,](?=\d{3}(?!\d))/g, '$1')]
    .flatMap((variant) => variant.match(/\d+(?:[.,]\d+)?/g) ?? [])
    .map((number) => Number(number.replace(',', '.')));

// Об'єднує збережені фільтри зі змінами від моделі. Модель передає лише те, що змінилося:
//  - відсутнє поле лишається як було (рік і бюджет переживають зміну марки);
//  - скасувати фільтр можна тільки явно, через clear.
export function mergeFilters(current, changes, clear = []) {
  const next = { ...current };
  const patch = { ...changes };
  const notes = [];
  if (patch.brand) patch.brand = brandKey(patch.brand);
  if (patch.model) patch.model = modelName(patch.model);
  for (const key of ['brand', 'model']) if (!patch[key]) delete patch[key];

  for (const key of clear.includes('all') ? FILTER_KEYS : clear) delete next[key];
  if (clear.includes('brand')) delete next.model; // модель без марки не має сенсу
  // Слабка модель разом зі скасуванням часто повторює старе значення. Це не зміна, скасування важливіше.
  for (const key of clear) if (patch[key] === current[key]) delete patch[key];

  if (patch.brand && patch.brand !== next.brand && !patch.model && next.model) {
    notes.push(`модель ${next.model} скинуто, бо змінилася марка`);
    delete next.model;
  }

  for (const [from, to] of RANGES) {
    if (patch[from] > patch[to]) throw new ToolError('invalid_arguments', `${from} більше за ${to}`);
    // Нова межа суперечить старій протилежній: перемагає те, що користувач сказав останнім.
    if (patch[to] && !patch[from] && next[from] > patch[to]) {
      notes.push(`${from}=${next[from]} скинуто, бо суперечить новому ${to}`);
      delete next[from];
    }
    if (patch[from] && !patch[to] && next[to] < patch[from]) {
      notes.push(`${to}=${next[to]} скинуто, бо суперечить новому ${from}`);
      delete next[to];
    }
  }

  const merged = { ...next, ...patch };
  const filters = Object.fromEntries(FILTER_KEYS.filter((key) => merged[key]).map((key) => [key, merged[key]]));
  return { filters, notes };
}
