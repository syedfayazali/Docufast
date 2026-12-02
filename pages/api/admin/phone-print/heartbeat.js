import { phoneHeartbeat } from '@/lib/printing/phone';
import { api, fail } from '@/lib/api';

// DF Shop app (phone printing): the phone checks in with its chosen Wi-Fi printer.
export default api({
  POST: async (req, res, auth) => {
    try { return await phoneHeartbeat(auth.shop, req.body || {}); } catch (e) { throw fail(400, e.message); }
  },
}, { auth: 'shop' });
