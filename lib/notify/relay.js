// Calls that need this project's Vercel sign-in (OIDC), made from wherever the server runs.
// On Vercel: done directly. On the Oracle server: sent to /api/relay on the Vercel copy, signed
// with DF_RELAY_SECRET (HMAC-SHA256 over "time.body", valid for 5 minutes). Never logs secrets.
import crypto from 'crypto';
import { settings } from '@/lib/settings';

export const onVercel = () => !!process.env.VERCEL;
export const relayReady = () => !onVercel() && !!settings.relaySecret();
const MAX_SKEW_MS = 5 * 60 * 1000;

function sign(time, body) {
  return crypto.createHmac('sha256', settings.relaySecret()).update(time + '.' + body).digest('hex');
}

/** Oracle side: send one call through the relay. Throws on failure. */
export async function relay(kind, payload, ms = 10000) {
  const body = JSON.stringify({ kind, payload });
  const time = String(Date.now());
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(settings.relayUrl(), {
      method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', 'X-DF-Relay-Time': time, 'X-DF-Relay-Sig': sign(time, body) },
      body,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`relay ${r.status} ${j.error || ''}`.trim());
    return j;
  } finally { clearTimeout(t); }
}

/** Vercel side: is this request really from our Oracle server? rawBody = the untouched body. */
export function verifyRelay(headers, rawBody) {
  const secret = settings.relaySecret();
  if (!secret) return false;
  const time = String(headers['x-df-relay-time'] || ''), sig = String(headers['x-df-relay-sig'] || '');
  if (!/^\d{10,16}$/.test(time) || !/^[0-9a-f]{64}$/.test(sig)) return false;
  if (Math.abs(Date.now() - Number(time)) > MAX_SKEW_MS) return false;
  const want = Buffer.from(sign(time, rawBody), 'hex'), got = Buffer.from(sig, 'hex');
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

/** POST a JSON body to the customer app's /api/print-push (it trusts this project's Vercel sign-in).
 *  Returns the app's HTTP status, or 0 when it could not be sent. Never throws. */
export async function postToApp(payload, ms = 5000) {
  try {
    if (onVercel()) {
      const { getVercelOidcToken } = await import('@vercel/functions/oidc');
      const token = await getVercelOidcToken();
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
      const r = await fetch(settings.customerAppUrl() + '/api/print-push', {
        method: 'POST', signal: ctl.signal,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }).finally(() => clearTimeout(t));
      if (!r.ok) console.warn('app call:', r.status);
      return r.status;
    }
    if (!relayReady()) { console.warn('app call skipped: not on Vercel and DF_RELAY_SECRET is not set'); return 0; }
    const j = await relay('app', payload, ms + 5000);
    if (j.status !== 200) console.warn('app call via relay:', j.status);
    return j.status || 0;
  } catch (e) { console.warn('app call failed:', e.message); return 0; }
}
