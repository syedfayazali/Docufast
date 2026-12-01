import { riderId, createRiderSession, riderCookie } from '@/lib/auth';
import { rateLimit, clientIp } from '@/lib/db';
import { checkExecutiveLogin, getExecutive, listExecutiveJobs, markPickedUp, completeDelivery } from '@/lib/local';

// Delivery executive app: sign in with mobile + 6-digit PIN, see assigned deliveries,
// mark pickup, finish with the customer's 4-digit code.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const b = req.body || {};
  if (req.method === 'POST' && b.action === 'login') {
    if (!(await rateLimit('rider:' + clientIp(req), 10, 600))) return res.status(429).json({ error: 'Too many tries. Please wait 10 minutes.' });
    const e = await checkExecutiveLogin(b.phone, b.pin);
    if (e?.locked) return res.status(429).json({ error: 'Locked for 15 minutes after wrong PINs.' });
    if (!e) return res.status(401).json({ error: 'Mobile number or PIN is wrong.' });
    const token = createRiderSession(e.id);
    if (!token) return res.status(503).json({ error: 'Sign-in is not set up on the server.' });
    res.setHeader('Set-Cookie', riderCookie(token));
    return res.status(200).json({ ok: true });
  }
  if (req.method === 'POST' && b.action === 'logout') {
    res.setHeader('Set-Cookie', riderCookie('', 0));
    return res.status(200).json({ ok: true });
  }
  const id = riderId(req);
  const me = id && (await getExecutive(id));
  if (!me) return res.status(401).json({ error: 'Please sign in' });
  if (req.method === 'GET') return res.status(200).json({ me: { name: me.name }, jobs: await listExecutiveJobs(me.id) });
  if (req.method === 'POST' && b.action === 'pickup') {
    const r = await markPickedUp(me.id, b.id);
    return res.status(r.ok ? 200 : 409).json(r);
  }
  if (req.method === 'POST' && b.action === 'deliver') {
    const r = await completeDelivery(me.id, b.id, b.otp);
    return res.status(r.ok ? 200 : 400).json(r);
  }
  return res.status(400).json({ error: 'Unknown action' });
}
