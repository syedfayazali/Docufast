/** @type {import('next').NextConfig} */
// Script rules, in REPORT-ONLY mode first: nothing is blocked; browsers report what a strict policy
// would block to /api/csp-report. After a week of clean reports it can be switched to enforce.
const CSP_REPORT_ONLY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://checkout.razorpay.com https://cdnjs.cloudflare.com https://esm.sh https://accounts.google.com https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdnjs.cloudflare.com https://accounts.google.com",
  "font-src 'self' data: https://fonts.gstatic.com https://cdnjs.cloudflare.com",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' https://esm.sh https://*.r2.cloudflarestorage.com https://*.supabase.co wss://*.supabase.co https://api.razorpay.com https://lumberjack.razorpay.com https://accounts.google.com https://vercel.com https://*.vercel-storage.com",
  "frame-src 'self' https://api.razorpay.com https://checkout.razorpay.com https://accounts.google.com https://challenges.cloudflare.com",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://api.razorpay.com",
  'report-uri /api/csp-report',
].join('; ');
const securityHeaders = [
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=(self)' },
  { key: 'Content-Security-Policy-Report-Only', value: CSP_REPORT_ONLY },
];
// Only the customer pages (order, track, receipt, privacy) may be shown inside the DocuFast India app,
// so printing feels in-app. Every other page (shop dashboard, owner, rider, admin) stays unframeable.
const APP_ORIGINS = ['https://app.docufastindia.com', 'https://docufast-app.vercel.app']
  .concat((process.env.EMBED_EXTRA_ORIGINS || '').split(/[\s,]+/).filter(Boolean));
const embeddable = [{ key: 'Content-Security-Policy', value: `frame-ancestors 'self' ${APP_ORIGINS.join(' ')}` }];
// Exactly as before the app embedding: X-Frame-Options only. (Do NOT add a CSP frame-ancestors
// here: the DocuFast desktop app shows /admin.html inside its own window and removes only
// X-Frame-Options, so a CSP rule leaves its "Shop & earnings" tab blank.)
const notEmbeddable = [
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
];
const CUSTOMER_PAGES = ['/', '/index.html', '/status.html', '/receipt.html', '/privacy.html'];

module.exports = {
  poweredByHeader: false,
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      { source: '/((?!index\\.html$|status\\.html$|receipt\\.html$|privacy\\.html$).+)', headers: notEmbeddable },
      ...CUSTOMER_PAGES.map(source => ({ source, headers: embeddable })),
      // The desktop app shows this page in its window: never keep an old copy (a cached copy kept
      // the frame rule of an earlier version and left "Shop & earnings" blank).
      { source: '/admin.html', headers: [{ key: 'Cache-Control', value: 'no-store, max-age=0' }] },
      { source: '/admin', headers: [{ key: 'Cache-Control', value: 'no-store, max-age=0' }] },
      // DF Rider shows this page: same rule, so a rider never keeps an old copy after a fix.
      { source: '/rider.html', headers: [{ key: 'Cache-Control', value: 'no-store, max-age=0' }] },
      { source: '/rider', headers: [{ key: 'Cache-Control', value: 'no-store, max-age=0' }] },
    ];
  },
  // Shop invite links: software.docufastindia.com/r/SAIX482 -> the pricing page with the code.
  async redirects() {
    return [{ source: '/r/:code([A-Za-z0-9]{4,12})', destination: 'https://software.docufastindia.com/?ref=:code', permanent: false }];
  },
  async rewrites() {
    return {
      // On the software subdomain the home page is the software landing page.
      beforeFiles: [
        { source: '/', has: [{ type: 'host', value: 'software.docufastindia.com' }], destination: '/software.html' },
        // The print server's public signing key (lib/identity/printKey.js), for Google and the DocuFast app.
        { source: '/.well-known/openid-configuration', destination: '/api/oidc/config' },
        { source: '/.well-known/df-jwks.json', destination: '/api/oidc/jwks' },
      ],
      afterFiles: [
      { source: '/', destination: '/index.html' },
      { source: '/admin', destination: '/admin.html' },
      { source: '/signage', destination: '/signage.html' },
      { source: '/counter', destination: '/counter.html' },
      { source: '/owner', destination: '/owner.html' },
      { source: '/rider', destination: '/rider.html' },
      { source: '/software', destination: '/software.html' },
      ],
    };
  },
};
