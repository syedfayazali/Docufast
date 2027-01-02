import { listDeliveries, assignDelivery, cancelDelivery } from '@/lib/delivery/deliveries';
import { customerDeliveryAlert } from '@/lib/notify/customer';
import { run } from '@/lib/core/db';
import { listExecutives, addExecutive, setExecutiveActive, setRiderShare, recordRiderPayout, setRiderChecked } from '@/lib/delivery/riders';
import { api } from '@/lib/api';
import { createManualJob, cancelManualJob } from '@/lib/delivery/manual';

// DocuFast team: delivery executives and the delivery board.
async function handler(req, res) {
  if (req.method === 'GET') {
    const [deliveries, executives] = await Promise.all([listDeliveries(), listExecutives()]);
    return res.status(200).json({ deliveries, executives });
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const b = req.body || {};
  try {
    if (b.action === 'addExecutive') {
      await addExecutive(b);
      return res.status(200).json({ ok: true });
    }
    // Manual jobs from the DocuFast customer app's admin (bills by doorstep delivery, application orders)
    if (b.action === 'manualJob') return res.status(200).json({ ok: true, ...(await createManualJob(b)) });
    if (b.action === 'manualCancel') return res.status(200).json({ ok: true, cancelled: await cancelManualJob(b.ref) });
    if (b.action === 'setExecutive') return res.status((await setExecutiveActive(b.id, b.active)) ? 200 : 404).json({ ok: true });
    if (b.action === 'assign') {
      if (!(await assignDelivery(b.id, b.executiveId))) return res.status(409).json({ error: 'Could not assign. It may already be picked up or delivered.' });
      return res.status(200).json({ ok: true });
    }
    if (b.action === 'sendCode') {
      // Send the customer their delivery update again, with the delivery code (WhatsApp or app).
      const { rows } = await run(`SELECT job_code FROM deliveries WHERE id=$1 AND status IN ('assigned','picked_up')`, [b.id]);
      if (!rows[0]) return res.status(409).json({ error: 'The code can be sent once a rider is assigned and until it is delivered.' });
      await customerDeliveryAlert(rows[0].job_code);
      return res.status(200).json({ ok: true });
    }
    if (b.action === 'checked') return res.status((await setRiderChecked(b.id, b.on !== false)) ? 200 : 404).json({ ok: true });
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

export default api({ ANY: handler }, { auth: 'owner' });
