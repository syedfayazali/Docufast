// The test alerts (marked TEST) sent from the owner push test and the server-side test for one account.
import { CH } from '@/lib/notify/push';

export const SAMPLES = {
  1: { kind: 'shop', channel: CH.orders, title: 'TEST · New order · ₹24', body: '2 files to print · TEST01 · Delivery' },
  2: { kind: 'shop', channel: CH.problems, title: "TEST · Couldn't print TEST01", body: 'Paper jam. Fix the printer and press Retry in Orders.' },
  3: { kind: 'shop', channel: CH.orders, title: 'DocuFast test alert', body: 'Push alerts work on this phone.' },
  4: { kind: 'shop', channel: CH.done, title: 'TEST · Printed TEST01', body: 'resume.pdf' },
  5: { kind: 'shop', channel: CH.problems, title: "TEST · Couldn't print TEST01", body: 'Out of paper. It will be tried again; you can also press Retry in Orders.' },
  6: { kind: 'shop', channel: CH.attention, title: 'TEST · Phone printing stopped', body: 'Open DF Shop and sign in again to keep printing orders.' },
  11: { kind: 'shop', channel: CH.counter, title: 'TEST · Pay-at-counter order · ₹18', body: '1 file · TEST01. When the customer comes, collect ₹18 and press Print in Orders.' },
  12: { kind: 'shop', channel: CH.needs, title: 'TEST · Printer needs attention', body: 'HP Laser reports a problem: check paper, jams and toner. New orders are paused until it is ready.' },
  13: { kind: 'shop', channel: CH.needs, title: 'TEST · 2 paid orders not printed for 10+ minutes', body: 'Orders are still waiting. Check the printer and paper, then look at Orders.' },
  // 8 rings like a real offer (until Accept / Reject, max 90 s); 10 stops it as if another rider took it
  8: { kind: 'rider', dataOnly: true, ttl: 90, data: { type: 'offer', id: 'test', code: 'TEST' + Date.now().toString(36).slice(-4).toUpperCase(),
       title: 'TEST · New delivery · ₹32 for you', body: 'Pick up at DocuFast India, BK Reddy Colony · 2.4 km. First to accept gets it.' } },
  9: { kind: 'rider', channel: CH.offers, title: 'TEST · New delivery near you', body: 'Open DF Rider to accept it.' },
};
