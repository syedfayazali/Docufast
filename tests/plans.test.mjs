// Plans (lib/plans.js): families, what each plan may print from, what can be bought.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FAMILIES, PLANS, getPlan, buyablePlan, allowedModes, yearlySavePct } from '../lib/plans.js';

test('every plan belongs to a family, ids are unique, yearly is cheaper than 12 months', () => {
  const fams = FAMILIES.map(f => f.id);
  assert.equal(new Set(PLANS.map(p => p.id)).size, PLANS.length);
  for (const p of PLANS) {
    assert.ok(fams.includes(p.family), p.id);
    assert.ok(p.yearly < p.price * 12, p.id);
    assert.ok(yearlySavePct(p) > 0 && yearlySavePct(p) < 50, p.id);
  }
  for (const f of fams) assert.equal(PLANS.filter(p => p.family === f).length, 2, f);
});
test('shops already on starter / pro keep their PC plan and price', () => {
  assert.deepEqual([getPlan('starter').family, getPlan('starter').price], ['pc', 199]);
  assert.deepEqual([getPlan('pro').family, getPlan('pro').price], ['pc', 399]);
});
test('Print Box plans are shown but cannot be bought yet', () => {
  assert.ok(getPlan('box_pro'));
  assert.equal(buyablePlan('box_pro'), null);
  assert.equal(buyablePlan('box_premium'), null);
  assert.equal(buyablePlan('m_starter').id, 'm_starter');
  assert.equal(buyablePlan('nope'), null);
});
test('where a shop may print', () => {
  assert.deepEqual(allowedModes({ plan: 'm_pro' }), ['phone']);
  assert.deepEqual(allowedModes({ plan: 'starter' }), ['pc']);
  assert.deepEqual(allowedModes({ plan: 'pro' }), ['pc', 'phone']);
  assert.deepEqual(allowedModes({ plan: null }), ['pc', 'phone']);            // no plan: never limited
  assert.deepEqual(allowedModes({ plan: 'm_starter', acct_type: 'owner' }), ['pc', 'phone']);
});
