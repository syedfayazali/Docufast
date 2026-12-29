import { pinProblem } from '@/lib/auth';
import { setShopCounter } from '@/lib/orders/counter';
import { setShopPrices, setShopRetention, getShopSettings } from '@/lib/shops/shops';
import { setStaffPin } from '@/lib/shops/staffPin';
import { validatePrices, normalizePrices } from '@/lib/pricing';
import { getShopHours, setShopHours } from '@/lib/shops/listing';
import { api } from '@/lib/api';
import { shopAbilities, setShopAbilities } from '@/lib/shops/abilities';
import { getTiming, saveTiming, pauseShop } from '@/lib/shops/timingStore';

// A shop owner manages their OWN shop only. Everything here is keyed to the shop
// that signed in with its code and PIN; there is no way to name another shop.
async function handler(req, res, auth) {
  const id = auth.shop.id;
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'GET') {
    const s = await getShopSettings(id);
    return res.status(200).json({ demo: !!auth.shop.demo, prices: normalizePrices(s.prices), retentionMinutes: s.retention_minutes, agentKey: auth.shop.api_key,
      counter: { on: s.counter_on !== false, max: s.counter_max ?? 20000, auto: s.counter_auto || 0 }, hours: await getShopHours(id), abilities: await shopAbilities(id), ...(await getTiming(id)) });
  }
  if (req.method === 'PATCH') {
    const { prices, retentionMinutes, newPin, counter, hours, abilities, timing, pause } = req.body || {};
    // Shop timing (hours per day, breaks, holidays, after-hours rule) and Pause / Resume.
    // The answer carries the new status, so the screen shows Saved only once it is really stored.
    if (timing !== undefined) {
      try { return res.status(200).json({ ok: true, ...(await saveTiming(id, timing)) }); }
      catch (e) { return res.status(400).json({ error: e.message }); }
    }
    if (pause !== undefined) {
      try { return res.status(200).json({ ok: true, ...(await pauseShop(id, pause)) }); }
      catch (e) { return res.status(400).json({ error: e.message }); }
    }
    if (abilities) {
      try { return res.status(200).json({ ok: true, abilities: await setShopAbilities(id, abilities) }); }
      catch (e) { return res.status(400).json({ error: e.message }); }
    }
    if (hours !== undefined) {
      try { return res.status(200).json({ ok: true, hours: await setShopHours(id, hours?.open, hours?.close) }); }
      catch (e) { return res.status(400).json({ error: e.message }); }
    }
    if (counter) {
      try { await setShopCounter(id, counter); } catch (e) { return res.status(400).json({ error: e.message }); }
      return res.status(200).json({ ok: true });
    }
    if (prices) {
      // Prices the screen didn't send keep their saved value (an older settings page doesn't know newer prices,
      // like stapling, and must not wipe them). A price sent as empty clears it.
      const cur = normalizePrices((await getShopSettings(id)).prices);
      let clean; try { clean = validatePrices({ ...cur, ...prices }); } catch (e) { return res.status(400).json({ error: e.message }); }
      await setShopPrices(id, clean);
      return res.status(200).json({ ok: true, prices: clean });
    }
    if (retentionMinutes !== undefined) {
      const m = retentionMinutes === null || retentionMinutes === '' ? null : Number(retentionMinutes);
      if (m !== null && (!Number.isInteger(m) || m < 5 || m > 1440)) return res.status(400).json({ error: 'Keep files between 5 minutes and 24 hours' });
      await setShopRetention(id, m);
      return res.status(200).json({ ok: true, retentionMinutes: m });
    }
    if (newPin !== undefined) {
      const bad = pinProblem(newPin);
      if (bad) return res.status(400).json({ error: bad });
      await setStaffPin(id, String(newPin).trim());
      return res.status(200).json({ ok: true });
    }
    return res.status(400).json({ error: 'Nothing to change' });
  }
}

export default api({ GET: handler, PATCH: handler }, { auth: 'shop' });
