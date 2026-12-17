// Owner sign-in code: a 6-digit code emailed to the owner's chosen address, needed after the password
// once the owner has switched it on. The code is stored only as a hash, works for 10 minutes and
// allows 5 tries.
import { randomInt } from 'crypto';
import { query } from '@/lib/core/db';
import { sha } from '@/lib/core/secrets';
import { safeEqual } from '@/lib/auth';
import { sendLoginCode } from '@/lib/mail';
import { settings } from '@/lib/settings';

const TTL_MINUTES = 10;
const MAX_TRIES = 5;

const hashCode = (code) => sha(`owner-mfa|${code}|${settings.sessionSecret() || settings.ownerKey() || 'df'}`);
export const validEmail = (e) => /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(e);
export const normEmail = (e) => String(e || '').trim().toLowerCase();

export function maskEmail(e) {
  const [u, d] = String(e || '').split('@');
  if (!u || !d) return '';
  return `${u[0]}${'•'.repeat(Math.max(2, Math.min(6, u.length - 1)))}@${d}`;
}

async function row() {
  await query('INSERT INTO owner_auth (id) VALUES (1) ON CONFLICT (id) DO NOTHING');
  const { rows } = await query('SELECT mfa_email, mfa_pending_email, mfa_code_hash, mfa_expires, mfa_tries FROM owner_auth WHERE id=1');
  return rows[0] || {};
}

// The address codes go to, or null when the second step is off.
export async function ownerCodeEmail() {
  if (settings.ownerSigninCodeOff()) return null;
  return (await row()).mfa_email || null;
}

export async function ownerCodeStatus() {
  const r = await row();
  return { on: !!r.mfa_email && !settings.ownerSigninCodeOff(), email: r.mfa_email ? maskEmail(r.mfa_email) : null };
}

// Emails a new code. `pendingEmail` is set when the owner is choosing (or changing) the address.
export async function sendOwnerCode(to, pendingEmail = null) {
  const code = String(randomInt(0, 1000000)).padStart(6, '0');
  await query(
    `UPDATE owner_auth SET mfa_code_hash=$1, mfa_expires=now() + ($2 || ' minutes')::interval, mfa_tries=0,
       mfa_pending_email=$3 WHERE id=1`, [hashCode(code), String(TTL_MINUTES), pendingEmail]);
  await sendLoginCode(to, code);
}

// True when `code` is the code that was last emailed and is still good. Uses the code up.
export async function checkOwnerCode(code) {
  const r = await row();
  const c = String(code || '').replace(/\D/g, '');
  if (!r.mfa_code_hash || !r.mfa_expires || new Date(r.mfa_expires) < new Date()) return { ok: false, error: 'That code has expired. Ask for a new one.' };
  if ((r.mfa_tries || 0) >= MAX_TRIES) return { ok: false, error: 'Too many wrong codes. Ask for a new one.' };
  if (c.length !== 6 || !safeEqual(hashCode(c), r.mfa_code_hash)) {
    await query('UPDATE owner_auth SET mfa_tries = mfa_tries + 1 WHERE id=1');
    return { ok: false, error: 'That code is wrong.' };
  }
  await query('UPDATE owner_auth SET mfa_code_hash=NULL, mfa_expires=NULL, mfa_tries=0 WHERE id=1');
  return { ok: true, pendingEmail: r.mfa_pending_email || null };
}

export async function setOwnerCodeEmail(email) {
  await query('UPDATE owner_auth SET mfa_email=$1, mfa_pending_email=NULL WHERE id=1', [email]);
}
