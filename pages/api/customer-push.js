import { savePushToken, dropPushToken } from '@/lib/notify/push';
import { rateLimit, clientIp } from '@/lib/core/rateLimit';
import { api, fail } from '@/lib/api';

// DocuFast customer app (2.0+): sign this phone up for the customer's own notifications.
// POST   { ref, token, app }  ref = the customer's private print reference (the same app_ref their
//                             orders carry; only the signed-in customer's app knows it).
// DELETE { token }            on sign-out: this phone stops getting that customer's notifications.
const REF = /^[a-f0-9]{32,80}$/;
export default api({
  POST: async (req) => {
    if (!(await rateLimit('custpush:' + clientIp(req), 30, 3600))) throw fail(429, 'Too many requests');
    const { ref, token, app } = req.body || {};
    if (!REF.test(String(ref || ''))) throw fail(400, 'Bad reference');
    try { await savePushToken('customer', String(ref), token, app); } catch { throw fail(400, 'Bad push token'); }
    return { ok: true };
  },
  DELETE: async (req) => {
    const token = String((req.body || {}).token || '');
    if (token) await dropPushToken(token);
    return { ok: true };
  },
});
