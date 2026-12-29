// The payment receipt a WhatsApp customer gets in the chat when their print order is paid.
// Same layout as the bot's "Print order" message (one line per fact), so the two read alike.
// Plain text only (no imports), so it can be tested on its own.

const rupees = (paise) => `₹${(Math.round(Number(paise) || 0) / 100).toFixed(2).replace(/\.00$/, '')}`;

function when(d) {
  const t = new Date(d || Date.now());
  return t.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\bam\b/, 'AM').replace(/\bpm\b/, 'PM');
}

const PAPERS = { glossy: 'glossy photo paper', bond: 'bond paper', legal: 'Legal size', a3: 'A3 size' };
const look = (j) => `${j.color_mode === 'color' ? 'Colour' : 'Black & white'}, ${j.paper === 'glossy' ? 'glossy photo paper' : (j.duplex || j.layout?.handPart ? 'both sides' : 'one side') + (PAPERS[j.paper] ? ', ' + PAPERS[j.paper] : '')}${j.layout?.handPart ? ` (${j.layout.handPart === 'front' ? 'front' : 'back'} sides)` : ''}`;
const pagesCopies = (j) => {
  const p = Number(j.pages) || 1, c = Number(j.copies) || 1;
  return `${p} page${p > 1 ? 's' : ''} × ${c} cop${c > 1 ? 'ies' : 'y'}`;
};

/** jobs: every file of the order (rows of jobs). fee: delivery fee in paise (0 = collect).
 *  counter: paid at the shop's counter ('release': printing now, 'collected': handed over). */
export function receiptText({ jobs, shop, fee = 0, paidAt = null, counter = null }) {
  jobs = jobs || [];
  const files = jobs.reduce((t, j) => t + (Number(j.amount) || 0), 0);
  const total = files + (fee > 0 && !counter ? fee : 0);
  const pay = jobs.map((j) => j.razorpay_payment_id).find((x) => x && /^pay_/.test(x));
  let what;
  if (jobs.length === 1) {
    what = [`📄 ${pagesCopies(jobs[0])}`, `🎨 ${look(jobs[0])}`];
  } else {
    const pages = jobs.reduce((t, j) => t + (Number(j.pages) || 0), 0);
    const list = jobs.slice(0, 6).map((j) => `• ${String(j.filename || 'file').slice(0, 30)}: ${pagesCopies(j)} · ${look(j)} · ${rupees(j.amount)}`);
    if (jobs.length > 6) list.push(`• and ${jobs.length - 6} more file${jobs.length - 6 > 1 ? 's' : ''}`);
    what = [`📄 ${jobs.length} files, ${pages} pages in all`, ...list];
  }
  const where = fee > 0 && !counter ? `🏪 Printed at: *${shop || 'the shop'}*` : `🏪 ${counter === 'collected' ? 'Collected at' : 'Collect at'}: *${shop || 'the shop'}*`;
  return [
    `🧾 *Print order ${jobs[0]?.code || '-'}*`,
    '',
    ...what,
    where,
    ...(fee > 0 && !counter ? [`🛵 Home delivery: ${rupees(fee)}`] : []),
    counter ? `💰 Paid at the counter: *${rupees(total)}*` : `💰 Paid online: *${rupees(total)}*`,
    `🕒 ${when(paidAt)}`,
    ...(pay && !counter ? [`🔖 Payment ID: ${pay}`] : []),
    '',
    counter === 'collected' ? 'Thank you for collecting your prints.'
      : counter ? `Your file prints now. Show the code *${jobs[0]?.code || ''}* at the counter.`
      : fee > 0 ? 'Your file has gone to the shop\'s printer. A rider brings it to you.'
      : 'Your file has gone to the shop\'s printer. We will message you when it is ready.',
    '_This is a payment receipt, not a tax invoice._',
  ].join('\n');
}
