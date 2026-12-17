import { getRiderFile, RIDER_FILE_KINDS } from '@/lib/delivery/riders';
import { api } from '@/lib/api';

// DocuFast office: a rider's photo (selfie, licence front / back, RC) to check their documents.
async function handler(req, res) {
  const kind = String(req.query.kind || '');
  if (!RIDER_FILE_KINDS.includes(kind)) return res.status(404).json({ error: 'Unknown photo' });
  const f = await getRiderFile(String(req.query.id || ''), kind);
  if (!f) return res.status(404).json({ error: 'No photo yet' });
  res.setHeader('Content-Type', f.mime);
  res.setHeader('Cache-Control', 'private, no-store');
  return res.status(200).send(f.data);
}

export default api({ GET: handler }, { auth: 'owner' });
