// Database migrations: numbered changes in ./migrations, each applied once and
// recorded in schema_migrations. Checked once per server instance (one small query
// when nothing is pending, instead of the ~170 statements the app used to run on
// every cold start).
import { rawQuery, withTransaction } from './client';
import { MIGRATIONS } from './migrations';

const LOCK_ID = 7428101;   // any fixed number; serialises migrations across instances

async function appliedIds() {
  try {
    const { rows } = await rawQuery('SELECT id FROM schema_migrations');
    return new Set(rows.map(r => r.id));
  } catch (e) {
    if (e.code !== '42P01') throw e;   // 42P01 = table does not exist yet
    await rawQuery(`CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    await rawQuery(`ALTER TABLE schema_migrations ENABLE ROW LEVEL SECURITY`);
    return new Set();
  }
}

async function apply(m) {
  if (m.transaction === false) {
    // Only for migrations whose every statement is safe to repeat: concurrent
    // instances may both run it, exactly like the old start-up code did.
    for (const [sql, params] of m.statements) await rawQuery(sql, params || undefined);
    await rawQuery('INSERT INTO schema_migrations (id) VALUES ($1) ON CONFLICT (id) DO NOTHING', [m.id]);
    return;
  }
  await withTransaction(async (c) => {
    // Transaction-scoped lock: works through Supabase's transaction pooler too.
    await c.query('SELECT pg_advisory_xact_lock($1)', [LOCK_ID]);
    const { rows } = await c.query('SELECT 1 FROM schema_migrations WHERE id=$1', [m.id]);
    if (rows[0]) return;   // another instance did it while we waited
    for (const [sql, params] of m.statements) await c.query(sql, params || undefined);
    await c.query('INSERT INTO schema_migrations (id) VALUES ($1)', [m.id]);
  });
}

export async function migrate() {
  const done = await appliedIds();
  const ran = [];
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    await apply(m);
    ran.push(m.id);
  }
  return ran;
}

let readyPromise = null;
// Await before using the database. Cheap after the first call in each instance.
export function ready() {
  if (!readyPromise) readyPromise = migrate().catch((e) => { readyPromise = null; throw e; });
  return readyPromise;
}
