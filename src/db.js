import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { toCarRow } from './listing.js';

pg.types.setTypeParser(pg.types.builtins.NUMERIC, Number);
pg.types.setTypeParser(pg.types.builtins.INT8, Number);

export function createPool(connectionString, options = {}) {
  const pool = new pg.Pool({ connectionString, ...options });
  // Без обробників обрив з'єднання завершив би весь процес. Пул стежить лише за вільними з'єднаннями,
  // а з'єднання із замком чекає на модель у роботі, тому слухаємо кожне.
  const log = (err) => console.error('postgres:', err.message);
  pool.on('error', log);
  pool.on('connect', (client) => client.on('error', log));
  return pool;
}

export async function transaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function initDatabase(pool) {
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  const cars = JSON.parse(await readFile(new URL('../data/cars.json', import.meta.url), 'utf8'));

  await transaction(pool, async (db) => {
    // Якщо одночасно стартують два екземпляри, схему створює один, другий чекає.
    await db.query("SELECT pg_advisory_xact_lock(hashtext('car-agent-init'))");
    await db.query(schema);
    // Файл — лише початкові дані, далі джерело правди — база: позначене в ній як продане таким і лишається.
    for (const row of cars.map(toCarRow)) {
      const columns = Object.keys(row);
      await db.query(
        `INSERT INTO cars (${columns.join(', ')})
         VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})
         ON CONFLICT (id) DO NOTHING`,
        Object.values(row),
      );
    }
  });
  return cars.length;
}
