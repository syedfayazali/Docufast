// Shop timing: open, break, last orders, busy, closed, holiday, overnight; and cleaning what the shop sends.
import test from 'node:test';
import assert from 'node:assert/strict';
import { shopStatus, cleanTiming, timingOf, clock } from '../lib/shops/timing.js';

// IST wall-clock time -> Date. 2027-01-11 is a Monday.
const at = (date, hm) => new Date(`${date}T${hm}:00+05:30`);
const day = { open: '09:00', close: '21:30', breakFrom: '13:30', breakTo: '14:30' };
const T = cleanTiming({
  week: { mon: day, tue: day, wed: day, thu: day, fri: { open: '09:00', close: '21:30', breakFrom: '12:45', breakTo: '14:30' }, sat: { open: '09:00', close: '22:00' }, sun: null },
  holidays: [{ date: '2027-01-14', name: 'Sankranti' }, { date: '2027-01-26', name: 'Republic Day', open: '10:00', close: '14:00' }],
  afterHours: 'queue', lastOrder: 15,
});
const shop = (extra = {}) => ({ timing: T, ...extra });

test('open, with the closing time in words', () => {
  const s = shopStatus(shop(), at('2027-01-11', '10:00'));
  assert.equal(s.state, 'open'); assert.equal(s.takesOrders, true); assert.equal(s.printsNow, true);
  assert.equal(s.label, 'Open · break at 1:30 PM');
  assert.equal(shopStatus(shop(), at('2027-01-11', '15:00')).label, 'Open until 9:30 PM');
});

test('lunch break: closed for now, back after the break; the order waits', () => {
  const s = shopStatus(shop(), at('2027-01-11', '13:45'));
  assert.equal(s.state, 'break'); assert.equal(s.label, 'On a break · back at 2:30 PM');
  assert.equal(s.takesOrders, true); assert.equal(s.printsNow, false);
  assert.equal(s.holdUntil, at('2027-01-11', '14:30').toISOString());
});

test('last 15 minutes: last orders taken, new ones print at the next opening', () => {
  const s = shopStatus(shop(), at('2027-01-11', '21:20'));
  assert.equal(s.state, 'last'); assert.equal(s.label, 'Last orders taken · closes 9:30 PM');
  assert.equal(s.holdUntil, at('2027-01-12', '09:00').toISOString());
});

test('closed at night, and on Sunday: opens next', () => {
  assert.equal(shopStatus(shop(), at('2027-01-11', '23:00')).label, 'Closed · opens 9:00 AM tomorrow');
  const sun = shopStatus(shop(), at('2027-01-17', '11:00'));
  assert.equal(sun.state, 'closed'); assert.equal(sun.label, 'Closed · opens 9:00 AM tomorrow');
  assert.equal(shopStatus(shop(), at('2027-01-16', '23:00')).label, 'Closed · opens 9:00 AM Monday');
});

test('holiday: closed all day; short day keeps its own hours', () => {
  const h = shopStatus(shop(), at('2027-01-14', '11:00'));
  assert.equal(h.state, 'holiday'); assert.equal(h.label, 'Closed for Sankranti · opens 9:00 AM tomorrow');
  assert.equal(shopStatus(shop(), at('2027-01-13', '22:00')).label, 'Closed · opens 9:00 AM Friday');
  assert.equal(shopStatus(shop(), at('2027-01-26', '11:00')).label, 'Open until 2:00 PM');
  assert.equal(shopStatus(shop(), at('2027-01-26', '15:00')).state, 'closed');
});

test('pause: busy until the time chosen; a pause past closing means the next opening', () => {
  const now = at('2027-01-11', '15:30');
  const b = shopStatus(shop({ paused_until: at('2027-01-11', '16:30') }), now);
  assert.equal(b.state, 'busy'); assert.equal(b.label, 'Busy · back at 4:30 PM'); assert.equal(b.holdUntil, at('2027-01-11', '16:30').toISOString());
  const late = shopStatus(shop({ paused_until: at('2027-01-11', '23:59') }), now);
  assert.equal(late.label, 'Busy · opens 9:00 AM tomorrow');
  assert.equal(shopStatus(shop({ paused_until: at('2027-01-11', '15:00') }), now).state, 'open', 'an old pause is over');
});

test('refuse after hours: closed shops take no orders', () => {
  const t = cleanTiming({ ...T, afterHours: 'refuse' });
  const s = shopStatus({ timing: t }, at('2027-01-11', '23:00'));
  assert.equal(s.takesOrders, false); assert.equal(s.holdUntil, null);
  assert.equal(shopStatus({ timing: t }, at('2027-01-11', '10:00')).takesOrders, true);
});

test('overnight and 24 hours; shops with only old open/close times; no hours at all', () => {
  const night = cleanTiming({ week: Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((k) => [k, { open: '18:00', close: '02:00' }])) });
  assert.equal(shopStatus({ timing: night }, at('2027-01-12', '01:00')).state, 'open');
  assert.equal(shopStatus({ timing: night }, at('2027-01-12', '03:00')).label, 'Closed · opens 6:00 PM');
  const all = cleanTiming({ week: Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((k) => [k, { open: '00:00', close: '24:00' }])) });
  assert.equal(shopStatus({ timing: all }, at('2027-01-12', '03:00')).label, 'Open 24 hours');
  assert.equal(timingOf({ open_time: '09:00', close_time: '21:00' }).week.sun.close, '21:00');
  assert.equal(shopStatus({ open_time: '09:00', close_time: '21:00' }, at('2027-01-17', '22:00')).state, 'closed');
  const none = shopStatus({}, at('2027-01-17', '22:00'));
  assert.equal(none.known, false); assert.equal(none.takesOrders, true); assert.equal(none.printsNow, true);
});

test('cleaning: wrong times and breaks outside hours are refused, with the day named', () => {
  assert.throws(() => cleanTiming({ week: { mon: { open: '09:00', close: '09:00' } } }), /Monday: .*same/);
  assert.throws(() => cleanTiming({ week: { fri: { open: '09:00', close: '21:00', breakFrom: '22:00', breakTo: '23:00' } } }), /Friday: The break/);
  assert.throws(() => cleanTiming({ week: {}, holidays: [{ date: 'soon' }] }), /no date/);
  assert.throws(() => cleanTiming({ week: {}, holidays: [{ date: '2027-01-14' }, { date: '2027-01-14' }] }), /twice/);
  const c = cleanTiming({ week: { mon: { open: '9:00', close: '21:30' } }, lastOrder: 45, afterHours: 'x' });
  assert.equal(c.week.mon.open, '09:00'); assert.equal(c.week.tue, null); assert.equal(c.lastOrder, 0); assert.equal(c.afterHours, 'queue');
  assert.equal(clock(0), 'midnight');
  const late = cleanTiming({ week: Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((k) => [k, { open: '09:00', close: '24:00' }])) });
  assert.equal(shopStatus({ timing: late }, at('2027-01-11', '22:00')).label, 'Open until midnight'); assert.equal(clock(12 * 60), '12:00 PM');
});
