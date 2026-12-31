// Collects browser reports for the Content-Security-Policy-Report-Only header (next.config.js and the
// customer app). Report-only blocks nothing: these lines show what a strict policy WOULD block, so it
// can be tightened before it is enforced. Logged to the server journal, rate-limited, no personal data kept.
import { rateLimit, clientIp } from '@/lib/core/rateLimit';

export const config = { api: { bodyParser: { sizeLimit: '16kb' } } };

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  try {
    if (await rateLimit('csp:' + clientIp(req), 30, 600)) {
      let body = req.body;
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
      const b = (body && (body['csp-report'] || body)) || {};
      const r = Array.isArray(b) ? (b[0] && b[0].body) || {} : b;
      const page = String(r['document-uri'] || r.documentURL || '').replace(/[?#].*$/, '').slice(0, 120);
      const blocked = String(r['blocked-uri'] || r.blockedURL || '').replace(/[?#].*$/, '').slice(0, 160);
      const directive = String(r['violated-directive'] || r.effectiveDirective || '').slice(0, 60);
      console.warn('[csp]', directive, blocked, 'on', page);
    }
  } catch { /* never fail a report */ }
  res.status(204).end();
}
