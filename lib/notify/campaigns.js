// Offer & news notifications to DocuFast app customers ("Offers & news" channel, which customers can
// mute on its own). The owner writes one on the owner page and sends it now or at a set time.
// Due ones are sent by dispatchDue(), called by the daily cron, by the shop PCs' order polls (every
// few seconds while shops are open) and when the owner page loads — so a scheduled one goes out
// within about a minute of its time whenever any shop is online.
import { query } from '@/lib/core/db';
import { sendPush, pushConfigured, CH } from '@/lib/notify/push';
import { settings } from '@/lib/settings';

export const AUDIENCES = {
  all: 'Everyone with the DocuFast app',
  ordered: 'Customers who have ordered before',
  lapsed30: "Ordered before, but not in the last 30 days",
  never: "Haven't ordered yet",
};
// Orders that count: paid ones (not test orders, not unpaid carts).
const PAID = `status NOT IN ('pending_payment') AND COALESCE(payment_provider,'') <> 'test' AND app_ref IS NOT NULL`;
const AUDIENCE_SQL = {
  all: `SELECT token FROM push_tokens WHERE kind='customer'`,
  ordered: `SELECT token FROM push_tokens WHERE kind='customer' AND owner_id IN (SELECT app_ref FROM jobs WHERE ${PAID})`,
  lapsed30: `SELECT token FROM push_tokens WHERE kind='customer'
               AND owner_id IN (SELECT app_ref FROM jobs WHERE ${PAID})
               AND owner_id NOT IN (SELECT app_ref FROM jobs WHERE ${PAID} AND created_at > now() - interval '30 days')`,
  never: `SELECT token FROM push_tokens WHERE kind='customer' AND owner_id NOT IN (SELECT app_ref FROM jobs WHERE ${PAID})`,
};
export async function audienceCounts() {
  const out = {};
  for (const k of Object.keys(AUDIENCE_SQL)) {
    const { rows } = await query(`SELECT count(DISTINCT token)::int AS n FROM (${AUDIENCE_SQL[k]}) t`);
    out[k] = rows[0].n;
  }
  return out;
}

const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
// Only pages inside the app (the app adds its own address).
const safePath = (u) => { u = String(u || '').trim(); return /^\/[\w\-/?=&%.#]*$/.test(u) && !u.startsWith('//') ? u.slice(0, 200) : ''; };
const IMAGE_TYPES = { 'image/jpeg': 1, 'image/png': 1, 'image/webp': 1 };

export async function createCampaign({ title, body, url, audience, sendAt, image, imageType }) {
  title = clean(title, 65); body = clean(body, 240);
  if (!title || !body) throw new Error('Write a title and a message.');
  if (!AUDIENCE_SQL[audience]) audience = 'all';
  let when = sendAt ? new Date(sendAt) : new Date();
  if (isNaN(when)) throw new Error('Pick a valid time.');
  if (when < new Date(Date.now() - 60_000)) when = new Date();
  if (when > new Date(Date.now() + 60 * 86400_000)) throw new Error('Schedule within the next 60 days.');
  let img = null, type = null;
  if (image) {
    if (!IMAGE_TYPES[imageType]) throw new Error('The picture must be a JPG, PNG or WebP.');
    img = Buffer.from(String(image), 'base64');
    if (!img.length || img.length > 1024 * 1024) throw new Error('The picture must be under 1 MB.');
    type = imageType;
  }
  const { rows } = await query(
    `INSERT INTO push_campaigns (title, body, url, audience, image, image_type, send_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [title, body, safePath(url) || null, audience, img, type, when]);
  return rows[0].id;
}

export async function listCampaigns() {
  const { rows } = await query(
    `SELECT id, title, body, url, audience, (image IS NOT NULL) AS has_image, send_at, status, phones, sent, created_at, sent_at
     FROM push_campaigns ORDER BY (status='scheduled') DESC, send_at DESC LIMIT 50`);
  return rows;
}
export async function cancelCampaign(id) {
  const { rowCount } = await query(`UPDATE push_campaigns SET status='cancelled' WHERE id=$1 AND status='scheduled'`, [id]);
  return rowCount > 0;
}
export async function campaignImage(id) {
  const { rows } = await query(`SELECT image, image_type FROM push_campaigns WHERE id=$1 AND image IS NOT NULL AND status <> 'cancelled'`, [id]);
  return rows[0] || null;
}

async function sendCampaign(c) {
  const { rows } = await query(`SELECT DISTINCT token FROM (${AUDIENCE_SQL[c.audience] || AUDIENCE_SQL.all}) t`);
  const tokens = rows.map(r => r.token);
  const image = c.has_image ? `${(settings.baseUrl() || 'https://print.docufastindia.com').replace(/\/$/, '')}/api/push-image/${c.id}` : undefined;
  let sent = 0;
  for (let i = 0; i < tokens.length; i += 200) {   // in batches, so a big list never floods Google at once
    sent += await sendPush(tokens.slice(i, i + 200), { channel: CH.promos, tag: 'promo-' + c.id, title: c.title, body: c.body, url: c.url || '/home', image });
  }
  await query(`UPDATE push_campaigns SET status='sent', phones=$2, sent=$3, sent_at=now() WHERE id=$1`, [c.id, tokens.length, sent]);
  return sent;
}

let lastCheck = 0;
export async function dispatchDue({ force = false } = {}) {
  if (!pushConfigured()) return 0;
  if (!force && Date.now() - lastCheck < 30_000) return 0;   // at most twice a minute per server
  lastCheck = Date.now();
  // one cut off half-way (server stopped) is not sent again, so no customer gets it twice
  await query(`UPDATE push_campaigns SET status='failed' WHERE status='sending' AND send_at < now() - interval '15 minutes'`);
  // claim due ones first, so two servers never send the same one twice
  const { rows } = await query(
    `UPDATE push_campaigns SET status='sending' WHERE id IN (
       SELECT id FROM push_campaigns WHERE status='scheduled' AND send_at <= now() ORDER BY send_at LIMIT 3 FOR UPDATE SKIP LOCKED)
     RETURNING id, title, body, url, audience, (image IS NOT NULL) AS has_image`);
  let n = 0;
  for (const c of rows) {
    try { n += await sendCampaign(c); }
    catch (e) { console.warn('campaign', c.id, e.message); await query(`UPDATE push_campaigns SET status='failed' WHERE id=$1`, [c.id]); }
  }
  return n;
}

/**
 * Offers already sent in the last 30 days that this customer was in the audience for (as things
 * stand now), newest first: for the app's Notifications page. Found by the private app reference.
 */
export async function offersFor(ref) {
  const { rows: me } = await query(
    `SELECT EXISTS (SELECT 1 FROM jobs WHERE app_ref=$1 AND ${PAID}) AS ordered,
            EXISTS (SELECT 1 FROM jobs WHERE app_ref=$1 AND ${PAID} AND created_at > now() - interval '30 days') AS recent`, [ref]);
  const { ordered, recent } = me[0] || {};
  const aud = ['all', ordered ? 'ordered' : 'never'];
  if (ordered && !recent) aud.push('lapsed30');
  const { rows } = await query(
    `SELECT id, title, body, url, (image IS NOT NULL) AS has_image, COALESCE(sent_at, send_at) AS at
       FROM push_campaigns
      WHERE status='sent' AND COALESCE(sent_at, send_at) > now() - interval '30 days' AND audience = ANY($1)
      ORDER BY at DESC LIMIT 20`, [aud]);
  return rows.map((r) => ({ id: String(r.id), title: r.title, body: r.body, url: r.url || null,
    image: r.has_image ? `/api/push-image/${r.id}` : null, at: r.at }));
}
