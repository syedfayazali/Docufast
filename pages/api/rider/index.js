import { riderId, createRiderSession, riderCookie, pinProblem } from '@/lib/auth';
import { rateLimit, clientIp } from '@/lib/core/rateLimit';
import { checkExecutiveLogin, getExecutive, listExecutiveJobs, markPickedUp, completeDelivery, listOpenOffers, acceptDelivery, setRiderDuty, updateRiderLocation, updateRiderProfile, changeRiderPin, riderEarnings } from '@/lib/delivery/riders';
import { api } from '@/lib/api';
import { savePushToken, dropPushToken } from '@/lib/notify/push';

// Rider app: sign in with mobile + PIN; go on duty; see and accept paid deliveries;
// collect after the shop prints; share location while carrying an order; finish with
// the customer's 4-digit code; see earnings and payouts.
async function handler(req, res) {
  const b = req.body || {};
  if (req.method === 'POST' && b.action === 'login') {
    if (!(await rateLimit('rider:' + clientIp(req), 10, 600))) return res.status(429).json({ error: 'Too many tries. Please wait 10 minutes.' });
    const e = await checkExecutiveLogin(b.phone, b.pin);
    if (e?.locked) return res.status(429).json({ error: 'Locked for 15 minutes after wrong PINs.' });
    if (!e) return res.status(401).json({ error: 'Mobile number or PIN is wrong.' });
    const token = createRiderSession(e.id);
    if (!token) return res.status(503).json({ error: 'Sign-in is not set up on the server.' });
    res.setHeader('Set-Cookie', riderCookie(token));
    return res.status(200).json({ ok: true });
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
  if (req.method === 'GET') {
    const [jobs, offers, earn] = await Promise.all([listExecutiveJobs(me.id), listOpenOffers(me), riderEarnings(me.id)]);
    return res.status(200).json({
      me: { name: me.name, phone: me.phone, onDuty: me.on_duty, vehicle: me.vehicle, upi: me.upi, upiName: me.upi_name, sharePct: Number(me.share_pct) },
      jobs, offers, earnings: earn,
    });
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    switch (b.action) {
      case 'duty': await setRiderDuty(me.id, !!b.on); return res.status(200).json({ ok: true });
      case 'accept': { const r = await acceptDelivery(me.id, b.id); return res.status(r.ok ? 200 : 409).json(r); }
      case 'location': {
        if (!(await rateLimit('rloc:' + me.id, 30, 60))) return res.status(429).json({ ok: false });
        return res.status(200).json(await updateRiderLocation(me.id, b.lat, b.lng));
      }
      case 'pickup': { const r = await markPickedUp(me.id, b.id); return res.status(r.ok ? 200 : 409).json(r); }
      case 'deliver': { const r = await completeDelivery(me.id, b.id, b.otp); return res.status(r.ok ? 200 : 400).json(r); }
      case 'push': {   // DF Rider app: alerts for new offers on this phone (on) or not (off)
        if (b.on === false) await dropPushToken(b.token); else await savePushToken('rider', me.id, b.token, b.app);
        return res.status(200).json({ ok: true });
      }
      case 'profile': await updateRiderProfile(me.id, b); return res.status(200).json({ ok: true });
      case 'pin': {
        const bad = pinProblem(b.newPin); if (bad) return res.status(400).json({ error: bad });
        const r = await changeRiderPin(me.id, b.oldPin, b.newPin); return res.status(r.ok ? 200 : 400).json(r);
      }
    }
  } catch (e) { return res.status(400).json({ error: e.message }); }
  return res.status(400).json({ error: 'Unknown action' });
}

export default api({ ANY: handler });
