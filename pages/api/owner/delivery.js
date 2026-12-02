import { isOwner, pinProblem } from '@/lib/auth';
import { listDeliveries, assignDelivery, cancelDelivery } from '@/lib/delivery/deliveries';
import { listExecutives, addExecutive, setExecutiveActive, setRiderShare, recordRiderPayout } from '@/lib/delivery/riders';

// DocuFast team: delivery executives and the delivery board.
export default async function handler(req, res) {
  if (!isOwner(req)) return res.status(401).json({ error: 'Unauthorized' });
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET') {
    const [deliveries, executives] = await Promise.all([listDeliveries(), listExecutives()]);
    return res.status(200).json({ deliveries, executives });
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const b = req.body || {};
  try {
    if (b.action === 'addExecutive') {
      const bad = pinProblem(b.pin);
      if (bad) return res.status(400).json({ error: bad });
      await addExecutive(b);
      return res.status(200).json({ ok: true });
    }
    if (b.action === 'setExecutive') return res.status((await setExecutiveActive(b.id, b.active)) ? 200 : 404).json({ ok: true });
    if (b.action === 'assign') {
      if (!(await assignDelivery(b.id, b.executiveId))) return res.status(409).json({ error: 'Could not assign. It may already be picked up or delivered.' });
      return res.status(200).json({ ok: true });
    }
    if (b.action === 'share') { await setRiderShare(b.id, b.pct); return res.status(200).json({ ok: true }); }
    if (b.action === 'payout') { await recordRiderPayout(b.id, b.amount, b.utr); return res.status(200).json({ ok: true }); }
    if (b.action === 'cancel') {
      if (!(await cancelDelivery(b.id, b.note))) return res.status(409).json({ error: 'Could not cancel.' });
      return res.status(200).json({ ok: true, note: 'Refund the delivery fee from Razorpay if the customer paid.' });
    }
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  return res.status(400).json({ error: 'Unknown action' });
}
