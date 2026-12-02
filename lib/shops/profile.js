// Shop name and logo as customers see them.
import { ensureSchema, query } from '@/lib/core/db';

// ---- Shop branding: name and logo, set by the shop itself ----
export const shopLogoUrl = s => (s && s.logo_ver ? `/api/shop-logo/${encodeURIComponent(s.slug)}?v=${s.logo_ver}` : null);

export async function getShopProfile(shopId) {
  await ensureSchema();
  const { rows } = await query(`SELECT id, name, slug, logo_ver FROM shops WHERE id=$1`, [shopId]);
  return rows[0] ? { name: rows[0].name, slug: rows[0].slug, logoUrl: shopLogoUrl(rows[0]) } : null;
}

export function shopNameProblem(name, current) {
  const n = String(name || '').replace(/\s+/g, ' ').trim();
  if (n.length < 3 || n.length > 50) return 'Use 3 to 50 letters for the shop name';
  if (/[<>{}\\]|https?:|www\./i.test(n)) return 'The shop name cannot have links or symbols like < >';
  if (/docu\s*fast/i.test(n) && !/docu\s*fast/i.test(String(current || ''))) return 'The shop name cannot use "DocuFast". Use your own shop name.';
  return null;
}

export async function setShopName(shopId, name) {
  await ensureSchema();
  const { rows } = await query(`SELECT name FROM shops WHERE id=$1`, [shopId]);
  if (!rows[0]) throw new Error('Shop not found');
  const bad = shopNameProblem(name, rows[0].name); if (bad) throw new Error(bad);
  const n = String(name).replace(/\s+/g, ' ').trim();
  await query(`UPDATE shops SET name=$2, name_changed_at=now() WHERE id=$1`, [shopId, n]);
  return n;
}

// Logo: a square PNG or JPEG made in the browser (max 512 px). Checked by its first bytes.
export async function setShopLogo(shopId, dataUrl) {
  await ensureSchema();
  const m = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw new Error('Send the logo as a PNG or JPEG image');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 300 * 1024) throw new Error('That logo is too large. Try a smaller image.');
  const png = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const jpg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (!(png && m[1] === 'image/png') && !(jpg && m[1] === 'image/jpeg')) throw new Error('That file is not an image');
  await query(`INSERT INTO shop_logos (shop_id, data, mime, updated_at) VALUES ($1,$2,$3,now())
    ON CONFLICT (shop_id) DO UPDATE SET data=EXCLUDED.data, mime=EXCLUDED.mime, updated_at=now()`, [shopId, buf, m[1]]);
  await query(`UPDATE shops SET logo_ver = COALESCE(logo_ver, 0) + 1 WHERE id=$1`, [shopId]);
}

export async function removeShopLogo(shopId) {
  await ensureSchema();
  await query(`DELETE FROM shop_logos WHERE shop_id=$1`, [shopId]);
  await query(`UPDATE shops SET logo_ver = NULL WHERE id=$1`, [shopId]);
}

export async function getShopLogoBySlug(slug) {
  await ensureSchema();
  const { rows } = await query(`SELECT l.data, l.mime FROM shop_logos l JOIN shops s ON s.id=l.shop_id WHERE s.slug=$1 AND s.active`, [String(slug || '')]);
  return rows[0] || null;
}
