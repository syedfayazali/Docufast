// The payment receipt a WhatsApp customer gets in the chat when their print order is paid online.
// Plain text only (no imports), so it can be tested on its own.

const rupees = (paise) => `₹${(Math.round(Number(paise) || 0) / 100).toFixed(2).replace(/\.00$/, '')}`;

function when(d) {
  const t = new Date(d || Date.now());
  return t.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\bam\b/, 'AM').replace(/\bpm\b/, 'PM');
}

function line(j) {
  const pages = Number(j.pages) || 1, copies = Number(j.copies) || 1;
  const look = [j.color_mode === 'color' ? 'Colour' : 'B&W', j.paper === 'glossy' ? 'glossy paper' : j.duplex ? 'both sides' : 'one side'].join(' · ');
  return `• ${String(j.filename || 'file').slice(0, 40)}: ${pages} page${pages > 1 ? 's' : ''} × ${copies} · ${look} · ${rupees(j.amount)}`;
}

/** jobs: every file of the order (rows of jobs). fee: delivery fee in paise (0 = collect).
 *  counter: paid in cash/UPI at the shop's counter ('release': printing now, 'collected': handed over). */
export function receiptText({ jobs, shop, fee = 0, paidAt = null, counter = null }) {
  const list = (jobs || []).slice(0, 6).map(line);
  const more = (jobs || []).length - list.length;
  if (more > 0) list.push(`• and ${more} more file${more > 1 ? 's' : ''}`);
  const files = (jobs || []).reduce((t, j) => t + (Number(j.amount) || 0), 0);
  const pay = (jobs || []).map((j) => j.razorpay_payment_id).find((x) => x && /^pay_/.test(x));
  return [
    `🧾 Order *${jobs?.[0]?.code || '-'}*${jobs?.length > 1 ? ` (${jobs.length} files)` : ''}`,
    `📅 ${when(paidAt)}`,
    ...list,
    `🏪 ${fee > 0 ? 'Printed at' : 'Collect at'}: ${shop || 'the shop'}`,
    ...(fee > 0 ? [`🛵 Home delivery: ${rupees(fee)}`] : []),
    counter ? `💰 *Paid at the counter: ${rupees(files)}*` : `💰 *Paid online: ${rupees(files + (fee > 0 ? fee : 0))}*`,
    ...(pay && !counter ? [`Payment ID: ${pay}`] : []),
    '',
    counter === 'collected' ? 'Thank you for collecting your prints.'
      : counter ? 'Your files are printing now. Collect them at the counter.'
      : fee > 0 ? 'Your files have gone to the shop\'s printer. A rider brings them to you.' : 'Your files have gone to the shop\'s printer. We will message you when they are ready.',
    '_This is a payment receipt, not a tax invoice._',
  ].join('\n');
}
