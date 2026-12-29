// The DocuFast e-mails kept as Brevo templates (Brevo › Marketing › Templates), so the wording can be
// changed in Brevo without an app update. Each one is also rendered here as a built-in copy, used when
// its Brevo template is not set up (TEMPLATE_IDS below) or Brevo refuses it. Both come from the same
// layout, so they look the same.
//
// What the code sends (params): name, rows [{k, v}], highlight {label, value}, message, message_title,
// button {url, label}, link {url, label}, after, fine, preheader, plus the few fields a template's
// own words use (listed in `vars`). Brevo fills {{ params.x }}; the built-in copy fills the same.
//
// To change the look: edit shell() and run `node scripts/brevo-templates.mjs`, then paste the new
// HTML into each Brevo template (the file names match the template names).

// Self-contained (no imports) so the print site keeps an identical copy in lib/mailTemplates.js.
const BRAND = {
  name: 'DocuFast India', email: 'help@docufastindia.com', whatsapp: '8374968022', hours: 'Mon–Sat, 10:00 AM – 9:00 PM IST',
  address: 'Mahabubnagar, Telangana, India – 509001', udyam: 'UDYAM-TS-05-0067577',
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const C = { navy: '#0A1D4D', gold: '#FFA600', page: '#EEF1F8', ink: '#1B2440', body: '#5B6580', soft: '#8A93AD', line: '#E3E8F4', panel: '#F6F8FD', cream: '#FFF4DB', sub: '#B9C4E6' };
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const TONES = {
  brand: ['#FFA600', '#0A1D4D'], success: ['#D1FAE5', '#065F46'], warning: ['#FEF3C7', '#92400E'],
  danger: ['#FEE2E2', '#991B1B'], info: ['#DBEAFE', '#1E40AF'],
};

// Brevo template ids, filled once each template is made in Brevo. A missing id uses the built-in copy.
// Brevo template IDs (Brevo → Templates, created 29 Dec 2026).
export const TEMPLATE_IDS = {
  signin_code: 1,
  scan_attached: 2,
  scan_link: 3,
  payment_received: 4,
  appointment_booked: 5,
  appointment_rescheduled: 6,
  appointment_cancelled: 7,
  appointment_completed: 8,
  appointment_no_show: 9,
  application_update: 10,
  parcel_booked: 11,
  parcel_received: 12,
  parcel_booked_post: 13,
  parcel_in_transit: 14,
  parcel_out_for_delivery: 15,
  parcel_delivered: 16,
  parcel_not_delivered: 17,
  parcel_returned: 18,
  parcel_cancelled: 19,
  parcel_top_up: 20,
  staff_new_order: 21,
  staff_new_booking: 22,
  staff_whatsapp: 23,
  staff_instagram: 24,
  staff_alert: 25,
};

const PARCEL_FINE = 'DocuFast books your parcel with India Post and is not India Post itself.';
const parcel = (badge, tone, title, line, extra = {}) => ({
  group: 'Parcel', badge, tone, title, subject: `${title} – {{ params.ref }}`, vars: ['ref', 'label', 'receiver', 'pin'],
  lines: [line], fine: PARCEL_FINE, ...extra,
});
const appt = (badge, tone, title, subject, line) => ({ group: 'Appointment', badge, tone, title, subject, vars: ['ref', 'when'], lines: [line] });

export const TEMPLATES = {
  // ---- print system and DF Shop (sent by the print site) ----
  signin_code: { group: 'Account', name: 'Sign-in code', badge: 'Sign in', tone: 'info', title: 'Your sign-in code',
    subject: '{{ params.code }} is your DocuFast sign-in code', preheader: 'Use it within 10 minutes. Never share it with anyone.',
    lines: ['Enter this code in DocuFast to finish signing in. It works for 10 minutes.'],
    codeBox: true, vars: ['code'], noGreeting: true,
    after: "Didn't ask for this? You can ignore this e-mail. Nobody can sign in without the code. DocuFast staff will never ask you for it." },
  scan_attached: { group: 'Scan', name: 'Scan (attached)', badge: 'Scan ready', tone: 'success', title: 'Your scan is attached',
    subject: 'Your scan: {{ params.file_name }}', vars: ['file_name', 'shop', 'what'], noGreeting: true,
    lines: ['Here is the scan you paid for at {{ params.shop }}: {{ params.what }}.'],
    after: 'Keep it safe. We delete our copy within 24 hours. You can also download it again on the scan page today.' },
  scan_link: { group: 'Scan', name: 'Scan (download link)', badge: 'Scan ready', tone: 'success', title: 'Your scan is ready',
    subject: 'Your scan: {{ params.file_name }}', vars: ['file_name', 'shop'], noGreeting: true,
    lines: ['Your scan from {{ params.shop }} is too big to attach, so here is a download link. It works for 24 hours.'],
    after: 'Keep it safe. We delete our copy within 24 hours.' },

  // ---- DocuFast app ----
  payment_received: { group: 'Payment', name: 'Payment received', badge: 'Payment received', tone: 'success', title: 'Thank you, your payment is confirmed',
    subject: 'Payment received – {{ params.total }} for {{ params.service }} ({{ params.ref }})', vars: ['total', 'service', 'ref'],
    lines: ['We have received your payment for {{ params.service }}. Your application is now with our team for review, and we will keep you updated at every step.'],
    fine: 'This e-mail confirms your payment. It is not a tax invoice. Keep it for your records.' },
  appointment_booked: appt('Confirmed', 'success', 'Your appointment is confirmed', 'Appointment confirmed – {{ params.when }} ({{ params.ref }})',
    'Thank you for booking with DocuFast India. Here are your appointment details.'),
  appointment_rescheduled: appt('Rescheduled', 'warning', 'Your appointment has a new time', 'Appointment rescheduled – now {{ params.when }} ({{ params.ref }})',
    'Your appointment has been moved. Please note the new date and time below.'),
  appointment_cancelled: appt('Cancelled', 'danger', 'Your appointment is cancelled', 'Appointment cancelled – {{ params.ref }}',
    'This appointment has been cancelled. You are welcome to book a new time whenever it suits you.'),
  appointment_completed: appt('Completed', 'success', 'Thank you for visiting us', 'Thank you for visiting – {{ params.ref }}',
    'Your appointment is complete. Keep this e-mail as your record of the visit.'),
  appointment_no_show: appt('Missed', 'danger', 'We missed you today', 'We missed you – {{ params.ref }}',
    'We could not meet you at your appointment time, so it has been marked as missed. If you still need help, please book a new time.'),
  application_update: { group: 'Application', name: 'Application update', badge: 'Application update', tone: 'info', title: '{{ params.title }}',
    subject: '{{ params.title }} – {{ params.service }} ({{ params.ref }})', vars: ['title', 'service', 'ref'],
    lines: ['There is a new update on your {{ params.service }} application.'] },
  parcel_booked: { group: 'Parcel', name: 'Parcel booking confirmed', badge: 'Booking confirmed', tone: 'success', title: 'Your parcel booking is confirmed',
    subject: 'Booking confirmed – {{ params.label }} to {{ params.pin }} ({{ params.ref }})', vars: ['label', 'pin', 'ref'],
    lines: ['Thank you, we have received your payment. Please bring your parcel to the DocuFast office, packed and ready. We will weigh it, book it with India Post and send you the tracking number.'],
    after: 'If the parcel weighs more than you declared, we will ask you to pay the difference before we send it.',
    fine: 'DocuFast books your parcel with India Post and is not India Post itself. This e-mail confirms your payment; it is not a tax invoice.' },
  parcel_received: parcel('Received', 'info', 'We have received your parcel', 'We have your parcel to {{ params.receiver }} (PIN {{ params.pin }}) at the DocuFast office. We will weigh it and book it with India Post.'),
  parcel_booked_post: parcel('Booked', 'info', 'Your parcel is booked with India Post', 'Your parcel to {{ params.receiver }} (PIN {{ params.pin }}) is booked with India Post. Use the article number to follow it on the India Post site too.'),
  parcel_in_transit: parcel('In transit', 'info', 'Your parcel is on its way', 'Here is the latest on your {{ params.label }} parcel to {{ params.receiver }} (PIN {{ params.pin }}).'),
  parcel_out_for_delivery: parcel('Out for delivery', 'info', 'Your parcel is out for delivery', 'The postman has your parcel to {{ params.receiver }} (PIN {{ params.pin }}) and will deliver it today.'),
  parcel_delivered: parcel('Delivered', 'success', 'Your parcel has been delivered', 'India Post has delivered your parcel to {{ params.receiver }} (PIN {{ params.pin }}). Thank you for sending with DocuFast.'),
  parcel_not_delivered: parcel('Not delivered', 'danger', 'Delivery was not completed', 'India Post could not deliver your parcel to {{ params.receiver }} (PIN {{ params.pin }}). They will try again, or the receiver can collect it from the post office.'),
  parcel_returned: parcel('Returned', 'danger', 'Your parcel is being returned', 'India Post is returning your parcel to {{ params.receiver }}. We will call you when it reaches the DocuFast office.'),
  parcel_cancelled: parcel('Cancelled', 'danger', 'Your booking is cancelled', 'Your booking to {{ params.receiver }} (PIN {{ params.pin }}) is cancelled. If you paid, the refund goes back to your payment method in 5–7 working days.'),
  parcel_top_up: parcel('Top-up due', 'warning', 'Please pay the extra postage', 'Your parcel to {{ params.receiver }} weighs more than you declared, so the postage is higher. Please pay the difference and we will send it the same day.'),

  // ---- staff (to the office address) ----
  staff_new_order: { group: 'Staff', name: 'Staff: new paid order', staff: true, badge: 'New order', tone: 'brand', title: '{{ params.amount }} received',
    subject: 'New paid order – {{ params.amount }} · {{ params.service }} ({{ params.ref }})', vars: ['amount', 'service', 'ref', 'customer'],
    lines: ['{{ params.customer }} has paid for {{ params.service }}. The application has moved to Under Review.'] },
  staff_new_booking: { group: 'Staff', name: 'Staff: new delivery booking', staff: true, badge: 'New booking', tone: 'brand', title: '{{ params.amount }} delivery booking',
    subject: 'New delivery booking – {{ params.amount }} · {{ params.ref }}', vars: ['amount', 'ref', 'sender', 'label', 'pin'],
    lines: ['{{ params.sender }} booked {{ params.label }} to PIN {{ params.pin }}. The customer will bring the parcel to the office.'] },
  staff_whatsapp: { group: 'Staff', name: 'Staff: WhatsApp please contact', staff: true, badge: 'WhatsApp', tone: 'brand', title: 'A customer asked to talk to the team',
    subject: 'WhatsApp: please contact {{ params.who }} (+{{ params.phone }})', vars: ['who', 'phone'],
    lines: ['{{ params.who }} (+{{ params.phone }}) asked to talk to a person. Reply from the DocuFast WhatsApp number in Admin › WhatsApp chats (the bot goes quiet while you chat).'] },
  staff_instagram: { group: 'Staff', name: 'Staff: Instagram please reply', staff: true, badge: 'Instagram', tone: 'brand', title: 'A customer asked to talk to the team',
    subject: 'Instagram: please reply to {{ params.who }}', vars: ['who'],
    lines: ['Please reply to {{ params.who }} in the DocuFast India Instagram inbox.'] },
  staff_alert: { group: 'Staff', name: 'Staff: daily check', staff: true, badge: 'Daily check', tone: 'danger', title: '{{ params.subject }}',
    subject: '{{ params.subject }}', vars: ['subject'], lines: [] },
};
for (const [k, t] of Object.entries(TEMPLATES)) if (!t.name) t.name = `${t.group}: ${t.badge.toLowerCase()}`;

// ---------- rendering ----------
// mode 'brevo': Brevo template tags ({{ params.x }}, {% if %}, {% for %}). mode 'local': filled with values.
const p = (s, style = '') => `<p style="margin:0 0 14px;font-family:${FONT};font-size:15px;line-height:1.6;color:${C.body};${style}">${s}</p>`;

function blocks(t) {
  // Every optional block, written once as a Brevo template fragment.
  const nl = (v) => `{{ ${v} }}`;
  return {
    greeting: t.noGreeting || t.staff ? '' : `{% if params.name %}${p(`Hi ${nl('params.name')},`, `color:${C.ink};`)}{% endif %}`,
    code: t.codeBox ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 18px;"><tr><td align="center" bgcolor="${C.cream}" style="background-color:${C.cream};border:2px dashed ${C.gold};border-radius:14px;padding:18px 12px;">
<div style="font-family:${FONT};font-size:12px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:${C.body};">Code</div>
<div style="font-family:'SFMono-Regular',Consolas,'Courier New',monospace;font-size:40px;line-height:1.2;font-weight:800;letter-spacing:10px;color:${C.navy};padding-top:6px;">${nl('params.code')}</div></td></tr></table>` : '',
    highlight: `{% if params.highlight %}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 18px;"><tr><td align="center" bgcolor="${C.cream}" style="background-color:${C.cream};border:2px dashed ${C.gold};border-radius:14px;padding:16px 12px;">
<div style="font-family:${FONT};font-size:12px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:${C.body};">${nl('params.highlight.label')}</div>
<div style="font-family:'SFMono-Regular',Consolas,'Courier New',monospace;font-size:26px;line-height:1.3;font-weight:800;letter-spacing:2px;color:${C.navy};padding-top:6px;word-break:break-all;">${nl('params.highlight.value')}</div></td></tr></table>{% endif %}`,
    rows: `{% if params.rows %}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.panel}" style="background-color:${C.panel};border:1px solid ${C.line};border-radius:12px;margin:4px 0 18px;">
{% for r in params.rows %}<tr><td valign="top" style="padding:11px 16px;border-bottom:1px solid ${C.line};font-family:${FONT};font-size:13px;color:${C.soft};width:38%;">${nl('r.k')}</td><td valign="top" style="padding:11px 16px;border-bottom:1px solid ${C.line};font-family:${FONT};font-size:14px;font-weight:600;color:${C.ink};">${nl('r.v')}</td></tr>{% endfor %}
</table>{% endif %}`,
    message: `{% if params.message %}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 18px;"><tr><td bgcolor="${C.panel}" style="background-color:${C.panel};border-radius:12px;padding:14px 16px;font-family:${FONT};">
<div style="font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:${C.navy};padding-bottom:6px;">{% if params.message_title %}${nl('params.message_title')}{% else %}Note from our team{% endif %}</div>
<div style="font-size:15px;line-height:1.6;color:${C.ink};white-space:pre-line;">${nl('params.message')}</div></td></tr></table>{% endif %}`,
    button: `{% if params.button %}<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 18px;"><tr><td align="center" bgcolor="${C.gold}" style="border-radius:10px;background-color:${C.gold};">
<a href="${nl('params.button.url')}" target="_blank" style="display:inline-block;padding:13px 22px;font-family:${FONT};font-size:15px;font-weight:800;color:${C.navy};text-decoration:none;border-radius:10px;">${nl('params.button.label')}</a></td></tr></table>{% endif %}`,
    link: `{% if params.link %}${p(`${nl('params.link.label')}: <a href="${nl('params.link.url')}" target="_blank" style="color:${C.navy};font-weight:600;word-break:break-all;">${nl('params.link.url')}</a>`, 'font-size:14px;')}{% endif %}`,
    after: `${t.after ? p(esc(t.after), 'font-size:14px;') : ''}{% if params.after %}${p(nl('params.after'), 'font-size:14px;white-space:pre-line;')}{% endif %}`,
    fine: `${t.fine ? `<p style="margin:0 0 8px;font-family:${FONT};font-size:12px;line-height:1.6;color:${C.soft};">${esc(t.fine)}</p>` : ''}{% if params.fine %}<p style="margin:0;font-family:${FONT};font-size:12px;line-height:1.6;color:${C.soft};">${nl('params.fine')}</p>{% endif %}`,
  };
}

function footer(staff) {
  if (staff) return `<tr><td style="padding:18px 32px 24px;border-top:1px solid ${C.line};font-family:${FONT};font-size:12px;line-height:1.6;color:${C.soft};">Sent to the DocuFast team by the DocuFast India app. Customers do not see this e-mail.</td></tr>`;
  const ph = String(process.env.SUPPORT_PHONE || BRAND.whatsapp).replace(/\D/g, '').slice(-10);
  return `<tr><td style="padding:22px 32px;border-top:1px solid ${C.line};font-family:${FONT};font-size:13px;line-height:1.7;color:${C.body};">
<strong style="color:${C.ink};">Need help?</strong> E-mail <a href="mailto:${BRAND.email}" style="color:${C.navy};font-weight:600;">${BRAND.email}</a>
or WhatsApp <a href="https://wa.me/91${ph}" style="color:${C.navy};font-weight:600;">+91 ${ph.slice(0, 5)} ${ph.slice(5)}</a><br><span style="color:${C.soft};">${BRAND.hours}</span></td></tr>
<tr><td bgcolor="${C.panel}" style="background-color:${C.panel};padding:18px 32px 22px;font-family:${FONT};font-size:11px;line-height:1.7;color:${C.soft};">
${BRAND.name} &middot; ${BRAND.address}<br>Udyam Reg. No. ${BRAND.udyam}<br>
${BRAND.name} is a private assistance service, not a government office.<br>
A service e-mail about your DocuFast order or account, not marketing.</td></tr>`;
}

// The template as Brevo keeps it.
export function templateHtml(key) {
  const t = TEMPLATES[key];
  const [bg, fg] = TONES[t.tone] || TONES.brand;
  const b = blocks(t);
  const lines = (t.lines || []).map((l) => p(l)).join('');
  const pre = t.preheader || '{% if params.preheader %}{{ params.preheader }}{% endif %}';
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light only"><title>${t.title}</title></head>
<body style="margin:0;padding:0;background-color:${C.page};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${C.page};font-size:1px;line-height:1px;">${pre}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.page}" style="background-color:${C.page};">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;border-radius:16px;overflow:hidden;background-color:#ffffff;border:1px solid ${C.line};">
<tr><td bgcolor="${C.navy}" style="background-color:${C.navy};padding:20px 28px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="font-family:${FONT};font-size:20px;font-weight:800;color:#ffffff;">DocuFast <span style="color:${C.gold};">India</span></td>
<td align="right" style="font-family:${FONT};font-size:12px;color:${C.sub};">${t.staff ? 'Team alert' : 'Documents made easy'}</td></tr></table></td></tr>
<tr><td height="4" bgcolor="${C.gold}" style="background-color:${C.gold};font-size:0;line-height:0;">&nbsp;</td></tr>
<tr><td style="padding:28px 28px 14px 28px;">
<span style="display:inline-block;background-color:${bg};color:${fg};font-family:${FONT};font-size:12px;font-weight:700;padding:4px 10px;border-radius:99px;">${t.badge}</span>
<div style="font-family:${FONT};font-size:24px;line-height:1.25;font-weight:800;color:${C.ink};padding:14px 0 16px;">${t.title}</div>
${b.greeting}${lines}{% if params.lines %}{% for l in params.lines %}${p('{{ l }}', 'white-space:pre-line;')}{% endfor %}{% endif %}${b.code}${b.highlight}${b.rows}${b.message}${b.button}${b.link}${b.after}${b.fine}
</td></tr>
${footer(t.staff)}
</table></td></tr></table>
</body></html>`;
}

// A tiny filler for the same tags, so the built-in copy (no Brevo template) is the same e-mail.
// Handles exactly what templateHtml writes: {{ a.b }}, {% if a.b %}…{% else %}…{% endif %}, {% for x in a.b %}…{% endfor %}.
export function fill(src, params) {
  const get = (path, scope) => path.trim().split('.').reduce((o, k) => (o == null ? undefined : o[k]), scope);
  const truthy = (v) => (Array.isArray(v) ? v.length > 0 : !!(v && String(v).trim && String(v).trim() !== '') || (v && typeof v === 'object'));
  const run = (s, scope) => {
    // loops first (no nesting in our templates), then conditions, then values
    s = s.replace(/\{% for (\w+) in ([\w.]+) %\}([\s\S]*?)\{% endfor %\}/g, (_, v, path, body) =>
      (get(path, scope) || []).map((item) => run(body, { ...scope, [v]: item })).join(''));
    let prev;
    do {
      prev = s;
      s = s.replace(/\{% if ([\w.]+) %\}((?:(?!\{% if )[\s\S])*?)\{% endif %\}/, (_, path, body) => {
        const [yes, no = ''] = body.split('{% else %}');
        return truthy(get(path, scope)) ? yes : no;
      });
    } while (s !== prev);
    return s.replace(/\{\{ ?([\w.]+) ?\}\}/g, (_, path) => esc(get(path, scope) ?? '').replace(/\n/g, '<br>'));
  };
  return run(src, { params });
}

// The subject line, filled.
export const subjectFor = (key, params) => fill(TEMPLATES[key].subject, params).replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
// The built-in copy: { html, text }.
export function localMail(key, params) {
  const html = fill(templateHtml(key), params);
  const text = html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<div style="display:none[\s\S]*?<\/div>/, '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|table)>/gi, '\n').replace(/<\/td>/gi, '  ').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;|&zwnj;/g, ' ').replace(/&middot;/g, '·').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { html, text };
}

// From the options the app already builds for layout(): the params a template uses.
export function paramsFrom(o = {}, vars = {}) {
  const first = (n) => { const s = String(n || '').trim().split(/\s+/)[0] || ''; return s ? s.charAt(0).toUpperCase() + s.slice(1) : ''; };
  const okUrl = (u) => /^https?:\/\//i.test(String(u || '').trim());
  const rows = (o.rows || []).filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '').map(([k, v]) => ({ k: String(k), v: String(v) }));
  return {
    ...vars,
    name: o.name ? first(o.name) : '',
    preheader: o.preheader || '',
    rows,
    highlight: o.highlight?.value ? { label: String(o.highlight.label || ''), value: String(o.highlight.value) } : null,
    message: o.message || '', message_title: o.messageTitle || '',
    button: o.button && okUrl(o.button.url) ? { url: o.button.url, label: o.button.label || 'Open' } : null,
    link: o.link && okUrl(o.link.url) ? { url: o.link.url, label: o.link.label || 'Link' } : null,
    after: o.after || '', fine: o.fine || '', lines: o.extraLines || [],
  };
}
