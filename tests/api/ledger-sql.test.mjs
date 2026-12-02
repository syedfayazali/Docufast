// The money rules' SQL form must give exactly the same paise as the JavaScript form.
// Checks a grid of amounts and rates directly in PostgreSQL (no app needed).
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { pctOf, sql } from '../../lib/ledger/rules.js';

test('SQL and JavaScript rounding agree for every amount and rate', async () => {
  const c = new pg.Client({ connectionString: (process.env.TEST_PG || 'postgresql://postgres@localhost:5433') + '/postgres' });
  await c.connect();
  try {
    const rates = [0, 0.5, 2, 2.5, 5, 7.25, 12.5, 33.33, 50, 80, 80.5, 100];
    const amounts = []; for (let a = 0; a <= 20000; a += 7) amounts.push(a); amounts.push(99999, 123457, 5000000);
    for (const r of rates) {
      const { rows } = await c.query(`SELECT a, (${sql.pctOf('a', '$1::numeric')})::bigint AS v FROM unnest($2::int[]) a`, [r, amounts]);
      for (const row of rows) assert.equal(Number(row.v), pctOf(row.a, r), `${row.a} paise at ${r}%`);
    }
  } finally { await c.end(); }
});
