// Discount coupons.
import { ensureSchema, query } from '@/lib/core/db';

// ---- Coupons ----
const COUPON_MIN_PAYABLE = 100; // paise — Razorpay cannot take less than ₹1

export function normCode(c) { return String(c || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 20); }

// Pure: how much a coupon takes off a subtotal (paise), never leaving < ₹1 to pay.
export function couponDiscount(coupon, subtotal) {
  const raw = coupon.kind === 'percent' ? Math.floor(subtotal * coupon.value / 100) : coupon.value;
  return Math.max(0, Math.min(raw, subtotal - COUPON_MIN_PAYABLE));
}

// -> { ok:true, coupon, discount } | { ok:false, message }
export async function checkCoupon(codeIn, subtotal) {
  await ensureSchema();
  const code = normCode(codeIn);
  if (!code) return { ok: false, message: 'Enter a coupon code.' };
  const { rows } = await query('SELECT * FROM coupons WHERE code=$1', [code]);
  const c = rows[0];
  if (!c || !c.active) return { ok: false, message: 'That code is not valid.' };
  if (c.valid_until && new Date(c.valid_until) < new Date()) return { ok: false, message: 'That code has expired.' };
  if (c.max_uses !== null) {
    // Orders still waiting for payment hold a use for 30 minutes, so a limited code cannot be oversold.
    const held = (await query(`SELECT COUNT(*)::int AS n FROM jobs WHERE coupon_code=$1 AND status='pending_payment' AND created_at > now() - interval '30 minutes'`, [c.code])).rows[0].n;
    if (c.used_count + held >= c.max_uses) return { ok: false, message: 'That code has been fully used.' };
  }
  if (subtotal < c.min_order) return { ok: false, message: `This code needs an order of at least ₹${(c.min_order / 100).toFixed(0)}.` };
  const discount = couponDiscount(c, subtotal);
  if (discount <= 0) return { ok: false, message: 'This code does not reduce this order.' };
  return { ok: true, coupon: c, discount };
}

export async function listCoupons() {
  await ensureSchema();
  return (await query('SELECT * FROM coupons ORDER BY created_at DESC LIMIT 200')).rows;
}

export async function createCoupon({ code, kind, value, minOrder, maxUses, validUntil, note }) {
  await ensureSchema();
  const c = normCode(code);
  if (c.length < 3) throw new Error('Code must be at least 3 letters or numbers');
  if (!['percent', 'flat'].includes(kind)) throw new Error('Type must be percent or flat');
  const v = Math.round(Number(value));
  if (!Number.isFinite(v) || v < 1) throw new Error('Enter a discount amount');
  if (kind === 'percent' && v > 90) throw new Error('Percent discount can be at most 90');
  if (kind === 'flat' && v > 100000) throw new Error('Flat discount is too large');
  const { rows } = await query(
    `INSERT INTO coupons (code,kind,value,min_order,max_uses,valid_until,note) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [c, kind, v, Math.max(0, Math.round(Number(minOrder)) || 0),
     maxUses ? Math.max(1, Math.round(Number(maxUses))) : null,
     validUntil ? new Date(validUntil) : null, note ? String(note).slice(0, 100) : null]);
  return rows[0];
}

export async function setCouponActive(code, active) {
  await ensureSchema();
  const { rows } = await query('UPDATE coupons SET active=$2 WHERE code=$1 RETURNING *', [normCode(code), !!active]);
  return rows[0] || null;
}
