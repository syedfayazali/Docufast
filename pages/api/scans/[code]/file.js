// GET /api/scans/<code>/file?f=pdf|jpg&n=<page> — the paid scan. Allowed by a signed 24-hour link,
// or (WhatsApp bot) by the scan's key: ?k=<key>. Never before payment.
import { checkSigned, checkWaKey, getScan, finishedPdf, pageImageByNumber, cleanCode } from '@/lib/scans/scans';
import { rateLimit, clientIp } from '@/lib/core/rateLimit';

export default async function handler(req, res) {
  // The DocuFast app fetches the paid PDF to save it in My Documents.
  const o = req.headers.origin;
  if (['https://app.docufastindia.com', 'https://docufast-app.vercel.app', 'http://localhost:5173'].includes(o)) { res.setHeader('Access-Control-Allow-Origin', o); res.setHeader('Vary', 'Origin'); }
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const code = cleanCode(req.query.code);
  const okSig = checkSigned(`${code}.file`, req.query.e, req.query.s);
  if (!okSig) {
    if (!(await rateLimit('scanfile:' + clientIp(req), 30, 600))) return res.status(429).json({ error: 'Too many tries' });
    if (!checkWaKey(code, req.query.k)) return res.status(403).json({ error: 'Link expired' });
  }
  const s = await getScan(code);
  if (!s || s.purged_at || !['paid', 'sent'].includes(s.status)) return res.status(404).json({ error: 'File not available' });
  const base = (s.file_name || 'Scan ' + code).replace(/[^\w .()-]/g, '').trim() || 'Scan';
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.query.f === 'jpg') {
    const n = parseInt(req.query.n, 10) || 1;
    const buf = await pageImageByNumber(code, n);
    if (!buf) return res.status(404).json({ error: 'Page not found' });
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Content-Disposition', `attachment; filename="${base} - page ${n}.jpg"`);
    return res.status(200).send(buf);
  }
  const pdf = await finishedPdf(s);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${req.query.inline ? 'inline' : 'attachment'}; filename="${base}.pdf"`);
  return res.status(200).send(pdf);
}
