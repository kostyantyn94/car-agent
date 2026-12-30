import { bookingText, carLine, describeFilters } from './render.js';

// Остаточна відповідь користувачу. Модель пише лише зв'язний текст, а факти додає код:
// список авто, їхні характеристики, умови пошуку, усе про заявку.
// contextText — те, що модель побачить в історії. Список туди не входить: він є в стані діалогу,
// а побачивши його в історії, модель починає друкувати такі списки сама.
export function composeAnswer(turn, modelText) {
  const { view, booking } = turn;
  if (booking) {
    const text = bookingText[booking.status](booking);
    return { text, contextText: text, cars: booking.status === 'sold' ? [] : [booking.car] };
  }
  if (!view) return { text: modelText, contextText: modelText, cars: [] };

  if (view.type === 'search') {
    const intro = withoutList(modelText) || (view.cars.length ? 'Ось що знайшлося.' : 'За цими умовами нічого не знайдено.');
    return { text: [intro, ...searchFacts(view)].join('\n\n'), contextText: intro, cars: view.cars };
  }
  const facts = `Дані з оголошення:\n${view.cars.map((car) => `• ${carLine(car)}`).join('\n')}`;
  return { text: [modelText, facts].filter(Boolean).join('\n\n'), contextText: modelText || facts, cars: view.cars };
}

function searchFacts({ cars, total, uncertain, filters, first }) {
  const shown = cars.length < total && cars.length > 0 ? `, показано ${first}–${first + cars.length - 1}` : '';
  return [
    cars.map((car, i) => `${i + 1}. ${carLine(car)}`).join('\n'),
    total > 0 && cars.length === 0 ? 'Більше авто за цими умовами немає.' : '',
    `Умови пошуку: ${describeFilters(filters)}. Знайдено: ${total}${shown}.`,
    uncertain ? `Ще ${uncertain} авто не показано: пробіг у них не вказано або він суперечливий.` : '',
  ].filter(Boolean);
}

// Рядки списку від моделі прибираємо, інакше користувач побачить два списки.
const withoutList = (text) =>
  text
    .split('\n')
    .filter((line) => !/^\s*(\d+[.)]|[-*•|])\s*\S/.test(line))
    .join('\n')
    .trim();

// Суми й пробіги з тексту: «$17 900», «17,9 тис. доларів», «214 000 км».
const AMOUNT =
  /(?<![\p{L}\d])(\$\s?)?(\d{1,3}(?:[ \u00a0\u202f.,]\d{3})+(?!\d)|\d+(?:[.,]\d+)?)(\s?(?:тис|тыс)[\p{L}.]*)?(\s?(?:\$|usd|дол|км|km))?/giu;

function amounts(text) {
  return [...text.matchAll(AMOUNT)].map(([raw, dollar, number, thousands, unit]) => {
    const value = /[ \u00a0\u202f.,]\d{3}/.test(number) ? Number(number.replace(/\D/g, '')) : Number(number.replace(',', '.'));
    return { raw: raw.trim(), value: thousands ? value * 1000 : value, hasUnit: Boolean(dollar || unit) };
  });
}

// Ціни й пробіги, яких немає ні в даних, які бачила модель, ні серед різниць між показаними авто.
// Округлення до тисячі («близько $18 000») допускаємо.
export function unknownAmounts(text, seen, cars = []) {
  const known = seen.flatMap((s) => amounts(s).map((a) => a.value));
  for (const a of cars) for (const b of cars) known.push(a.price_usd - b.price_usd, a.mileage_km - b.mileage_km);
  return amounts(text)
    .filter((a) => a.hasUnit && a.value >= 1000 && !known.some((k) => Math.abs(k - a.value) <= 500))
    .map((a) => a.raw);
}
