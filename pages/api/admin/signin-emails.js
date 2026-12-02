import { authStaff } from '@/lib/staff';
import { rateLimit, clientIp } from '@/lib/core/rateLimit';
import { listShopEmails, createEmailCode, normEmail, linkShopEmailWithCode, unlinkShopEmail } from '@/lib/identity/appUsers';
import { sendLoginCode } from '@/lib/mail';
import { settings } from '@/lib/settings';

// Emails that can open THIS shop's portal (email code or Google). Linking needs a code sent to that email.
export default async function handler(req, res) {
  const auth = await authStaff(req);
  if (!auth.shop) return res.status(auth.status || 401).json({ error: auth.error });
  const id = auth.shop.id;
  res.setHeader('Cache-Control', 'no-store');
  const email = normEmail((req.body || {}).email);
  const valid = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(email);
  if (req.method === 'GET') return res.status(200).json({ emails: (await listShopEmails(id)).map(e => e.email), google: !!settings.googleClientId() });
  if (req.method === 'POST') {   // step 1: send a code
    if (!valid) return res.status(400).json({ error: 'Enter a valid email address.' });
    if (!(await rateLimit('otp:' + email, 4, 900)) || !(await rateLimit('otpip:' + clientIp(req), 12, 900))) return res.status(429).json({ error: 'Too many codes requested. Please wait a few minutes.' });
    try { const { code } = await createEmailCode(email); await sendLoginCode(email, code); }
    catch { return res.status(503).json({ error: 'We could not send the email right now. Please try again shortly.' }); }
    return res.status(200).json({ ok: true });
  }
  if (req.method === 'PUT') {    // step 2: confirm the code, then link
    if (!valid) return res.status(400).json({ error: 'Enter a valid email address.' });
    if (!(await rateLimit('otpv:' + clientIp(req), 20, 900))) return res.status(429).json({ error: 'Too many tries. Please wait a few minutes.' });
    const r = await linkShopEmailWithCode(id, email, (req.body || {}).code);
    return res.status(r.ok ? 200 : 400).json(r.ok ? { ok: true, emails: (await listShopEmails(id)).map(e => e.email) } : r);
  }
  if (req.method === 'DELETE') {
    await unlinkShopEmail(id, email);
    return res.status(200).json({ ok: true, emails: (await listShopEmails(id)).map(e => e.email) });
  }
  return res.status(405).json({ error: 'Method not allowed' });
}
