// Owner sign-in. POST { password } -> sets a 12-hour HttpOnly session cookie.
// Wrong passwords are counted per IP; 5 misses lock that IP for 10 minutes.
import { verifyOwnerPassword } from '@/lib/owner/owner';
import { createOwnerSession, ownerCookie, sessionsConfigured } from '@/lib/auth';
import { api } from '@/lib/api';
import { clientIp } from '@/lib/core/rateLimit';
import { writeAudit } from '@/lib/audit';

async function handler(req, res) {

  if (!sessionsConfigured()) {
    return res.status(500).json({ error: 'Owner login is not set up. Add OWNER_KEY (or SESSION_SECRET) in Vercel environment variables.' });
  }

  const { password } = req.body || {};
  const result = await verifyOwnerPassword(password, clientIp(req));
  await writeAudit(req, { actor: 'owner', status: result.ok ? 200 : (result.status || 401), detail: { signIn: result.ok ? 'ok' : 'refused' } });
  if (!result.ok) return res.status(result.status || 401).json({ error: result.error });

  res.setHeader('Set-Cookie', ownerCookie(createOwnerSession()));
  return res.status(200).json({ ok: true });
}

export default api({ POST: handler });
