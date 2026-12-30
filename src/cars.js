import { modelKey } from './normalize.js';

export const PAGE_SIZE = 5;

const FIELDS = `id, brand, brand_key, model, year, price_usd, mileage_km, mileage_claimed_km,
  fuel, transmission, engine_l, city, status, description`;

// NULL у параметрі означає «фільтр не заданий».
// «a6» знаходить «a6» і «a6 allroad»; «e220» знаходить «e 220».
const MATCH = `status = 'active'
  AND ($1::text IS NULL OR brand_key = $1)
  AND ($2::text IS NULL OR replace(model_key, ' ', '') = replace($2, ' ', '') OR starts_with(model_key, $2 || ' '))
  AND ($3::int IS NULL OR year >= $3)
  AND ($4::int IS NULL OR year <= $4)
  AND ($5::int IS NULL OR price_usd >= $5)
  AND ($6::int IS NULL OR price_usd <= $6)
  AND ($7::text IS NULL OR fuel = $7)`;

// Якщо пробіг у полі й в описі різний, рахуємо гірший. Якщо невідомий, умова не виконана.
const MILEAGE_OK = '($8::int IS NULL OR GREATEST(mileage_km, mileage_claimed_km) <= $8)';

const ORDER = {
  newest: 'year DESC, price_usd ASC, id',
  cheapest: 'price_usd ASC, id',
  most_expensive: 'price_usd DESC, id',
  lowest_mileage: 'GREATEST(mileage_km, mileage_claimed_km) ASC NULLS LAST, id',
};
export const SORTS = Object.keys(ORDER);

const matchParams = (f) => [
  f.brand ?? null,
  f.model ? modelKey(f.model) : null,
  f.year_from ?? null,
  f.year_to ?? null,
  f.price_from ?? null,
  f.price_to ?? null,
  f.fuel ?? null,
];
const params = (f) => [...matchParams(f), f.mileage_to ?? null]; // MATCH і MILEAGE_OK разом

export function createCarRepository(pool) {
  // uncertain: авто, які могли б підійти за пробігом, але він не вказаний або суперечливий.
  async function count(filters) {
    const { rows } = await pool.query(
      `SELECT count(*) FILTER (WHERE ${MILEAGE_OK})::int AS total,
              count(*) FILTER (WHERE ${MILEAGE_OK} IS NOT TRUE AND coalesce(mileage_km, 0) <= $8)::int AS uncertain
       FROM cars WHERE ${MATCH}`,
      params(filters),
    );
    return rows[0];
  }

  return {
    async search(filters, { sort, page }) {
      const { rows: cars } = await pool.query(
        `SELECT ${FIELDS} FROM cars WHERE ${MATCH} AND ${MILEAGE_OK}
         ORDER BY ${ORDER[sort]} LIMIT ${PAGE_SIZE} OFFSET $9`,
        [...params(filters), (page - 1) * PAGE_SIZE],
      );
      return { cars, ...(await count(filters)) };
    },

    // Авто в порядку переданих id, зокрема продані.
    async getMany(ids) {
      const { rows } = await pool.query(`SELECT ${FIELDS} FROM cars WHERE id = ANY($1)`, [ids]);
      return ids.map((id) => rows.find((car) => car.id === id)).filter(Boolean);
    },

    // «А тепер A6» після BMW: за моделлю видно, що змінилася й марка.
    async brandsOfModel(model) {
      const { rows } = await pool.query(
        `SELECT DISTINCT brand_key FROM cars
         WHERE replace(model_key, ' ', '') = replace($1, ' ', '') OR starts_with(model_key, $1 || ' ')`,
        [modelKey(model)],
      );
      return rows.map((r) => r.brand_key);
    },

    // Чому нічого не знайшлося: чи є взагалі така марка й модель і скільки авто дасть відмова від однієї умови.
    async explainEmpty(filters) {
      const withoutOne = {};
      for (const key of Object.keys(filters)) {
        const relaxed = { ...filters, [key]: null, ...(key === 'brand' && { model: null }) };
        const { total } = await count(relaxed);
        if (total > 0) withoutOne[key] = total;
      }
      const { brand = null, model = null } = filters;
      const { rows } = await pool.query(
        `SELECT min(price_usd) AS cheapest, array_agg(DISTINCT model) FILTER (WHERE brand_key = $1) AS models
         FROM cars WHERE status = 'active'`,
        [brand],
      );
      const { total: ofModel } = await count({ brand, model });
      return { withoutOne, cheapest: rows[0].cheapest, models: rows[0].models ?? [], modelExists: ofModel > 0 };
    },

    async modelSummary({ brand, model }) {
      const { rows } = await pool.query(
        `SELECT fuel, engine_l, count(*)::int AS listings, min(year) AS year_min, max(year) AS year_max,
                min(price_usd) AS price_min_usd, max(price_usd) AS price_max_usd
         FROM cars WHERE ${MATCH} GROUP BY fuel, engine_l ORDER BY listings DESC, fuel, engine_l`,
        matchParams({ brand, model }),
      );
      return rows;
    },
  };
}
