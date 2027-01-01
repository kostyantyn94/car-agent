import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { PAGE_SIZE, SORTS } from './cars.js';
import { ToolError } from './errors.js';
import { bestSort, cancelledByUser, carsByPrice, cheaperLimit, choosesCar, FILTER_KEYS, isBestHidden, limitWords, mergeFilters, namesNumber, notAsked } from './filters.js';
import { parseJson } from './json.js';
import { brandKey, brandLabel, displayModel, mentions, modelName, normalizePhone, positionOf, splitName, wordsIn } from './normalize.js';
import { carIds, comparison, emptyAdvice, mileage } from './render.js';

const FUELS = ['petrol', 'diesel', 'hybrid', 'electric'];
const FUEL_ALIASES = new Map(Object.entries({
  бензин: 'petrol', gasoline: 'petrol', дизель: 'diesel', гібрид: 'hybrid', гибрид: 'hybrid', електро: 'electric', электро: 'electric',
}));

// Дешеві моделі часто передають "20 000" замість 20000. Таке число однозначне, приймаємо.
// "багато" лишається рядком і не проходить перевірку.
const toNumber = (v) => (typeof v === 'string' && /^\$?\s*\d[\d\s,]*$/.test(v) ? Number(v.replace(/\D/g, '')) : v);
const toFuel = (v) => (typeof v === 'string' ? (FUEL_ALIASES.get(v.toLowerCase()) ?? v.toLowerCase()) : v);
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
    fuel: z.preprocess(toFuel, z.enum(FUELS)).optional(),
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
const POSITION = { type: 'integer', description: 'Номер у видачі, яку бачить користувач: «перший» = 1, «третій» = 3' };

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
    sort: { type: 'string', enum: SORTS, description: 'Лише якщо користувач просить інший порядок: «найдешевший» → cheapest, «найдорожчий» → most_expensive, «найновіший» → newest, «з найменшим пробігом» → lowest_mileage' },
    show_more: { type: 'boolean', description: 'true для «покажи ще»: наступні авто за тими самими умовами' },
  }),
  tool('get_car', 'Повні дані одного авто. Передай position або id.', {
    position: POSITION,
    id: { type: 'integer', description: 'id авто з результату пошуку або з повідомлення користувача' },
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

const idsOf = (list) => list?.cars.map((car) => car.id) ?? [];

// Що означатимуть «перший» і «покажи ще» після цієї відповіді. Порожній пошук видачею не вважаємо: діє попередня.
export const searchToRemember = ({ list }) =>
  list?.cars.length ? { ids: idsOf(list), filters: list.filters, sort: list.sort, page: list.page } : null;

// «Перший» — це позиція у видачі, яку бачить користувач. Якщо в цьому ж повідомленні був ще один пошук,
// номер неоднозначний: код не вгадує, а просить модель передати id. Якщо вона вже передала id одного з двох, цього досить.
function carIdAt(place, id, { list, lastSearch }) {
  const seen = lastSearch?.ids ?? [];
  const found = idsOf(list);
  const [a, b] = [seen[place - 1], found[place - 1]];
  if (id && (id === a || id === b)) return id;
  if (a && b && a !== b) {
    throw new ToolError('ambiguous_position', `Номер ${place} у видачі, яку бачить користувач, — це id ${a}, а в новому пошуку — id ${b}. Передай потрібний id.`);
  }
  if (!a && !b) {
    const size = (found.length ? found : seen).length;
    throw new ToolError('position_not_found', size ? `В останній видачі лише ${size} авто, номера ${place} немає.` : 'Видачі ще не було, спочатку знайди авто.');
  }
  return a ?? b;
}

async function resolveCar({ id, position: place }, turn, cars) {
  if (!id && !place) throw new ToolError('invalid_arguments', 'Передай position або id авто.');
  // «А яка найдешевша?», «запиши на найдешевшу»: найдешевша з показаних — ще не найдешевша з усіх. Авто, назване номером чи ціною, це не стосується.
  const isNamed = wordsIn(turn.userText).some((word) => positionOf(word) === place) || carsByPrice(turn.userText, turn.lastCars).length > 0;
  if (!turn.searched && !isNamed && isBestHidden(turn)) {
    throw new ToolError('sort_needed', `Показано лише частину знайденого, тож такого авто там може не бути. Спершу виклич search_cars із sort="${bestSort(turn.userText)}".`);
  }
  const wanted = place ? carIdAt(place, id, turn) : id;
  if (id && id !== wanted) throw new ToolError('invalid_arguments', `id ${id} і номер ${place} — різні авто: під номером ${place} у видачі id ${wanted}. Передай лише id або лише position.`);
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
  async search_cars({ clear_filters: toClear = [], sort: newSort, show_more: showMore, ...args }, turn, cars) {
    const changes = { ...args, ...splitName(args) };
    // «Дай щось дешевше»: межу рахує код. Модель інколи переписує її з помилкою: 14 300 замість 14 299.
    if (changes.price_to) changes.price_to = cheaperLimit(turn.userText, turn.lastCars) ?? changes.price_to;
    const clear = toClear.includes('all') ? FILTER_KEYS.filter((key) => !changes[key]) : toClear; // «почнімо заново, BMW»: марка лишається
    // Що користувач скасував словами, те скасовано, хай там що передала модель. Але «ціна не важлива, аби до 30 тисяч» — нова межа.
    const isNewLimit = (key) => changes[key] !== turn.filters[key] && namesNumber(turn.userText, changes[key]);
    const cancelled = cancelledByUser(turn.userText).filter((key) => !isNewLimit(key));
    const ignored = notAsked(changes, clear, turn.filters, turn);
    for (const key of [...cancelled, ...ignored]) delete changes[key];
    // «А тепер A6» після BMW: LLM не передає марку або лишає попередню, хоча A6 є тільки в Audi.
    // Марку, яку користувач назвав сам, не чіпаємо.
    if (changes.model && !mentions(turn.userText, { brand: changes.brand })) {
      const brands = await cars.brandsOfModel(changes.model);
      if (brands.length === 1) [changes.brand] = brands;
    }
    // «Покажи всі BMW» після X5: користувач назвав марку без моделі. Якщо марку просто повторила LLM, модель лишається.
    if (changes.brand && !changes.model && mentions(turn.userText, changes)) cancelled.push('model');
    const { filters, notes } = mergeFilters(turn.filters, changes, [...clear.filter((key) => !ignored.includes(key)), ...cancelled]);
    if (ignored.length) notes.push(`${ignored.join(', ')} не застосовано: користувач цього не просив`);
    // «У яких містах вони?» — не пошук. Модель шукає попереднє авто, а видачу нинішньої марки прийняла б за «BMW X5 у базі немає».
    const isSorting = newSort && limitWords(turn.userText).length > 0; // «спершу дешевші»: а це пошук
    if (turn.discussed.length && ignored.includes('brand') && !showMore && !isSorting && isDeepStrictEqual(filters, turn.filters)) {
      throw new ToolError('search_not_asked', `Пошуку не було: користувач його не просив. Щойно йшлося про ${carIds(turn.discussed)}. Відкрий потрібні авто через get_car з id.`);
    }
    // «Та, що десь за 21к», «та, що в Харкові»: авто вибирають із видачі, тож без нових умов шукати нічого. Але «такого немає»
    // без інструмента не прийме перевірка тексту (checks.js), тому після її зауваження той самий пошук дозволяємо.
    const isNew = showMore || Object.entries(filters).some(([key, value]) => value !== turn.filters[key]);
    if (!isNew && !turn.rejected && turn.lastCars.length && choosesCar(turn.userText)) {
      throw new ToolError('search_not_asked', 'Пошуку не було: користувач указав на авто з ОСТАННЬОЇ ВИДАЧІ. Відкрий потрібні авто через get_car з id.');
    }
    // Умови змінює користувач. Другим пошуком за те саме повідомлення модель може лише додати забуту умову чи назване ним число.
    // Інакше після порожньої видачі вона могла б мовчки послабити те, що просив користувач.
    if (turn.searched && Object.entries(turn.filters).some(([key, value]) => filters[key] !== value && !namesNumber(turn.userText, filters[key]))) {
      throw new ToolError('search_already_done', 'Пошук за цим повідомленням уже виконано, не змінюй його умов. Відповідай за результатом або запитай користувача, що змінити. Дві моделі порівнює get_model_summary.');
    }

    const last = turn.lastSearch;
    const sort = newSort ?? turn.list?.sort ?? (toClear.includes('all') ? null : last?.sort) ?? 'newest';
    // Рахуємо від сторінки, яку бачив користувач: повторний виклик не перегорне її двічі.
    const isNextPage = showMore && last && sort === last.sort && isDeepStrictEqual(filters, last.filters);
    const page = isNextPage ? last.page + 1 : 1;

    const found = await cars.search(filters, { sort, page });
    const advice = found.total === 0 ? emptyAdvice(filters, await cars.explainEmpty(filters)) : null;
    turn.searched ||= Boolean(isNextPage || newSort) || !isDeepStrictEqual(filters, turn.filters); // повторила нинішній пошук — ще не шукала
    turn.filters = filters;
    turn.list = { ...found, filters, sort, page, first: (page - 1) * PAGE_SIZE + 1, advice };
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
    turn.details = [...turn.details.filter((c) => c.id !== car.id), car];
    return {
      ...forModel(car),
      seller_description: car.description,
      ...(turn.details.length > 1 && { comparison: comparison(turn.details) }), // сама модель часто плутає, хто дешевший
    };
  },

  async get_model_summary(args, turn, cars) {
    const { brand, model } = splitName(args);
    const wanted = { brand: brandKey(brand), model: modelName(model || args.model) };
    const variants = await cars.modelSummary(wanted);
    if (!variants.length) throw new ToolError('no_listings', emptyAdvice(wanted, await cars.explainEmpty(wanted)));
    const name = `${brandLabel(wanted.brand)} ${displayModel(wanted.model)}`;
    turn.summaries = [...turn.summaries.filter((s) => s.name !== name), { name, variants }];
    return { source: 'лише активні оголошення в нашій базі, не каталог виробника', variants };
  },

  async create_viewing_request(args, turn, cars) {
    if (turn.booking) throw new ToolError('one_request_at_a_time', 'За одне повідомлення оформлюємо одну заявку.');
    const car = await resolveCar({ id: args.car_id, position: args.position }, turn, cars);
    const phone = normalizePhone(args.phone);
    if (!phone) throw new ToolError('invalid_phone', 'Некоректний номер. Попроси телефон у форматі +380XXXXXXXXX.');
    if (!turn.userPhones.includes(phone)) throw new ToolError('phone_not_from_user', 'Користувач не називав цього номера. Попроси його телефон.');

    let status = turn.confirmed ? 'created' : 'confirm';
    if (turn.requests.some((r) => r.car.id === car.id && r.phone === phone)) status = 'exists';
    if (car.status !== 'active') status = 'sold';
    turn.booking = { status, car, phone };
    return { status, car_id: car.id, phone };
  },
};

// Повертає результат для моделі. Помилки моделі (не той інструмент, погані аргументи, вигаданий id)
// теж є результатом: модель бачить пояснення і може виправитися, а стан діалогу не змінюється.
export async function runTool(name, rawArgs, turn, cars) {
  try {
    if (!Object.hasOwn(handlers, name)) {
      throw new ToolError('unknown_tool', `Інструмента ${name} немає. Доступні: ${Object.keys(handlers).join(', ')}.`);
    }
    const { args, unknown } = parseArgs(name, rawArgs);
    const result = await handlers[name](args, turn, cars);
    return unknown.length ? { ...result, unknown_parameters: unknown } : result;
  } catch (err) {
    if (err instanceof ToolError) return { error: { code: err.code, message: err.message } };
    throw err; // збій бази чи помилка в коді — це вже не провина моделі
  }
}

// Слабкі моделі заповнюють усі поля: null, "", 0, false і [] означають у них «не вказано»
// (Number() перетворює кожне з них на 0). Те саме з "any" і "null". Фільтр це не скасовує: для цього є clear_filters.
const PLACEHOLDER = /^(any|all|none|null|undefined|n\/a|-|будь-як\p{L}*|люб\p{L}+)$/iu;
const isGiven = (v) => Number(v) !== 0 && !(typeof v === 'string' && PLACEHOLDER.test(v.trim()));

function parseArgs(name, rawArgs) {
  let input;
  try {
    input = parseJson(rawArgs || '{}');
    input = input?.parameters ?? input?.arguments ?? input; // інколи модель загортає аргументи: {"parameters": {"position": 3}}
  } catch {
    throw new ToolError('invalid_json', 'Аргументи мають бути коректним JSON.');
  }
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new ToolError('invalid_arguments', 'Аргументи мають бути об\'єктом.');
  }
  const given = Object.fromEntries(Object.entries(input).filter(([, v]) => isGiven(v)));
  const parsed = schemas[name].safeParse(given);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new ToolError('invalid_arguments', `${details}. Стан пошуку не змінено.`);
  }
  // Модель має знати, що, наприклад, міста серед фільтрів немає.
  return { args: parsed.data, unknown: Object.keys(given).filter((key) => !Object.hasOwn(schemas[name].shape, key)) };
}
