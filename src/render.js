import { brandLabel, displayModel } from './normalize.js';

// Тексти, у яких не можна помилитися: характеристики авто, умови пошуку, усе про заявку.
// Їх складає код із даних БД, а не модель.

const FUEL = { petrol: 'бензин', diesel: 'дизель', hybrid: 'гібрид', electric: 'електро' };
const GEARBOX = { automatic: 'автомат', manual: 'механіка' };

const group = (n) => String(n).replace(/\B(?=(\d{3})+$)/g, ' ');
export const price = (n) => `$${group(n)}`;
export const carName = (car) => `${car.brand} ${car.model}, ${car.year}`;

export function mileage(car) {
  if (car.mileage_claimed_km) {
    return `пробіг суперечливий (${group(car.mileage_km)} км у полі, ${group(car.mileage_claimed_km)} км в описі)`;
  }
  return car.mileage_km == null ? 'пробіг не вказано' : `${group(car.mileage_km)} км`;
}

export function carLine(car) {
  const engine = [FUEL[car.fuel] ?? car.fuel, car.engine_l && `${car.engine_l.toFixed(1)} л`].filter(Boolean).join(' ');
  const facts = [price(car.price_usd), mileage(car), engine, GEARBOX[car.transmission] ?? car.transmission, car.city];
  return `${carName(car)} — ${facts.filter(Boolean).join(', ')}`;
}

const range = (label, from, to, format = String) =>
  from || to ? [label, from && `від ${format(from)}`, to && `до ${format(to)}`].filter(Boolean).join(' ') : null;

export function describeFilters(f) {
  const parts = [
    [f.brand && brandLabel(f.brand), f.model && displayModel(f.model)].filter(Boolean).join(' '),
    range('рік', f.year_from, f.year_to),
    range('ціна', f.price_from, f.price_to, price),
    range('пробіг', null, f.mileage_to, (n) => `${group(n)} км`),
    FUEL[f.fuel],
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : 'без обмежень';
}

const CONDITION = {
  brand: 'марка', model: 'модель', year_from: 'рік від', year_to: 'рік до', price_from: 'ціна від', price_to: 'ціна до',
  mileage_to: 'пробіг', fuel: 'пальне',
};

export function emptyAdvice(filters, { withoutOne, cheapest, models, modelExists }) {
  const brand = filters.brand && brandLabel(filters.brand);
  if (brand && !models.length) return `Марки ${brand} серед оголошень немає. Найдешевше авто інших марок коштує ${price(cheapest)}.`;
  if (brand && !modelExists) return `Моделі ${displayModel(filters.model)} серед оголошень ${brand} немає. Є: ${models.join(', ')}.`;
  const options = Object.entries(withoutOne).map(([key, n]) => `${CONDITION[key]} — ${n}`);
  return options.length
    ? `Скільки авто знайдеться, якщо прибрати одну умову: ${options.join(', ')}.`
    : 'Щоб щось знайти, треба послабити кілька умов одразу.';
}

const booking = ({ car, phone }) => `Авто: ${carName(car)}, ${price(car.price_usd)} (id ${car.id})\nТелефон: ${phone}`;

export const bookingText = {
  confirm: (b) =>
    `Перевірте заявку на огляд.\n${booking(b)}\n\nСтворити її? Напишіть «Так, підтверджую».${b.more ? '\nОформлюю по одній заявці: про наступне авто напишіть після цієї.' : ''}`,
  created: (b) => `Заявку на огляд створено.\n${booking(b)}`,
  exists: (b) => `Така заявка вже є, другу не створюю.\n${booking(b)}`,
  sold: ({ car }) => `${carName(car)} (id ${car.id}) уже продано, заявку на це авто створити не можна.`,
};
