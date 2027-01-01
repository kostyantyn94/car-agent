import { PAGE_SIZE } from './cars.js';
import { ToolError } from './errors.js';
import { brandKey, mentions, modelName, namesBrand, namesPosition, PHONE_LIKE } from './normalize.js';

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
const PRICE_WORDS = /(?<!\p{L}|сам\p{L}+ )(?:бюджет|цін|цен(?!т)|вартіст|стоимост|грош|деньг|гр(?:н|ив)|забагат|допла[тч]|(?:на|до)кин|(?:по|не|за)?(?:дешев|дорог|дорож(?:ч|е(?!й))))/iu;
const LIMIT_WORDS = [
  [PRICE_WORDS, ['price_from', 'price_to']],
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
export function notAsked(changes, clear, current, { userText, userTexts, lastCars = [], question = '' }) {
  const namesCar = mentions(userText, { brand: changes.brand }) || mentions(userText, { model: changes.model });
  const words = withoutCarPrice(userText, lastCars);
  const discussed = [...limitWords(words), ...(namesCar ? [] : limitWords(question))];
  const canChange = [...discussed, ...limitsByNumber(words, [changes.model, current.model])];
  const texts = [...userTexts.slice(0, -1), question, words];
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

// Як указують на показане авто, не називаючи номера: «та BMW, що десь за 15к», «розкажи про ту, що в Одесі».
// «Та» буває й сполучником («дизель та автомат»), тому такі слова рахуємо лише разом із «що» чи «яка».
// «Ту саму модель, але за 15 тисяч», «у ту ціну», «дешевше за ту» — це вже про інші авто.
const MORE = '\\p{L}[шщч](?:[аеуі]|ий|ої)'; // «дешевше», «дорожча», «кращий»
const WHICH = '(?:[щш]о|як(?:а|ий|у|ої|ого)|котр\\p{L}+|что|котор\\p{L}+)(?!\\p{L})';
const THAT = `(?<!\\p{L}|${MORE} за |(?:ніж|від|чем|крім|кроме) )о?`
  + `(?:ту|той|тот|тієї|тією|тій|(?:та|того|тим|ця|цю|цей|цієї|эта|эту|этот)(?=[^.?!]{0,20} ${WHICH}))(?!\\p{L}| (?:ж|же|сам\\p{L}+|цін\\p{L}+|бюджет\\p{L}*)(?!\\p{L}))`;
const THAT_CAR = new RegExp(THAT, 'iu');
const SIGN = /(?:(?:[сзц]ьк|бензинов|дизельн|гібридн|електричн)(?:а|у|ою|ої|ій)|(?:(?<!иче)[сц]к|бензинов|дизельн|гибридн|электрическ)(?:ая|ой|ую))(?!\p{L})/iu; // «що там з київською?»
const PLACE = /(?<!\p{L})(?:з|із|зі|в|у|из|с) [А-ЯІЇЄҐ]\p{Ll}/u; // «BMW з Одеси»
export const mayPointAtCar = (text) => [THAT_CAR, SIGN, PLACE].some((words) => words.test(text));
// «Найдешевша», «самая новая», «з найменшим пробігом»: у якому порядку таке авто перше, тобто має найменше значення.
const BEST = {
  cheapest: ['деш[её]в|(?:мень?ш|ни[жз])\\p{L}* (?:цін|цен)', (car) => car.price_usd],
  most_expensive: ['доро', (car) => -car.price_usd],
  newest: ['нов|св[іе]ж|молод', (car) => -car.year],
  lowest_mileage: ['мень?ш|мал|ни[жз]', (car) => Math.max(car.mileage_km ?? 0, car.mileage_claimed_km ?? 0) || Infinity], // як у cars.js: з двох пробігів гірший, невідомий — останній
};
export const bestSort = (text) => Object.keys(BEST).find((sort) => new RegExp(`(?<!\\p{L})(?:на[йи]|сам\\p{L}{2,3} )(?:${BEST[sort][0]})`, 'iu').test(text));
// «А яка найдешевша?», а показано лише частину знайденого: серед показаних її може й не бути, якщо порядок інший.
export function isBestHidden({ userText, lastCars, lastSearch }) {
  const best = bestSort(userText);
  const isPartial = lastCars.length === PAGE_SIZE || lastSearch?.page > 1;
  const isOnTop = lastSearch?.page === 1 && lastSearch.sort === best;
  return Boolean(best) && isPartial && !isOnTop;
}
// Якщо ж показано все, найдешевшу знаходить код. «Найдешевша Audi» — не про BMW зі списку.
export function bestCars({ userText, lastCars, lastSearch }) {
  const sort = bestSort(userText);
  if (!sort || isBestHidden({ userText, lastCars, lastSearch })) return [];
  const named = namedCars(userText, lastCars);
  const values = named.map(BEST[sort][1]);
  return named.filter((_, i) => values[i] === Math.min(...values));
}
// «Та, що в Харкові»: авто вибирають із показаних, а умов пошуку не називають. «Найдешевшої» серед показаних може й не бути.
export const choosesCar = (text) => THAT_CAR.test(text) && !bestSort(text) && !limitWords(text).length;

// «Дай щось дешевше» — дешевше за найдешевше з показаних. Якщо ж назвали суму чи номер авто, межу обирає модель.
export function cheaperLimit(text, cars) {
  const isPlain = /(?<!най|сам\p{L}+ )деш[её]в/iu.test(text) && !AMOUNT.test(text) && !/(?<![\p{L}\d.,-])\d{2}/u.test(text) && !namesPosition(text);
  return isPlain && cars.length ? Math.min(...cars.map((car) => car.price_usd)) - 1 : null;
}

// Ціна після «та, що» — прикмета авто, а не нова межа. Між ними буває кілька слів: «ту BMW, яка в Києві десь за 15к».
const WORDS = '(?:\\s+[^\\s,.?!]+){0,3}?';
const ABOUT = '(?:за|по|десь|близько|біля|приблизно|орієнтовно|кошту\\p{L}+|цін\\p{L}+|около|где-то|примерно|стоит|цен\\p{L}+)';
const PRICE = '\\$?\\s?(\\d+(?:[\\s.,]\\d{3}(?!\\d))?(?:[.,]\\d+)?)(?!\\d|\\S*\\s?(?:р[іо]к|год|хв|км|дн))(?:\\s?т[иы][сщ]\\p{L}*)?'; // «десь 2012 року», «за 15 хвилин їзди» — не ціна
const THAT_PRICE = new RegExp(`${THAT}${WORDS}(?:,?\\s+${WHICH}${WORDS})?,?(?:(?<!${MORE})\\s+${ABOUT})+\\s+${PRICE}`, 'giu');

// Найближче за ціною шукає код: модель на «за 15к» інколи вибирала $13 900 замість $15 400.
export function carsByPrice(text, cars) {
  const found = new Set();
  let start = 0;
  for (const { index, 0: phrase, 1: digits } of text.matchAll(THAT_PRICE)) {
    const end = index + phrase.length;
    const named = namedCars(text.slice(start, end), cars); // «порівняй ту BMW за 19к і ту Шкоду за 14к»: у кожної ціни своя марка
    start = end;
    const number = Number(digits.replace(/[\s.,](?=\d{3}$)/, '').replace(',', '.'));
    const price = number < 1000 ? number * 1000 : number; // «15к», «15 тисяч»
    const distance = (car) => Math.abs(car.price_usd - price);
    const min = Math.min(...named.map(distance));
    // Якщо різниця більша за 10 %, то йдеться не про це авто.
    if (min <= price * 0.1) named.filter((car) => distance(car) === min).forEach((car) => found.add(car));
  }
  // «Ту за 20к не хочу, покажи дешевші»: про ціну йдеться ще раз, тож це пошук.
  return PRICE_WORDS.test(text.replace(THAT_PRICE, ' ')) ? [] : [...found];
}

// Якщо ціною вказали на показане авто, то межею вона не є.
const withoutCarPrice = (text, cars) => (carsByPrice(text, cars).length ? text.replace(THAT_PRICE, ' ') : text);

// «Та BMW, що за 15к»: Audi за $15 000 з того самого списку не підходить.
function namedCars(text, cars) {
  const byModel = cars.filter(({ model }) => mentions(text, { model }));
  const byBrand = cars.filter(({ brand }) => mentions(text, { brand }));
  return [byModel, byBrand].find((found) => found.length) ?? (namesBrand(text) ? [] : cars);
}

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
