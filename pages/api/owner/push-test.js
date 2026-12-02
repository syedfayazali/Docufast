import { query } from '@/lib/core/db';
import { pushConfigured, sendPush } from '@/lib/notify/push';
import { api, fail } from '@/lib/api';

// Owner: test alerts on the phones signed up for alerts (DF Shop and DF Rider).
// GET  -> how many phones are signed up.
// POST {}                      -> one plain test alert to every phone.
// POST { sample: 1..9 }        -> that alert from the alert list, marked TEST, with its real sound,
//                                 to DF Shop phones (1-6) or DF Rider phones (8-9) only.
const SAMPLES = {
  1: { kind: 'shop', channel: 'orders', title: 'TEST · New order · ₹24', body: '2 files to print · TEST01 · Delivery' },
  2: { kind: 'shop', channel: 'problems', title: "TEST · Couldn't print TEST01", body: 'Paper jam. Fix the printer and press Retry in Orders.' },
  3: { kind: 'shop', channel: 'orders', title: 'DocuFast test alert', body: 'Push alerts work on this phone.' },
  4: { kind: 'shop', channel: 'orders', title: 'TEST · Printed TEST01', body: 'resume.pdf' },
  5: { kind: 'shop', channel: 'problems', title: "TEST · Couldn't print TEST01", body: 'Out of paper. It will be tried again; you can also press Retry in Orders.' },
  6: { kind: 'shop', channel: 'problems', title: 'TEST · Phone printing stopped', body: 'Open DF Shop and sign in again to keep printing orders.' },
  8: { kind: 'rider', channel: 'offers', title: 'TEST · New delivery · ₹32 for you', body: 'Pick up at DocuFast India, BK Reddy Colony · 2.4 km. First to accept gets it.' },
  9: { kind: 'rider', channel: 'offers', title: 'TEST · New delivery near you', body: 'Open DF Rider to accept it.' },
};

async function phones() {
  const { rows } = await query(`SELECT kind, count(*)::int AS n FROM push_tokens GROUP BY kind`);
  return Object.fromEntries(rows.map(r => [r.kind, r.n]));
}
export default api({
  GET: async () => ({ configured: pushConfigured(), phones: await phones(), samples: Object.keys(SAMPLES).map(Number) }),
  POST: async (req) => {
    const n = (req.body || {}).sample;
    if (n == null) {
      const { rows } = await query(`SELECT token FROM push_tokens`);
      const sent = await sendPush(rows.map(r => r.token), { channel: 'orders', tag: 'test', title: 'DocuFast test alert', body: 'Push alerts work on this phone.' });
      return { configured: pushConfigured(), phones: rows.length, sent };
    }
    const s = SAMPLES[n];
    if (!s) throw fail(400, 'No test for that number');
    const { rows } = await query(`SELECT token FROM push_tokens WHERE kind=$1`, [s.kind]);
    const sent = await sendPush(rows.map(r => r.token), { channel: s.channel, tag: 'test-' + n, title: s.title, body: s.body });
    return { sample: Number(n), to: s.kind, phones: rows.length, sent };
  },
}, { auth: 'owner' });
