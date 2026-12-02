// Shop staff sign-in with shop code + PIN, with lock-out after wrong tries.
import { randomInt } from 'crypto';
import { ensureSchema, query } from '@/lib/core/db';
import { rateCount, rateLimit } from '@/lib/core/rateLimit';
import { checkPin, hashPin } from '@/lib/core/secrets';

// ---- Staff PIN login (so staff never handle the agent key) ----
const PIN_MAX_FAILS = 30;          // shop-wide safety net (spread-out guessing)

const PIN_IP_MAX_FAILS = 5;        // wrong tries per person (IP) per shop before they wait

const PIN_LOCK_MINUTES = 10;

// Owner sets a shop's staff PIN: a 6-digit code of their choosing. It stays the
// same until the owner changes it (no one-time codes). Without `chosen`, one is
// generated. Returns the PIN so the owner can hand it over.
export async function setStaffPin(id, chosen) {  // chosen: already validated with validatePin()
  await ensureSchema();
  const pin = chosen || String(randomInt(0, 1000000)).padStart(6, '0');
  const { rows } = await query(
    `UPDATE shops SET staff_pin_hash=$2, pin_fail_count=0, pin_locked_until=NULL
     WHERE id=$1 RETURNING id, name, slug`, [id, hashPin(pin)]);
  return rows[0] ? { ...rows[0], pin } : null;
}

// -> { shop } on success, or { error, status } (locked after repeated misses)
export async function verifyStaffPin(slug, pin, ip = 'unknown') {
  await ensureSchema();
  // A stranger's wrong guesses lock only THEIR address, so they cannot keep
  // the shop's real staff out. Successful logins never count.
  const ipKey = `pin:${slug}:${ip}`;
  if ((await rateCount(ipKey)) >= PIN_IP_MAX_FAILS) {
    return { error: 'Too many wrong attempts. Try again in a few minutes.', status: 429 };
  }
  const { rows } = await query('SELECT * FROM shops WHERE slug=$1 AND active=true', [String(slug || '')]);
  const shop = rows[0];
  if (!shop || !shop.staff_pin_hash) return { error: 'Wrong shop code or PIN', status: 401 };
  if (shop.pin_locked_until && new Date(shop.pin_locked_until) > new Date()) {
    return { error: 'Too many wrong attempts. Try again in a few minutes.', status: 429 };
  }
  if (checkPin(pin, shop.staff_pin_hash)) {
    if (shop.pin_fail_count) await query('UPDATE shops SET pin_fail_count=0, pin_locked_until=NULL WHERE id=$1', [shop.id]);
    return { shop };
  }
  await rateLimit(ipKey, PIN_IP_MAX_FAILS, PIN_LOCK_MINUTES * 60);
  await query(
    `UPDATE shops SET pin_fail_count = pin_fail_count + 1,
       pin_locked_until = CASE WHEN pin_fail_count + 1 >= $2 THEN now() + ($3 || ' minutes')::interval ELSE pin_locked_until END
     WHERE id=$1`, [shop.id, PIN_MAX_FAILS, String(PIN_LOCK_MINUTES)]);
  return { error: 'Wrong shop code or PIN', status: 401 };
}
