import { phoneResult } from '@/lib/printing/phone';
import { api, fail } from '@/lib/api';

// DF Shop app (phone printing): how printing an order went.
export default api({
  POST: async (req, res, auth) => {
    const r = await phoneResult(auth.shop, String(req.query.code || '').toUpperCase(), req.body || {});
    if (!r) throw fail(404, 'Job not found');
    return r;
  },
}, { auth: 'shop' });
