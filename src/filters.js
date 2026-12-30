import { brandKey, modelName } from './normalize.js';

export const FILTER_KEYS = ['brand', 'model', 'year_from', 'year_to', 'price_from', 'price_to', 'mileage_to', 'fuel'];

const RANGES = [['year_from', 'year_to'], ['price_from', 'price_to']];

export class FilterError extends Error {}

// Об'єднує збережений стан зі змінами від моделі. Модель передає лише те, що змінилося:
//  - відсутнє поле лишається як було;
//  - скасувати фільтр можна тільки явно, через clear.
export function mergeFilters(current, changes, clear = []) {
  const next = { ...current };
  const notes = [];
  const drop = new Set(clear.includes('all') ? FILTER_KEYS : clear);
  for (const key of drop) delete next[key];
  if (drop.has('brand')) delete next.model;

  const patch = Object.fromEntries(Object.entries(changes).filter(([key, v]) => FILTER_KEYS.includes(key) && v != null));
  if (patch.brand) patch.brand = brandKey(patch.brand);
  if (patch.model) patch.model = modelName(patch.model);

  // X5 не має сенсу для Audi: нова марка без моделі скидає стару модель.
  if (patch.brand && patch.brand !== next.brand && !patch.model && next.model) {
    notes.push(`модель ${next.model} скинуто, бо змінилася марка`);
    delete next.model;
  }

  for (const [from, to] of RANGES) {
    if (patch[from] != null && patch[to] != null && patch[from] > patch[to]) {
      throw new FilterError(`${from} більше за ${to}`);
    }
    // Нова межа суперечить старій протилежній: перемагає те, що користувач сказав останнім.
    if (patch[to] != null && patch[from] == null && next[from] > patch[to]) {
      notes.push(`${from}=${next[from]} скинуто, бо суперечить новому ${to}`);
      delete next[from];
    }
    if (patch[from] != null && patch[to] == null && next[to] < patch[from]) {
      notes.push(`${to}=${next[to]} скинуто, бо суперечить новому ${from}`);
      delete next[to];
    }
  }

  const merged = { ...next, ...patch };
  return {
    filters: Object.fromEntries(FILTER_KEYS.filter((k) => merged[k] != null).map((k) => [k, merged[k]])),
    notes,
  };
}
