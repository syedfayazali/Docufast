// Copy of the customer app's worker/appKey.js (docufast-app repo), used to sign test tokens.
// The Worker's own signing key (ES256), for calls to the print system (see api/_lib/appToken.js).
// Made once inside the Worker and kept in KV; nobody ever sees or types it. The public half is
// served at /.well-known/df-jwks.json. Tokens live 5 minutes.
const KEY = 'app-signing-key-v1';
const cache = new WeakMap();   // per KV binding (one per Worker in practice)

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64uStr = (s) => b64u(new TextEncoder().encode(s));

async function load(env) {
  if (cache.has(env.DF_KV)) return cache.get(env.DF_KV);
  let stored = await env.DF_KV.get(KEY, 'json');
  if (!stored) {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const priv = await crypto.subtle.exportKey('jwk', pair.privateKey);
    const pub = await crypto.subtle.exportKey('jwk', pair.publicKey);
    const kid = b64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pub.x + pub.y))).slice(0, 16);
    stored = { kid, priv, pub: { kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y, kid, alg: 'ES256', use: 'sig' } };
    // Two Workers starting at once could both make a key; the second read wins for both afterwards.
    await env.DF_KV.put(KEY, JSON.stringify(stored));
    stored = (await env.DF_KV.get(KEY, 'json')) || stored;
  }
  const key = await crypto.subtle.importKey('jwk', stored.priv, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const loaded = { kid: stored.kid, pub: stored.pub, key };
  cache.set(env.DF_KV, loaded);
  return loaded;
}

export async function jwks(env) {
  const { pub } = await load(env);
  return { keys: [pub] };
}

/** issuer: this app's public address, e.g. https://app.docufastindia.com */
export async function signAppToken(env, issuer, audience) {
  const { kid, key } = await load(env);
  const now = Math.floor(Date.now() / 1000);
  const head = b64uStr(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid }));
  const body = b64uStr(JSON.stringify({ iss: issuer, aud: audience, sub: 'docufast-app', iat: now, nbf: now - 30, exp: now + 300 }));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64u(sig)}`;
}
