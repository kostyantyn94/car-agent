import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { toCarRow } from './listing.js';

pg.types.setTypeParser(pg.types.builtins.NUMERIC, Number);
pg.types.setTypeParser(pg.types.builtins.INT8, Number);

export function createPool(connectionString, options = {}) {
  const pool = new pg.Pool({ connectionString, ...options });
  // Без обробника обрив неактивного з'єднання завершив би процес.
  pool.on('error', (err) => console.error('postgres:', err.message));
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
    for (const row of cars.map(toCarRow)) {
      const columns = Object.keys(row);
      await db.query(
        `INSERT INTO cars (${columns.join(', ')})
         VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})
         ON CONFLICT (id) DO UPDATE SET ${columns.slice(1).map((c) => `${c} = EXCLUDED.${c}`).join(', ')}`,
        Object.values(row),
      );
    }
  });
  return cars.length;
}
