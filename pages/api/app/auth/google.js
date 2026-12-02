import { rateLimit, clientIp } from '@/lib/core/rateLimit';
import { createAppSession, normEmail, upsertAppUser } from '@/lib/identity/appUsers';
import { settings } from '@/lib/settings';

// "Continue with Google" for the shop portal. Google gives the browser a signed ID token;
// we ask Google to check it, then require it was issued for OUR client ID and the email is verified.
// Only works when GOOGLE_CLIENT_ID is set. Same session type as the emailed-code sign-in.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const clientId = settings.googleClientId();
  if (!clientId) return res.status(404).json({ error: 'Google sign-in is not set up' });
  if (!(await rateLimit('gsi:' + clientIp(req), 20, 900))) return res.status(429).json({ error: 'Too many tries. Please wait a few minutes.' });
  const b = req.body || {};
  const cred = String(b.credential || ''), machineId = String(b.machineId || '').slice(0, 100);
  if (!cred || !machineId) return res.status(400).json({ error: 'Missing details.' });
  let info;
  try {
    const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(cred), { signal: AbortSignal.timeout(8000) });
    info = await r.json();
    if (!r.ok) throw new Error(info.error_description || 'invalid');
  } catch { return res.status(401).json({ error: 'Google sign-in failed. Please try again.' }); }
  const issOk = info.iss === 'accounts.google.com' || info.iss === 'https://accounts.google.com';
  if (info.aud !== clientId || !issOk || String(info.email_verified) !== 'true' || Number(info.exp) * 1000 < Date.now()) {
    return res.status(401).json({ error: 'Google sign-in failed. Please try again.' });
  }
  const email = normEmail(info.email);
  const user = await upsertAppUser(email, String(info.name || '').slice(0, 80) || null);
  if (!user.shop_id) return res.status(403).json({ error: `${email} is not linked to a shop yet. Sign in with your shop code and PIN, then link this email in Settings → Sign-in.` });
  const token = await createAppSession(user.id, machineId, String(b.machineName || 'Web browser').slice(0, 80));
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ ok: true, token, email: user.email, hasShop: true });
}
