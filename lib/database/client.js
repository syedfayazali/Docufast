// The one database connection for the whole app.
import { Pool } from 'pg';
import { settings } from '@/lib/settings';

let pool;
export function getPool() {
  if (!pool) {
    const cs = settings.databaseUrl();
    if (!cs) throw new Error('DATABASE_URL not set. Connect a Postgres database in Vercel Storage tab.');
    // Serverless: every function instance opens its own pool, so keep it small
    // (Supabase's pooler on port 6543 multiplexes these).
    pool = new Pool({ connectionString: cs, ssl: settings.databaseSsl() ? { rejectUnauthorized: false } : false, max: 3 });
  }
  return pool;
}

// Plain query, no schema check (callers that need the schema use db() from ./index).
export function rawQuery(text, params) { return getPool().query(text, params); }

// Run fn(client) inside one transaction on one connection.
export async function withTransaction(fn) {
  const c = await getPool().connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    try { await c.query('ROLLBACK'); } catch { /* connection already broken */ }
    throw e;
  } finally { c.release(); }
}
