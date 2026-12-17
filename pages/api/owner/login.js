// Owner sign-in. POST { password } -> sets a 12-hour HttpOnly session cookie.
// Wrong passwords are counted per IP; 5 misses lock that IP for 10 minutes.
// When the owner has switched on the emailed sign-in code, the password alone is not enough:
// the first call emails a 6-digit code and answers { needCode: true, to }, and the owner sends
// { password, code } to finish signing in.
import { verifyOwnerPassword } from '@/lib/owner/owner';
import { ownerCodeEmail, sendOwnerCode, checkOwnerCode, maskEmail } from '@/lib/owner/signinCode';
import { createOwnerSession, ownerCookie, sessionsConfigured } from '@/lib/auth';
import { api } from '@/lib/api';
import { clientIp, rateLimit } from '@/lib/core/rateLimit';
import { writeAudit } from '@/lib/audit';

async function handler(req, res) {

  if (!sessionsConfigured()) {
    return res.status(500).json({ error: 'Owner login is not set up. Add OWNER_KEY (or SESSION_SECRET) in Vercel environment variables.' });
  }

  const { password, code } = req.body || {};
  const ip = clientIp(req);
  const result = await verifyOwnerPassword(password, ip);
  if (!result.ok) {
    await writeAudit(req, { actor: 'owner', status: result.status || 401, detail: { signIn: 'refused' } });
    return res.status(result.status || 401).json({ error: result.error });
  }

  const email = await ownerCodeEmail();
  if (email) {
    if (!code) {
      if (!(await rateLimit('ownercode:' + ip, 5, 900))) return res.status(429).json({ error: 'Too many codes asked for. Please wait a few minutes.' });
      try { await sendOwnerCode(email); }
      catch (e) {
        console.error('[owner] sign-in code not sent:', e.message);
        return res.status(503).json({ error: 'We could not email your sign-in code right now. Please try again shortly.' });
      }
      await writeAudit(req, { actor: 'owner', status: 200, detail: { signIn: 'code sent' } });
      return res.status(200).json({ needCode: true, to: maskEmail(email) });
    }
    const c = await checkOwnerCode(code);
    if (!c.ok) {
      await writeAudit(req, { actor: 'owner', status: 401, detail: { signIn: 'wrong code' } });
      return res.status(401).json({ error: c.error, needCode: true });
    }
  }

  await writeAudit(req, { actor: 'owner', status: 200, detail: { signIn: 'ok' } });
  res.setHeader('Set-Cookie', ownerCookie(createOwnerSession()));
  return res.status(200).json({ ok: true });
}

export default api({ POST: handler });
