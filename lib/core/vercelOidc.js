// Checks a sign-in token that Vercel gives every function of a project (OIDC, RS256), so our two
// Vercel projects can call each other with no shared secret. Same check as the customer app's
// api/print-push.js does for calls from this project.
import crypto from 'node:crypto';

const TEAM = process.env.VERCEL_TEAM_SLUG || 'fayazs-projects-3047564a';
const ISSUER = `https://oidc.vercel.com/${TEAM}`;
const AUDIENCE = `https://vercel.com/${TEAM}`;

let jwks = null, jwksAt = 0;
async function keys() {
  if (!jwks || Date.now() - jwksAt > 3600_000) {
    const r = await fetch(`${ISSUER}/.well-known/jwks`);
    if (!r.ok) throw new Error('jwks ' + r.status);
    jwks = (await r.json()).keys || []; jwksAt = Date.now();
  }
  return jwks;
}
const b64 = (s) => Buffer.from(s, 'base64url');

/** Returns true only for a valid, current token of the given Vercel project in our team
 *  (with production: only its live deployment, never a preview of some branch). */
export async function isVercelProject(token, project, { production = false } = {}) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return false;
    const head = JSON.parse(b64(parts[0])), claims = JSON.parse(b64(parts[1]));
    if (head.alg !== 'RS256') return false;
    let jwk = (await keys()).find((k) => k.kid === head.kid);
    if (!jwk) { jwks = null; jwk = (await keys()).find((k) => k.kid === head.kid); }   // keys rotated
    if (!jwk) return false;
    const ok = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), crypto.createPublicKey({ key: jwk, format: 'jwk' }), b64(parts[2]));
    const now = Math.floor(Date.now() / 1000);
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    return ok && claims.iss === ISSUER && aud.includes(AUDIENCE) && claims.exp > now
      && !(claims.nbf && claims.nbf > now + 60) && claims.project === project
      && (!production || claims.environment === 'production');
  } catch { return false; }
}
