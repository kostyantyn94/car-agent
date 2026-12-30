import { bookingText, carLine, describeFilters } from './render.js';

// Остаточна відповідь користувачу. Модель пише лише зв'язний текст, а факти додає код:
// список авто, їхні характеристики, умови пошуку, усе про заявку.
// contextText — те, що модель побачить в історії. Список туди не входить: він є в стані діалогу,
// а побачивши його в історії, модель починає друкувати такі списки сама.
export function composeAnswer(turn, modelText) {
  const { booking } = turn;
  if (booking) {
    const text = bookingText[booking.status](booking);
    return { text, contextText: text, cars: booking.status === 'sold' ? [] : [booking.car] };
  }
  const view = turn.view ?? viewFromText(modelText, turn.lastCars);
  if (!view) return { text: modelText, contextText: modelText, cars: [] };

  if (view.type === 'search') {
    const intro = withoutList(modelText) || (view.cars.length ? 'Ось що знайшлося.' : 'За цими умовами нічого не знайдено.');
    return { text: [intro, ...searchFacts(view)].join('\n\n'), contextText: intro, cars: view.cars };
  }
  const facts = `Дані з оголошення:\n${view.cars.map((car) => `• ${carLine(car)}. Продавець пише: «${car.description}»`).join('\n')}`;
  return { text: [modelText, facts].filter(Boolean).join('\n\n'), contextText: modelText || facts, cars: view.cars };
}

// Модель відповіла зі стану, без інструментів («найдешевший — BMW за $13 900»).
// Авто з останньої видачі впізнаємо за маркою й точною ціною, щоб cars відповідав тексту.
function viewFromText(text, lastCars) {
  const prices = amounts(text).filter((a) => a.unit === 'money').map((a) => a.value);
  const cars = lastCars.filter((car) => prices.includes(car.price_usd) && text.includes(car.brand));
  return cars.length ? { type: 'details', cars } : null;
}

function searchFacts({ cars, total, uncertain, filters, first, advice }) {
  const range = cars.length > 1 ? `${first}–${first + cars.length - 1}` : first;
  const shown = cars.length > 0 && cars.length < total ? `, показано ${range}` : '';
  return [
    cars.map((car, i) => `${i + 1}. ${carLine(car)}`).join('\n'),
    total > 0 && cars.length === 0 ? 'Більше авто за цими умовами немає.' : '',
    `Умови пошуку: ${describeFilters(filters)}. Знайдено: ${total}${shown}.`,
    advice,
    uncertain ? `Ще ${uncertain} авто не показано: пробіг у них не вказано або він суперечливий.` : '',
  ].filter(Boolean);
}

// Перелік авто від моделі прибираємо: і рядки списку, і речення з «перший», «другий».
// Інакше користувач побачить два списки, а номери в них можуть не збігтися.
const LIST_LINE = /^\s*(\d+[.)]|[-*•|])\s*\S/;
const ORDINAL = /(?<!\p{L})(перш|друг|трет|четверт|п['’]ят)(ий|ій|а|я|у|ю|е|є)(?!\p{L})/iu;
const withoutList = (text) =>
  text
    .split('\n')
    .filter((line) => !LIST_LINE.test(line))
    .map((line) => line.split(/(?<=[.!?])\s+/).filter((sentence) => !ORDINAL.test(sentence)).join(' '))
    .join('\n')
    .trim();

// Суми й пробіги з тексту: «$17 900», «17,9 тис. доларів», «214 000 км».
const AMOUNT =
  /(?<![\p{L}\d])(\$\s?)?(\d{1,3}(?:[ \u00a0\u202f.,]\d{3})+(?!\d)|\d+(?:[.,]\d+)?)(\s?(?:тис|тыс)[\p{L}.]*)?(\s?(?:\$(?!\s?\d)|usd|дол|грн|₴|€|євр|км|km|кілом|килом))?/giu;

function amounts(text) {
  return [...text.matchAll(AMOUNT)].map(([raw, dollar, number, thousands, suffix = '']) => {
    const value = /[ \u00a0\u202f.,]\d{3}/.test(number) ? Number(number.replace(/\D/g, '')) : Number(number.replace(',', '.'));
    const unit = /км|km|кілом|килом/i.test(suffix) ? 'km' : dollar || suffix ? 'money' : null;
    return { raw: raw.trim(), value: thousands ? value * 1000 : value, unit };
  });
}

// Ціни й пробіги, яких немає ні в даних, які бачила модель, ні серед різниць між показаними авто.
// Округлення до тисячі («близько $18 000») допускаємо.
export function unknownAmounts(text, seen, cars = []) {
  const known = seen.flatMap(amounts).map(({ value }) => ({ value, unit: null })); // у JSON числа без одиниць
  for (const a of cars) {
    for (const b of cars) {
      known.push({ value: a.price_usd - b.price_usd, unit: 'money' }, { value: a.mileage_km - b.mileage_km, unit: 'km' });
    }
  }
  const isKnown = (amount) => known.some((k) => (!k.unit || k.unit === amount.unit) && Math.abs(k.value - amount.value) <= 500);
  return amounts(text).filter((a) => a.unit && a.value >= 1000 && !isKnown(a)).map((a) => a.raw);
}
