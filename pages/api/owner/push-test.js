import { query } from '@/lib/core/db';
import { pushConfigured, sendPush, CH } from '@/lib/notify/push';
import { api, fail } from '@/lib/api';

// Owner: test alerts on the phones signed up for alerts (DF Shop and DF Rider).
// GET  -> how many phones are signed up.
// POST {}                      -> one plain test alert to every phone.
// POST { sample: 1..13 }       -> that alert from the alert list, marked TEST, with its real sound,
//                                 to DF Shop phones (1-6, 11-13) or DF Rider phones (8-9) only.
const SAMPLES = {
  1: { kind: 'shop', channel: CH.orders, title: 'TEST · New order · ₹24', body: '2 files to print · TEST01 · Delivery' },
  2: { kind: 'shop', channel: CH.problems, title: "TEST · Couldn't print TEST01", body: 'Paper jam. Fix the printer and press Retry in Orders.' },
  3: { kind: 'shop', channel: CH.orders, title: 'DocuFast test alert', body: 'Push alerts work on this phone.' },
  4: { kind: 'shop', channel: CH.done, title: 'TEST · Printed TEST01', body: 'resume.pdf' },
  5: { kind: 'shop', channel: CH.problems, title: "TEST · Couldn't print TEST01", body: 'Out of paper. It will be tried again; you can also press Retry in Orders.' },
  6: { kind: 'shop', channel: CH.attention, title: 'TEST · Phone printing stopped', body: 'Open DF Shop and sign in again to keep printing orders.' },
  11: { kind: 'shop', channel: CH.counter, title: 'TEST · Pay-at-counter order · ₹18', body: '1 file · TEST01. When the customer comes, collect ₹18 and press Print in Orders.' },
  12: { kind: 'shop', channel: CH.needs, title: 'TEST · Printer needs attention', body: 'HP Laser reports a problem: check paper, jams and toner. New orders are paused until it is ready.' },
  13: { kind: 'shop', channel: CH.needs, title: 'TEST · 2 paid orders not printed for 10+ minutes', body: 'Orders are still waiting. Check the printer and paper, then look at Orders.' },
  // 8 rings like a real offer (until Accept / Reject, max 90 s); 10 stops it as if another rider took it
  8: { kind: 'rider', dataOnly: true, ttl: 90, data: { type: 'offer', id: 'test', code: 'TEST' + Date.now().toString(36).slice(-4).toUpperCase(),
       title: 'TEST · New delivery · ₹32 for you', body: 'Pick up at DocuFast India, BK Reddy Colony · 2.4 km. First to accept gets it.' } },
  9: { kind: 'rider', channel: CH.offers, title: 'TEST · New delivery near you', body: 'Open DF Rider to accept it.' },
};
let lastTestCode = null;

async function phones() {
  const { rows } = await query(`SELECT kind, count(*)::int AS n FROM push_tokens GROUP BY kind`);
  return Object.fromEntries(rows.map(r => [r.kind, r.n]));
}
export default api({
  GET: async () => ({ configured: pushConfigured(), phones: await phones(), samples: [...Object.keys(SAMPLES).map(Number), 10] }),
  POST: async (req) => {
    const n = (req.body || {}).sample;
    if (n == null) {
      const { rows } = await query(`SELECT token FROM push_tokens`);
      const sent = await sendPush(rows.map(r => r.token), { channel: CH.orders, tag: 'test', title: 'DocuFast test alert', body: 'Push alerts work on this phone.' });
      return { configured: pushConfigured(), phones: rows.length, sent };
    }
    if (Number(n) === 10) {   // stop the test offer ringing, as when another rider accepts
      const code = String((req.body || {}).code || lastTestCode || '');
      if (!code) throw fail(400, 'Send test 8 first');
      const { rows } = await query(`SELECT token FROM push_tokens WHERE kind='rider'`);
      const sent = await sendPush(rows.map(r => r.token), { dataOnly: true, data: { type: 'offer_gone', code } });
      return { sample: 10, to: 'rider', phones: rows.length, sent };
    }
    let s = SAMPLES[n];
    if (!s) throw fail(400, 'No test for that number');
    if (s.dataOnly) {   // a fresh code each time, so the ring is not skipped as "already rang"
      lastTestCode = 'TEST' + Math.random().toString(36).slice(2, 6).toUpperCase();
      s = { ...s, data: { ...s.data, code: lastTestCode } };
    }
    const { rows } = await query(`SELECT token, app FROM push_tokens WHERE kind=$1`, [s.kind]);
    const msg = s.dataOnly ? { dataOnly: true, ttl: s.ttl, data: s.data } : { channel: s.channel, tag: 'test-' + n, title: s.title, body: s.body };
    const sent = await sendPush(rows.map(r => ({ token: r.token, app: r.app })), msg);   // app: older DF Shop gets the nearest channel it has
    return { sample: Number(n), to: s.kind, phones: rows.length, sent, ...(s.dataOnly ? { code: s.data.code } : {}) };
  },
}, { auth: 'owner' });
