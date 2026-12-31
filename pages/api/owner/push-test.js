import { query } from '@/lib/core/db';
import { pushConfigured, sendPush, CH } from '@/lib/notify/push';
import { api, fail } from '@/lib/api';
import { SAMPLES } from '@/lib/notify/testSamples';

// Owner: test alerts on the phones signed up for alerts (DF Shop and DF Rider).
// GET  -> how many phones are signed up.
// POST {}                      -> one plain test alert to every phone.
// POST { sample: 1..13 }       -> that alert from the alert list, marked TEST, with its real sound,
//                                 to DF Shop phones (1-6, 11-13) or DF Rider phones (8-9) only.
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
