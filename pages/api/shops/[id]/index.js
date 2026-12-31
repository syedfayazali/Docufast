import { pinProblem } from '@/lib/auth';
import { linkEmailToShop, normEmail } from '@/lib/identity/appUsers';
import { resetShopMachine } from '@/lib/printing/printers';
import { toggleShop, setShopVerified, rotateShopKey, setShopPrices, setShopRetention, getShopById, deleteShop } from '@/lib/shops/shops';
import { setStaffPin } from '@/lib/shops/staffPin';
import { validatePrices } from '@/lib/pricing';
import { query } from '@/lib/core/db';
import { setShopListing } from '@/lib/shops/listing';
import { setPrintMode } from '@/lib/printing/phone';
import { api } from '@/lib/api';

async function handler(req, res) {
  const { id } = req.query;

  if (req.method === 'DELETE') {
    // Closes the shop for good (its records are kept, see deleteShop). The owner must type the shop's name to confirm.
    const shop = await getShopById(id);
    if (!shop) return res.status(404).json({ error: 'Shop not found' });
    const typed = String((req.body && req.body.confirm) || '').trim().toLowerCase();
    if (typed !== String(shop.name).trim().toLowerCase()) return res.status(400).json({ error: 'Type the shop name exactly to confirm.' });
    try { await deleteShop(id); } catch (e) {
      console.error('delete shop failed:', e.message);
      if (e.userMessage) return res.status(409).json({ error: e.userMessage });
      return res.status(500).json({ error: 'Could not delete the shop. Nothing was changed. Please try again.' });
    }
    return res.status(200).json({ ok: true, deleted: shop.name });
  }
  const { printMode, listing, ownerEmail, active, verified, resetMachine, rotateKey, newStaffPin, staffPin, prices, retentionMinutes } = req.body || {};

  if (printMode !== undefined) {
    try { return res.status(200).json({ ok: true, printMode: await setPrintMode(id, printMode) }); }
    catch (e) { return res.status(400).json({ error: e.message }); }
  }

  if (listing) {
    try {
      const r = await setShopListing(id, listing);
      if (!r) return res.status(404).json({ error: 'Shop not found' });
      return res.status(200).json({ ok: true, listed: r.listed, city: r.city || null });
    } catch (e) { return res.status(400).json({ error: e.message }); }
  }

  if (verified !== undefined) {
    const r = await setShopVerified(id, !!verified);
    if (!r) return res.status(404).json({ error: 'Shop not found' });
    return res.status(200).json({ ok: true, verified: !!r.verified_at });
  }

  if (ownerEmail) {
    const e = normEmail(ownerEmail);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return res.status(400).json({ error: 'That email does not look right' });
    await linkEmailToShop(e, id);
    return res.status(200).json({ ok: true, ownerEmail: e });
  }

  if (retentionMinutes !== undefined) {
    const m = retentionMinutes === null ? null : Number(retentionMinutes);
    if (m !== null && (!Number.isInteger(m) || m < 5 || m > 1440)) return res.status(400).json({ error: 'Keep files between 5 minutes and 24 hours' });
    const r = await setShopRetention(id, m);
    if (!r) return res.status(404).json({ error: 'Shop not found' });
    return res.status(200).json({ ok: true, retentionMinutes: r.retention_minutes });
  }

  if (prices) {
    let clean;
    // Prices the owner's form does not send (glossy, finishing) keep their current value.
    const cur = await query('SELECT prices FROM shops WHERE id=$1', [id]).then(r => r.rows[0]?.prices || {}).catch(() => ({}));
    try { clean = validatePrices({ ...cur, ...prices }); } catch (e) { return res.status(400).json({ error: e.message }); }
    const r = await setShopPrices(id, clean);
    if (!r) return res.status(404).json({ error: 'Shop not found' });
    return res.status(200).json({ ok: true, prices: r.prices });
  }

  if (newStaffPin || staffPin !== undefined) {
    let chosen;
    if (staffPin !== undefined && staffPin !== '') {
      chosen = String(staffPin).trim();
      const bad = pinProblem(chosen);
      if (bad) return res.status(400).json({ error: bad });
    }
    const r = await setStaffPin(id, chosen);
    if (!r) return res.status(404).json({ error: 'Shop not found' });
    return res.status(200).json({ ok: true, shopCode: r.slug, pin: r.pin });
  }

  if (rotateKey) {
    const shop = await rotateShopKey(id);
    if (!shop) return res.status(404).json({ error: 'Shop not found' });
    return res.status(200).json({ ok: true, shopId: shop.id, apiKey: shop.api_key });
  }

  if (resetMachine) {
    // Frees up this shop's key so the next computer to heartbeat with it
    // (e.g. after a PC replacement) can claim it again.
    await resetShopMachine(id);
    return res.status(200).json({ ok: true, machineReset: true });
  }

  await toggleShop(id, !!active);
  return res.status(200).json({ ok: true });
}

export default api({ PATCH: handler, DELETE: handler }, { auth: 'owner' });
