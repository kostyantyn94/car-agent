import { z } from 'zod';
import { SORTS } from './cars.js';
import { FILTER_KEYS, FilterError, mergeFilters } from './filters.js';
import { brandKey, modelName, normalizePhone } from './normalize.js';
import { mileage } from './render.js';

const FUELS = ['petrol', 'diesel', 'hybrid', 'electric'];
const FUEL_ALIASES = {
  бензин: 'petrol', gasoline: 'petrol', gas: 'petrol', дизель: 'diesel', гібрид: 'hybrid', гибрид: 'hybrid',
  електро: 'electric', електричний: 'electric', электро: 'electric', ev: 'electric',
};

// Дешеві моделі часто передають "20 000" замість 20000. Таке число однозначне, приймаємо.
// "багато" лишається рядком і не проходить перевірку.
const toNumber = (v) => (typeof v === 'string' && /^\$?\s*\d[\d\s,]*$/.test(v) ? Number(v.replace(/[^\d]/g, '')) : v);
const int = (min, max) => z.preprocess(toNumber, z.number().int().min(min).max(max));
const name = z.string().trim().min(1).max(60);

const schemas = {
  search_cars: z.object({
    brand: name.optional(),
    model: z.preprocess((v) => (typeof v === 'number' ? String(v) : v), name).optional(),
    year_from: int(1950, 2100).optional(),
    year_to: int(1950, 2100).optional(),
    price_from: int(1, 10_000_000).optional(),
    price_to: int(1, 10_000_000).optional(),
    mileage_to: int(1, 5_000_000).optional(),
    fuel: z.preprocess((v) => (typeof v === 'string' ? (FUEL_ALIASES[v.toLowerCase()] ?? v.toLowerCase()) : v), z.enum(FUELS)).optional(),
    clear_filters: z.preprocess((v) => (typeof v === 'string' ? [v] : v), z.array(z.enum([...FILTER_KEYS, 'all']))).optional(),
    sort: z.enum(SORTS).optional(),
    page: int(1, 1000).optional(),
  }),
  get_car: z.object({ id: int(1, 2_147_483_647) }),
  get_model_summary: z.object({ brand: name, model: z.preprocess((v) => (typeof v === 'number' ? String(v) : v), name) }),
  create_viewing_request: z.object({ car_id: int(1, 2_147_483_647), phone: z.preprocess((v) => (typeof v === 'number' ? `+${v}` : v), z.string()) }),
};

const fn = (toolName, description, properties, required = []) => ({
  type: 'function',
  function: { name: toolName, description, parameters: { type: 'object', properties, required } },
});

export const toolDefinitions = [
  fn('search_cars', 'Шукає авто в продажу, повертає до 5. Передавай лише фільтри, які змінилися: решта зберігається автоматично.', {
    brand: { type: 'string', description: 'Марка латиницею: BMW' },
    model: { type: 'string', description: 'Модель латиницею без марки: X5' },
    year_from: { type: 'integer', description: 'Рік від' },
    year_to: { type: 'integer', description: 'Рік до' },
    price_from: { type: 'integer', description: 'Ціна від, USD' },
    price_to: { type: 'integer', description: 'Ціна до, USD' },
    mileage_to: { type: 'integer', description: 'Пробіг до, км' },
    fuel: { type: 'string', enum: FUELS },
    clear_filters: { type: 'array', items: { type: 'string', enum: [...FILTER_KEYS, 'all'] }, description: 'Фільтри, які користувач скасував' },
    sort: { type: 'string', enum: SORTS, description: 'Порядок, якщо користувач просить: cheapest — найдешевші спочатку' },
    page: { type: 'integer', description: 'Наступна сторінка для «покажи ще»: 2, 3…' },
  }),
  fn('get_car', 'Повні дані одного авто за id.', { id: { type: 'integer', description: 'id з останньої видачі' } }, ['id']),
  fn('get_model_summary', 'Які двигуни, пальне, роки й ціни є в оголошеннях певної моделі. Не змінює пошук.', {
    brand: { type: 'string' }, model: { type: 'string' },
  }, ['brand', 'model']),
  fn('create_viewing_request', 'Заявка на огляд. Перший виклик просить підтвердження в користувача, другий, після його згоди, створює заявку.', {
    car_id: { type: 'integer' }, phone: { type: 'string', description: 'Телефон, який написав користувач' },
  }, ['car_id', 'phone']),
];

const warnings = (car) => {
  if (car.mileage_claimed_km) return [`${mileage(car)}. Який правильний, невідомо`];
  return car.mileage_km == null ? ['продавець не вказав пробіг'] : [];
};

const brief = (car) => ({
  id: car.id, brand: car.brand, model: car.model, year: car.year, price_usd: car.price_usd, mileage_km: car.mileage_km,
  fuel: car.fuel, transmission: car.transmission, city: car.city,
  ...(warnings(car).length ? { warnings: warnings(car) } : {}),
});

const full = (car) => ({ ...brief(car), engine_l: car.engine_l, status: car.status, seller_description: car.description });

const fail = (code, message) => ({ error: { code, message } });

// turn — робочий стан одного повідомлення. Інструменти змінюють лише його:
// у базу він потрапляє однією транзакцією, коли відповідь готова.
const handlers = {
  async search_cars(args, turn, { cars }) {
    const { clear_filters: clear, sort, page, ...changes } = args;
    if (changes.model && !changes.brand) {
      const brands = await cars.brandsOfModel(changes.model);
      if (brands.length === 1) changes.brand = brands[0];
    }
    const { filters, notes } = mergeFilters(turn.filters, changes, clear);
    const found = await cars.search(filters, { sort, page });
    turn.filters = filters;
    turn.searched = true;
    turn.view = { type: 'search', cars: found.cars };

    if (found.unknownMileage) notes.push(`ще ${found.unknownMileage} авто не показано, бо пробіг не вказано`);
    return {
      filters,
      total: found.total,
      page: page ?? 1,
      cars: found.cars.map(brief),
      ...(notes.length ? { notes } : {}),
      ...(found.total === 0 ? { why_empty: await cars.explainEmpty(filters) } : {}),
    };
  },

  async get_car({ id }, turn, { cars }) {
    const car = await cars.get(id);
    if (!car) return fail('car_not_found', `Авто з id ${id} немає. Візьми id з останньої видачі.`);
    if (car.status !== 'active') return fail('car_sold', `Авто ${id} (${car.brand} ${car.model}, ${car.year}) уже продане.`);
    const shown = turn.view?.type === 'details' ? turn.view.cars : [];
    turn.view = { type: 'details', cars: shown.some((c) => c.id === id) ? shown : [...shown, car] };
    return full(car);
  },

  async get_model_summary({ brand, model }, _turn, { cars }) {
    const variants = await cars.modelSummary(brandKey(brand), modelName(model));
    return variants.length
      ? { source: 'активні оголошення в нашій базі, не каталог виробника', variants }
      : fail('no_listings', `Оголошень ${brand} ${model} зараз немає, тому даних про двигуни теж немає.`);
  },

  async create_viewing_request({ car_id: carId, phone: rawPhone }, turn, { cars }) {
    if (turn.booking) return fail('one_request_at_a_time', 'За одне повідомлення оформлюємо одну заявку.');

    const phone = normalizePhone(rawPhone);
    if (!phone) return fail('invalid_phone', 'Некоректний номер. Попроси телефон у форматі +380XXXXXXXXX.');

    const { pending } = turn;
    const same = pending?.car_id === carId && pending?.phone === phone;
    if (turn.confirmed && !same) {
      return fail('confirmation_mismatch', `Користувач підтвердив іншу заявку: car_id=${pending.car_id}, phone=${pending.phone}.`);
    }
    if (!turn.userDigits.includes(phone.slice(-9))) {
      return fail('phone_not_from_user', 'Користувач не називав цього номера. Попроси його телефон.');
    }
    const car = await cars.get(carId);
    if (!car) return fail('car_not_found', `Авто з id ${carId} немає. Візьми id з останньої видачі.`);
    if (car.status !== 'active') {
      // Підтверджувати більше нічого: авто продали, поки користувач думав.
      if (same) Object.assign(turn, { pending: null, confirmed: false });
      return fail('car_sold', `Авто ${carId} уже продане.`);
    }

    turn.view = { type: 'booking', cars: [car] };
    if (turn.requests.some((r) => r.car_id === carId && r.phone === phone)) {
      turn.booking = { status: 'exists', car, phone };
    } else if (turn.confirmed && same) {
      turn.booking = { status: 'created', car, phone };
    } else {
      turn.booking = { status: 'confirm', car, phone };
    }
    return { status: { confirm: 'confirmation_required', created: 'created', exists: 'already_exists' }[turn.booking.status], car_id: carId, phone };
  },
};

export async function runTool(toolName, rawArgs, turn, deps) {
  if (!Object.hasOwn(handlers, toolName)) {
    return fail('unknown_tool', `Інструмента ${toolName} немає. Доступні: ${Object.keys(handlers).join(', ')}.`);
  }
  let input;
  try {
    input = typeof rawArgs === 'string' ? JSON.parse(rawArgs || '{}') : (rawArgs ?? {});
  } catch {
    return fail('invalid_json', 'Аргументи мають бути коректним JSON.');
  }
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return fail('invalid_arguments', 'Аргументи мають бути об\'єктом.');
  }

  // null і "" слабкі моделі ставлять замість «не вказано». Фільтр це не скасовує: для цього є clear_filters.
  const given = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== null && v !== ''));
  const schema = schemas[toolName];
  const parsed = schema.safeParse(given);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`).join('; ');
    return fail('invalid_arguments', `${details}. Стан пошуку не змінено.`);
  }

  try {
    const result = await handlers[toolName](parsed.data, turn, deps);
    const ignored = [
      ...Object.keys(given).filter((k) => !(k in schema.shape)).map((k) => `${k}: такого параметра немає, проігноровано`),
      ...(toolName === 'search_cars'
        ? Object.keys(input).filter((k) => input[k] === null && turn.filters[k] != null)
            .map((k) => `${k}: null проігноровано, фільтр діє; щоб скасувати, передай clear_filters`)
        : []),
    ];
    return ignored.length ? { ...result, ignored } : result;
  } catch (err) {
    if (err instanceof FilterError) return fail('invalid_arguments', `${err.message}. Стан пошуку не змінено.`);
    throw err;
  }
}
