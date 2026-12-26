import { riderId } from '@/lib/auth';
import { authStaff } from '@/lib/staff';
import { getExecutive } from '@/lib/delivery/riders';
import { rateLimit, clientIp } from '@/lib/core/rateLimit';
import { cleanFeedback, saveFeedback } from '@/lib/feedback';
import { api, fail } from '@/lib/api';

// POST feedback from inside the apps.
// - DF Shop sends its usual staff sign-in headers -> saved with the shop.
// - DF Rider is signed in with its cookie -> saved with the rider.
// - The DocuFast app (another domain) and the WhatsApp bot send it without a sign-in: { source: 'customer' | 'whatsapp' }.
const ORIGINS = new Set(['https://app.docufastindia.com', 'https://docufastindia.com', 'https://www.docufastindia.com']);

function cors(req, res) {
  const o = req.headers.origin;
  if (o && ORIGINS.has(o)) {
    res.setHeader('Access-Control-Allow-Origin', o);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
}

async function post(req, res) {
  cors(req, res);
  let f;
  try { f = cleanFeedback(req.body || {}); } catch (e) { throw fail(400, e.message); }

  const hasStaff = req.headers['x-staff-slug'] || req.headers['x-shop-key'] || req.headers['x-agent-key'] || req.headers.authorization;
  if (hasStaff) {
    const a = await authStaff(req);
    if (!a.shop) throw fail(a.status || 401, a.error || 'Please sign in again');
    if (!(await rateLimit('fb:shop:' + a.shop.id, 10, 3600))) throw fail(429, 'Thanks! Please wait a little before sending more.');
    await saveFeedback({ source: 'shop', shopId: a.shop.id, ...f, name: f.name || a.shop.name });
    return { ok: true };
  }
  const rid = riderId(req);
  if (rid && (req.body?.source || 'rider') === 'rider') {
    const me = await getExecutive(rid);
    if (!me) throw fail(401, 'Please sign in again');
    if (!(await rateLimit('fb:rider:' + rid, 10, 3600))) throw fail(429, 'Thanks! Please wait a little before sending more.');
    await saveFeedback({ source: 'rider', riderId: rid, ...f, name: f.name || me.name });
    return { ok: true };
  }
  const source = req.body?.source === 'whatsapp' ? 'whatsapp' : 'customer';
  if (!(await rateLimit('fb:' + source + ':' + clientIp(req), 5, 3600))) throw fail(429, 'Thanks! Please wait a little before sending more.');
  await saveFeedback({ source, ...f });
  return { ok: true };
}

async function options(req, res) { cors(req, res); res.status(204).end(); }

export default api({ POST: post, OPTIONS: options });
