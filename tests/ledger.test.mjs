// Money rules (lib/ledger/rules.js). Amounts in paise. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_RATES, pctOf, onlineOrderSplit, counterCommission, riderPay } from '../lib/ledger/rules.js';

const shop = { feePct: DEFAULT_RATES.gatewayFeePct, commPct: DEFAULT_RATES.commissionPct, commCapPaise: DEFAULT_RATES.commissionCapPaise };

test('₹60 app order: ₹1.42 gateway fee (2.36%), ₹3 commission, shop gets ₹55.58', () => {
  assert.deepEqual(onlineOrderSplit(6000, shop), { fee: 142, comm: 300, shop: 5558 });
});
test('₹500 app order: commission is capped at ₹10', () => {
  assert.deepEqual(onlineOrderSplit(50000, shop), { fee: 1180, comm: 1000, shop: 47820 });
});
test("shop's own customer (not from the app): no commission, only the gateway fee", () => {
  assert.deepEqual(onlineOrderSplit(6000, { ...shop, fromApp: false }), { fee: 142, comm: 0, shop: 5858 });
  assert.equal(counterCommission(6000, { counterPct: 5, commCapPaise: 1000, fromApp: false }), 0);
});
test('commission cap starts exactly at ₹200 (5% of ₹200 = ₹10)', () => {
  assert.equal(onlineOrderSplit(20000, shop).comm, 1000);
  assert.equal(onlineOrderSplit(19900, shop).comm, 995);
});
test('pay at counter: ₹60 app order owes DocuFast ₹3; big orders capped at ₹10', () => {
  assert.equal(counterCommission(6000, { counterPct: 5, commCapPaise: 1000 }), 300);
  assert.equal(counterCommission(100000, { counterPct: 5, commCapPaise: 1000 }), 1000);
});
test('rider gets 80% of a ₹35 delivery fee (₹28); test orders pay nothing', () => {
  assert.equal(riderPay(3500, DEFAULT_RATES.riderSharePct), 2800);
  assert.equal(riderPay(3500, 80, true), 0);
});
test('rounding: half a paisa rounds up, like the database', () => {
  assert.equal(pctOf(10, 5), 1);      // 0.5 -> 1
  assert.equal(pctOf(9, 5), 0);       // 0.45 -> 0
  assert.equal(pctOf(30, 2.5), 1);    // 0.75 -> 1
  assert.equal(pctOf(1003, 7.25), 73); // 72.7175 -> 73
});
test('shop share + fee + commission always adds back to the order amount', () => {
  for (let a = 0; a <= 100000; a += 37) {
    for (const fromApp of [true, false]) {
      const s = onlineOrderSplit(a, { ...shop, fromApp });
      assert.equal(s.shop + s.fee + s.comm, a);
      assert.ok(s.shop >= 0);
    }
  }
});
