import { brandKey, isKnownBrand, normalizePhone, PHONE_LIKE } from './normalize.js';
import { bookingStatus } from './render.js';

// Перевірка тексту моделі перед тим, як його побачить користувач.

const NOT_FOR_HUMANS = /[a-z]_[a-z]|^[{[`]/i; // search_cars, price_to, <tool_call>, голий JSON
const SEARCH_CLAIM = /знайдено|знайш(?:ов|ла|лося|лось)/i;
// «Місто не вказано»: так можна сказати лише про дані, які в оголошеннях справді бувають. «Графік роботи не вказано» — правда.
const DENIAL = /не (?:вказан|зазначен)|відсутн|недоступн/i;
const FIELD = /міст|розташ|пробіг|цін|пальн|двигун|короб/i;
export const ORDINAL = /(?<!\p{L})(перш|друг|трет|четверт|п['’]ят)(ий|ій|им|ім|а|я|у|ю|е|є|ої|ою|ь?ого|ь?ому)(?!\p{L})/iu;
// Виклик відхилено ще до виконання. «Нічого не знайдено» після нього — неправда: пошуку не було.
const NOT_RUN = /^(unknown_tool|invalid_json|invalid_arguments)$/;
const hasPhone = (text) => (text.match(PHONE_LIKE) ?? []).some(normalizePhone);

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
  // Якщо в повідомленні є телефон, а оформити заявку модель навіть не пробувала, теж перепитуємо її (один раз).
  const tried = toolCalls.some((call) => call.name === 'create_viewing_request');
  if (claimsBooking(text, turn) || (firstTry && !tried && hasPhone(turn.userText))) {
    return {
      code: 'booking_without_tool',
      message: 'Цим повідомленням заявку не створено. Якщо користувач хоче на огляд і відомі авто й телефон, виклич create_viewing_request: підтвердження він запитає сам. Якщо чогось бракує, попроси лише це.',
      fallback: bookingStatus(turn),
    };
  }

  // Факти — лише з інструментів цього ходу та фільтрів. Минулі відповіді й слова користувача не рахуються:
  // по пам'яті модель плутає дані, а на «правда, що пробіг 90 000?» просто погоджується.
  const sources = [JSON.stringify(turn.filters), ...toolCalls.map((call) => JSON.stringify(call.result))];
  const unknown = unknownNumbers(text, sources, turn.details.length ? turn.details : turn.list?.cars);
  const hasResults = toolCalls.some(({ result }) => !NOT_RUN.test(result.error?.code));
  const claim = hasResults ? null : claimWithoutTool(text, firstTry && turn.lastCars.length > 0);
  if (unknown.length || claim) {
    const hint = hasResults
      ? 'Відповідай лише за отриманими результатами. Чого там немає, про те скажи «в оголошенні не вказано».'
      : 'Спершу виклич інструмент: get_car для авто, про які йдеться, або search_cars для нового пошуку.';
    return {
      code: 'unverified_facts',
      message: `Цього немає в результатах інструментів: ${[...unknown, claim].filter(Boolean).join(', ')}. ${hint}`,
      fallback: 'Не вдалося підтвердити відповідь даними оголошень. Уточніть, будь ласка, марку, модель або бюджет.',
    };
  }
  return null;
}

// Крапка в «2013 р. з пробігом» речення не закінчує.
export const sentences = (text) => text.split(/(?<=[.!?…])\s+(?=[^\p{Ll}\d])|\n/u);
export const questionsIn = (text) => sentences(text).filter((s) => s.trim().endsWith('?')).join(' ');

// Твердження про дані, хоча модель не викликала жодного інструмента: «нічого не знайдено», «місто не вказано»,
// «другий продається у Львові». Про останнє перепитуємо лише раз: марку можна назвати й без фактів («можу показати BMW»).
function claimWithoutTool(text, checkCars) {
  const aboutCar = (s) => ORDINAL.test(s) || s.split(/[^\p{L}-]+/u).some((word) => isKnownBrand(brandKey(word)));
  return sentences(text).find(
    (s) => SEARCH_CLAIM.test(s) || (DENIAL.test(s) && FIELD.test(s)) || (checkCars && !s.trim().endsWith('?') && aboutCar(s)),
  );
}

const ASKS_TO_CONFIRM = /підтвердіть|підтверди(?!\p{L})|підтверджуєте|(?<!після (?:вашого )?)підтвердження|менеджер/iu;
const ABOUT_BOOKING = /заявк|огляд|осмотр|(?<!\p{L})(ви|вас|вы)(?!\p{L})/iu;
// «створено», «оформив», «записані», «створюю». Але не «створити», «оформлю», «оформлення»: це ще не звіт про зроблене.
const DONE =
  /(?<!\p{L})((створ|оформ|прийня(?!тн)|принят|надісла|відправ|переда(?!ч)|записа|зареєстр|заплан|заброн|підтвердж|созда)\p{L}*?(в|ла|но|на|ні|ны|ний|то|та|юю)|записую|готова)(?!\p{L})/iu;
const NOT_YET = /(?<!\p{L})(не|буде|щоб|якщо|після)(?!\p{L})/iu;

// «Заявку створено», «ви записані на огляд», «підтвердіть запис». Але не «заявку ще не створено».
export function claimsBooking(text, { pending, requests }) {
  if (!pending && !requests.length && hasPhone(text)) return true; // модель переказує заявку, якої немає
  return sentences(text).some((s) => ASKS_TO_CONFIRM.test(s) || (ABOUT_BOOKING.test(s) && DONE.test(s) && !NOT_YET.test(s)));
}

// Числа, які можна звірити з даними: «$17 900», «17,9 тис.», «214 000 км», «3.0 л», «258 к.с.», «2013».
const NUMBER =
  /(?<![\p{L}\d])(\$\s?)?(\d{1,3}(?:[ \u00a0\u202f.,]\d{3})+(?!\d)|\d+(?:[.,]\d+)?)(\s?(?:тис|тыс)[\p{L}.]*|k(?!\p{L}))?([\s-]?(?:\$(?!\s?\d)|usd|дол|бакс|у\.\s?о|грн|₴|€|євр|км|km|кілом|килом|(?:л|к\.?\s?с|hp)(?!\p{L})|літр|литр))?/giu;

function numbers(text) {
  return [...text.matchAll(NUMBER)].map(([raw, dollar, digits, thousands, suffix = '']) => {
    const number = /[ \u00a0\u202f.,]\d{3}/.test(digits) ? Number(digits.replace(/\D/g, '')) : Number(digits.replace(',', '.'));
    const value = thousands ? Math.round(number * 1000) : number;
    let unit = null; // дрібні числа без одиниць не перевіряємо: «5 авто», «id 101»
    if (/км|km|кілом|килом/i.test(suffix)) unit = 'km';
    else if (/^[\s-]?(л|к|hp)/i.test(suffix)) unit = 'engine';
    else if (dollar || suffix) unit = 'money';
    else if (thousands || value >= 2100) unit = 'amount'; // «90 тисяч», «9 500»: ціна або пробіг
    else if (Number.isInteger(value) && value >= 1950) unit = 'year';
    return { raw: raw.trim(), value, unit };
  });
}

// «Близько $18 000» замість 17 900, «майже 240 тис. км» замість 239 000. Але не 219 000 замість 221 000.
const isRounded = (value, exact) =>
  Math.abs(exact - value) <= exact * 0.03 && [1000, 5000, 10_000].some((step) => value === Math.round(exact / step) * step);

// Числа, яких немає ні в джерелах, ні серед різниць між показаними авто.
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

  // Запитання не перевіряємо: «Пошукати до $25 000?» — це пропозиція, а не факт про авто.
  const statements = sentences(text).filter((s) => !s.trim().endsWith('?')).join('\n');
  return numbers(statements.replace(PHONE_LIKE, (match) => (normalizePhone(match) ? '' : match)))
    .filter((n) => n.unit && !(n.unit === 'km' && n.value < 1000) && !isKnown(n)) // «6 л на 100 км»: 100 км — не пробіг
    .map((n) => n.raw);
}
