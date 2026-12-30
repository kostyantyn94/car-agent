// Тексти, у яких не можна помилитися: список авто, підтвердження та результат заявки.
// Їх складає код із даних БД, а не модель.

const FUEL = { petrol: 'бензин', diesel: 'дизель', hybrid: 'гібрид', electric: 'електро' };
const group = (n) => String(n).replace(/\B(?=(\d{3})+$)/g, ' ');

export const price = (n) => `$${group(n)}`;
export const carName = (car) => `${car.brand} ${car.model}, ${car.year}`;

export function mileage(car) {
  if (car.mileage_claimed_km) {
    return `пробіг суперечливий: ${group(car.mileage_km)} км у полі, ${group(car.mileage_claimed_km)} км в описі`;
  }
  return car.mileage_km == null ? 'пробіг не вказано' : `${group(car.mileage_km)} км`;
}

export function carList(cars) {
  return cars
    .map((c, i) => {
      const engine = [c.engine_l && `${c.engine_l.toFixed(1)} л`, FUEL[c.fuel] ?? c.fuel].filter(Boolean).join(' ');
      return `${i + 1}. ${carName(c)} — ${[price(c.price_usd), mileage(c), engine, c.city].filter(Boolean).join(', ')}`;
    })
    .join('\n');
}

// Якщо показуємо список самі, рядки списку від моделі прибираємо: інакше буде два списки.
export const withoutModelList = (text) =>
  text
    .split('\n')
    .filter((line) => !/^\s*(\d+[.)]|[-*•|])\s*\S/.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

// Про суперечливий або відсутній пробіг користувач дізнається, навіть якщо модель про це забула.
export function missingWarnings(text, cars) {
  const digits = text.replace(/(\d)[\s\u00a0\u202f.,](?=\d{3})/g, '$1');
  return cars
    .filter((c) => {
      if (c.mileage_claimed_km) {
        const both = [c.mileage_km, c.mileage_claimed_km];
        return !both.every((km) => digits.includes(String(km)) || digits.includes(`${km / 1000} тис`));
      }
      return c.mileage_km == null && !/пробіг/i.test(text);
    })
    .map((c) => `Зверніть увагу: ${carName(c)} — ${mileage(c)}.`);
}

export const bookingText = {
  confirm: ({ car, phone }) =>
    `Перевірте заявку на огляд:\nАвто: ${carName(car)}, ${price(car.price_usd)} (id ${car.id})\nТелефон: ${phone}\n\nСтворити заявку? Напишіть «Так, підтверджую».`,
  created: ({ car, phone }) =>
    `Заявку на огляд створено.\nАвто: ${carName(car)}, ${price(car.price_usd)} (id ${car.id})\nТелефон: ${phone}`,
  exists: ({ car, phone }) => `Така заявка вже є: ${carName(car)} (id ${car.id}), телефон ${phone}. Другу не створюю.`,
};
