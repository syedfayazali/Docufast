// Rate limits shared across all server instances (stored in the database), and the caller IP.
import { ensureSchema, query } from '@/lib/core/db';

// Shared (database-backed) rate limit, so it holds across all serverless
// instances. Counts a hit for `key` and returns false once `max` is exceeded
// inside the window. Never blocks real users if the database call itself fails.
// True when this key has already used up `max` hits in its current window (does not add a hit).
export async function rateLimitBlocked(key, max) {
  try {
    await ensureSchema();
    const { rows } = await query(`SELECT hits FROM rate_limits WHERE key=$1 AND reset_at > now()`, [String(key).slice(0, 200)]);
    return !!rows[0] && rows[0].hits > max;
  } catch { return false; }
}

export async function rateLimit(key, max, windowSeconds) {
  try {
    await ensureSchema();
    const { rows } = await query(
      `INSERT INTO rate_limits (key, hits, reset_at) VALUES ($1, 1, now() + ($2 || ' seconds')::interval)
       ON CONFLICT (key) DO UPDATE SET
         hits = CASE WHEN rate_limits.reset_at < now() THEN 1 ELSE rate_limits.hits + 1 END,
         reset_at = CASE WHEN rate_limits.reset_at < now() THEN now() + ($2 || ' seconds')::interval ELSE rate_limits.reset_at END
       RETURNING hits`, [String(key).slice(0, 200), String(windowSeconds)]);
    if (Math.random() < 0.02) query(`DELETE FROM rate_limits WHERE reset_at < now() - interval '1 day'`).catch(() => {});
    return rows[0].hits <= max;
  } catch { return true; }
}

// Peek at a counter without adding a hit.
export async function rateCount(key) {
  const { rows } = await query(`SELECT hits FROM rate_limits WHERE key=$1 AND reset_at > now()`, [String(key).slice(0, 200)]);
  return rows[0] ? rows[0].hits : 0;
}

export function clientIp(req) {
  return String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
}
