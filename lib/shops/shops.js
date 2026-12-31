// Shops: create, find, settings (prices, file retention), keys, delete.
import { query } from '@/lib/core/db';
import { getPool } from '@/lib/database/client';
import { ready } from '@/lib/database';
import { shopPrinterProblem } from '@/lib/printing/printers';
import { getOnlyActiveShop } from '@/lib/printing/queue';

// ---- Shops ----
export async function createShop({ name, slug, city, address }) {
  const apiKey = Array.from(crypto.getRandomValues(new Uint8Array(24)))
    .map(b => b.toString(16).padStart(2, '0')).join('');
  const { rows } = await query(
    `INSERT INTO shops (name,slug,city,address,api_key) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [name, slug, city || null, address || null, apiKey]
  );
  return rows[0];
}

export async function getShopByApiKey(apiKey) {
  const { rows } = await query('SELECT * FROM shops WHERE api_key=$1 AND active=true', [apiKey]);
  return rows[0] || null;
}

export async function getShopBySlug(slug) {
  const { rows } = await query('SELECT * FROM shops WHERE slug=$1', [slug]);
  return rows[0] || null;
}

export async function listShops() {
  const { rows } = await query('SELECT * FROM shops WHERE closed_at IS NULL ORDER BY demo ASC, created_at ASC');   // testers\' demo shops last
  return rows;
}

export async function toggleShop(id, active) {
  await query('UPDATE shops SET active=$1 WHERE id=$2', [active, id]);
}

// "Verified" means the DocuFast team has checked this shop in person. It is set by
// hand from the owner dashboard, never automatically.
export async function setShopVerified(id, verified) {
  const { rows } = await query(`UPDATE shops SET verified_at = CASE WHEN $1 THEN COALESCE(verified_at, now()) ELSE NULL END WHERE id=$2 RETURNING id, verified_at`, [!!verified, id]);
  return rows[0] || null;
}

// What a customer may see about a shop: the badge, and whether its printer cannot print right now.
export async function getShopPublicStatus(shop) {
  if (!shop) return { verified: false, printerProblem: null };
  let printerProblem = null;
  try { printerProblem = await shopPrinterProblem(shop.id); } catch { /* never block the page on this */ }
  return { verified: !!shop.verified_at, printerProblem };
}

// Issues a brand-new key for a shop and frees its machine binding. The old key
// stops working immediately; the shop's agent must be given the new one.
export async function rotateShopKey(id) {
  const apiKey = Array.from(crypto.getRandomValues(new Uint8Array(24)))
    .map(b => b.toString(16).padStart(2, '0')).join('');
  await query('DELETE FROM shop_machines WHERE shop_id=$1', [id]);
  const { rows } = await query(
    `UPDATE shops SET api_key=$2, bound_machine_id=NULL, bound_machine_name=NULL
     WHERE id=$1 RETURNING id, name, api_key`, [id, apiKey]);
  return rows[0] || null;
}

// How long printed files are kept for reprint before deletion. null = default.
export async function setShopRetention(id, minutes) {
  const { rows } = await query('UPDATE shops SET retention_minutes=$2 WHERE id=$1 RETURNING id, retention_minutes', [id, minutes]);
  return rows[0] || null;
}

export async function setShopPrices(id, prices) {
  const { rows } = await query('UPDATE shops SET prices=$2::jsonb WHERE id=$1 RETURNING id, prices', [id, JSON.stringify(prices)]);
  return rows[0] || null;
}

// The shop a customer's order belongs to: the slug's shop if active, else the
// only active shop, else none. Same rule the job API has always used.
export async function resolveShop(slug) {
  if (slug) {
    const shop = await getShopBySlug(slug);
    if (shop && shop.active) return shop;
  }
  return await getOnlyActiveShop();
}

export async function getShopSettings(shopId) {
  return (await query(`SELECT prices, retention_minutes, counter_on, counter_max, counter_auto FROM shops WHERE id=$1`, [shopId])).rows[0] || {};
}

export async function getShopById(id) {
  return (await query(`SELECT * FROM shops WHERE id=$1`, [id])).rows[0] || null;
}

// Owner tool: closes a shop. It disappears from every list, takes no orders, its PCs, phones and
// sign-ins stop working and its link name is freed. Its orders, payments, payouts and file-access log
// are KEPT: they are business records the law asks us to keep (at least 1 year, payments up to 8).
// Runs in one transaction: all or nothing.
const userError = msg => Object.assign(new Error(msg), { userMessage: msg });
export async function deleteShop(id) {
  await ready();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const shop = (await client.query('SELECT id, name, slug FROM shops WHERE id=$1 AND closed_at IS NULL FOR UPDATE', [id])).rows[0];
    if (!shop) { await client.query('ROLLBACK'); return null; }
    // A rider carrying this shop's parcel right now: finish or cancel that delivery first.
    const moving = (await client.query(`SELECT job_code FROM deliveries WHERE shop_id=$1 AND status IN ('assigned','picked_up') LIMIT 1`, [id])).rows[0];
    if (moving) throw userError(`A rider has order ${moving.job_code} from this shop right now. Finish or cancel that delivery in Delivery first.`);
    const newKey = Array.from(crypto.getRandomValues(new Uint8Array(24))).map(b => b.toString(16).padStart(2, '0')).join('');
    // Not live any more: hidden, no orders, old key and machine binding dead, link name freed for a new shop.
    await client.query(
      `UPDATE shops SET active=false, listed=false, closed_at=now(), api_key=$2, bound_machine_id=NULL, bound_machine_name=NULL,
              slug = slug || '-closed-' || substr(md5(id::text || now()::text), 1, 6)
        WHERE id=$1`, [id, newKey]);
    await client.query('DELETE FROM shop_machines WHERE shop_id=$1', [id]);
    // Sign-ins end, and the owner's email is free to open a new shop later.
    await client.query('DELETE FROM app_sessions WHERE user_id IN (SELECT id FROM app_users WHERE shop_id=$1)', [id]);
    await client.query('UPDATE app_users SET shop_id=NULL WHERE shop_id=$1', [id]);
    await client.query('COMMIT');
    return shop;
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
  finally { client.release(); }
}
