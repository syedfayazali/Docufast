import { rateLimit, clientIp } from '@/lib/core/rateLimit';
import { createAppSession, normEmail, upsertAppUser } from '@/lib/identity/appUsers';
import { verifyGoogleIdToken } from '@/lib/identity/google';
import { api } from '@/lib/api';

// "Continue with Google" for the shop portal (website button, or the DF Shop app's native sheet).
// Same session type as the emailed-code sign-in.
async function handler(req, res) {
  if (!(await rateLimit('gsi:' + clientIp(req), 20, 900))) return res.status(429).json({ error: 'Too many tries. Please wait a few minutes.' });
  const b = req.body || {};
  const machineId = String(b.machineId || '').slice(0, 100);
  if (!machineId) return res.status(400).json({ error: 'Missing details.' });
  let info;
  try { info = await verifyGoogleIdToken(b.credential); } catch (e) { return res.status(e.status || 401).json({ error: e.message }); }
  const email = normEmail(info.email);
  const user = await upsertAppUser(email, info.name);
  if (!user.shop_id) return res.status(403).json({ error: `${email} is not linked to a shop yet. Ask the shop owner to add it in Settings → Sign-in, or sign in with the shop code and PIN.` });
  const token = await createAppSession(user.id, machineId, String(b.machineName || 'Web browser').slice(0, 80));
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ ok: true, token, email: user.email, hasShop: true });
}

export default api({ POST: handler });
