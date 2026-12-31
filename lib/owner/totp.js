// Two-step sign-in for the owner panel: a 6-digit code from an authenticator app (Google
// Authenticator, Microsoft Authenticator, any RFC 6238 app). 30-second codes, SHA-1, one step of
// clock drift allowed either way; a code that was used once is refused after that (no replay).
import crypto from 'crypto';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function newSecret(bytes = 20) {
  const buf = crypto.randomBytes(bytes); let bits = '', out = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  for (let i = 0; i + 5 <= bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)];
  return out;
}
function fromB32(s) {
  const clean = String(s || '').toUpperCase().replace(/[^A-Z2-7]/g, ''); let bits = '';
  for (const c of clean) bits += B32.indexOf(c).toString(2).padStart(5, '0');
  const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
export function codeAt(secret, step) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', fromB32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 0xf;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1000000).padStart(6, '0');
}
export const stepNow = (t = Date.now()) => Math.floor(t / 30000);
// -> the matching step (to remember against replay), or null
export function checkCode(secret, code, lastStep = -1, now = Date.now()) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c) || !secret) return null;
  const s = stepNow(now);
  for (const st of [s, s - 1, s + 1]) {
    if (st <= Number(lastStep)) continue;
    const want = codeAt(secret, st);
    if (crypto.timingSafeEqual(Buffer.from(want), Buffer.from(c))) return st;
  }
  return null;
}
export const otpauthUri = (secret, account = 'Owner') =>
  `otpauth://totp/${encodeURIComponent('DocuFast India:' + account)}?secret=${secret}&issuer=${encodeURIComponent('DocuFast India')}&algorithm=SHA1&digits=6&period=30`;
