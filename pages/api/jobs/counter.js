import { rateLimit, rateLimitBlocked, clientIp } from '@/lib/core/rateLimit';
import { holdForCounter } from '@/lib/orders/counter';
import { publicView } from '@/lib/orders/jobs';

// Customer chose "Pay at counter" for an order they just created. The order waits on hold
// and prints only when they reach the shop (unless the shop prints small orders straight away).
// Body: { codes: [..], tokens: { CODE: secret } } — the secret given when the order was made.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const key = 'counter:' + clientIp(req);
  if (await rateLimitBlocked(key, 20)) return res.status(429).json({ error: 'Too many orders from this connection. Please wait a few minutes.' });
  const b = req.body || {};
  const r = await holdForCounter(Array.isArray(b.codes) ? b.codes : [b.code], b.tokens || (b.code ? { [String(b.code).toUpperCase()]: b.token } : {}));
  if (!r.ok) return res.status(400).json({ error: r.error });
  await rateLimit(key, 20, 3600);
  const jobs = r.jobs.map(publicView);
  return res.status(200).json({ ok: true, autoPrint: r.autoPrint, job: jobs[0], jobs });
}
