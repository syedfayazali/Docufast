// Server-side push test for ONE account (no other shop or rider gets anything). Run on the Oracle server:
//   curl -s -m 300 -H "Authorization: Bearer $CRON_SECRET" "http://127.0.0.1:3000/api/cron/push-test?email=you@gmail.com"
// Sends every TEST alert one by one, 6 seconds apart: the DF Shop alerts to that email's shop phones,
// then the DF Rider alerts to that email's rider phones. Returns what was sent to how many phones.
import { query } from '@/lib/core/db';
import { pushConfigured, sendPush } from '@/lib/notify/push';
import { settings } from '@/lib/settings';
import { SAMPLES } from '@/lib/notify/testSamples';

export const config = { maxDuration: 300 };
const wait = ms => new Promise(r => setTimeout(r, ms));

export default async function handler(req, res) {
  const auth = req.headers['authorization'];
  if (!settings.cronSecret() || auth !== `Bearer ${settings.cronSecret()}`) return res.status(401).json({ error: 'Unauthorized' });
  const email = String(req.query.email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) return res.status(400).json({ error: 'Give ?email=' });
  const shopTokens = (await query(
    `SELECT t.token, t.app FROM push_tokens t JOIN app_users u ON t.kind='shop' AND t.owner_id = u.shop_id::text WHERE lower(u.email)=$1`, [email])).rows;
  const riderTokens = (await query(
    `SELECT t.token, t.app FROM push_tokens t JOIN delivery_executives d ON t.kind='rider' AND t.owner_id = d.id::text WHERE lower(d.google_email)=$1`, [email]).catch(() => ({ rows: [] }))).rows;
  const out = { configured: pushConfigured(), email, shopPhones: shopTokens.length, riderPhones: riderTokens.length, sent: [] };
  const order = [3, 1, 11, 4, 2, 5, 12, 13, 6, 9, 8];
  for (const n of order) {
    const s = SAMPLES[n];
    const tokens = s.kind === 'shop' ? shopTokens : riderTokens;
    if (!tokens.length) { out.sent.push({ test: n, to: s.kind, skipped: 'no phones' }); continue; }
    const code = 'TEST' + Math.random().toString(36).slice(2, 6).toUpperCase();
    const msg = s.dataOnly ? { dataOnly: true, ttl: s.ttl, data: { ...s.data, code } } : { channel: s.channel, tag: 'test-' + n, title: s.title, body: s.body };
    const sent = await sendPush(tokens.map(t => ({ token: t.token, app: t.app })), msg);
    out.sent.push({ test: n, to: s.kind, title: s.title || s.data.title, sent });
    if (s.dataOnly) { await wait(8000); await sendPush(tokens.map(t => ({ token: t.token, app: t.app })), { dataOnly: true, data: { type: 'offer_gone', code } }); }
    await wait(6000);
  }
  return res.status(200).json(out);
}
