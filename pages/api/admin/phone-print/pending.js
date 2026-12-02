import { phonePending } from '@/lib/printing/phone';
import { requestOrigin } from '@/lib/baseUrl';
import { api } from '@/lib/api';

// DF Shop app (phone printing): orders to print now. Empty unless the shop prints from its phone.
export default api({
  GET: (req, res, auth) => phonePending(auth.shop, String(req.headers['x-printer-id'] || '').slice(0, 40) || null, requestOrigin(req)),
}, { auth: 'shop' });
