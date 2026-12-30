// Proves that a server-to-server request really comes from the DocuFast customer app
// (Vercel project "docufast-app", app.docufastindia.com). Vercel gives every function a
// short-lived sign-in token (OIDC); we check its signature against Vercel's public keys,
// so no shared secret exists anywhere. Mirror of api/print-push.js in the customer app.
import crypto from 'crypto';
import { fail } from '@/lib/api';
import { verifyAppJwt } from '@/lib/identity/appJwt';

const TEAM = process.env.VERCEL_TEAM_SLUG || 'fayazs-projects-3047564a';
const ISSUER = `https://oidc.vercel.com/${TEAM}`;
const AUDIENCE = `https://vercel.com/${TEAM}`;
const CUSTOMER_PROJECT = process.env.CUSTOMER_APP_PROJECT || 'docufast-app';

let jwks = null, jwksAt = 0;
async function keys(fetchImpl = fetch) {
  if (!jwks || Date.now() - jwksAt > 3600_000) {
    const r = await fetchImpl(`${ISSUER}/.well-known/jwks`);
    if (!r.ok) throw fail(503, 'Could not check the caller');
    jwks = (await r.json()).keys || []; jwksAt = Date.now();
  }
  return jwks;
}
const b64 = (s) => Buffer.from(s, 'base64url');

/** Throws 401/403 unless req carries a valid OIDC token of the customer app project. */
export async function requireCustomerApp(req, { fetchImpl } = {}) {
  const auth = String(req.headers.authorization || '');
  const parts = (auth.startsWith('Bearer ') ? auth.slice(7) : '').split('.');
  if (parts.length !== 3) throw fail(401, 'Not allowed');
  const cf = await verifyAppJwt(parts.join('.'), { fetchImpl });   // the app on Cloudflare
  if (cf) return cf;
  let head, claims;
  try { head = JSON.parse(b64(parts[0])); claims = JSON.parse(b64(parts[1])); } catch { throw fail(401, 'Not allowed'); }
  if (head.alg !== 'RS256') throw fail(401, 'Not allowed');
  let jwk = (await keys(fetchImpl)).find((k) => k.kid === head.kid);
  if (!jwk) { jwks = null; jwk = (await keys(fetchImpl)).find((k) => k.kid === head.kid); }   // keys rotated
  if (!jwk) throw fail(401, 'Not allowed');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), crypto.createPublicKey({ key: jwk, format: 'jwk' }), b64(parts[2]));
  const now = Math.floor(Date.now() / 1000);
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!ok || claims.iss !== ISSUER || !aud.includes(AUDIENCE) || !(claims.exp > now) || (claims.nbf && claims.nbf > now + 60)) {
    throw fail(401, 'Not allowed');
  }
  if (claims.project !== CUSTOMER_PROJECT || claims.environment !== 'production') throw fail(403, 'Not allowed');
  return claims;
}
