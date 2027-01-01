import { ToolError } from './errors.js';
import { brandKey, mentions, modelName, PHONE_LIKE } from './normalize.js';

export const FILTER_KEYS = ['brand', 'model', 'year_from', 'year_to', 'price_from', 'price_to', 'mileage_to', 'fuel'];

const RANGES = [['year_from', 'year_to'], ['price_from', 'price_to']];

// Пряме скасування словами: «ціна будь-яка», «бюджет не важливий», «прибери обмеження по пробігу».
// Модель інколи передає замість нього price_to: 0, а код не може знати, це скасування чи просто заповнене поле.
// Решту формулювань («почнімо заново», «можна й старіші») розуміє модель і передає clear_filters.
const FILTER_WORDS = [
  ['марк', ['brand']],
  ['модел', ['model']],
  ['рік|рок[уио]|год(?!и[нт])', ['year_from', 'year_to']], // «будь-яка годиться» — не про рік
  ['цін(?!н)|цен(?![тн])|бюджет(?!н)', ['price_from', 'price_to']], // «будь-який бюджетний варіант» — не про будь-яку ціну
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

// Фільтри змінює користувач, а не модель. Вона інколи бере бюджет з показаного списку, скасовує його разом зі зміною марки
// або повертається до авто, про яке вже не йдеться. Тому нову межу приймаємо, лише якщо користувач назвав це число або говорить
// саме про неї («дешевше», «не старше 10 років»). А якщо він назвав авто, то й скасування — лише разом зі згадкою про умови.
const LIMITS = ['year_from', 'year_to', 'price_from', 'price_to', 'mileage_to'];
const CONDITIONS = [...LIMITS, 'fuel'];
const LIMIT_WORDS = [
  [/(?<!\p{L}|сам\p{L}+ )(?:бюджет|цін|цен(?!т)|вартіст|стоимост|грош|деньг|гр(?:н|ив)|забагат|допла[тч]|(?:на|до)кин|(?:по|не|за)?(?:дешев|дорог|дорож(?:ч|е(?!й))))/iu, ['price_from', 'price_to']],
  [/(?<!\p{L})(?:р[іо]к|год(?!и[нт])|л[іе]т(?!\p{L})|вік(?!н)|возраст|(?:по|не)?(?:нов|стар|св[іе]ж|моло[дж]))/iu, ['year_from', 'year_to']],
  [/(?<!\p{L})(?:пробіг|пробег|к[іи]лометраж|накат|намот)/iu, ['mileage_to']],
  [/(?<!\p{L})(?:пальн|палив|топлив|дизел|бензин|г[іи]брид|[еэ]лектр)/iu, ['fuel']],
];
const AMOUNT = /десят|дц[ая]т|сорок|(?<!\p{L})т[иы][сщ]|млн|м[іи]ль?йон|миллион|\d\s?[кk](?!\p{L})/iu; // «до двадцяти», «до мільйона», «9к»
const ADJUST = /(?<!\p{L})(?:збільш|зменш|підн|підвищ|зниз|послаб|розшир|увелич|уменьш|подним|повыс|сниз|ослаб|расшир|тро[хш]|немног|чуть)/iu;

export function limitWords(text) {
  const named = LIMIT_WORDS.filter(([words]) => words.test(text)).flatMap(([, keys]) => keys);
  // «Розшир пошук», «трохи більше, але дизель»: яку саме межу змінити, вирішує модель.
  return ADJUST.test(text) && !named.some((key) => LIMITS.includes(key)) ? CONDITIONS : named;
}

// Які межі може означати число в повідомленні. Рік — лише рік, а «до 15» — будь-яку. Телефон, назва авто («Porsche 911»)
// й одна цифра («Mazda 6», «порівняй 1 і 3», «2.0 дизель») — не межі.
function limitsByNumber(text, models) {
  const inNames = models.flatMap((model) => numbersIn(model ?? ''));
  const numbers = (text.replace(PHONE_LIKE, ' ').match(/(?<![\p{L}\d.,-])\d{2,}/gu) ?? []).map(Number).filter((number) => !inNames.includes(number));
  if (AMOUNT.test(text) || numbers.some((number) => number < 1950 || number > 2100 || number === 2000)) return LIMITS; // «додам ще 2000» — гроші
  return numbers.length ? ['year_from', 'year_to'] : [];
}

// «Почнімо заново», «прибери все», «скинь фільтри». А «забудь про BMW» і «скинь мені Audi A6» (тобто надішли) умов не скасовують.
const REMOVES = 'забудь|приб[ер]|уб(?:ер|р)|скасу|відмін(?!н)|отмен|зніми|знят|скин|скид|сброс|очист';
const START_OVER = new RegExp(`(?<!\\p{L})(?:${[
  'заново|спочатку|з початку|сначала|з нуля|с нуля|забудь(?! (?:про|о|об) )',
  `(?:${REMOVES})\\p{L}*\\s+(?:\\p{L}+\\s+){0,2}(?:[ву]с[её](?!\\p{L})|ф[іи]льтр|обмеж|огранич|умов|услов|критер|параметр|пошук|поиск)`,
  'без (?:обмежен|огранич|фільтр|фильтр|умов)|нов\\p{L}+ (?:пошук|поиск)|[ву]с[іе] (?:авто|машин|вар[іи]ант|оголошен|объявлен)',
].join('|')})`, 'iu');

// Повертає поля, які модель змінила або скасувала (clear) без прохання користувача. question — що агент запитав перед цим: «так»
// і «можна» мають сенс лише разом із запитанням. Якщо ж користувач назвав авто («ок, покажи Mazda»), він відповідає не на нього.
export function notAsked(changes, clear, current, { userText, userTexts, question = '' }) {
  const namesCar = mentions(userText, { brand: changes.brand }) || mentions(userText, { model: changes.model });
  const discussed = [...limitWords(userText), ...(namesCar ? [] : limitWords(question))];
  const canChange = [...discussed, ...limitsByNumber(userText, [changes.model, current.model])];
  const texts = userTexts.toSpliced(-1, 0, question);
  const isNamed = (value) => texts.some((text) => namesNumber(text, value)); // суму могли назвати й раніше: «до 20 тисяч» → «Яку марку?» → «BMW»
  const changed = LIMITS.filter((key) => changes[key] && changes[key] !== current[key] && !canChange.includes(key) && !isNamed(changes[key]));
  // «А тепер Audi A6» решти умов не скасовує. Якщо ж авто не названо («можеш прибрати обмеження?»), скасуванню довіряємо.
  // «Прибери все» — усі умови, а «прибери обмеження по пробігу» — лише цю, тому такі слова тут не рахуємо.
  const rest = CANCELLED.reduce((text, { pattern }) => text.replace(pattern, ''), userText);
  const startsOver = START_OVER.test(rest);
  const cancelled = !namesCar || startsOver ? [] : CONDITIONS.filter((key) => clear.includes(key) && current[key] && !discussed.includes(key));
  const isOldCar = !namesCar && !startsOver && !GOES_BACK.test(rest) && isLeftBehind(changes, current, texts);
  return [...new Set([...changed, ...cancelled, ...(isOldCar ? ['brand', 'model'] : [])])];
}

// «Та BMW, що десь за 15к», «розкажи про ту за 14 тисяч»: ціна тут — прикмета показаного авто, а не нова межа.
// Саме «та» буває й сполучником («дизель та автомат за 15 тисяч»), тому після нього потрібне «що» або «яка».
const THAT = '(?<!\\p{L})(?:ту|той|тот|та(?=[^.?!]{0,20} (?:що|яка|что|которая)(?!\\p{L})))(?!\\p{L})';
const THAT_PRICE = new RegExp(`${THAT}[^.?!]{0,30}?(?<!\\p{L})(?:за|по|коштує|стоит|десь|близько|около)\\s+\\$?(\\d+(?:[\\s.,]\\d{3})*(?:[.,]\\d+)?)`, 'iu');
// Найближче за ціною шукає код: модель на «за 15к» інколи вибирала $13 900 замість $15 400. Якщо різниця понад 20 %,
// то йдеться не про це авто або число — взагалі не ціна («близько 2015 року», «до 200 тисяч км»).
export function carByPrice(text, cars) {
  const digits = text.match(THAT_PRICE)?.[1];
  if (!digits) return null;
  const number = Number(digits.replace(/[\s.,](?=\d{3}(?!\d))/g, '').replace(',', '.'));
  const price = number < 1000 ? number * 1000 : number; // «15к», «15 тисяч»
  const distance = (car) => Math.abs(car.price_usd - price);
  const [nearest] = cars.toSorted((a, b) => distance(a) - distance(b));
  return nearest && distance(nearest) <= price * 0.2 ? nearest : null;
}
// Будь-яка вказівка на одне авто з видачі: «та, що в Одесі», «що там з київською?», «бензинова».
const THAT_CAR = new RegExp(`${THAT}|(?:[сзц]ьк|бензинов|дизельн|гібридн|електричн)(?:а|у|ою)(?!\\p{L})`, 'iu');
export const pointsAtCar = (text) => THAT_CAR.test(text);

// «Дорого, поверни попередні», «покажи їх знову», «перший список», «прибери Audi».
const GOES_BACK = new RegExp(
  `(?<!\\p{L})(?:${REMOVES}|(?:по)?вер[нт]|возвра|назад|обратно|попередн|предыдущ|повтор|знов|снова|раніше|раньше|(?:ще|еще|ещё) раз|пер[шв]\\p{L}+ (?:пошук|поиск|спис))`, 'iu',
);

// BMW X5 → «А тепер Audi A6» → «У яких містах вони продаються?»: про X5 говорили раніше, ніж про A6, а зараз не згадали.
function isLeftBehind({ brand, model }, current, userTexts) {
  const lastMention = (car) => userTexts.findLastIndex((text) => mentions(text, car));
  const isSameBrand = !brand || brandKey(brand) === current.brand;
  const asked = lastMention({ brand, model: model ?? (isSameBrand ? current.model : undefined) });
  return asked >= 0 && asked < lastMention(current); // asked = -1: такої назви код у тексті не впізнав, довіряємо моделі
}

// «20 000», «20 тисяч», «20к», «15,5 тис.» → 20000, 20, 20, 15.5.
const numbersIn = (text) =>
  [text, text.replace(/(\d)[\s.,](?=\d{3}(?!\d))/g, '$1')]
    .flatMap((variant) => variant.match(/\d+(?:[.,]\d+)?/g) ?? [])
    .map((number) => Number(number.replace(',', '.')));
export const namesNumber = (text, value) => numbersIn(text).some((number) => number === value || Math.round(number * 1000) === value);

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

  for (const key of clear) delete next[key];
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
    if (!patch[from] && next[from] > patch[to]) {
      notes.push(`${from}=${next[from]} скинуто, бо суперечить новому ${to}`);
      delete next[from];
    }
    if (!patch[to] && next[to] < patch[from]) {
      notes.push(`${to}=${next[to]} скинуто, бо суперечить новому ${from}`);
      delete next[to];
    }
  }

  const merged = { ...next, ...patch };
  const filters = Object.fromEntries(FILTER_KEYS.filter((key) => merged[key]).map((key) => [key, merged[key]]));
  return { filters, notes };
}
