// Which push alert goes to whom. Each one is safe to call twice (the same tag replaces the
// earlier alert on the phone) and never throws.
import { query } from '@/lib/core/db';
import { pushToShop, pushToRiders, pushToAllRiders, pushConfigured, CH } from '@/lib/notify/push';

const inr = (paise) => '₹' + (Math.round(Number(paise) || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });

// A paid order arrived at the shop (all files of one payment add up in one alert).
export async function alertNewOrder(code) {
  if (!pushConfigured()) return;
  try {
    const { rows } = await query(
      `SELECT j.shop_id, COALESCE(j.razorpay_order_id, j.code) AS ref, j.razorpay_payment_id AS pay_id,
              (SELECT count(*)::int FROM jobs x WHERE COALESCE(x.razorpay_order_id, x.code) = COALESCE(j.razorpay_order_id, j.code)) AS all_files,
              (SELECT count(*)::int FROM jobs x WHERE COALESCE(x.razorpay_order_id, x.code) = COALESCE(j.razorpay_order_id, j.code) AND x.status IN ('paid','printed')) AS files,
              (SELECT COALESCE(sum(x.amount),0)::int FROM jobs x WHERE COALESCE(x.razorpay_order_id, x.code) = COALESCE(j.razorpay_order_id, j.code) AND x.status IN ('paid','printed')) AS total,
              EXISTS (SELECT 1 FROM deliveries d WHERE d.job_code = j.code OR d.order_ref = COALESCE(j.razorpay_order_id, j.code)) AS delivery,
              j.source,
              EXISTS (SELECT 1 FROM jobs x WHERE COALESCE(x.razorpay_order_id, x.code) = COALESCE(j.razorpay_order_id, j.code) AND x.paper = 'glossy') AS glossy,
              EXISTS (SELECT 1 FROM printers p JOIN shops s ON s.id = p.shop_id WHERE p.shop_id = j.shop_id AND p.kind = s.print_mode
                      AND p.last_seen > now() - interval '6 minutes' AND p.caps->>'glossy' = 'true') AS glossy_printer
       FROM jobs j WHERE j.code=$1`, [code]);
    const o = rows[0];
    if (!o?.shop_id || o.pay_id === 'test_free') return;   // free test orders never reach the shop
    if (o.files < o.all_files) return;                     // a multi-file order rings once, when its last file is paid
    await pushToShop(o.shop_id, {
      channel: CH.orders, tag: 'order-' + o.ref, url: '/admin',
      title: o.glossy && !o.glossy_printer ? `New order · ${inr(o.total)} · load GLOSSY paper` : `New ${o.source === 'whatsapp' ? 'WhatsApp ' : ''}order · ${inr(o.total)}`,
      body: o.glossy && !o.glossy_printer
        ? `Needs GLOSSY photo paper · ${code}. Load glossy paper, then press Print in Orders.`
        : o.glossy ? `Glossy photo paper · ${code} · goes to your photo printer`
        : `${o.files} file${o.files === 1 ? '' : 's'} to print · ${code}${o.delivery ? ' · Delivery' : ''}`,
    });
  } catch (e) { console.warn('alertNewOrder:', e.message); }
}

// The shop's printer (PC or phone) could not print an order.
export async function alertPrintFailed(code, reason) {
  if (!pushConfigured()) return;
  try {
    const { rows } = await query(`SELECT shop_id FROM jobs WHERE code=$1`, [code]);
    if (!rows[0]?.shop_id) return;
    await pushToShop(rows[0].shop_id, {
      channel: CH.problems, tag: 'fail-' + code, url: '/admin',
      title: `Couldn't print ${code}`,
      body: `${String(reason || 'Printer problem').slice(0, 120)}. Fix the printer and press Retry in Orders.`,
    });
  } catch (e) { console.warn('alertPrintFailed:', e.message); }
}

// A paid delivery is waiting for a rider: every active rider on duty hears about it.
export async function alertDeliveryOffer(jobCode) {
  if (!pushConfigured()) return;
  try {
    const { rows: d } = await query(
      `SELECT d.id, d.fee, d.km, d.razorpay_payment_id, s.name AS shop, s.area FROM deliveries d LEFT JOIN shops s ON s.id=d.shop_id
       WHERE d.job_code=$1 AND d.status='requested'`, [jobCode]);
    if (!d[0]) return;
    const { rows: riders } = await query(`SELECT id, share_pct FROM delivery_executives WHERE active AND on_duty`);
    const test = d[0].razorpay_payment_id === 'test_free';
    // pay differs by rider share: group riders by share so each gets their own amount
    const byShare = new Map();
    for (const r of riders) { const k = Number(r.share_pct); byShare.set(k, [...(byShare.get(k) || []), r.id]); }
    // sent as a "wake the app" message: the app rings on repeat with Accept / Reject until answered
    await Promise.all([...byShare].map(([share, ids]) => pushToRiders(ids, {
      dataOnly: true, ttl: 90, channel: CH.offers, data: {
        type: 'offer', id: d[0].id, code: jobCode,
        title: test ? 'New delivery (test, no pay)' : `New delivery · ${inr(Math.round(d[0].fee * share / 100))} for you`,
        body: `Pick up at ${d[0].shop || 'the shop'}${d[0].area ? ', ' + d[0].area : ''} · ${Number(d[0].km)} km. First to accept gets it.`,
      },
    })));
  } catch (e) { console.warn('alertDeliveryOffer:', e.message); }
}

// Someone took (or the office assigned / cancelled) a delivery: stop it ringing on every rider phone.
export async function alertOfferGone(jobCode) {
  if (!pushConfigured() || !jobCode) return;
  try { await pushToAllRiders({ dataOnly: true, ttl: 120, data: { type: 'offer_gone', code: jobCode } }); }
  catch (e) { console.warn('alertOfferGone:', e.message); }
}
