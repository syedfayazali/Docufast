import { getRiderFile } from '@/lib/delivery/riders';
import { api } from '@/lib/api';

// A rider's selfie, shown to customers beside the rider's name (order tracking page, DocuFast app).
// Only the selfie: licence and RC photos are never served here. The address carries ?v=<when it was taken>,
// so it can be cached for long and a new selfie shows at once.
async function handler(req, res) {
  const id = String(req.query.id || '');
  if (!/^[0-9a-f-]{8,64}$/i.test(id)) return res.status(404).end();
  const f = await getRiderFile(id, 'selfie', { activeOnly: true }).catch(() => null);
  if (!f) return res.status(404).end();
  res.setHeader('Content-Type', f.mime);
  res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  return res.status(200).send(f.data);
}

export default api({ GET: handler }, { noStore: false });
