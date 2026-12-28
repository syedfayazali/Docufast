// Reading and saving a shop's timing (lib/shops/timing.js has the rules). After each change the
// shop's PC app and open DF Shop screens are woken, so the status changes everywhere at once.
import { query } from '@/lib/core/db';
import { sendWake } from '@/lib/wake';
import { cleanTiming, shopStatus, timingOf, upcomingHolidays } from '@/lib/shops/timing';

const FIELDS = 'id, api_key, timing, paused_until, open_time, close_time';
async function row(id) { return (await query(`SELECT ${FIELDS} FROM shops WHERE id=$1`, [id])).rows[0] || null; }
const view = (r) => ({ timing: timingOf(r), status: shopStatus(r), holidaysSoon: upcomingHolidays(r) });
async function wake(r) { try { if (r && r.api_key) await sendWake(r.api_key); } catch { /* best effort */ } }

export async function getTiming(id) { return view(await row(id)); }

export async function saveTiming(id, t) {
  const clean = cleanTiming(t);
  // The old single open/close fields follow Monday, for screens that still read them.
  const m = clean.week.mon || Object.values(clean.week).find(Boolean) || null;
  const { rows } = await query(`UPDATE shops SET timing=$2, open_time=$3, close_time=$4 WHERE id=$1 RETURNING ${FIELDS}`,
    [id, JSON.stringify(clean), m ? m.open : null, m ? m.close : null]);
  await wake(rows[0]);
  return view(rows[0]);
}

// pause: minutes (15–240), 'today' (until closing time, else midnight), or 0 / null to resume.
export async function pauseShop(id, pause) {
  const r = await row(id);
  if (!r) throw new Error('Shop not found.');
  let until = null;
  if (pause === 'today') {
    const st = shopStatus({ ...r, paused_until: null });
    const midnight = new Date(); midnight.setTime(Math.floor((Date.now() + 19800000) / 86400000) * 86400000 + 86400000 - 19800000);
    until = st.closesAt ? new Date(st.closesAt) : midnight;
  } else if (pause) {
    const min = Number(pause);
    if (!Number.isFinite(min) || min < 5 || min > 240) throw new Error('Pause for 5 minutes to 4 hours.');
    until = new Date(Date.now() + min * 60000);
  }
  const { rows } = await query(`UPDATE shops SET paused_until=$2 WHERE id=$1 RETURNING ${FIELDS}`, [id, until]);
  await wake(rows[0]);
  return view(rows[0]);
}
