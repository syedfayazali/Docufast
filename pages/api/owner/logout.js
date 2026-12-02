import { ownerCookie } from '@/lib/auth';
import { api } from '@/lib/api';

export default api({
  POST: (req, res) => { res.setHeader('Set-Cookie', ownerCookie('', 0)); return { ok: true }; },
});
