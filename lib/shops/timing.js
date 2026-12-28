// Shop timing: when a shop is open, on a break, paused ("busy"), closed or on holiday, and what
// that means for a new order. Everything that shows a shop's status (print page, DocuFast app,
// WhatsApp bot, PC app, DF Shop) reads shopStatus() from here, so they always agree.
//
// shops.timing (JSONB):
//   { week: { mon: { open:'09:00', close:'21:30', breakFrom:'13:30', breakTo:'14:30' } | null, ... sun },
//     holidays: [ { date:'2027-01-14', name:'Sankranti' } | { date, name, open:'10:00', close:'14:00' } ],
//     afterHours: 'queue' | 'refuse',     // order while closed: take it and print at opening, or refuse
//     lastOrder: 0 | 15 | 30 | 60 }       // minutes before closing when new orders stop counting as "now"
// shops.paused_until: "Pause new orders" for 30 min / 1 hour / rest of today.
// Times are India time (IST, UTC+5:30, no daylight saving).

export const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
export const DAY_NAMES = { sun: 'Sunday', mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday' };
const IST = 5.5 * 3600000, DAY = 86400000;
const MAX_HOLIDAYS = 40;

export const toMin = (t) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '').trim());
  if (!m) return null;
  const h = +m[1], mi = +m[2];
  if (mi > 59 || h > 24 || (h === 24 && mi)) return null;
  return h * 60 + mi;
};
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const isoDate = (ms) => new Date(ms + IST).toISOString().slice(0, 10);   // IST calendar date of a moment
const istMidnight = (ms) => Math.floor((ms + IST) / DAY) * DAY - IST;     // UTC ms of that IST day's 00:00

// "9:00 AM", "12:30 PM", "Midnight"
export function clock(min) {
  min = ((min % 1440) + 1440) % 1440;
  const h = Math.floor(min / 60), m = min % 60;
  if (!h && !m) return 'midnight';
  return `${(h % 12) || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

// ---------------------------------------------------------------- cleaning what the shop sends
function cleanDay(d) {
  if (!d || typeof d !== 'object') return null;
  const o = toMin(d.open), c = toMin(d.close);
  if (o === null || c === null) throw new Error('Choose an opening and a closing time.');
  if (o === c) throw new Error('Opening and closing time cannot be the same.');
  if (o >= 1440) throw new Error('A shop cannot open at midnight at the end of the day. Choose 12:00 AM instead.');
  const out = { open: hhmm(o), close: hhmm(c) };
  if (d.breakFrom || d.breakTo) {
    const bf = toMin(d.breakFrom), bt = toMin(d.breakTo);
    if (bf === null || bt === null) throw new Error('Choose when the break starts and ends.');
    const end = c > o ? c : c + 1440;
    const f = bf < o ? bf + 1440 : bf, t = bt < o ? bt + 1440 : bt;
    if (!(f > o && t > f && t < end)) throw new Error('The break must be inside opening hours.');
    out.breakFrom = hhmm(bf); out.breakTo = hhmm(bt);
  }
  return out;
}

export function cleanTiming(t) {
  if (!t || typeof t !== 'object') throw new Error('Nothing to save.');
  const week = {};
  for (const k of DAYS) {
    try { week[k] = cleanDay(t.week && t.week[k]); }
    catch (e) { throw new Error(`${DAY_NAMES[k]}: ${e.message}`); }
  }
  const seen = new Set();
  const holidays = (Array.isArray(t.holidays) ? t.holidays : []).map((h) => {
    const date = String(h && h.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date + 'T00:00:00Z'))) throw new Error('A holiday has no date.');
    if (seen.has(date)) throw new Error(`${date} is in the list twice.`);
    seen.add(date);
    const out = { date, name: String(h.name || '').trim().slice(0, 40) || 'Holiday' };
    if (h.open || h.close) {
      let d; try { d = cleanDay({ open: h.open, close: h.close }); } catch (e) { throw new Error(`${out.name}: ${e.message}`); }
      out.open = d.open; out.close = d.close;
    }
    return out;
  }).sort((a, b) => a.date.localeCompare(b.date)).slice(0, MAX_HOLIDAYS);
  return {
    week, holidays,
    afterHours: t.afterHours === 'refuse' ? 'refuse' : 'queue',
    lastOrder: [0, 15, 30, 60].includes(Number(t.lastOrder)) ? Number(t.lastOrder) : 0,
  };
}

// Shops that only ever set one opening and closing time (before this existed): same every day.
export function timingOf(shop) {
  if (shop && shop.timing && shop.timing.week) return shop.timing;
  if (shop && toMin(shop.open_time) !== null && toMin(shop.close_time) !== null) {
    const d = { open: shop.open_time, close: shop.close_time === '00:00' ? '24:00' : shop.close_time };
    return { week: Object.fromEntries(DAYS.map((k) => [k, d])), holidays: [], afterHours: 'queue', lastOrder: 0 };
  }
  return null;
}

// The open stretches of one IST calendar day, in minutes from that day's midnight. A close earlier
// than the open time runs past midnight (to > 1440). A break splits the day in two.
function daySegments(timing, dayStartMs) {
  const date = isoDate(dayStartMs);
  const hol = (timing.holidays || []).find((h) => h.date === date);
  const d = hol ? (hol.open ? hol : null) : timing.week[DAYS[new Date(dayStartMs + IST).getUTCDay()]];
  if (!d) return { segs: [], holiday: hol || null };
  const o = toMin(d.open); let c = toMin(d.close);
  if (c <= o) c += 1440;
  if (d.breakFrom && d.breakTo) {
    let bf = toMin(d.breakFrom), bt = toMin(d.breakTo);
    if (bf < o) bf += 1440; if (bt < o) bt += 1440;
    return { segs: [{ from: o, to: bf, endsIn: 'break' }, { from: bt, to: c, endsIn: 'close' }], holiday: hol || null };
  }
  return { segs: [{ from: o, to: c, endsIn: 'close' }], holiday: hol || null };
}

// All open stretches from yesterday to two weeks ahead, as absolute times (ms).
function stretches(timing, nowMs) {
  const today = istMidnight(nowMs), out = [];
  for (let i = -1; i <= 14; i++) {
    const start = today + i * DAY;
    const { segs } = daySegments(timing, start);
    for (const s of segs) out.push({ from: start + s.from * 60000, to: start + s.to * 60000, endsIn: s.endsIn });
  }
  // Back-to-back stretches (open till midnight, open again at midnight) are one.
  out.sort((a, b) => a.from - b.from);
  const merged = [];
  for (const s of out) {
    const last = merged[merged.length - 1];
    if (last && s.from <= last.to) { if (s.to > last.to) { last.to = s.to; last.endsIn = s.endsIn; } }
    else merged.push({ ...s });
  }
  return merged;
}

// "today", "tomorrow", "Friday", "14 Jan"
function whenDay(ms, nowMs) {
  const d = Math.round((istMidnight(ms) - istMidnight(nowMs)) / DAY);
  if (d === 0) return '';
  if (d === 1) return ' tomorrow';
  const dt = new Date(ms + IST);
  if (d < 7) return ' ' + DAY_NAMES[DAYS[dt.getUTCDay()]];
  return ' ' + dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}
export const atText = (ms, nowMs = Date.now()) => {
  const min = Math.round((ms - istMidnight(ms)) / 60000);
  // Closing at midnight belongs to the day that is ending: "Open until midnight", not "midnight tomorrow".
  return min === 0 ? `midnight${whenDay(ms - 1, nowMs)}` : `${clock(min)}${whenDay(ms, nowMs)}`;
};

// The shop's status right now. Returns:
// { known, state: open|last|busy|break|closed|holiday, label, short,
//   takesOrders (a new order is accepted now), printsNow (it prints straight away),
//   holdUntil (ISO, when an accepted order may print), closesAt, opensAt, afterHours, pausedUntil, today }
export function shopStatus(shop, now = new Date()) {
  const nowMs = now.getTime();
  const timing = timingOf(shop);
  const paused = shop && shop.paused_until && new Date(shop.paused_until).getTime() > nowMs ? new Date(shop.paused_until).getTime() : null;
  if (!timing) {
    // No hours set: treated as open, as before. Pause still works.
    if (paused) return { known: true, state: 'busy', label: `Busy · back at ${atText(paused, nowMs)}`, short: 'Busy', takesOrders: true, printsNow: false,
      holdUntil: new Date(paused).toISOString(), opensAt: new Date(paused).toISOString(), closesAt: null, afterHours: 'queue', pausedUntil: new Date(paused).toISOString(), today: null };
    return { known: false, state: 'open', label: '', short: 'Open', takesOrders: true, printsNow: true, holdUntil: null, opensAt: null, closesAt: null, afterHours: 'queue', pausedUntil: null, today: null };
  }
  const list = stretches(timing, nowMs);
  const cur = list.find((s) => s.from <= nowMs && nowMs < s.to);
  const nextFrom = (t) => { const c = list.find((s) => s.from <= t && t < s.to); if (c) return t; const n = list.find((s) => s.from > t); return n ? n.from : null; };
  const todayInfo = daySegments(timing, istMidnight(nowMs));
  const todayDay = todayInfo.holiday ? (todayInfo.holiday.open ? todayInfo.holiday : null) : timing.week[DAYS[new Date(nowMs + IST).getUTCDay()]];
  const base = { known: true, afterHours: timing.afterHours || 'queue', pausedUntil: paused ? new Date(paused).toISOString() : null,
    today: todayDay ? { ...todayDay, holiday: todayInfo.holiday ? todayInfo.holiday.name : null } : (todayInfo.holiday ? { closed: true, holiday: todayInfo.holiday.name } : { closed: true }) };
  const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
  const queue = base.afterHours === 'queue';
  const notNow = (state, opensMs, label, short) => ({ ...base, state, label, short, takesOrders: queue && !!opensMs, printsNow: false,
    holdUntil: queue ? iso(opensMs) : null, opensAt: iso(opensMs), closesAt: cur ? iso(cur.to) : null });

  if (cur) {
    if (paused) {
      const back = nextFrom(paused);
      return notNow('busy', back, back === paused ? `Busy · back at ${atText(paused, nowMs)}` : `Busy · opens ${atText(back, nowMs)}`, 'Busy');
    }
    const lastAt = cur.endsIn === 'close' && timing.lastOrder ? cur.to - timing.lastOrder * 60000 : null;
    if (lastAt && nowMs >= lastAt) {
      const next = list.find((s) => s.from >= cur.to);
      return { ...notNow('last', next ? next.from : null, `Last orders taken · closes ${atText(cur.to, nowMs)}`, 'Closing'), closesAt: iso(cur.to) };
    }
    return { ...base, state: 'open', short: 'Open', takesOrders: true, printsNow: true, holdUntil: null, opensAt: null, closesAt: iso(cur.to),
      label: cur.endsIn === 'break' ? `Open · break at ${atText(cur.to, nowMs)}` : cur.to - nowMs >= DAY ? 'Open 24 hours' : `Open until ${atText(cur.to, nowMs)}` };
  }
  const next = list.find((s) => s.from > nowMs);
  const opens = next ? (paused && paused > next.from ? nextFrom(paused) : next.from) : null;
  const prev = [...list].reverse().find((s) => s.to <= nowMs);
  if (prev && prev.endsIn === 'break' && next && istMidnight(prev.to) === istMidnight(nowMs))
    return notNow('break', opens, `On a break · back at ${atText(opens, nowMs)}`, 'On a break');
  if (todayInfo.holiday && !todayInfo.holiday.open)
    return notNow('holiday', opens, `Closed for ${todayInfo.holiday.name}${opens ? ` · opens ${atText(opens, nowMs)}` : ''}`, 'Holiday');
  return notNow('closed', opens, opens ? `Closed · opens ${atText(opens, nowMs)}` : 'Closed', 'Closed');
}

// The next public holidays the shop has set (for the DF Shop timing page and reminders).
export function upcomingHolidays(shop, now = new Date(), days = 120) {
  const t = timingOf(shop);
  if (!t) return [];
  const from = isoDate(now.getTime()), to = isoDate(now.getTime() + days * DAY);
  return (t.holidays || []).filter((h) => h.date >= from && h.date <= to);
}
