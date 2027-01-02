// Manual rider jobs sent by the DocuFast customer app's admin: counter bills going by doorstep delivery,
// and application orders (deliver the finished documents, or collect documents from the customer).
// The office picks the rider; the job goes straight to them (no offer round). The rider confirms pick-up
// and hand-over by scanning the label's barcode, not with a customer code. Each scan is told back to the
// customer app, which updates its tracking and delivery register. Print deliveries are not affected.
import crypto from 'crypto';
import { run } from '@/lib/core/db';
import { settings } from '@/lib/settings';
import { ping } from '@/lib/delivery/deliveries';
import { alertManualJob } from '@/lib/notify/events';

const KINDS = ['bill_delivery', 'app_delivery', 'app_collect'];
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
export const normCode = (s) => String(s || '').trim().toUpperCase();

/** Office: give a manual job to a rider. Replaces that reference's open manual job (reassign). */
export async function createManualJob(b) {
  const kind = KINDS.includes(b.kind) ? b.kind : null;
  const ref = clean(b.ref, 60), code = normCode(clean(b.scanCode, 60));
  const name = clean(b.name, 60), phone = String(b.phone || '').replace(/\D/g, '').slice(-10), address = clean(b.address, 300);
  if (!kind) throw new Error('Unknown job type.');
  if (!ref || !code) throw new Error('The job needs its reference and barcode.');
  if (name.length < 2) throw new Error('The job needs the customer name.');
  if (address.length < 5) throw new Error('The job needs the customer address.');
  const { rows: ex } = await run(`SELECT id FROM delivery_executives WHERE id=$1 AND active`, [String(b.executiveId || '')]);
  if (!ex[0]) throw new Error('That rider is not active in DF Rider.');
  const pay = Math.max(0, Math.min(100000, Math.round(Number(b.payRupees || 0) * 100)));     // paise
  const collect = Math.max(0, Math.min(10000000, Math.round(Number(b.collectRupees || 0))));
  // one open manual job per reference: a reassign cancels the old one first
  await run(`UPDATE deliveries SET status='cancelled', note='Reassigned by the office' WHERE source='manual' AND ext_ref=$1 AND status IN ('assigned','picked_up')`, [ref]);
  const orderRef = `M:${ref}:${Date.now().toString(36)}`;
  const { rows } = await run(
    `INSERT INTO deliveries (order_ref, job_code, shop_id, name, phone, address, lat, lng, km, fee, status, otp, executive_id, assigned_at, paid_at,
                             source, kind, ext_ref, scan_code, collect_amount, manual_pay, note)
     VALUES ($1,$2,NULL,$3,$4,$5,NULL,NULL,0,0,'assigned',$6,$7,now(),now(),'manual',$8,$9,$10,$11,$12,$13) RETURNING id`,
    [orderRef, ref, name, phone || '0000000000', address, String(crypto.randomInt(1000, 9999)), ex[0].id, kind, ref, code, collect, pay, clean(b.note, 200) || null]);
  await ping(null);
  await alertManualJob(ex[0].id, { kind, ref, name, pay, collect });   // ring the rider's phone
  return { id: rows[0].id };
}

/** Office: cancel the open manual job of a reference. */
export async function cancelManualJob(ref) {
  const { rows } = await run(`UPDATE deliveries SET status='cancelled', note='Cancelled by the office' WHERE source='manual' AND ext_ref=$1 AND status IN ('assigned','picked_up') RETURNING id`, [clean(ref, 60)]);
  await ping(null);
  return rows.length;
}

/** Rider: scan at pick-up (office, or the customer for a collection). */
export async function manualPickup(execId, d, scanned) {
  if (normCode(scanned) !== normCode(d.scan_code)) return { ok: false, error: 'That barcode is not this job\'s label. Scan the label on this parcel.' };
  const { rows } = await run(`UPDATE deliveries SET status='picked_up', picked_at=now() WHERE id=$1 AND executive_id=$2 AND status='assigned' RETURNING id`, [d.id, execId]);
  if (!rows[0]) return { ok: false, error: 'This job is not waiting for pick-up.' };
  await tellApp(d, 'picked_up', execId);
  await ping(null);
  return { ok: true };
}

/** Rider: scan at hand-over (the customer, or the office for a collection). */
export async function manualDeliver(execId, d, scanned) {
  if (normCode(scanned) !== normCode(d.scan_code)) return { ok: false, error: 'That barcode is not this job\'s label. Scan the label on this parcel.' };
  const { rows } = await run(`UPDATE deliveries SET status='delivered', delivered_at=now(), rider_pay=COALESCE(manual_pay,0) WHERE id=$1 AND executive_id=$2 AND status='picked_up' RETURNING id`, [d.id, execId]);
  if (!rows[0]) return { ok: false, error: 'Scan it at pick-up first.' };
  await tellApp(d, 'delivered', execId);
  await ping(null);
  return { ok: true };
}

// Tell the customer app (its live deployment trusts this project's Vercel sign-in token). Never throws.
async function tellApp(d, event, execId) {
  try {
    if (!process.env.VERCEL) return;
    const { rows } = await run(`SELECT name FROM delivery_executives WHERE id=$1`, [execId]);
    const { getVercelOidcToken } = await import('@vercel/functions/oidc');
    const token = await getVercelOidcToken();
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 5000);
    const r = await fetch(settings.customerAppUrl() + '/api/print-push', {
      method: 'POST', signal: ctl.signal,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ riderEvent: { kind: d.kind, ref: d.ext_ref, code: d.scan_code, event, rider: rows[0]?.name || null, at: new Date().toISOString() } }),
    }).finally(() => clearTimeout(t));
    if (!r.ok) console.warn('manual job tell app:', r.status);
  } catch (e) { console.warn('manual job tell app failed:', e.message); }
}
