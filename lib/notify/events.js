// Which push alert goes to whom. Each one is safe to call twice (the same tag replaces the
// earlier alert on the phone) and never throws.
import { query } from '@/lib/core/db';
import { pushToShop, pushToRiders, pushToAllRiders, pushConfigured, CH } from '@/lib/notify/push';
import { rateLimit } from '@/lib/core/rateLimit';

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
              j.source, j.payment_provider = 'counter' AS counter,
              EXISTS (SELECT 1 FROM jobs x WHERE COALESCE(x.razorpay_order_id, x.code) = COALESCE(j.razorpay_order_id, j.code) AND x.paper = 'glossy') AS glossy,
              (SELECT min(x.paper) FROM jobs x WHERE COALESCE(x.razorpay_order_id, x.code) = COALESCE(j.razorpay_order_id, j.code) AND x.paper IN ('bond','legal','a3')) AS special,
              EXISTS (SELECT 1 FROM jobs x WHERE COALESCE(x.razorpay_order_id, x.code) = COALESCE(j.razorpay_order_id, j.code) AND x.hand_of IS NOT NULL) AS hand,
              EXISTS (SELECT 1 FROM printers p JOIN shops s ON s.id = p.shop_id WHERE p.shop_id = j.shop_id AND p.kind = s.print_mode
                      AND p.last_seen > now() - interval '6 minutes' AND p.caps->>'glossy' = 'true') AS glossy_printer
       FROM jobs j WHERE j.code=$1`, [code]);
    const o = rows[0];
    if (!o?.shop_id || o.pay_id === 'test_free') return;   // free test orders never reach the shop
    if (o.files < o.all_files) return;                     // a multi-file order rings once, when its last file is paid
    const SPECIAL = { bond: 'BOND', legal: 'LEGAL size', a3: 'A3' };
    const extra = o.special ? ` · Load ${SPECIAL[o.special]} paper, then press Paper loaded in Orders.` : '';
    const hand = o.hand ? ' · Both sides by hand: print the fronts, turn the stack, then press Print back sides.' : '';
    await pushToShop(o.shop_id, {
      channel: o.counter ? CH.counter : CH.orders, tag: 'order-' + o.ref, url: '/admin',
      title: o.special && !o.glossy ? `New order · ${inr(o.total)} · load ${SPECIAL[o.special]} paper`
        : o.glossy && !o.glossy_printer ? `New order · ${inr(o.total)} · load GLOSSY paper`
        : `New ${o.source === 'whatsapp' ? 'WhatsApp ' : ''}order · ${inr(o.total)}${o.counter ? ' · collect cash' : ''}`,
      body: o.glossy && !o.glossy_printer
        ? `Needs GLOSSY photo paper · ${code}. Load glossy paper, then press Print in Orders.`
        : o.glossy ? `Glossy photo paper · ${code} · goes to your photo printer`
        : `${o.files} file${o.files === 1 ? '' : 's'} to print · ${code}${o.delivery ? ' · Delivery' : ''}${o.counter ? ` · Pay at counter: collect ${inr(o.total)}` : ''}${extra}${hand}`,
    });
    await alertIfPrinterAway(o.shop_id, code);
  } catch (e) { console.warn('alertNewOrder:', e.message); }
}

// Both sides by hand: the front sides of an order have printed. Staff turn the stack, then press
// Print back sides in Orders.
export async function alertTurnSheets(frontCode) {
  if (!pushConfigured()) return;
  try {
    const { rows } = await query(
      `SELECT f.shop_id, f.filename, b.code AS back FROM jobs f JOIN jobs b ON b.hand_of = f.code WHERE f.code=$1 AND b.turned_at IS NULL`, [frontCode]);
    const o = rows[0];
    if (!o?.shop_id) return;
    await pushToShop(o.shop_id, {
      channel: CH.orders, tag: 'turn-' + o.back, url: '/admin',
      title: 'Front sides printed · turn the sheets',
      body: `${o.filename} · ${o.back}. Put the printed sheets back in the tray to print on the blank side, then press Print back sides in Orders.`,
    });
  } catch (e) { console.warn('alertTurnSheets:', e.message); }
}

// A "Pay at counter" order is waiting at the shop (it prints when the customer pays there).
// Rings like a new order; all files of one order come in one alert.
export async function alertCounterOrder(code) {
  if (!pushConfigured()) return;
  try {
    const { rows } = await query(
      `SELECT j.shop_id, COALESCE(j.razorpay_order_id, j.code) AS ref, j.source,
              (SELECT count(*)::int FROM jobs x WHERE COALESCE(x.razorpay_order_id, x.code) = COALESCE(j.razorpay_order_id, j.code) AND x.status = 'on_hold') AS files,
              (SELECT COALESCE(sum(x.amount),0)::int FROM jobs x WHERE COALESCE(x.razorpay_order_id, x.code) = COALESCE(j.razorpay_order_id, j.code) AND x.status = 'on_hold') AS total
       FROM jobs j WHERE j.code=$1`, [code]);
    const o = rows[0];
    if (!o?.shop_id || !o.files) return;
    await pushToShop(o.shop_id, {
      channel: CH.counter, tag: 'order-' + o.ref, url: '/admin',
      title: `Pay-at-counter ${o.source === 'whatsapp' ? 'WhatsApp ' : ''}order · ${inr(o.total)}`,
      body: `${o.files} file${o.files === 1 ? '' : 's'} · ${code}. When the customer comes, collect ${inr(o.total)} and press Print in Orders.`,
    });
  } catch (e) { console.warn('alertCounterOrder:', e.message); }
}

// ---- Needs attention ----
// A paid order arrived but the shop's printer (PC app or DF Shop phone printing) has not been in
// touch for 6+ minutes, so nothing will print until it is back. At most once an hour per shop.
async function alertIfPrinterAway(shopId, code) {
  const { rows } = await query(
    `SELECT s.print_mode, (SELECT max(p.last_seen) FROM printers p WHERE p.shop_id = s.id AND p.kind = s.print_mode) AS seen
     FROM shops s WHERE s.id=$1`, [shopId]);
  const s = rows[0];
  if (!s || (s.seen && new Date(s.seen) > Date.now() - 6 * 60_000)) return;
  if (!(await rateLimit('push-away:' + shopId, 1, 3600))) return;
  const where = s.print_mode === 'phone' ? 'DF Shop phone printing' : 'the DocuFast app on your shop PC';
  await pushToShop(shopId, {
    channel: CH.needs, tag: 'away-' + shopId, url: '/admin',
    title: 'Orders are waiting: printer is not connected',
    body: `${code} can't print until ${where} is on and online. Check the PC or phone, Wi-Fi and printer.`,
  });
}

// The shop's printer stopped (switched off, unreachable, paper, jam or toner) for a few minutes.
// printer: { id, shop_id, name, printer_state }. At most once every 2 hours per printer.
export async function alertPrinterTrouble(printer) {
  if (!pushConfigured() || !printer?.shop_id) return;
  try {
    if (!(await rateLimit('push-printer:' + printer.id, 1, 2 * 3600))) return;
    const off = printer.printer_state === 'offline';
    await pushToShop(printer.shop_id, {
      channel: CH.needs, tag: 'printer-' + printer.id, url: '/admin',
      title: off ? 'Printer is off or not reachable' : 'Printer needs attention',
      body: `${printer.name || 'Your printer'} ${off ? 'is switched off, unplugged or off the Wi-Fi' : 'reports a problem: check paper, jams and toner'}. New orders are paused until it is ready.`,
    });
  } catch (e) { console.warn('alertPrinterTrouble:', e.message); }
}

// Paid orders sitting unprinted for 10+ minutes (no error reported). At most every 30 minutes per shop.
export async function alertStuckOrders(shopId) {
  if (!pushConfigured() || !shopId) return;
  try {
    const { rows } = await query(
      `SELECT count(*)::int AS n, min(code) AS code FROM jobs WHERE shop_id=$1 AND status='paid' AND print_error IS NULL
         AND COALESCE(razorpay_payment_id,'') <> 'test_free' AND paper IS DISTINCT FROM 'glossy'
         AND created_at < now() - interval '10 minutes' AND created_at > now() - interval '1 day'`, [shopId]);
    const n = rows[0]?.n || 0;
    if (!n || !(await rateLimit('push-stuck:' + shopId, 1, 1800))) return;
    await pushToShop(shopId, {
      channel: CH.needs, tag: 'stuck-' + shopId, url: '/admin',
      title: `${n} paid order${n === 1 ? '' : 's'} not printed for 10+ minutes`,
      body: `${n === 1 ? rows[0].code : 'Orders'} ${n === 1 ? 'is' : 'are'} still waiting. Check the printer and paper, then look at Orders.`,
    });
  } catch (e) { console.warn('alertStuckOrders:', e.message); }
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
      `SELECT d.id, d.fee, d.km, d.razorpay_payment_id, s.name AS shop, s.area, COALESCE(s.demo, false) AS demo FROM deliveries d LEFT JOIN shops s ON s.id=d.shop_id
       WHERE d.job_code=$1 AND d.status='requested'`, [jobCode]);
    if (!d[0]) return;
    const test = d[0].razorpay_payment_id === 'test_free';
    // the demo rider (app testers) hears only about free test deliveries
    const { rows: riders } = await query(`SELECT id, share_pct FROM delivery_executives WHERE active AND on_duty ${d[0].demo ? 'AND demo' : test ? '' : 'AND NOT demo'}`);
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
// The office gave a rider an office job (counter bill or application order): ring that rider's phone.
// A normal alert on the offers channel (its ringtone), so DF Rider 1.4 shows it too; tapping opens the job.
export async function alertManualJob(riderId, { kind, ref, name, pay, collect }) {
  if (!pushConfigured() || !riderId) return;
  const what = { bill_delivery: 'Deliver a parcel', app_delivery: 'Deliver documents', app_collect: 'Collect documents' }[kind] || 'Office job';
  try {
    await pushToRiders([riderId], {
      channel: CH.offers, tag: 'manual-' + ref, url: '/rider',
      title: `New office job · ${what}${pay ? ' · ' + inr(pay) + ' for you' : ''}`,
      body: `${ref} · ${name}${collect ? ' · collect ₹' + collect : ''}. ${kind === 'app_collect' ? 'Go to the customer, then bring it to the office.' : 'Pick it up at the DocuFast office.'}`,
    });
  } catch (e) { console.warn('alertManualJob:', e.message); }
}

export async function alertOfferGone(jobCode) {
  if (!pushConfigured() || !jobCode) return;
  try { await pushToAllRiders({ dataOnly: true, ttl: 120, data: { type: 'offer_gone', code: jobCode } }); }
  catch (e) { console.warn('alertOfferGone:', e.message); }
}
