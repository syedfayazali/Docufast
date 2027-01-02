// Push alerts to the DF Shop and DF Rider Android apps through Firebase Cloud Messaging (free).
//
// No key file: the server proves who it is to Google with the OIDC token Vercel gives every
// function, Google swaps it for a short-lived token of the "docufast-push" service account
// (workload identity federation), and that token may only send FCM messages.
// If push is not set up, or Google is slow, nothing breaks: the apps' own background checks
// and the open pages still show orders. Sending never throws.
import fs from 'fs';
import { query } from '@/lib/core/db';
import { settings } from '@/lib/settings';
import { onVercel, relayReady, relay } from '@/lib/notify/relay';

// The apps' sound channels. "2": Android never changes a channel's sound, so new sounds = new ids.
export const CH = { orders: 'orders2', offers: 'offers2', problems: 'problems2', done: 'done', attention: 'attention',
  // DF Shop 1.3+: pay-at-counter orders and "needs attention" have their own sounds (older apps get orders2 / attention)
  counter: 'counter', needs: 'attention2',
  // DocuFast customer app: order updates (always worth showing) and offers & news (customers can mute it alone)
  custUpdates: 'order_updates', promos: 'promos' };
const CHANNELS = Object.values(CH);

export function pushConfigured() {
  return !!(settings.testPushFile() || (settings.firebaseProjectId() && settings.gcpProjectNumber() && settings.gcpPoolId()
    && settings.gcpProviderId() && settings.gcpServiceAccount()));
}

// ---- phones ----
export async function savePushToken(kind, ownerId, token, app) {
  token = String(token || '').trim();
  if (!['shop', 'rider', 'customer'].includes(kind) || !ownerId || !/^[\w:\-.]{20,4096}$/.test(token)) throw new Error('Bad push token');
  await query(
    `INSERT INTO push_tokens (token, kind, owner_id, app) VALUES ($1,$2,$3,$4)
     ON CONFLICT (token) DO UPDATE SET kind=EXCLUDED.kind, owner_id=EXCLUDED.owner_id, app=EXCLUDED.app, updated_at=now()`,
    [token, kind, String(ownerId), app ? String(app).slice(0, 40) : null]);
  // one shop/rider rarely has many phones; keep the 10 most recent
  await query(`DELETE FROM push_tokens WHERE kind=$1 AND owner_id=$2 AND token NOT IN
    (SELECT token FROM push_tokens WHERE kind=$1 AND owner_id=$2 ORDER BY updated_at DESC LIMIT 10)`, [kind, String(ownerId)]);
}
export async function dropPushToken(token) {
  await query(`DELETE FROM push_tokens WHERE token=$1`, [String(token || '')]);
}
async function tokensFor(kind, ownerIds) {
  if (!ownerIds.length) return [];
  const { rows } = await query(`SELECT token, app FROM push_tokens WHERE kind=$1 AND owner_id = ANY($2)`, [kind, ownerIds.map(String)]);
  return rows.map(r => ({ token: r.token, app: r.app }));
}

// Android sets a sound per channel inside the app, so a channel only rings with its own sound on apps
// that create it. DF Shop before 1.3 doesn't have these two: send them on the nearest older channel.
const NEW_IN_SHOP_1_3 = { counter: 'orders2', attention2: 'attention' };
function channelFor(channel, app) {
  if (!NEW_IN_SHOP_1_3[channel]) return channel;
  const m = /android-shop (\d+)\.(\d+)/.exec(String(app || ''));
  const ok = m && (Number(m[1]) > 1 || (Number(m[1]) === 1 && Number(m[2]) >= 3));
  return ok ? channel : NEW_IN_SHOP_1_3[channel];
}

// ---- Google sign-in without a key ----
let cached = null;   // { token, until }
async function googleToken() {
  if (cached && cached.until > Date.now() + 60_000) return cached.token;
  const { getVercelOidcToken } = await import('@vercel/functions/oidc');
  const oidc = await getVercelOidcToken();
  const audience = `//iam.googleapis.com/projects/${settings.gcpProjectNumber()}/locations/global/workloadIdentityPools/${settings.gcpPoolId()}/providers/${settings.gcpProviderId()}`;
  const sts = await fetch('https://sts.googleapis.com/v1/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', audience,
      scope: 'https://www.googleapis.com/auth/cloud-platform',
      requested_token_type: 'urn:ietf:params:oauth:token-type:access_token',
      subject_token_type: 'urn:ietf:params:oauth:token-type:jwt', subject_token: oidc,
    }),
  });
  const s = await sts.json().catch(() => ({}));
  if (!sts.ok || !s.access_token) throw new Error('Google STS ' + sts.status + ' ' + (s.error_description || s.error || ''));
  const imp = await fetch(`https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(settings.gcpServiceAccount())}:generateAccessToken`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + s.access_token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope: ['https://www.googleapis.com/auth/firebase.messaging'], lifetime: '3600s' }),
  });
  const t = await imp.json().catch(() => ({}));
  if (!imp.ok || !t.accessToken) throw new Error('Google IAM ' + imp.status + ' ' + (t.error?.message || ''));
  cached = { token: t.accessToken, until: Date.parse(t.expireTime) || Date.now() + 3000_000 };
  return cached.token;
}

/** Vercel only: send prepared { token, msg } items to Firebase. Returns how many went out. */
export async function deliverList(list) {
  const access = await googleToken();
  const sent = await Promise.all(list.map(t => sendOne(t.token, t.msg, access).catch(() => false)));
  return sent.filter(Boolean).length;
}

// ---- sending ----
// msg: { title, body, channel: one of CH, tag?, url? (page to open) }
//   or { dataOnly: true, data: {...} }: no ready-made alert; the app decides (rider offers ring until answered)
async function sendOne(token, msg, access) {
  const body = msg.dataOnly ? {
    message: { token, android: { priority: 'high', ttl: (msg.ttl || 120) + 's' },
      data: Object.fromEntries(Object.entries(msg.data || {}).map(([k, v]) => [k, String(v ?? '')])) },
  } : {
    message: {
      token,
      notification: { title: msg.title, body: msg.body },
      android: {
        priority: 'high', ttl: '900s',
        notification: { channel_id: msg.channel, tag: msg.tag || undefined, notification_priority: msg.channel === CH.promos ? 'PRIORITY_DEFAULT' : 'PRIORITY_HIGH',
          default_vibrate_timings: true, image: msg.image || undefined },
      },
      // url: the page to open on tap (the app adds its own site); image: shown big when the app is open too
      data: { channel: msg.channel, url: msg.url || '', image: msg.image || '' },
    },
  };
  const r = await fetch(`https://fcm.googleapis.com/v1/projects/${settings.firebaseProjectId()}/messages:send`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (r.ok) return true;
  const e = await r.json().catch(() => ({}));
  const code = e.error?.details?.find?.(d => d.errorCode)?.errorCode || e.error?.status;
  if (code === 'UNREGISTERED' || (r.status === 400 && code === 'INVALID_ARGUMENT')) await dropPushToken(token);   // app removed / token old
  else console.warn('push: FCM', r.status, code || '');
  return false;
}

// tokens: push tokens, or { token, app } (app = the phone's app and version, to pick a channel it has)
export async function sendPush(tokens, msg) {
  if (!tokens.length || !(pushConfigured() || relayReady())) return 0;
  if (!msg.dataOnly && !CHANNELS.includes(msg.channel)) msg = { ...msg, channel: CH.orders };
  const list = tokens.map(t => {
    const { token, app } = typeof t === 'string' ? { token: t, app: null } : t;
    return { token, msg: msg.dataOnly ? msg : { ...msg, channel: channelFor(msg.channel, app) } };
  });
  try {
    const test = settings.testPushFile();
    if (test) { for (const t of list) fs.appendFileSync(test, JSON.stringify({ token: t.token, ...t.msg }) + '\n'); return list.length; }
    if (!onVercel()) {   // Oracle: Google only trusts the Vercel sign-in, so the Vercel copy sends them
      if (!relayReady()) { console.warn('push skipped: not on Vercel and DF_RELAY_SECRET is not set'); return 0; }
      const j = await relay('fcm', { list });
      return Number(j.sent) || 0;
    }
    return await deliverList(list);
  } catch (err) {
    console.warn('push failed:', err.message);
    return 0;
  }
}
// Never let a slow Google hold up the request that triggered the alert for long.
function quick(p, ms = 4000) { return Promise.race([p, new Promise(r => setTimeout(() => r(0), ms))]); }

export const pushToShop = (shopId, msg) => quick(tokensFor('shop', [shopId]).then(t => sendPush(t, msg))).catch(() => 0);
export const pushToAllRiders = (msg) => quick(query(`SELECT token FROM push_tokens WHERE kind='rider'`).then(r => sendPush(r.rows.map(x => x.token), msg))).catch(() => 0);
export const pushToRiders = (riderIds, msg) => quick(tokensFor('rider', riderIds).then(t => sendPush(t, msg))).catch(() => 0);

// DocuFast customer app: phones of one customer (owner_id = their private print reference).
export const customerTokens = (ref) => tokensFor('customer', [ref]);
export const pushToCustomer = (ref, msg) => quick(customerTokens(ref).then(t => sendPush(t, msg))).catch(() => 0);
