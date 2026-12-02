// Shops: create, find, settings (prices, file retention), keys, delete.
import { ensureSchema, query } from '@/lib/core/db';
import { getPool } from '@/lib/database/client';
import { shopPrinterProblem } from '@/lib/printing/printers';
import { getOnlyActiveShop } from '@/lib/printing/queue';

// ---- Shops ----
export async function createShop({ name, slug, city, address }) {
  await ensureSchema();
  const apiKey = Array.from(crypto.getRandomValues(new Uint8Array(24)))
    .map(b => b.toString(16).padStart(2, '0')).join('');
  const { rows } = await query(
    `INSERT INTO shops (name,slug,city,address,api_key) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [name, slug, city || null, address || null, apiKey]
  );
  return rows[0];
}

export async function getShopByApiKey(apiKey) {
  await ensureSchema();
  const { rows } = await query('SELECT * FROM shops WHERE api_key=$1 AND active=true', [apiKey]);
  return rows[0] || null;
}

export async function getShopBySlug(slug) {
  await ensureSchema();
  const { rows } = await query('SELECT * FROM shops WHERE slug=$1', [slug]);
  return rows[0] || null;
}

export async function listShops() {
  await ensureSchema();
  const { rows } = await query('SELECT * FROM shops ORDER BY created_at ASC');
  return rows;
}

export async function toggleShop(id, active) {
  await ensureSchema();
  await query('UPDATE shops SET active=$1 WHERE id=$2', [active, id]);
}

// "Verified" means the DocuFast team has checked this shop in person. It is set by
// hand from the owner dashboard, never automatically.
export async function setShopVerified(id, verified) {
  await ensureSchema();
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
  await ensureSchema();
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
  await ensureSchema();
  const { rows } = await query('UPDATE shops SET retention_minutes=$2 WHERE id=$1 RETURNING id, retention_minutes', [id, minutes]);
  return rows[0] || null;
}

export async function setShopPrices(id, prices) {
  await ensureSchema();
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
  await ensureSchema();
  return (await query(`SELECT prices, retention_minutes, counter_on, counter_max, counter_auto FROM shops WHERE id=$1`, [shopId])).rows[0] || {};
}

export async function getShopById(id) {
  await ensureSchema();
  return (await query(`SELECT * FROM shops WHERE id=$1`, [id])).rows[0] || null;
}

// Owner tool: permanently removes a shop and everything that belongs to it (orders, printers,
// payments, computers, app sign-ins). Runs in one transaction: all or nothing.
export async function deleteShop(id) {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const shop = (await client.query('SELECT id, name, slug FROM shops WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!shop) { await client.query('ROLLBACK'); return null; }
    const codes = `(SELECT code FROM jobs WHERE shop_id=$1)`;
    await client.query(`DELETE FROM job_status_history WHERE job_code IN ${codes}`, [id]);
    await client.query(`DELETE FROM file_access_log WHERE shop_id=$1 OR job_code IN ${codes}`, [id]);
    await client.query('DELETE FROM jobs WHERE shop_id=$1', [id]);
    await client.query('DELETE FROM printers WHERE shop_id=$1', [id]);
    await client.query('DELETE FROM payouts WHERE shop_id=$1', [id]);
    await client.query('DELETE FROM shop_payments WHERE shop_id=$1', [id]);
    await client.query('DELETE FROM plan_orders WHERE shop_id=$1', [id]);
    await client.query('DELETE FROM plan_signups WHERE shop_id=$1', [id]);
    await client.query('DELETE FROM shop_machines WHERE shop_id=$1', [id]);
    await client.query('DELETE FROM app_sessions WHERE user_id IN (SELECT id FROM app_users WHERE shop_id=$1)', [id]);
    await client.query('DELETE FROM app_users WHERE shop_id=$1', [id]);
    await client.query('DELETE FROM shops WHERE id=$1', [id]);
    await client.query('COMMIT');
    return shop;
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
  finally { client.release(); }
}
