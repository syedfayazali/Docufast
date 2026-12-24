// Demo accounts for app testers (Play Store closed testing, Testers Community).
// Someone who signs in to DF Shop or DF Rider with a Google account that is not linked to a shop or rider
// gets their own demo shop / demo rider instead of an error, so they can try every screen.
// Safety: the demo shop is unlisted and refuses customer orders; the demo rider sees and can take only free
// test deliveries (rider pay 0) and is never alerted about real ones. See migration 016.
import { run } from '@/lib/core/db';
import { createShop } from '@/lib/shops/shops';

export const DEMO_SHOP_SLUG = 'docufast-demo';
export const DEMO_EDIT_ERROR = 'Demo account: these details are not saved, so testers stay private.';
export const DEMO_ORDER_ERROR = 'This is a demo shop for app testing. Orders cannot be placed here.';

import { createHash, randomBytes } from 'node:crypto';

// The shared demo shop that sends the free test deliveries (and the base of every demo shop).
export async function ensureDemoShop() {
  const have = await run(`SELECT * FROM shops WHERE slug=$1`, [DEMO_SHOP_SLUG]);
  if (have.rows[0]?.demo) return have.rows[0];
  if (!have.rows[0]) {
    try { await createShop({ name: 'DocuFast Demo Shop (test)', slug: DEMO_SHOP_SLUG, city: 'Mahabubnagar', address: 'Demo shop for app testers' }); }
    catch { /* made at the same moment by another sign-in */ }
  }
  const { rows } = await run(
    `UPDATE shops SET demo=true, listed=false, area='Demo', lat=16.7488, lng=78.0035, open_time='09:00', close_time='21:00'
     WHERE slug=$1 AND (demo OR created_at > now() - interval '1 minute') RETURNING *`, [DEMO_SHOP_SLUG]);
  return rows[0] || null;
}

// Each tester gets their own demo shop, so nobody sees another tester's settings, phone or photos.
export async function createTesterShop(email, name) {
  const slug = 'demo-' + randomBytes(4).toString('hex');
  const label = String(name || email.split('@')[0] || 'Tester').trim().slice(0, 30);
  const shop = await createShop({ name: `Demo shop · ${label}`, slug, city: 'Mahabubnagar', address: 'Demo shop for app testing' });
  const { rows } = await run(
    `UPDATE shops SET demo=true, listed=false, area='Demo', lat=16.7488, lng=78.0035, open_time='09:00', close_time='21:00'
     WHERE id=$1 RETURNING *`, [shop.id]);
  return rows[0];
}

// Each tester gets their own demo rider (pay 0, test deliveries only), signed in with their own Gmail.
// The phone column must be a unique 10-digit number: demo riders get 00xxxxxxxx, which no real phone has.
export async function createTesterRider(email, name) {
  const em = String(email || '').trim().toLowerCase();
  for (let i = 0; i < 3; i++) {
    const phone = '00' + String(parseInt(createHash('sha256').update(em + ':' + i).digest('hex').slice(0, 12), 16) % 1e8).padStart(8, '0');
    const { rows } = await run(
      `INSERT INTO delivery_executives (name, phone, google_email, demo, share_pct, active) VALUES ($1, $2, $3, true, 0, true)
       ON CONFLICT (phone) DO NOTHING RETURNING *`, [`${String(name || 'Tester').trim().slice(0, 40)} (demo)`, phone, em]);
    if (rows[0]) return rows[0];
  }
  return null;
}

// A free test delivery from the demo shop, for the demo rider to accept, collect and deliver (code 1234).
// Only demo riders hear about it and see it; real riders never do. At most 3 waiting at a time.
export const DEMO_DROP_CODE = '1234';
export async function createDemoDelivery() {
  const shop = await ensureDemoShop();
  if (!shop) return { ok: false, error: 'Demo shop is not ready. Try again.' };
  const waiting = await run(`SELECT count(*)::int AS n FROM deliveries WHERE shop_id=$1 AND status='requested'`, [shop.id]);
  if (waiting.rows[0].n >= 3) return { ok: true, already: true };
  const { generateCode } = await import('@/lib/pricing');
  const { createJob, markPaid } = await import('@/lib/orders/jobs');
  const { markPrinted } = await import('@/lib/printing/queue');
  const { alertDeliveryOffer } = await import('@/lib/notify/events');
  const code = generateCode();
  await createJob({ code, shopId: shop.id, filename: 'Sample document (demo).pdf', blobUrl: null, pages: 2, copies: 1,
    colorMode: 'bw', duplex: false, amount: 400, status: 'pending_payment', paymentProvider: 'test' });
  await markPaid(code, 'test_free');
  await markPrinted(code);
  await run(
    `INSERT INTO deliveries (order_ref, job_code, shop_id, name, phone, address, lat, lng, km, fee, status, razorpay_payment_id, paid_at, otp)
     VALUES ($1,$1,$2,'Demo Customer','0000000000','House 1-2-3, New Town, Mahabubnagar (demo)',16.7550,78.0090,1.2,3000,'requested','test_free',now(),$3)`,
    [code, shop.id, DEMO_DROP_CODE]);
  await alertDeliveryOffer(code).catch(() => {});
  return { ok: true, code };
}
