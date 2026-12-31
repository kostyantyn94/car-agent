import { brandLabel, displayModel } from './normalize.js';

// Тексти, у яких не можна помилитися: характеристики авто, умови пошуку, усе про заявку.
// Їх складає код із даних БД, а не модель.

const FUEL = { petrol: 'бензин', diesel: 'дизель', hybrid: 'гібрид', electric: 'електро' };
const GEARBOX = { automatic: 'автомат', manual: 'механіка' };

const group = (n) => String(n).replace(/\B(?=(\d{3})+$)/g, ' ');
export const price = (n) => `$${group(n)}`;
export const carName = (car) => `${car.brand} ${car.model}, ${car.year}`;

export function mileage(car) {
  const [field, claimed] = [car.mileage_km, car.mileage_claimed_km];
  if (field == null) return claimed ? `пробіг лише зі слів продавця: ${group(claimed)} км` : 'пробіг не вказано';
  return claimed ? `пробіг суперечливий (${group(field)} км у полі, ${group(claimed)} км в описі)` : `${group(field)} км`;
}

const engine = ({ fuel, engine_l }) => [FUEL[fuel] ?? fuel, engine_l && `${engine_l.toFixed(1)} л`].filter(Boolean).join(' ');

export function carLine(car) {
  const facts = [price(car.price_usd), mileage(car), engine(car), GEARBOX[car.transmission] ?? car.transmission, car.city];
  return `${carName(car)} — ${facts.filter(Boolean).join(', ')}`;
}

// Хто дешевший, новіший і менше їздив. Рахує код: модель у висновках плутається («17 900 проти 13 900, перший дешевший»).
export function comparison(cars) {
  const least = (label, values, show = () => '') => {
    const min = Math.min(...values); // якщо серед значень є NaN, то й min — NaN, переможця немає
    const winners = cars.filter((_, i) => values[i] === min);
    return winners.length && winners.length < cars.length ? `${label}: ${winners.map(carName).join('; ')}${show(min)}.` : '';
  };
  return [
    least('Найдешевше', cars.map((car) => car.price_usd), (n) => ` (${price(n)})`),
    least('Найновіше', cars.map((car) => -car.year)),
    least('Найменший пробіг', cars.map((car) => (car.mileage_claimed_km ? NaN : car.mileage_km ?? NaN)), (n) => ` (${group(n)} км)`),
  ].filter(Boolean).join(' ');
}

const span = (min, max, format = String) => (min === max ? format(min) : `${format(min)}–${format(max)}`);

// Рядок зведення: одна модель з одним двигуном.
export const summaryLine = (name, v) =>
  `${name}, ${engine(v)} — оголошень: ${v.listings}, рік ${span(v.year_min, v.year_max)}, ціна ${span(v.price_min_usd, v.price_max_usd, price)}`;

const range = (label, from, to, format = String) =>
  from || to ? [label, from && `від ${format(from)}`, to && `до ${format(to)}`].filter(Boolean).join(' ') : null;

const SORT = {
  newest: 'спершу новіші', cheapest: 'спершу дешевші', most_expensive: 'спершу дорожчі', lowest_mileage: 'спершу з меншим пробігом',
};

export function describeSearch(f, sort) {
  const parts = [
    [f.brand && brandLabel(f.brand), f.model && displayModel(f.model)].filter(Boolean).join(' '),
    range('рік', f.year_from, f.year_to),
    range('ціна', f.price_from, f.price_to, price),
    range('пробіг', null, f.mileage_to, (n) => `${group(n)} км`),
    FUEL[f.fuel],
  ].filter(Boolean);
  return `${parts.join(', ') || 'без обмежень'}; ${SORT[sort]}`;
}

const CONDITION = {
  brand: 'марка', model: 'модель', year_from: 'рік від', year_to: 'рік до', price_from: 'ціна від', price_to: 'ціна до',
  mileage_to: 'пробіг', fuel: 'пальне',
};

export function emptyAdvice(filters, { withoutOne, cheapest, models, modelExists }) {
  const brand = filters.brand && brandLabel(filters.brand);
  if (brand && !models.length) return `Марки ${brand} серед оголошень немає. Найдешевше авто інших марок коштує ${price(cheapest)}. Щоб шукати серед них, напишіть «будь-яка марка».`;
  if (brand && !modelExists) return `Моделі ${displayModel(filters.model)} серед оголошень ${brand} немає. Є: ${models.join(', ')}.`;
  const options = Object.entries(withoutOne).map(([key, n]) => `${CONDITION[key]} — ${n}`);
  return options.length
    ? `Скільки авто знайдеться, якщо прибрати одну умову: ${options.join(', ')}.`
    : 'Щоб щось знайти, треба послабити кілька умов одразу.';
}

const booking = ({ car, phone }) => `Авто: ${carName(car)}, ${price(car.price_usd)} (id ${car.id})\nТелефон: ${phone}`;
const ASK = 'Усе правильно? Напишіть «Так, підтверджую», і я створю заявку.';

export const bookingText = {
  confirm: (b) => `Перевірте заявку на огляд.\n${booking(b)}\n\n${ASK}`,
  created: (b) => `Заявку на огляд створено.\n${booking(b)}`,
  exists: (b) => `Така заявка вже є, другу не створюю.\n${booking(b)}`,
  sold: ({ car }) => `${carName(car)} (id ${car.id}) уже продано, заявку на це авто створити не можна.`,
};

// Що насправді відбувається із заявками. Показуємо замість тексту моделі, якщо вона про це вигадує.
export function bookingStatus({ pending, requests }) {
  if (pending) return `Заявку ще не створено, чекаю на ваше підтвердження.\n${booking(pending)}\n\n${ASK}`;
  if (!requests.length) return 'Заявку ще не створено. Напишіть, яке авто з видачі вас цікавить, і ваш номер телефону.';
  const list = requests.map((r) => `• ${carName(r)} (id ${r.car_id}), телефон ${r.phone}`).join('\n');
  return `Створені заявки:\n${list}\nЗмінити чи скасувати їх тут не можна. Щоб записатися на інше авто, назвіть його.`;
}
