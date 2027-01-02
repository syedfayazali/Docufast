import { riderId, createRiderSession, riderCookie } from '@/lib/auth';
import { verifyGoogleIdToken } from '@/lib/identity/google';
import { createTesterRider, createDemoDelivery, DEMO_DROP_CODE, DEMO_EDIT_ERROR } from '@/lib/demo';
import { rateLimit, clientIp } from '@/lib/core/rateLimit';
import { riderByGoogleEmail, getExecutive, listExecutiveJobs, markPickedUp, completeDelivery, listOpenOffers, acceptDelivery, setRiderDuty, updateRiderLocation, updateRiderProfile, riderEarnings,
  riderCard, updateRiderVehicle, updateRiderLicence, updateRiderPayout, updateRiderEmergency, saveRiderFile, getRiderFile, RIDER_FILE_KINDS } from '@/lib/delivery/riders';
import { api } from '@/lib/api';
import { settings } from '@/lib/settings';
import { savePushToken, dropPushToken } from '@/lib/notify/push';
// photos from the rider app arrive shrunk to a JPEG under 700 KB (about 950 KB as text)
export const config = { api: { bodyParser: { sizeLimit: '1.5mb' } } };

// Rider app: sign in with Google (the Gmail the office added); go on duty; see and accept paid deliveries;
// collect after the shop prints; share location while carrying an order; finish with
// the customer's 4-digit code; see earnings and payouts.
async function handler(req, res) {
  const b = req.body || {};
  if (req.method === 'POST' && b.action === 'login') {
    return res.status(410).json({ error: 'Riders now sign in with Google. Update the DF Rider app and tap "Continue with Google".' });
  }
  if (req.method === 'POST' && b.action === 'google') {
    if (!(await rateLimit('rider:' + clientIp(req), 10, 600))) return res.status(429).json({ error: 'Too many tries. Please wait 10 minutes.' });
    let info;
    try { info = await verifyGoogleIdToken(b.credential); } catch (e) { return res.status(e.status || 401).json({ error: e.message }); }
    // Not a rider yet: their own demo rider (test deliveries only, pay 0), so app testers can try every screen (lib/demo).
    let e = await riderByGoogleEmail(info.email);
    if (!e && (await rateLimit('demorider:' + clientIp(req), 5, 86400))) e = await createTesterRider(info.email, info.name);
    if (!e) return res.status(403).json({ error: `${info.email} is not a DocuFast rider. Ask the DocuFast office to add this Gmail to your rider account.` });
    const token = createRiderSession(e.id);
    if (!token) return res.status(503).json({ error: 'Sign-in is not set up on the server.' });
    res.setHeader('Set-Cookie', riderCookie(token));
    return res.status(200).json({ ok: true, name: e.name, demo: !!e.demo });
  }
  if (req.method === 'POST' && b.action === 'logout') {
    res.setHeader('Set-Cookie', riderCookie('', 0));
    return res.status(200).json({ ok: true });
  }
  const id = riderId(req);
  const me = id && (await getExecutive(id));
  if (!me) return res.status(401).json({ error: 'Please sign in' });

  if (req.method === 'GET' && req.query.lite) {
    // small answer for the Android app's background check (every ~20 s)
    const [jobs, offers] = await Promise.all([listExecutiveJobs(me.id), listOpenOffers(me)]);
    return res.status(200).json({
      onDuty: !!me.on_duty,
      carrying: jobs.some(j => j.status === 'assigned' || j.status === 'picked_up'),
      offers: offers.map(o => ({ id: o.id, code: o.code, shop: o.shop?.name || '', pay: o.pay, km: o.km })),
    });
  }
  if (req.method === 'GET' && req.query.file) {
    // The rider's own photos (selfie, licence, RC), for their profile. Never cached on shared machines.
    const f = RIDER_FILE_KINDS.includes(String(req.query.file)) ? await getRiderFile(me.id, String(req.query.file)) : null;
    if (!f) return res.status(404).json({ error: 'No photo yet' });
    res.setHeader('Content-Type', f.mime); res.setHeader('Cache-Control', 'private, no-store');
    return res.status(200).send(f.data);
  }
  if (req.method === 'GET') {
    const [jobs, offers, earn] = await Promise.all([listExecutiveJobs(me.id), listOpenOffers(me), riderEarnings(me.id)]);
    return res.status(200).json({
      me: { demo: !!me.demo, demoCode: me.demo ? DEMO_DROP_CODE : undefined, name: me.name, phone: me.demo ? null : me.phone, email: me.google_email || null, onDuty: me.on_duty, vehicle: me.vehicle, upi: me.upi, upiName: me.upi_name, sharePct: Number(me.share_pct),
        card: riderCard(me), officePhone: (settings.supportWhatsapp() || '').replace(/\D/g, '') || null,
        // seconds since the last location reached us (null: none yet), so the app can say when it is not arriving
        locAgeSec: me.loc_at ? Math.max(0, Math.round((Date.now() - new Date(me.loc_at).getTime()) / 1000)) : null },
      jobs, offers, earnings: earn,
    });
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    // Demo riders: profile, payout, licence and photos are not saved (nothing personal is kept for testers).
    if (me.demo && ['profile', 'vehicle', 'licence', 'payout', 'emergency', 'photo'].includes(b.action)) return res.status(403).json({ error: DEMO_EDIT_ERROR });
    switch (b.action) {
      case 'demo-delivery': {   // demo riders only: a free test delivery to accept, collect and deliver (code 1234)
        if (!me.demo) return res.status(403).json({ error: 'Only for demo accounts.' });
        if (!(await rateLimit('demodl:' + me.id, 10, 3600))) return res.status(429).json({ error: 'Please wait a little before asking for another test delivery.' });
        return res.status(200).json(await createDemoDelivery());
      }
      case 'duty': return res.status(200).json({ ok: true, onDuty: await setRiderDuty(me.id, !!b.on) });
      case 'accept': { const r = await acceptDelivery(me.id, b.id); return res.status(r.ok ? 200 : 409).json(r); }
      case 'location': {
        if (!(await rateLimit('rloc:' + me.id, 30, 60))) return res.status(429).json({ ok: false });
        return res.status(200).json(await updateRiderLocation(me.id, b.lat, b.lng));
      }
      case 'pickup': { const r = await markPickedUp(me.id, b.id, b.scan); return res.status(r.ok ? 200 : 409).json(r); }
      // manual jobs send the scanned label as scan; print deliveries send the customer's code as otp
      case 'deliver': { const r = await completeDelivery(me.id, b.id, b.scan ?? b.otp); return res.status(r.ok ? 200 : 400).json(r); }
      case 'push': {   // DF Rider app: alerts for new offers on this phone (on) or not (off)
        if (b.on === false) await dropPushToken(b.token); else await savePushToken('rider', me.id, b.token, b.app);
        return res.status(200).json({ ok: true });
      }
      case 'profile': await updateRiderProfile(me.id, b); return res.status(200).json({ ok: true });   // older app versions
      case 'vehicle': await updateRiderVehicle(me.id, b); return res.status(200).json({ ok: true, card: riderCard(await getExecutive(me.id)) });
      case 'licence': await updateRiderLicence(me.id, b); return res.status(200).json({ ok: true, card: riderCard(await getExecutive(me.id)) });
      case 'payout': await updateRiderPayout(me.id, b); return res.status(200).json({ ok: true });
      case 'emergency': await updateRiderEmergency(me.id, b); return res.status(200).json({ ok: true, card: riderCard(await getExecutive(me.id)) });
      case 'photo': {
        if (!(await rateLimit('rphoto:' + me.id, 20, 600))) return res.status(429).json({ error: 'Too many photos. Please wait a few minutes.' });
        await saveRiderFile(me.id, String(b.kind || ''), b.image);
        return res.status(200).json({ ok: true, card: riderCard(await getExecutive(me.id)) });
      }
    }
  } catch (e) { return res.status(400).json({ error: e.message }); }
  return res.status(400).json({ error: 'Unknown action' });
}

export default api({ ANY: handler });
