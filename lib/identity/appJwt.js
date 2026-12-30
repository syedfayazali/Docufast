// Checks a token signed by the DocuFast customer app when it runs on Cloudflare (ES256).
// The app keeps its own key (made inside its Worker, never seen by anyone) and publishes the
// public half at <app address>/.well-known/df-jwks.json. Only addresses listed in
// CUSTOMER_APP_ISSUERS are trusted (default: the live app). No shared secret exists.
import crypto from 'node:crypto';

const AUDIENCE = (process.env.PRINT_PUBLIC_URL || 'https://print.docufastindia.com').replace(/\/$/, '');
const issuers = () => String(process.env.CUSTOMER_APP_ISSUERS || 'https://app.docufastindia.com')
  .split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);

const cache = new Map();   // issuer -> { keys, at }
async function keysOf(iss, fetchImpl, fresh = false) {
  const c = cache.get(iss);
  if (!fresh && c && Date.now() - c.at < 3600_000) return c.keys;
  const r = await fetchImpl(`${iss}/.well-known/df-jwks.json`);
  if (!r.ok) throw new Error('jwks ' + r.status);
  const keys = (await r.json()).keys || [];
  cache.set(iss, { keys, at: Date.now() });
  return keys;
}
const b64 = (s) => Buffer.from(s, 'base64url');

/** Returns the claims for a valid, current app token, else null. Never throws. */
export async function verifyAppJwt(token, { fetchImpl = fetch } = {}) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return null;
    const head = JSON.parse(b64(parts[0])), claims = JSON.parse(b64(parts[1]));
    if (head.alg !== 'ES256') return null;
    const iss = String(claims.iss || '').replace(/\/$/, '');
    if (!issuers().includes(iss)) return null;
    let jwk = (await keysOf(iss, fetchImpl)).find((k) => k.kid === head.kid);
    if (!jwk) jwk = (await keysOf(iss, fetchImpl, true)).find((k) => k.kid === head.kid);
    if (!jwk) return null;
    const key = crypto.createPublicKey({ key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }, format: 'jwk' });
    const ok = crypto.verify('sha256', Buffer.from(`${parts[0]}.${parts[1]}`), { key, dsaEncoding: 'ieee-p1363' }, b64(parts[2]));
    const now = Math.floor(Date.now() / 1000);
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!ok || !aud.includes(AUDIENCE) || !(claims.exp > now) || claims.exp - now > 600 || (claims.nbf && claims.nbf > now + 60)) return null;
    return claims;
  } catch { return null; }
}

/** Only for tests. */
export function _resetAppJwtCache() { cache.clear(); }
