// GET /api/scans/<code>/img/<id>?e=&s= — one page image, by a signed link that expires (1 hour).
import { checkSigned, pageImage, cleanCode } from '@/lib/scans/scans';

export default async function handler(req, res) {
  const code = cleanCode(req.query.code), id = String(req.query.id || '').replace(/\D/g, '');
  if (req.method !== 'GET' || !checkSigned(`${code}.${id}`, req.query.e, req.query.s)) return res.status(403).json({ error: 'Link expired' });
  const buf = await pageImage(code, id).catch(() => null);
  if (!buf) return res.status(404).json({ error: 'Page not found' });
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.status(200).send(buf);
}
