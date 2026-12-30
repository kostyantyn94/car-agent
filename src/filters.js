import { ToolError } from './errors.js';
import { brandKey, modelName } from './normalize.js';

export const FILTER_KEYS = ['brand', 'model', 'year_from', 'year_to', 'price_from', 'price_to', 'mileage_to', 'fuel'];

const RANGES = [['year_from', 'year_to'], ['price_from', 'price_to']];

// Пряме скасування словами: «ціна будь-яка», «бюджет не важливий», «прибери обмеження по пробігу».
// Модель інколи передає замість нього price_to: 0, а код не може знати, це скасування чи просто заповнене поле.
// Решту формулювань («покажи всі BMW») розуміє модель і передає clear_filters.
const FILTER_WORDS = [
  ['марк', ['brand']],
  ['модел', ['model']],
  ['рік|рок[уио]|год', ['year_from', 'year_to']],
  ['цін|цен|бюджет', ['price_from', 'price_to']],
  ['пробіг|пробег', ['mileage_to']],
  ['пальн|палив|топлив', ['fuel']],
];
const ANY = '(?:будь-як|люб(?:ий|а|е|і|ой|ая|ое|ые)(?!\\p{L})|не\\s?важ|не\\s?обмежен|без різниці|не має значення)\\p{L}*';
const LIMIT = '(?:обмежен|огранич|ліміт|фільтр|умов)\\p{L}*';
const REMOVE = `(?:(?:прибер|скасу|зніми|убер)\\p{L}*(?:\\s+${LIMIT})?|без\\s+${LIMIT})(?:\\s+(?:по|за|на|щодо))?`;
const CANCELLED = FILTER_WORDS.map(([word, keys]) => ({
  keys,
  pattern: new RegExp(
    `(?<!\\p{L})(?:(?:${ANY}|${REMOVE})\\s+(?:${word})|(?:${word})\\p{L}*[\\s—:-]+(?:(?:випуску|авто|машини|вже|тепер|мені)\\s+)?${ANY})`, 'iu',
  ),
}));

export const cancelledByUser = (text) => CANCELLED.filter(({ pattern }) => pattern.test(text)).flatMap(({ keys }) => keys);

// Об'єднує збережені фільтри зі змінами від моделі. Модель передає лише те, що змінилося:
//  - відсутнє поле лишається як було (рік і бюджет переживають зміну марки);
//  - скасувати фільтр можна тільки явно, через clear.
export function mergeFilters(current, changes, clear = []) {
  const next = { ...current };
  const patch = { ...changes };
  const notes = [];
  if (patch.brand) patch.brand = brandKey(patch.brand);
  if (patch.model) patch.model = modelName(patch.model);
  for (const key of ['brand', 'model']) if (!patch[key]) delete patch[key];

  for (const key of clear.includes('all') ? FILTER_KEYS : clear) delete next[key];
  if (clear.includes('brand')) delete next.model; // модель без марки не має сенсу
  // Слабка модель разом зі скасуванням часто повторює старе значення. Це не зміна, скасування важливіше.
  for (const key of clear) if (patch[key] === current[key]) delete patch[key];

  if (patch.brand && patch.brand !== next.brand && !patch.model && next.model) {
    notes.push(`модель ${next.model} скинуто, бо змінилася марка`);
    delete next.model;
  }

  for (const [from, to] of RANGES) {
    if (patch[from] > patch[to]) throw new ToolError('invalid_arguments', `${from} більше за ${to}`);
    // Нова межа суперечить старій протилежній: перемагає те, що користувач сказав останнім.
    if (patch[to] && !patch[from] && next[from] > patch[to]) {
      notes.push(`${from}=${next[from]} скинуто, бо суперечить новому ${to}`);
      delete next[from];
    }
    if (patch[from] && !patch[to] && next[to] < patch[from]) {
      notes.push(`${to}=${next[to]} скинуто, бо суперечить новому ${from}`);
      delete next[to];
    }
  }

  const merged = { ...next, ...patch };
  const filters = Object.fromEntries(FILTER_KEYS.filter((key) => merged[key]).map((key) => [key, merged[key]]));
  return { filters, notes };
}
