// Database entry point: db(sql, params) waits for migrations once, then queries.
import { rawQuery, withTransaction, getPool } from './client';
import { ready, migrate } from './migrate';

export async function db(text, params) { await ready(); return rawQuery(text, params); }
export { ready, migrate, withTransaction, getPool };
