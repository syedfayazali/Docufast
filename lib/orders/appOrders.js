// Orders placed from the DocuFast app, found by the user's private reference.
import { run } from '@/lib/core/db';
import { customerDelivery } from '@/lib/delivery/deliveries';
import { scansForRef } from '@/lib/scans/scans';

// ---------------------------------------------------------------- app orders
// Orders placed from the DocuFast India app, found by the user's private app reference.
// One entry per payment (a multi-file order is one entry with several files).
export async function listAppOrders(ref) {
  const { rows } = await run(
    `SELECT j.code, j.filename, j.pages, j.copies, j.color_mode, j.duplex, j.amount, j.status, j.created_at, j.printed_at, j.collected_at,
            j.razorpay_order_id, s.name AS shop_name, s.slug AS shop_slug, s.area AS shop_area,
            d.status AS delivery_status,
            EXISTS (SELECT 1 FROM shop_reviews r WHERE r.job_code = COALESCE(j.razorpay_order_id, j.code)) AS reviewed,
            EXISTS (SELECT 1 FROM order_ratings o WHERE o.job_code = COALESCE(j.razorpay_order_id, j.code)) AS order_rated,
            EXISTS (SELECT 1 FROM shop_reviews r2 WHERE r2.shop_id = j.shop_id AND r2.app_ref = $1) AS shop_reviewed
     FROM jobs j LEFT JOIN shops s ON s.id=j.shop_id
     LEFT JOIN deliveries d ON d.order_ref = COALESCE(j.razorpay_order_id, j.code) AND d.status <> 'pending_payment'
     WHERE j.app_ref=$1 AND j.created_at > now() - interval '180 days'
     ORDER BY j.created_at DESC, j.code LIMIT 200`, [ref]);
  const groups = new Map();
  for (const r of rows) {
    const key = r.razorpay_order_id || r.code;
    if (!groups.has(key)) groups.set(key, { code: r.code, shop: r.shop_name, shopSlug: r.shop_slug, area: r.shop_area, createdAt: r.created_at, delivery: r.delivery_status || null, reviewed: !!r.reviewed, orderRated: !!r.order_rated, shopReviewed: !!r.shop_reviewed, amount: 0, files: [] });
    const g = groups.get(key);
    g.amount += r.amount;
    g.files.push({ code: r.code, name: r.filename, pages: r.pages, copies: r.copies, color: r.color_mode === 'color', duplex: r.duplex, status: r.status, printedAt: r.printed_at, collectedAt: r.collected_at });
  }
  const prints = [...groups.values()].map(g => {
    const st = g.files.map(f => f.status);
    const status = g.files.every(f => f.collectedAt) ? 'collected'
      : st.every(s => s === 'pending_payment') ? 'unpaid'
      : st.some(s => s === 'on_hold') ? 'counter'
      : st.includes('refunded') ? 'refunded'
      : st.every(s => s === 'printed') ? 'printed'
      : st.some(s => s === 'expired') && !st.some(s => s === 'paid') ? 'expired' : 'printing';
    return { ...g, status, code: g.files[g.files.length - 1].code };
  });
  // Scans at the shop started from the app (kind 'scan'), newest first with the prints.
  const scans = await scansForRef(ref).catch((e) => { console.warn('app scans:', e.message); return []; });
  return [...prints, ...scans].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

// ---------------------------------------------------------------- app: live order card
// The user's orders still in progress (last 24 h), with delivery details for the payer:
// handover code, rider, live arrival time. Found by the user's private app reference.
export async function listAppLive(ref) {
  const { rows } = await run(
    `SELECT j.code, j.status, j.collected_at, j.created_at, j.printed_at, j.payment_provider, COALESCE(j.razorpay_order_id, j.code) AS ref_key,
            s.name AS shop_name, s.area AS shop_area
     FROM jobs j LEFT JOIN shops s ON s.id=j.shop_id
     WHERE j.app_ref=$1 AND j.created_at > now() - interval '24 hours' AND j.status IN ('paid','printed','on_hold')
     ORDER BY j.created_at DESC LIMIT 40`, [ref]);
  const groups = new Map();
  for (const r of rows) { if (!groups.has(r.ref_key)) groups.set(r.ref_key, []); groups.get(r.ref_key).push(r); }
  const out = [];
  for (const [key, files] of groups) {
    const first = files[files.length - 1];
    const { rows: dr } = await run(
      `SELECT d.*, e.name AS exec_name, e.phone AS exec_phone, e.vehicle AS exec_vehicle, e.vehicle_model AS exec_model, e.vehicle_color AS exec_color, e.docs_checked_at AS exec_checked, e.photo_at AS exec_photo_at, EXISTS (SELECT 1 FROM rider_files f WHERE f.executive_id=e.id AND f.kind='selfie') AS exec_has_photo, e.loc_lat, e.loc_lng, e.loc_at,
              s.lat AS shop_lat, s.lng AS shop_lng, s.name AS shop_name
       FROM deliveries d LEFT JOIN delivery_executives e ON e.id=d.executive_id LEFT JOIN shops s ON s.id=d.shop_id
       WHERE d.order_ref=$1 AND d.status NOT IN ('pending_payment','cancelled')`, [key]);
    const d = dr[0];
    // finished: delivered more than 10 minutes ago, or (pickup) every file collected
    if (d && d.status === 'delivered' && Date.now() - new Date(d.delivered_at).getTime() > 10 * 60 * 1000) continue;
    if (!d && files.every(f => f.collected_at)) continue;
    const st = files.map(f => f.status);
    const stage = d ? ({ requested: 'finding_rider', assigned: 'rider_to_shop', picked_up: 'on_the_way', delivered: 'delivered' }[d.status] || 'printing')
      : st.includes('on_hold') ? 'pay_at_counter' : st.every(s => s === 'printed') ? 'ready' : 'printing';
    const cd = d ? customerDelivery(d, { withOtp: true }) : null;
    out.push({
      code: first.code, shop: first.shop_name, area: first.shop_area, files: files.length, stage, isTest: first.payment_provider === 'test',
      delivery: cd ? { status: cd.status, otp: cd.otp, km: cd.km, executive: cd.executive, etaMin: cd.map?.etaMin ?? null, live: !!cd.map?.rider, deliveredAt: cd.deliveredAt } : null,
      createdAt: first.created_at,
    });
  }
  // Scans still open at a shop (waiting, scanning, choose and pay, pay at the counter).
  const scans = await scansForRef(ref, { live: true }).catch(() => []);
  for (const x of scans) out.push({ kind: 'scan', code: x.code, shop: x.shop, area: x.area, shopSlug: x.shopSlug, files: 1, pages: x.pages, amount: x.amount, busy: x.busy, stage: x.status, isTest: false, delivery: null, createdAt: x.createdAt });
  return out;
}
