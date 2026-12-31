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
  ['рік|рок[уио]|год(?!ин)', ['year_from', 'year_to']],
  ['цін|цен(?!т)|бюджет', ['price_from', 'price_to']],
  ['пробіг|пробег', ['mileage_to']],
  ['пальн|палив|топлив', ['fuel']],
];
const ANY = '(?:будь-як|люб(?:ий|а|е|і|ой|ая|ое|ые)(?!\\p{L})|не\\s?важ(?!к)|не\\s?обмежен|без різниці|не має значення)\\p{L}*';
const LIMIT = '(?:обмежен|огранич|ліміт|фільтр|умов)\\p{L}*';
const REMOVE = `(?:(?:прибер|скасу|зніми|убер)\\p{L}*(?:\\s+${LIMIT})?|без\\s+${LIMIT})(?:\\s+(?:по|за|на|щодо))?`;
const CANCELLED = FILTER_WORDS.map(([word, keys]) => ({
  keys,
  pattern: new RegExp(
    `(?<!\\p{L})(?:(?:${ANY}|${REMOVE})\\s+(?:${word})|(?:${word})\\p{L}*[\\s—:-]+(?:(?:випуску|авто|машини|вже|тепер|для|мене|мені|мне|взагалі|вообще)\\s+){0,2}${ANY})`, 'iu',
  ),
}));

export const cancelledByUser = (text) => CANCELLED.filter(({ pattern }) => pattern.test(text)).flatMap(({ keys }) => keys);

// Фільтри змінює користувач, а не модель. Вона інколи бере бюджет з показаного списку або повертається до авто,
// про яке вже не йдеться. Тому нову межу приймаємо, лише якщо користувач назвав це число або говорить саме про неї
// («дешевше», «не старше 10 років»), а повідомлення про межі не змінює марки.
const LIMITS = ['year_from', 'year_to', 'price_from', 'price_to', 'mileage_to'];
const LIMIT_WORDS = [
  [/(?<!\p{L}|сам\p{L}+ )(?:бюджет|цін|цен(?!т)|грош|деньг|гр(?:н|ив)|допла[тч]|(?:на|до)кин|(?:по|не|за)?(?:дешев|дорог|дорож(?:ч|е(?!й))))/iu, ['price_from', 'price_to']],
  [/(?<!\p{L})(?:р[іо]к|год(?!и[нт])|л[іе]т(?!\p{L})|вік(?!н)|возраст|(?:по|не)?(?:нов|стар|св[іе]ж|моло[дж]))/iu, ['year_from', 'year_to']],
  [/(?<!\p{L})(?:пробіг|пробег|к[іи]лометраж|накат|намот)/iu, ['mileage_to']],
];
const AMOUNT = /десят|дц[ая]т|сорок|(?<!\p{L})т[иы][сщ]|млн|мільйон|миллион|\d\s?[кk](?!\p{L})/iu; // «до двадцяти», «до мільйона», «9к»
const ADJUST = /(?<!\p{L})(?:збільш|зменш|підн|підвищ|зниз|послаб|розшир|увелич|уменьш|подним|повыс|сниз|ослаб|расшир|тро[хш]|немног|чуть)/iu;

function limitWords(text) {
  const named = LIMIT_WORDS.filter(([words]) => words.test(text)).flatMap(([, keys]) => keys);
  return !named.length && ADJUST.test(text) ? LIMITS : named; // «розшир пошук», «трохи більше»: яку саме межу, вирішує модель
}

// Межі, про які говорить користувач. Число може бути будь-якою з них, якщо це не телефон, не назва авто
// («Porsche 911») і не одна цифра («Mazda 6», «порівняй 1 і 3», «2.0 дизель»).
function limitsIn(text, models) {
  const inNames = models.flatMap((model) => numbersIn(model ?? ''));
  const numbers = text.replace(PHONE_LIKE, ' ').match(/(?<![\p{L}\d.,-])\d{2,}/gu) ?? [];
  return AMOUNT.test(text) || numbers.some((number) => !inNames.includes(Number(number))) ? LIMITS : limitWords(text);
}

// Повертає поля, які модель змінила без прохання користувача. question — що агент запитав перед цим: «так» і «можна»
// мають сенс лише разом із запитанням. Якщо ж користувач назвав авто («ок, покажи Mazda»), він відповідає не на нього.
export function notAsked(changes, current, { userText, userTexts, question = '' }) {
  const namesCar = mentions(userText, { brand: changes.brand }) || mentions(userText, { model: changes.model });
  const wanted = limitsIn(userText, [changes.model, current.model]);
  const discussed = namesCar ? wanted : [...wanted, ...limitWords(question)];
  const texts = userTexts.toSpliced(-1, 0, question);
  const isNamed = (value) => texts.some((text) => namesNumber(text, value)); // суму могли назвати й раніше: «до 20 тисяч» → «Яку марку?» → «BMW»
  const ignored = LIMITS.filter((key) => changes[key] && changes[key] !== current[key] && !discussed.includes(key) && !isNamed(changes[key]));
  return wanted.length && !namesCar && !GOES_BACK.test(userText) && isLeftBehind(changes, current, texts) ? [...ignored, 'brand', 'model'] : ignored;
}

const GOES_BACK = /(?<!\p{L})(?:(?:по)?верн|назад|знову|снова|попередн|предыдущ|перш|перв)/iu; // «поверни перші, але до 18»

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
export const namesNumber = (text, value) => numbersIn(text).some((number) => number === value || number * 1000 === value);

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
