// GET  /api/human        -> { siteKey } ('' when the bot check is off)
// POST /api/human {token} -> { pass }    a 30-minute pass for orders and scans (see lib/core/human.js)
import { api, fail } from '@/lib/api';
import { siteKey, botCheckOn, verifyToken, issuePass } from '@/lib/core/human';
import { rateLimit, clientIp } from '@/lib/core/rateLimit';

export default api({
  GET: async () => ({ siteKey: siteKey() }),
  POST: async (req) => {
    if (!botCheckOn()) return { pass: '' };
    if (!(await rateLimit('human:' + clientIp(req), 30, 600))) throw fail(429, 'Too many tries. Please wait a few minutes.');
    if (!(await verifyToken(req.body?.token, clientIp(req)))) throw fail(403, 'The security check did not pass. Please try again.');
    return { pass: issuePass() };
  },
});
