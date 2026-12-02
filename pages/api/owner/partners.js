import { isOwner } from '@/lib/auth';
import { getPartnerReport, setPartner, recordPayout } from '@/lib/ledger/payouts';

// Owner-only: weekly shop payouts (who is owed what, rates, and recording a UPI payment).
export default async function handler(req, res) {
  if (!isOwner(req)) return res.status(401).json({ error: 'Unauthorized' });
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'GET') {
      const r = await getPartnerReport();
      if (req.query.format === 'csv') {
        const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
        const inr = p => (p / 100).toFixed(2);
        const lines = ['Date,Shop,Amount (INR),UTR,Paid to UPI,Note'];
        r.payouts.forEach(p => lines.push([q(new Date(p.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })), q(p.shop_name), inr(p.amount), q(p.utr), q(p.upi), q(p.note)].join(',')));
        lines.push('', 'Shop,Payouts on,UPI ID,Orders,Customers paid (INR),Gateway fees (INR),DocuFast commission (INR),Shop earned (INR),Paid out (INR),Due now (INR)');
        r.shops.forEach(s => lines.push([q(s.name), s.payoutsOn ? 'yes' : 'no', q(s.upi), s.total.orders, inr(s.total.gross), inr(s.total.fees), inr(s.total.comm), inr(s.earned), inr(s.paidOut), inr(s.due)].join(',')));
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="docufast-shop-payouts.csv"');
        return res.status(200).send(lines.join('\n'));
      }
      return res.status(200).json(r);
    }
    if (req.method === 'PATCH') { await setPartner(req.body?.shopId, req.body || {}); return res.status(200).json({ ok: true }); }
    if (req.method === 'POST') { await recordPayout(req.body?.shopId, req.body?.amount, req.body?.note, req.body?.utr); return res.status(200).json({ ok: true }); }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) { return res.status(400).json({ error: e.message }); }
}
