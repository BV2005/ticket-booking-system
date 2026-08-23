import '../config/env.js';
import { Pool, type PoolClient, types } from 'pg';

// Postgres DATE columns (OID 1082) are parsed into JS Date objects by default, which
// serialize to full ISO timestamps ("2026-08-25T00:00:00.000Z") over JSON and break
// every "YYYY-MM-DD" assumption in the app. Keep them as the raw date string instead.
types.setTypeParser(1082, (value: string) => value);

export const pool = new Pool({ connectionString: process.env.DATABASE_URL });

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const value = await fn(client);
    await client.query('COMMIT');
    return value;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}
