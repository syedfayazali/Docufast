import { getPrintingStatus, setPrintMode } from '@/lib/printing/phone';
import { api, fail } from '@/lib/api';

// Shop: where orders print (phone or PC), and how each device is doing.
export default api({
  GET: (req, res, auth) => getPrintingStatus(auth.shop.id),
  PATCH: async (req, res, auth) => {
    try { await setPrintMode(auth.shop.id, (req.body || {}).mode); } catch (e) { throw fail(400, e.message); }
    return getPrintingStatus(auth.shop.id);
  },
}, { auth: 'shop' });
