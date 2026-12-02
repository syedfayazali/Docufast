// Lets the owner page ask "am I signed in?" and whether the owner has chosen
// a personal password yet (until then the shared OWNER_KEY is the password).
import { ownerPasswordIsSet } from '@/lib/owner/owner';
import { isOwner } from '@/lib/auth';
import { api } from '@/lib/api';

async function handler(req, res) {
  if (!isOwner(req)) return res.status(401).json({ error: 'Not signed in' });
  return res.status(200).json({ ok: true, passwordSet: await ownerPasswordIsSet() });
}

export default api({ GET: handler });
