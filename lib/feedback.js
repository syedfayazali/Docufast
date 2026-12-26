// Feedback sent from inside the apps and the WhatsApp bot. The owner reads it on the owner page.
import { query } from '@/lib/core/db';

export const FEEDBACK_SOURCES = ['shop', 'rider', 'customer', 'whatsapp'];
const clip = (v, n) => (v == null ? null : String(v).replace(/\s+/g, ' ').trim().slice(0, n) || null);

export function cleanFeedback(body = {}) {
  const message = String(body.message || '').trim().slice(0, 2000);
  if (message.length < 3) throw new Error('Please write a few words.');
  const r = Number(body.rating);
  return {
    message,
    rating: Number.isInteger(r) && r >= 1 && r <= 5 ? r : null,
    name: clip(body.name, 80),
    contact: clip(body.contact, 120),
    appVersion: clip(body.appVersion, 40),
  };
}

export async function saveFeedback({ source, shopId = null, riderId = null, name, contact, rating, message, appVersion }) {
  if (!FEEDBACK_SOURCES.includes(source)) throw new Error('Unknown source');
  const { rows } = await query(
    `INSERT INTO app_feedback (source, shop_id, rider_id, name, contact, rating, message, app_version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, created_at`,
    [source, shopId, riderId, name, contact, rating, message, appVersion]);
  return rows[0];
}

export async function listFeedback(limit = 200) {
  const { rows } = await query(
    `SELECT f.id, f.source, f.shop_id, s.name AS shop_name, f.rider_id, f.name, f.contact, f.rating, f.message,
            f.app_version, f.seen, f.created_at
       FROM app_feedback f LEFT JOIN shops s ON s.id = f.shop_id
      ORDER BY f.created_at DESC LIMIT $1`, [Math.min(Math.max(limit, 1), 500)]);
  return rows;
}

export async function markFeedbackSeen(ids) {
  const list = (Array.isArray(ids) ? ids : []).map(Number).filter(Number.isInteger).slice(0, 500);
  if (!list.length) return 0;
  const r = await query(`UPDATE app_feedback SET seen = TRUE WHERE id = ANY($1::bigint[])`, [list]);
  return r.rowCount || 0;
}
