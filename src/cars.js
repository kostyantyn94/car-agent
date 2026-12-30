import { modelKey } from './normalize.js';

export const PAGE_SIZE = 5;

const FIELDS = `id, brand, model, year, price_usd, mileage_km, mileage_claimed_km,
  fuel, transmission, engine_l, city, status, description`;

// NULL у параметрі означає «фільтр не заданий».
// Модель «a6» знаходить і «a6», і «a6 allroad»; «e220» знаходить «e 220».
const WHERE = `status = 'active'
  AND ($1::text IS NULL OR brand_key = $1)
  AND ($2::text IS NULL OR replace(model_key, ' ', '') = replace($2, ' ', '') OR starts_with(model_key, $2 || ' '))
  AND ($3::int IS NULL OR year >= $3)
  AND ($4::int IS NULL OR year <= $4)
  AND ($5::int IS NULL OR price_usd >= $5)
  AND ($6::int IS NULL OR price_usd <= $6)
  AND ($7::text IS NULL OR fuel = $7)`;
// Якщо поле й опис суперечать, рахуємо гірший варіант. Без пробігу умову підтвердити не можна.
const MILEAGE = '($8::int IS NULL OR GREATEST(mileage_km, mileage_claimed_km) <= $8)';

const ORDER = {
  newest: 'year DESC, price_usd ASC, id',
  cheapest: 'price_usd ASC, id',
  expensive: 'price_usd DESC, id',
  lowest_mileage: 'GREATEST(mileage_km, mileage_claimed_km) ASC NULLS LAST, id',
};
export const SORTS = Object.keys(ORDER);

const params = (f) => [
  f.brand ?? null,
  f.model ? modelKey(f.model) : null,
  f.year_from ?? null,
  f.year_to ?? null,
  f.price_from ?? null,
  f.price_to ?? null,
  f.fuel ?? null,
  f.mileage_to ?? null,
];

export function createCarRepository(pool) {
  const count = async (filters) => {
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM cars WHERE ${WHERE} AND ${MILEAGE}`, params(filters));
    return rows[0].n;
  };

  return {
    async search(filters, { sort = 'newest', page = 1 } = {}) {
      const { rows } = await pool.query(
        `SELECT ${FIELDS} FROM cars WHERE ${WHERE} AND ${MILEAGE}
         ORDER BY ${ORDER[sort]} LIMIT ${PAGE_SIZE} OFFSET $9`,
        [...params(filters), (page - 1) * PAGE_SIZE],
      );
      let unknownMileage = 0;
      if (filters.mileage_to) {
        const res = await pool.query(
          `SELECT count(*)::int AS n FROM cars WHERE ${WHERE} AND $8::int IS NOT NULL
           AND mileage_km IS NULL AND mileage_claimed_km IS NULL`,
          params(filters),
        );
        unknownMileage = res.rows[0].n;
      }
      return { cars: rows, total: await count(filters), unknownMileage };
    },

    async get(id) {
      const { rows } = await pool.query(`SELECT ${FIELDS} FROM cars WHERE id = $1`, [id]);
      return rows[0] ?? null;
    },

    async getMany(ids) {
      const { rows } = await pool.query(`SELECT ${FIELDS} FROM cars WHERE id = ANY($1)`, [ids]);
      return ids.map((id) => rows.find((r) => r.id === id)).filter(Boolean);
    },

    // Марки, у яких є така модель: «А тепер A6» після BMW має перемкнути й марку.
    async brandsOfModel(model) {
      const { rows } = await pool.query(
        `SELECT DISTINCT brand_key FROM cars
         WHERE replace(model_key, ' ', '') = replace($1, ' ', '') OR starts_with(model_key, $1 || ' ')`,
        [modelKey(model)],
      );
      return rows.map((r) => r.brand_key);
    },

    // Чому нічого не знайшлося: скільки авто буде, якщо прибрати один фільтр.
    async explainEmpty(filters) {
      const without = {};
      for (const key of Object.keys(filters)) {
        const relaxed = { ...filters, [key]: undefined };
        if (key === 'brand') relaxed.model = undefined;
        const n = await count(relaxed);
        if (n > 0) without[key] = n;
      }
      const { rows } = await pool.query(
        `SELECT array_agg(DISTINCT brand) AS brands,
                array_agg(DISTINCT model) FILTER (WHERE brand_key = $1) AS models
         FROM cars WHERE status = 'active'`,
        [filters.brand ?? null],
      );
      return {
        matches_if_filter_removed: without,
        ...(filters.brand && rows[0].models ? { models_of_this_brand_in_stock: rows[0].models } : {}),
        ...(filters.brand && !rows[0].models ? { brands_in_stock: rows[0].brands } : {}),
      };
    },

    async modelSummary(brand, model) {
      const { rows } = await pool.query(
        `SELECT fuel, engine_l, transmission, count(*)::int AS listings,
                min(year) AS year_min, max(year) AS year_max,
                min(price_usd) AS price_min, max(price_usd) AS price_max
         FROM cars WHERE ${WHERE} GROUP BY fuel, engine_l, transmission ORDER BY fuel, engine_l`,
        params({ brand, model }).slice(0, 7),
      );
      return rows;
    },
  };
}
