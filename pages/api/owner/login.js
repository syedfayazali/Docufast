// Owner sign-in. POST { password } -> sets a 12-hour HttpOnly session cookie.
// Wrong passwords are counted per IP; 5 misses lock that IP for 10 minutes.
import { verifyOwnerPassword, ownerTotpOn, verifyOwnerCode } from '@/lib/owner/owner';
import { sendAlert } from '@/lib/mail';
import { createOwnerSession, ownerCookie, sessionsConfigured } from '@/lib/auth';
import { api } from '@/lib/api';
import { clientIp } from '@/lib/core/rateLimit';
import { writeAudit } from '@/lib/audit';

async function handler(req, res) {

  if (!sessionsConfigured()) {
    return res.status(500).json({ error: 'Owner login is not set up. Add OWNER_KEY (or SESSION_SECRET) in Vercel environment variables.' });
  }

  const { password, code } = req.body || {};
  const ip = clientIp(req);
  let result = await verifyOwnerPassword(password, ip);
  // Two-step sign-in: with the authenticator on, the right password alone is not enough.
  if (result.ok && await ownerTotpOn()) {
    if (!String(code || '').trim()) return res.status(401).json({ needCode: true, error: 'Enter the 6-digit code from your authenticator app.' });
    result = await verifyOwnerCode(code, ip);
  }
  await writeAudit(req, { actor: 'owner', status: result.ok ? 200 : (result.status || 401), detail: { signIn: result.ok ? 'ok' : 'refused' } });
  if (!result.ok) return res.status(result.status || 401).json({ error: result.error, needCode: !!code || undefined });

  // An email on every owner sign-in, so a sign-in you did not make is noticed at once.
  const when = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
  sendAlert('DocuFast owner sign-in', `Someone signed in to the DocuFast owner panel at ${when} (IST) from ${ip}. If this was not you, change the owner password now.`).catch(() => {});

  res.setHeader('Set-Cookie', ownerCookie(createOwnerSession()));
  return res.status(200).json({ ok: true });
}

export default api({ POST: handler });
