import { saysConfirm } from './confirmation.js';
import { bestSort, isBestHidden } from './filters.js';
import { brandKey, isKnownBrand, namesPosition, normalizePhone, PHONE_LIKE, phonesIn } from './normalize.js';
import { bookingStatus } from './render.js';

// Перевірка тексту моделі перед тим, як його побачить користувач.

const NOT_FOR_HUMANS = /[a-z]_[a-z]|^[{[`]/i; // search_cars, price_to, <tool_call>, голий JSON
const SEARCH_CLAIM = /знайдено|знайш(?:ов|ла|лося|лось)|немає (?:\p{L}+ )?(?:оголошень|варіантів)|(?:нових|таких) оголошень/iu;
// «Місто не вказано»: так можна сказати лише про дані, які в оголошеннях справді бувають. «Графік роботи не вказано» — правда.
const DENIAL = /не (?:вказан|зазначен)|відсутн|недоступн/i;
const FIELD = /міст|розташ|пробіг|цін|пальн|двигун|короб/i;
// «Немає BMW X5 до 20 тисяч», «немає жодного Porsche»: одразу після «немає» стоїть марка. «Немає інформації про BMW» — це не про авто.
const NO_CAR = /(?<!\p{L})немає (?:(?:жодн\p{L}+|авто) )*([\p{L}-]+)/giu;
const isBrand = (word) => isKnownBrand(brandKey(word));
const deniesCar = (sentence) => [...sentence.matchAll(NO_CAR)].some(([, word]) => isBrand(word));
const NOTHING_FOUND = /не знай(?:ден|ш)|(?<!\p{L})немає (?:жодн\p{L}+ )?(?:авто|машин|оголошень|варіантів)(?!\p{L})/iu;
// Виклик відхилено ще до виконання. «Нічого не знайдено» після нього — неправда: пошуку не було.
const NOT_RUN = /^(unknown_tool|invalid_json|invalid_arguments|search_not_asked|sort_needed)$/;

const UNCONFIRMED = 'Не вдалося підтвердити відповідь даними оголошень. Уточніть, будь ласка, марку, модель або бюджет.';

// Повертає, що не так: код для трейсу, пояснення для моделі й текст на випадок, якщо вона не виправиться.
export function findProblem(text, { turn, toolCalls, firstTry }) {
  if (!text || NOT_FOR_HUMANS.test(text)) {
    return {
      code: 'unusable_answer',
      message: 'Відповідь порожня або містить службові назви. Виклич потрібний інструмент або дай користувачу звичайну відповідь.',
      fallback: 'Не вдалося сформувати відповідь. Спробуйте, будь ласка, сформулювати запит інакше.',
    };
  }

  // Про заявку говорить лише код. Модель, яка сама просить підтвердити чи звітує про створення, вводить в оману.
  // Те саме, якщо на «підтверджую» вона відповіла без інструмента. А якщо в повідомленні є телефон, але оформити
  // заявку модель навіть не пробувала, перепитуємо її один раз.
  const tried = toolCalls.some((call) => call.name === 'create_viewing_request');
  const answersConsent = !toolCalls.length && saysConfirm(turn.userText);
  if (claimsBooking(text, turn) || answersConsent || (firstTry && !tried && phonesIn(turn.userText).length)) {
    return {
      code: 'booking_without_tool',
      message: 'Цим повідомленням заявку не створено й не змінено. Якщо користувач хоче на огляд і відомі авто й телефон, виклич create_viewing_request: підтвердження він запитає сам. Якщо чогось бракує, попроси лише це. Змінити чи скасувати створену заявку не можна, дзвінка не обіцяй.',
      fallback: bookingStatus(turn),
    };
  }

  // «Запиши мене на найдешевшу», а показано лише частину: модель питала телефон, а потім записувала на найдешевшу з показаних.
  if (firstTry && !turn.searched && isBestHidden(turn)) {
    return {
      code: 'search_needed',
      message: `Показано лише частину знайденого. Перш ніж відповідати чи питати телефон, виклич search_cars із sort="${bestSort(turn.userText)}".`,
      fallback: UNCONFIRMED,
    };
  }

  // Факти — лише з інструментів цього ходу, фільтрів і створених заявок. Минулі відповіді й слова користувача не рахуються:
  // по пам'яті модель плутає дані, а на «правда, що пробіг 90 000?» просто погоджується.
  const sources = [turn.filters, turn.requests, ...toolCalls.map((call) => call.result)].map((source) => JSON.stringify(source));
  const unknown = unknownNumbers(text, sources, turn.details.length ? turn.details : turn.list?.cars);
  const hasResults = toolCalls.some(({ result }) => !NOT_RUN.test(result.error?.code));
  const claim = hasResults ? null : claimWithoutTool(text, turn.userText, firstTry && turn.lastCars.length > 0);
  if (unknown.length || claim) {
    const hint = hasResults
      ? 'Відповідай лише за отриманими результатами. Чого там немає, про те скажи «в оголошенні не вказано».'
      : 'Спершу виклич інструмент: get_car для авто, про які йдеться, або search_cars для нового пошуку.';
    return {
      code: 'unverified_facts',
      message: `Цього немає в результатах інструментів: ${[...unknown, claim].filter(Boolean).join(', ')}. ${hint}`,
      fallback: UNCONFIRMED,
    };
  }

  // «Немає Audi A6 до 15 тисяч», а під цим текстом буде список знайдених Audi. Перепитуємо лише раз:
  // «немає BMW X5 на механіці» може бути правдою, бо коробки серед фільтрів немає.
  const found = turn.list?.cars.length;
  if (firstTry && found && sentences(text).some((s) => NOTHING_FOUND.test(s) || deniesCar(s))) {
    return {
      code: 'denies_found',
      message: `Останній пошук знайшов авто (${found}), система надрукує їх під твоїм текстом. Не кажи, що їх немає. Якщо вони не відповідають проханню (місто, коробка), скажи, чим саме.`,
    };
  }
  return null;
}

// Крапка в «2013 р. з пробігом» речення не закінчує.
export const sentences = (text) => text.split(/(?<=[.!?…])\s+(?=[^\p{Ll}\d])|\n/u);
export const isQuestion = (sentence) => sentence.trim().endsWith('?');
export const questionsIn = (text) => sentences(text).filter(isQuestion).join(' ');
// Запитання й прохання — не факти про авто: «Пошукати до $25 000?», «Щоб записати вас на BMW X5, потрібен телефон», «Наприклад: Audi A6 до $15 000».
// Але «пробіг 90 000 км, уточніть у продавця» — факт, тому дивимося лише на початок речення.
const REQUEST = /^\P{L}*(?:будь ласка,? )?(?:наприклад|щоб|напишіть|назвіть|вкажіть|уточніть|надайте|надішліть|залиште|спробуйте)(?!\p{L})/iu;
const isRequest = (sentence) => isQuestion(sentence) || REQUEST.test(sentence);

// Твердження про дані, хоча модель не викликала жодного інструмента: «нічого не знайдено», «місто не вказано», «немає BMW»,
// «другий продається у Львові». Про останнє перепитуємо лише раз: марку можна назвати й без фактів («можу показати BMW»).
function claimWithoutTool(text, userText, checkCars) {
  const deniesField = (s) => DENIAL.test(s) && FIELD.test(`${userText} ${s}`); // «А яка там коробка?» — «В оголошенні не вказано»
  const aboutCar = (s) => deniesCar(s) || (checkCars && (namesPosition(s) || s.split(/[^\p{L}-]+/u).some(isBrand)));
  return sentences(text).find((s) => SEARCH_CLAIM.test(s) || deniesField(s) || (!isRequest(s) && aboutCar(s)));
}

const ASKS_TO_CONFIRM = /підтвердіть|підтверди(?!\p{L})|підтверджуєте|(?<!після )ваш\p{L}* підтвердження/iu;
// «Продавець зателефонує», «система підтвердить». Але не «зв'яжіться з продавцем» і не «час дзвінка невідомий».
const PROMISES = /зв['’ʼ]?яж(?!і)|зателефону(?:є|ю)|(?:по|пере)дзвон(?:ить|ять|имо)|дзвінка|на дзвінок|систем\p{L}* (?:\p{L}+ )?(?:підтверд|повідом)/iu;
const UNKNOWN = /немає|невідом|не (?:зна|мож|маю|вказан)/iu;
const ABOUT_BOOKING = /заяв[кц]|огляд|осмотр|запит|запис(?!а)|номер|(?<!\p{L})(ви|вас|вы)(?!\p{L})/iu;
// «створено», «оформив», «записані», «створюю». Але не «створити», «оформлю», «оформлення»: це ще не звіт про зроблене.
const DONE =
  /(?<!\p{L})((створ|оформ|сформ|збереж|пода|признач|погодж|зафікс|прийня(?!тн)|надісла|відправ|переда(?!ч)|записа|(?:за)?реєстр(?!ац)|заплан|(?:за)?брон|підтвердж|созда)\p{L}*?(в|ла|но|на|ні|ны|ний|тий|то|та|[уюя]ю(?! заявки))|записую(?= вас)|передаю|надсилаю|принят[аоы]?|(?<=заявка )готова)(?!\p{L})/iu;
const CHANGED = /(?<!\p{L})(скас|відмін(?!н)|видал|анул|змін|замін|перен)\p{L}*?(в|ла|но|на|[уюя]ю)(?!\p{L})/iu;
const NOT_YET = /(?<!\p{L})(не|буде|щоб|якщо|після)(?!\p{L})/iu;

// «Заявку створено», «ви записані на огляд», «підтвердіть запис», «продавець зателефонує». Але не «заявку ще не створено».
export function claimsBooking(text, { pending, requests, userPhones }) {
  // Модель переказує заявку, якої немає. Номер, якого користувач не писав, — лише приклад: «у форматі +380…».
  if (!pending && !requests.length && phonesIn(text).some((phone) => userPhones.includes(phone))) return true;
  const reports = (sentence, verb) => {
    const at = sentence.search(verb);
    return at >= 0 && ABOUT_BOOKING.test(sentence) && !NOT_YET.test(sentence.slice(0, at));
  };
  // Доки заявку не створено, «заявку скасовано» — правда: без згоди її й не буде.
  return sentences(text).some((s) => ASKS_TO_CONFIRM.test(s) || (PROMISES.test(s) && !UNKNOWN.test(s)) || reports(s, DONE) || (requests.length > 0 && reports(s, CHANGED)));
}

// Числа, які можна звірити з даними: «$17 900», «17,9 тис.», «214 000 км», «3.0 л», «258 к.с.», «2013».
const NUMBER =
  /(?<![\p{L}\d])(\$[ \u00a0\u202f]?)?(\d{1,3}(?:[ \u00a0\u202f.,]\d{3})+(?!\d)|\d+(?:[.,]\d+)?)(\s?(?:тис|тыс)[\p{L}.]*|k(?!\p{L}))?([\s\p{Pd}]?(?:\$(?![ \u00a0\u202f]?\d)|usd|дол|бакс|у\.\s?о|грн|₴|€|євр|км|km|кілом|килом|(?:л|к\.?\s?с|hp)(?!\p{L})|літр|литр|кінськ))?/giu;

function numbers(text) {
  return [...text.matchAll(NUMBER)].map(([raw, dollar, digits, thousands, suffix = '']) => {
    const number = /[ \u00a0\u202f.,]\d{3}/.test(digits) ? Number(digits.replace(/\D/g, '')) : Number(digits.replace(',', '.'));
    const value = thousands ? Math.round(number * 1000) : number;
    let unit = null; // дрібні числа без одиниць не перевіряємо: «5 авто», «id 101». І неповний телефон: «05012345»
    if (/^0\d/.test(digits)) return { raw, value, unit };
    if (/км|km|кілом|килом/i.test(suffix)) unit = 'km';
    else if (/^[\s\p{Pd}]?(л|к|hp)/iu.test(suffix)) unit = 'engine';
    else if (dollar || suffix) unit = 'money';
    else if (thousands || value >= 2100) unit = 'amount'; // «90 тисяч», «9 500»: ціна або пробіг
    else if (Number.isInteger(value) && value >= 1950) unit = 'year';
    return { raw: raw.trim(), value, unit };
  });
}

// «Близько $18 000» замість 17 900, «майже 240 тис. км» замість 239 000. Але не 219 000 замість 221 000.
const isRounded = (value, exact) =>
  Math.abs(exact - value) <= exact * 0.03 && [1000, 5000, 10_000].some((step) => value === Math.round(exact / step) * step);

// Числа, яких немає ні в джерелах, ні серед різниць між авто, які відкрила або знайшла модель.
export function unknownNumbers(text, sources, cars = []) {
  const known = sources.flatMap(numbers).map((n) => ({ value: n.value, unit: n.unit === 'year' ? 'year' : 'any' }));
  for (const a of cars) {
    for (const b of cars) {
      known.push({ value: a.price_usd - b.price_usd, unit: 'money' }, { value: a.mileage_km - b.mileage_km, unit: 'km' });
    }
  }
  const isKnown = ({ value, unit }) =>
    known.some((k) => {
      if (unit === 'year' || k.unit === 'year') return unit === k.unit && value === k.value;
      if (k.unit !== 'any' && unit !== 'amount' && unit !== k.unit) return false;
      return value === k.value || isRounded(value, k.value);
    });

  const statements = sentences(text).filter((s) => !isRequest(s)).join('\n');
  return numbers(statements.replace(PHONE_LIKE, (match) => (normalizePhone(match) ? '' : match)))
    .filter((n) => n.unit && !(n.unit === 'km' && n.value < 1000) && !isKnown(n)) // «6 л на 100 км»: 100 км — не пробіг
    .map((n) => n.raw);
}
