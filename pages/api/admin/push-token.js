import { savePushToken, dropPushToken } from '@/lib/notify/push';
import { api, fail } from '@/lib/api';

// DF Shop app: this phone wants (or no longer wants) push alerts for the signed-in shop.
export default api({
  POST: async (req, res, auth) => {
    const b = req.body || {};
    try { await savePushToken('shop', auth.shop.id, b.token, b.app); } catch (e) { throw fail(400, e.message); }
    return { ok: true };
  },
  DELETE: async (req) => { await dropPushToken((req.body || {}).token); return { ok: true }; },
}, { auth: 'shop' });
