import { revokeAppSession } from '@/lib/identity/appUsers';
import { api } from '@/lib/api';
async function handler(req, res) {
  const m = /^Bearer (\S+)$/.exec(req.headers.authorization || '');
  if (m) await revokeAppSession(m[1]);
  return res.status(200).json({ ok: true });
}

export default api({ POST: handler });
