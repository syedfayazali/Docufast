// Route sweep: every API route, called without sign-in, with each method and an empty
// body. Records the status codes and compares them with tests/api/routes.snapshot.json,
// so a refactor can't silently change how a route answers.
//   UPDATE_SNAPSHOT=1 npm run test:api   rewrites the snapshot (review the diff!)
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, statSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { start, stop, actor } from './harness.mjs';

const API = new URL('../../pages/api', import.meta.url).pathname;
const SNAP = new URL('./routes.snapshot.json', import.meta.url).pathname;
const files = [];
(function walk(d) { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (f.endsWith('.js')) files.push(p); } })(API);
const routes = files.map(f => '/api/' + relative(API, f).replace(/\.js$/, '').replace(/\/index$/, '').replace(/^index$/, ''))
  .map(r => r.replace(/\[code\]/g, 'ZZZZZZ').replace(/\[id\]/g, 'nope-id').replace(/\[slug\]/g, 'nope-slug')).sort();
// Routes that reach outside services or do real work even when unauthenticated: only check methods they refuse.
const METHODS = ['GET', 'POST', 'PATCH', 'DELETE'];

before(start, { timeout: 180000 });
after(stop);

test('every route answers the same as recorded', { timeout: 600000 }, async () => {
  const got = {};
  for (const r of routes) {
    got[r] = {};
    for (const m of METHODS) {
      const a = actor();
      const res = m === 'GET' ? await a.get(r) : m === 'POST' ? await a.post(r, {}) : m === 'PATCH' ? await a.patch(r, {}) : await a.del(r, {});
      got[r][m] = res.status;
    }
  }
  if (process.env.UPDATE_SNAPSHOT === '1' || !existsSync(SNAP)) { writeFileSync(SNAP, JSON.stringify(got, null, 1) + '\n'); return; }
  const want = JSON.parse(readFileSync(SNAP, 'utf8'));
  const diffs = [];
  for (const r of new Set([...Object.keys(want), ...Object.keys(got)]))
    for (const m of METHODS) if ((want[r] || {})[m] !== (got[r] || {})[m]) diffs.push(`${m} ${r}: was ${(want[r] || {})[m]}, now ${(got[r] || {})[m]}`);
  assert.deepEqual(diffs, [], 'route answers changed:\n' + diffs.join('\n'));
});
