// The print system's own ID card when it runs on its own server (Oracle), where Vercel's
// built-in sign-in token does not exist. The server keeps an RSA private key in a file only it can
// read (made once by deploy/oracle/setup.sh, never copied anywhere) and publishes the public half
// at /.well-known/df-jwks.json. With it the server signs short tokens (5 minutes) that
//   - Google accepts (workload identity federation, provider "oracle") to send app push alerts, and
//   - the DocuFast customer app accepts for /api/print-push.
// No shared secret exists anywhere. On Vercel this file is unused.
import crypto from 'node:crypto';
import fs from 'node:fs';

const KEY_FILE = () => process.env.PRINT_SIGNING_KEY_FILE || '/etc/docufast/print-signing-key.pem';
// The address that serves the public key. Before the domain moves to this server it is the server's
// test address (PRINT_ISSUER); afterwards simply the print site.
export const issuer = () => (process.env.PRINT_ISSUER || process.env.PRINT_PUBLIC_URL || 'https://print.docufastindia.com').replace(/\/$/, '');

let loaded;   // undefined = not tried; null = no key here
function key() {
  if (loaded !== undefined) return loaded;
  try {
    const priv = crypto.createPrivateKey(fs.readFileSync(KEY_FILE()));
    const jwk = crypto.createPublicKey(priv).export({ format: 'jwk' });
    // kid: the RFC 7638 thumbprint of the public key, so a new key gets a new id by itself
    const kid = crypto.createHash('sha256').update(JSON.stringify({ e: jwk.e, kty: jwk.kty, n: jwk.n })).digest('base64url');
    loaded = { priv, pub: { kty: 'RSA', n: jwk.n, e: jwk.e, kid, alg: 'RS256', use: 'sig' } };
  } catch { loaded = null; }
  return loaded;
}

/** True when this server has its own key (Oracle). */
export const hasPrintKey = () => !!key();

/** The public keys, for /.well-known/df-jwks.json. */
export const printJwks = () => ({ keys: key() ? [key().pub] : [] });

/** A signed token for `audience`, valid 5 minutes. Throws when this server has no key. */
export function signPrintToken(audience, { ttl = 300 } = {}) {
  const k = key();
  if (!k) throw new Error('No print signing key on this server');
  const now = Math.floor(Date.now() / 1000);
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = enc({ alg: 'RS256', typ: 'JWT', kid: k.pub.kid });
  const body = enc({ iss: issuer(), sub: 'docufast-print', aud: audience, iat: now, nbf: now - 30, exp: now + ttl });
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), k.priv).toString('base64url');
  return `${head}.${body}.${sig}`;
}

/** Only for tests. */
export function _resetPrintKey() { loaded = undefined; }
