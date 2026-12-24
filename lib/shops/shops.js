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
  const { rows } = await query('SELECT * FROM shops ORDER BY demo ASC, created_at ASC');   // testers\' demo shops last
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

// Owner tool: permanently removes a shop and everything that belongs to it (orders, printers,
// payments, computers, app sign-ins). Runs in one transaction: all or nothing.
const userError = msg => Object.assign(new Error(msg), { userMessage: msg });
const LINK_NAMES = { deliveries: 'home deliveries', payouts: 'payouts', jobs: 'orders', printers: 'printers' };
// Any other table that still points at the shop (and would block the delete) is named
// instead of a bare "could not delete", so a new table can never fail silently again.
async function assertNothingLinked(client, id) {
  const { rows: fks } = await client.query(
    `SELECT c.conrelid::regclass::text AS tbl, a.attname AS col FROM pg_constraint c
       JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1]
      WHERE c.contype='f' AND c.confrelid='shops'::regclass AND c.confdeltype <> 'c' AND array_length(c.conkey,1)=1`);
  for (const f of fks) {
    const col = '"' + f.col.replace(/"/g, '""') + '"';
    const { rows } = await client.query(`SELECT 1 FROM ${f.tbl} WHERE ${col}=$1 LIMIT 1`, [id]);
    if (rows.length) {
      const name = f.tbl.replace(/^.*\./, '').replace(/"/g, '');
      throw userError(`This shop still has ${LINK_NAMES[name] || name.replace(/_/g, ' ')} linked to it, so it was not deleted. Nothing was changed.`);
    }
  }
}

export async function deleteShop(id) {
  await ready();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const shop = (await client.query('SELECT id, name, slug FROM shops WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!shop) { await client.query('ROLLBACK'); return null; }
    // A rider carrying this shop's parcel right now: finish or cancel that delivery first.
    const moving = (await client.query(`SELECT job_code FROM deliveries WHERE shop_id=$1 AND status IN ('assigned','picked_up') LIMIT 1`, [id])).rows[0];
    if (moving) throw userError(`A rider has order ${moving.job_code} from this shop right now. Finish or cancel that delivery in Delivery first.`);
    const codes = `(SELECT code FROM jobs WHERE shop_id=$1)`;
    // Delivered parcels stay (the rider's earnings and payouts are counted from them), just no longer tied to the shop.
    await client.query(`UPDATE deliveries SET shop_id=NULL WHERE shop_id=$1 AND status='delivered'`, [id]);
    await client.query('DELETE FROM deliveries WHERE shop_id=$1', [id]);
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
    await assertNothingLinked(client, id);
    await client.query('DELETE FROM shops WHERE id=$1', [id]);
    await client.query('COMMIT');
    return shop;
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
  finally { client.release(); }
}
