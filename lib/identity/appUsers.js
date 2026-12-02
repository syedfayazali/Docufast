// App and portal sign-in by email code: users, sessions, and which emails can open which shop.
import { randomBytes, randomInt } from 'crypto';
import { safeEqual } from '@/lib/auth';
import { ensureSchema, query } from '@/lib/core/db';
import { otpHash, sha } from '@/lib/core/secrets';

// ---- Desktop app accounts: sign in by emailed code ----
export const normEmail = e => String(e || '').trim().toLowerCase();

// Returns the 6-digit code to e-mail, or { limited: true }.
export async function createEmailCode(email) {
  await ensureSchema();
  const code = String(randomInt(0, 1000000)).padStart(6, '0');
  await query(`INSERT INTO app_otps (email, code_hash, expires_at, attempts) VALUES ($1,$2, now() + interval '10 minutes', 0)
    ON CONFLICT (email) DO UPDATE SET code_hash=$2, expires_at=now() + interval '10 minutes', attempts=0`, [email, otpHash(email, code)]);
  return { code };
}

// -> user row or null. Five wrong tries burn the code.
export async function checkEmailCode(email, code) {
  await ensureSchema();
  const { rows } = await query(`UPDATE app_otps SET attempts = attempts + 1 WHERE email=$1 AND expires_at > now() AND attempts < 5 RETURNING code_hash`, [email]);
  if (!rows[0] || !safeEqual(rows[0].code_hash, otpHash(email, String(code || '').trim()))) return null;
  await query(`DELETE FROM app_otps WHERE email=$1`, [email]);
  const id = randomBytes(12).toString('hex');
  const u = await query(`INSERT INTO app_users (id, email) VALUES ($1,$2) ON CONFLICT (email) DO UPDATE SET email=EXCLUDED.email RETURNING *`, [id, email]);
  return u.rows[0];
}

// A session belongs to one computer: the token is useless on any other machine.
export async function createAppSession(userId, machineId, machineName) {
  await ensureSchema();
  const token = randomBytes(32).toString('hex');
  await query(`UPDATE app_sessions SET revoked=TRUE WHERE user_id=$1 AND machine_id=$2`, [userId, machineId]);
  await query(`INSERT INTO app_sessions (token_hash, user_id, machine_id, machine_name) VALUES ($1,$2,$3,$4)`, [sha(token), userId, machineId, machineName || null]);
  return token;
}

export async function getAppSession(token, machineId) {
  await ensureSchema();
  if (!token || !machineId) return null;
  const { rows } = await query(
    `SELECT u.id, u.email, u.name, u.shop_id, s.token_hash FROM app_sessions s JOIN app_users u ON u.id=s.user_id
     WHERE s.token_hash=$1 AND s.machine_id=$2 AND NOT s.revoked AND s.created_at > now() - interval '90 days'`, [sha(token), String(machineId)]);
  if (!rows[0]) return null;
  query(`UPDATE app_sessions SET last_seen=now() WHERE token_hash=$1 AND last_seen < now() - interval '10 minutes'`, [rows[0].token_hash]).catch(() => {});
  return rows[0];
}

export async function revokeAppSession(token) {
  await ensureSchema();
  await query(`UPDATE app_sessions SET revoked=TRUE WHERE token_hash=$1`, [sha(token)]);
}

export async function setAppUserName(userId, name) {
  await ensureSchema();
  await query(`UPDATE app_users SET name=$2 WHERE id=$1`, [userId, name]);
}

// Owner tool: attach an existing shop to the e-mail that will sign in to the app.
export async function linkEmailToShop(email, shopId) {
  await ensureSchema();
  const id = randomBytes(12).toString('hex');
  await query(`INSERT INTO app_users (id, email, shop_id) VALUES ($1,$2,$3) ON CONFLICT (email) DO UPDATE SET shop_id=$3`, [id, email, shopId]);
}

// ---- Portal sign-in: emails linked to a shop (email code or Google) ----
export async function upsertAppUser(email, name) {
  await ensureSchema();
  const { rows } = await query(`INSERT INTO app_users (id, email, name) VALUES ($1,$2,$3) ON CONFLICT (email) DO UPDATE SET name = COALESCE(app_users.name, EXCLUDED.name) RETURNING *`,
    [randomBytes(12).toString('hex'), email, name || null]);
  return rows[0];
}

export async function listShopEmails(shopId) {
  await ensureSchema();
  return (await query(`SELECT email, created_at FROM app_users WHERE shop_id=$1 ORDER BY created_at`, [shopId])).rows;
}

// Proves the email with a code first, so a typo never gives a stranger access.
export async function linkShopEmailWithCode(shopId, email, code) {
  const user = await checkEmailCode(email, code);
  if (!user) return { ok: false, error: 'That code is wrong or has expired.' };
  if (user.shop_id && user.shop_id !== shopId) return { ok: false, error: 'This email already opens another shop. Use a different email.' };
  await query(`UPDATE app_users SET shop_id=$2 WHERE id=$1`, [user.id, shopId]);
  return { ok: true };
}

export async function unlinkShopEmail(shopId, email) {
  await ensureSchema();
  const { rows } = await query(`UPDATE app_users SET shop_id=NULL WHERE shop_id=$1 AND email=$2 RETURNING id`, [shopId, email]);
  if (rows[0]) await query(`UPDATE app_sessions SET revoked=TRUE WHERE user_id=$1`, [rows[0].id]);
  return !!rows[0];
}
