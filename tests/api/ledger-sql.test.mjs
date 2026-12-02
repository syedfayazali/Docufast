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
    const rates = [0, 0.5, 2, 2.36, 2.5, 5, 7.25, 12.5, 33.33, 50, 80, 80.5, 100];
    const amounts = []; for (let a = 0; a <= 20000; a += 7) amounts.push(a); amounts.push(99999, 123457, 5000000);
    for (const r of rates) {
      const { rows } = await c.query(`SELECT a, (${sql.pctOf('a', '$1::numeric')})::bigint AS v FROM unnest($2::int[]) a`, [r, amounts]);
      for (const row of rows) assert.equal(Number(row.v), pctOf(row.a, r), `${row.a} paise at ${r}%`);
    }
  } finally { await c.end(); }
});

test('SQL commission matches JavaScript, and is 0 for orders not from the app', async () => {
  const { onlineOrderSplit, counterCommission } = await import('../../lib/ledger/rules.js');
  const c = new pg.Client({ connectionString: (process.env.TEST_PG || 'postgresql://postgres@localhost:5433') + '/postgres' });
  await c.connect();
  try {
    const q = `SELECT j.amount, j.app_ref, ${sql.gatewayFee()}::bigint AS fee, ${sql.commission()}::bigint AS comm, ${sql.counterCommission()}::bigint AS ccomm
      FROM (SELECT a AS amount, r AS app_ref, now() AS created_at FROM unnest($1::int[]) a CROSS JOIN unnest(ARRAY['APP1', NULL]::text[]) r) j
      CROSS JOIN (SELECT 2.36::numeric AS payout_fee_pct, 2::numeric AS payout_fee_pct_old, now() - interval '1 day' AS pricing_v2_from,
        5::numeric AS payout_comm_pct, 5::numeric AS payout_counter_pct, 1000 AS payout_comm_cap) s`;
    const amounts = []; for (let a = 0; a <= 60000; a += 113) amounts.push(a);
    const { rows } = await c.query(q, [amounts]);
    for (const r of rows) {
      const fromApp = r.app_ref !== null;
      const js = onlineOrderSplit(r.amount, { feePct: 2.36, commPct: 5, commCapPaise: 1000, fromApp });
      assert.equal(Number(r.fee), js.fee);
      assert.equal(Number(r.comm), js.comm, `${r.amount} fromApp=${fromApp}`);
      assert.equal(Number(r.ccomm), counterCommission(r.amount, { counterPct: 5, commCapPaise: 1000, fromApp }));
      if (!fromApp) assert.equal(Number(r.comm), 0);
    }
  } finally { await c.end(); }
});

test('orders from before the switch keep the old rules (commission on all, old fee)', async () => {
  const c = new pg.Client({ connectionString: (process.env.TEST_PG || 'postgresql://postgres@localhost:5433') + '/postgres' });
  await c.connect();
  try {
    const { rows } = await c.query(`SELECT ${sql.gatewayFee()}::bigint AS fee, ${sql.commission()}::bigint AS comm, ${sql.counterCommission()}::bigint AS ccomm
      FROM (SELECT 6000 AS amount, NULL::text AS app_ref, now() - interval '2 days' AS created_at) j
      CROSS JOIN (SELECT 2.36::numeric AS payout_fee_pct, 2::numeric AS payout_fee_pct_old, now() - interval '1 day' AS pricing_v2_from,
        5::numeric AS payout_comm_pct, 5::numeric AS payout_counter_pct, 1000 AS payout_comm_cap) s`);
    assert.deepEqual(rows[0], { fee: '120', comm: '300', ccomm: '300' });
  } finally { await c.end(); }
});
