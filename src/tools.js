import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { PAGE_SIZE, SORTS } from './cars.js';
import { ToolError } from './errors.js';
import { FILTER_KEYS, mergeFilters } from './filters.js';
import { parseJson } from './json.js';
import { brandKey, modelName, normalizePhone } from './normalize.js';
import { emptyAdvice, mileage } from './render.js';

const FUELS = ['petrol', 'diesel', 'hybrid', 'electric'];
const FUEL_ALIASES = {
  бензин: 'petrol', gasoline: 'petrol', дизель: 'diesel', гібрид: 'hybrid', гибрид: 'hybrid', електро: 'electric', электро: 'electric',
};

// Дешеві моделі часто передають "20 000" замість 20000. Таке число однозначне, приймаємо.
// "багато" лишається рядком і не проходить перевірку.
const toNumber = (v) => (typeof v === 'string' && /^\$?\s*\d[\d\s,]*$/.test(v) ? Number(v.replace(/\D/g, '')) : v);
const int = (min, max) => z.preprocess(toNumber, z.number().int().min(min).max(max));
const text = z.preprocess((v) => (typeof v === 'number' ? String(v) : v), z.string().trim().min(1).max(60));
const carId = int(1, 2_147_483_647);
const position = int(1, 1000);

const schemas = {
  search_cars: z.object({
    brand: text.optional(),
    model: text.optional(),
    year_from: int(1950, 2100).optional(),
    year_to: int(1950, 2100).optional(),
    price_from: int(1, 10_000_000).optional(),
    price_to: int(1, 10_000_000).optional(),
    mileage_to: int(1, 5_000_000).optional(),
    fuel: z.preprocess((v) => FUEL_ALIASES[String(v).toLowerCase()] ?? String(v).toLowerCase(), z.enum(FUELS)).optional(),
    clear_filters: z.array(z.enum([...FILTER_KEYS, 'all'])).optional(),
    sort: z.enum(SORTS).optional(),
    show_more: z.boolean().optional(),
  }),
  get_car: z.object({ id: carId.optional(), position: position.optional() }),
  get_model_summary: z.object({ brand: text, model: text }),
  create_viewing_request: z.object({ car_id: carId.optional(), position: position.optional(), phone: text }),
};

const tool = (name, description, properties, required = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});
const POSITION = { type: 'integer', description: 'Номер в останній видачі: «перший» = 1, «третій» = 3' };

export const toolDefinitions = [
  tool('search_cars', 'Шукає авто в продажу, повертає до 5. Передавай лише фільтри, які змінилися в цьому повідомленні: решта зберігається.', {
    brand: { type: 'string', description: 'Марка латиницею: BMW' },
    model: { type: 'string', description: 'Модель латиницею без марки: X5' },
    year_from: { type: 'integer', description: 'Рік від' },
    year_to: { type: 'integer', description: 'Рік до' },
    price_from: { type: 'integer', description: 'Ціна від, USD' },
    price_to: { type: 'integer', description: 'Ціна до, USD' },
    mileage_to: { type: 'integer', description: 'Пробіг до, км' },
    fuel: { type: 'string', enum: FUELS },
    clear_filters: {
      type: 'array', items: { type: 'string', enum: [...FILTER_KEYS, 'all'] },
      description: 'Фільтри, які користувач скасував: «будь-яка ціна» → ["price_from","price_to"]. 0 чи null фільтр не скасовує. all — почати заново',
    },
    sort: { type: 'string', enum: SORTS, description: 'Лише якщо користувач просить інший порядок' },
    show_more: { type: 'boolean', description: 'true для «покажи ще»: наступні авто за тими самими умовами' },
  }),
  tool('get_car', 'Повні дані одного авто. Передай position або id.', {
    position: POSITION,
    id: { type: 'integer', description: 'id авто, якщо користувач назвав його' },
  }),
  tool('get_model_summary', 'Які двигуни, роки й ціни є в оголошеннях певної моделі. Для загальних запитань; пошук не змінює.', {
    brand: { type: 'string' }, model: { type: 'string' },
  }, ['brand', 'model']),
  tool('create_viewing_request', 'Заявка на огляд авто. Сам запитує підтвердження в користувача, тому викликай одразу, щойно відомі авто й телефон.', {
    position: POSITION,
    car_id: { type: 'integer', description: 'id авто, якщо номер у видачі невідомий' },
    phone: { type: 'string', description: 'Телефон, який написав користувач' },
  }, ['phone']),
];

// Видача, на яку посилаються «перший» і «другий»: пошук у цьому ж повідомленні або збережена в БД.
export const currentResults = (turn) =>
  turn.view?.type === 'search' && turn.view.cars.length
    ? { ids: turn.view.cars.map((car) => car.id), sort: turn.view.sort, page: turn.view.page }
    : turn.lastSearch;

async function resolveCar({ id, position: place }, turn, cars) {
  let wanted = id;
  if (place) {
    const ids = currentResults(turn)?.ids ?? [];
    wanted = ids[place - 1];
    if (!wanted) {
      throw new ToolError('position_not_found', ids.length ? `В останній видачі лише ${ids.length} авто, номера ${place} немає.` : 'Видачі ще не було, спочатку знайди авто.');
    }
    if (id && id !== wanted) throw new ToolError('invalid_arguments', `Номер ${place} у видачі — це id ${wanted}, а не ${id}. Передай щось одне.`);
  }
  if (!wanted) throw new ToolError('invalid_arguments', 'Передай position або id авто.');
  const [car] = await cars.getMany([wanted]);
  if (!car) throw new ToolError('car_not_found', `Авто з id ${wanted} немає. Візьми авто з останньої видачі.`);
  return car;
}

const forModel = (car) => ({
  id: car.id, brand: car.brand, model: car.model, year: car.year, price_usd: car.price_usd, mileage_km: car.mileage_km,
  ...((car.mileage_km == null || car.mileage_claimed_km) && { warning: mileage(car) }),
  fuel: car.fuel, engine_l: car.engine_l, transmission: car.transmission, city: car.city,
});

// turn — робочий стан одного повідомлення. Інструменти змінюють лише його,
// а в базу він потрапляє однією транзакцією, коли відповідь готова.
const handlers = {
  async search_cars({ clear_filters: clear = [], sort: newSort, show_more: showMore, ...changes }, turn, cars) {
    if (changes.model && !changes.brand) {
      const brands = await cars.brandsOfModel(changes.model);
      if (brands.length === 1) [changes.brand] = brands;
    }
    const { filters, notes } = mergeFilters(turn.filters, changes, clear);
    const previous = currentResults(turn);
    const sort = newSort ?? (clear.includes('all') ? null : previous?.sort) ?? 'newest';
    const isNextPage = showMore && previous && sort === previous.sort && isDeepStrictEqual(filters, turn.filters);
    const page = isNextPage ? previous.page + 1 : 1;

    const found = await cars.search(filters, { sort, page });
    turn.filters = filters;
    const advice = found.total === 0 ? emptyAdvice(filters, await cars.explainEmpty(filters)) : null;
    turn.view = { type: 'search', ...found, filters, sort, page, first: (page - 1) * PAGE_SIZE + 1, advice };
    return {
      filters,
      total: found.total,
      cars: found.cars.map(forModel),
      ...(notes.length && { notes }),
      ...(advice && { why_empty: advice }),
    };
  },

  async get_car(args, turn, cars) {
    const car = await resolveCar(args, turn, cars);
    if (car.status !== 'active') throw new ToolError('car_sold', `Авто ${car.id} (${car.brand} ${car.model}, ${car.year}) уже продане.`);
    // Якщо в цьому ж повідомленні був пошук, користувач бачить його видачу, а не окрему картку.
    if (turn.view?.type !== 'search') {
      const shown = turn.view?.cars ?? [];
      turn.view = { type: 'details', cars: [...shown.filter((c) => c.id !== car.id), car] };
    }
    return { ...forModel(car), seller_description: car.description };
  },

  async get_model_summary({ brand, model }, _turn, cars) {
    const variants = await cars.modelSummary(brandKey(brand), modelName(model));
    if (!variants.length) throw new ToolError('no_listings', `Оголошень ${brand} ${model} зараз немає, тому даних про двигуни теж немає.`);
    return { source: 'лише активні оголошення в нашій базі, не каталог виробника', variants };
  },

  async create_viewing_request(args, turn, cars) {
    if (turn.booking) {
      turn.booking.more = true;
      throw new ToolError('one_request_at_a_time', 'За одне повідомлення оформлюємо одну заявку.');
    }
    // Після згоди користувача аргументи моделі нічого не вирішують: беремо саме те, що він підтвердив.
    const car = turn.confirmed ? turn.pending.car : await resolveCar({ id: args.car_id, position: args.position }, turn, cars);
    const phone = turn.confirmed ? turn.pending.phone : userPhone(args.phone, turn);

    let status = turn.confirmed ? 'created' : 'confirm';
    if (turn.requests.some((r) => r.car_id === car.id && r.phone === phone)) status = 'exists';
    if (car.status !== 'active') status = 'sold';
    turn.booking = { status, car, phone };
    return { status, car_id: car.id, phone };
  },
};

function userPhone(raw, turn) {
  const phone = normalizePhone(raw);
  if (!phone) throw new ToolError('invalid_phone', 'Некоректний номер. Попроси телефон у форматі +380XXXXXXXXX.');
  if (!turn.userDigits.includes(phone.slice(-9))) throw new ToolError('phone_not_from_user', 'Користувач не називав цього номера. Попроси його телефон.');
  return phone;
}

// Повертає результат для моделі. Помилки моделі (не той інструмент, погані аргументи, вигаданий id)
// теж є результатом: модель бачить пояснення і може виправитися, а стан діалогу не змінюється.
export async function runTool(name, rawArgs, turn, cars) {
  try {
    if (!Object.hasOwn(handlers, name)) {
      throw new ToolError('unknown_tool', `Інструмента ${name} немає. Доступні: ${Object.keys(handlers).join(', ')}.`);
    }
    const { args, ignored } = parseArgs(name, rawArgs, turn);
    const result = await handlers[name](args, turn, cars);
    return ignored.length ? { ...result, ignored } : result;
  } catch (err) {
    if (err instanceof ToolError) return { error: { code: err.code, message: err.message } };
    throw err; // збій бази чи помилка в коді — це вже не провина моделі
  }
}

function parseArgs(name, rawArgs, turn) {
  let input;
  try {
    input = parseJson(rawArgs || '{}');
  } catch {
    throw new ToolError('invalid_json', 'Аргументи мають бути коректним JSON.');
  }
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new ToolError('invalid_arguments', 'Аргументи мають бути об\'єктом.');
  }
  // Слабкі моделі заповнюють усі поля: null, "", 0, false і [] означають у них «не вказано».
  // Number() перетворює кожне з них на 0. Фільтр це не скасовує: для цього є clear_filters.
  const given = Object.fromEntries(Object.entries(input).filter(([, v]) => Number(v) !== 0));
  const parsed = schemas[name].safeParse(given);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new ToolError('invalid_arguments', `${details}. Стан пошуку не змінено.`);
  }
  const ignored = Object.keys(input)
    .filter((key) => !Object.hasOwn(schemas[name].shape, key) || (input[key] === null && turn.filters[key] != null))
    .map((key) => (input[key] === null ? `${key}: фільтр діє далі; щоб скасувати, передай clear_filters` : `${key}: такого параметра немає`));
  return { args: parsed.data, ignored };
}
