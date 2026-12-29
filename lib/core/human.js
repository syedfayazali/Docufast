// Bot check for orders and scans (Cloudflare Turnstile, free).
// The page solves the check once (usually invisibly) and gets a signed pass that lasts 30 minutes;
// creating an order or starting a scan needs that pass. Off until TURNSTILE_SECRET_KEY and
// TURNSTILE_SITE_KEY are set in Vercel, so nothing changes before the keys are added.
import { createHmac, timingSafeEqual } from 'crypto';
import { fail } from '@/lib/api';

const PASS_SECONDS = 30 * 60;
const secret = () => process.env.TURNSTILE_SECRET_KEY || '';
export const siteKey = () => (secret() ? process.env.TURNSTILE_SITE_KEY || '' : '');
export const botCheckOn = () => !!(secret() && siteKey());

const sign = (exp) => createHmac('sha256', 'df-human|' + secret()).update(String(exp)).digest('hex').slice(0, 32);

/** Asks Cloudflare whether the token is real. If Cloudflare can't be reached, let the customer through. */
export async function verifyToken(token, ip) {
  if (!botCheckOn()) return true;
  if (!token || typeof token !== 'string' || token.length > 2048) return false;
  try {
    const body = new URLSearchParams({ secret: secret(), response: token, ...(ip && ip !== 'unknown' ? { remoteip: ip } : {}) });
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body, signal: AbortSignal.timeout(5000) });
    const d = await r.json();
    return !!d.success;
  } catch (e) {
    console.error('[human] siteverify unreachable, letting through:', e.message);
    return true;
  }
}

export function issuePass(now = Date.now()) {
  const exp = Math.floor(now / 1000) + PASS_SECONDS;
  return `${exp}.${sign(exp)}`;
}

export function passOk(pass, now = Date.now()) {
  if (!botCheckOn()) return true;
  const [exp, sig] = String(pass || '').split('.');
  if (!exp || !sig || Number(exp) * 1000 < now) return false;
  const want = Buffer.from(sign(exp)); const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}

/** For order and scan endpoints: throws 403 with a message the page understands (it re-checks and retries). */
export function requireHuman(req) {
  if (!passOk(req.headers['x-human'])) throw fail(403, 'Please complete the quick security check and try again.', { botCheck: true });
}
