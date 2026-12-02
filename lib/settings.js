// Every setting the server reads from the environment, in one place.
// Read at call time (not at import), so Vercel's runtime values are always used.
const env = (k) => process.env[k];
const isProduction = () => env('NODE_ENV') === 'production';

export const settings = {
  isProduction,
  // Fake "test" payments: always allowed in development; in production only with ALLOW_MOCK_PAYMENTS=1.
  mockPaymentsAllowed: () => !isProduction() || env('ALLOW_MOCK_PAYMENTS') === '1',
  // Automated tests only: folder whose files stand in for uploads (ignored in production).
  testFilesDir: () => (isProduction() ? null : env('DF_TEST_FILES') || null),

  // Database. USE_SUPABASE=1 switches to SUPABASE_DB_URL; removing it switches straight back.
  databaseUrl: () => (env('USE_SUPABASE') === '1' && env('SUPABASE_DB_URL')) ? env('SUPABASE_DB_URL') : (env('DATABASE_URL') || env('POSTGRES_URL')),
  databaseSsl: () => env('DATABASE_SSL') !== '0',

  // Sign-in secrets
  ownerKey: () => env('OWNER_KEY'),
  sessionSecret: () => env('SESSION_SECRET'),
  legacyAgentKey: () => env('AGENT_KEY'),
  fileLinkSecret: () => env('FILE_LINK_SECRET'),
  cronSecret: () => env('CRON_SECRET'),
  googleClientId: () => env('GOOGLE_CLIENT_ID'),

  // Payments
  razorpayKeyId: () => env('RAZORPAY_KEY_ID'),
  razorpayKeySecret: () => env('RAZORPAY_KEY_SECRET'),
  razorpayWebhookSecret: () => env('RAZORPAY_WEBHOOK_SECRET'),

  // Email
  brevoApiKey: () => env('BREVO_API_KEY'),
  resendApiKey: () => env('RESEND_API_KEY'),
  mailFrom: () => env('MAIL_FROM'),
  mailFromEmail: () => env('MAIL_FROM_EMAIL'),
  mailFromName: () => env('MAIL_FROM_NAME'),
  alertEmail: () => env('ALERT_EMAIL'),

  // Live updates (Supabase Realtime) and file storage
  supabaseUrl: () => env('SUPABASE_URL'),
  supabaseAnonKey: () => env('SUPABASE_ANON_KEY'),
  privateBlobToken: () => env('PRIVATE_BLOB_READ_WRITE_TOKEN'),

  // Misc
  baseUrl: () => env('BASE_URL'),
  leanPoll: () => env('LEAN_POLL') === '1',
  supportWhatsapp: () => env('SUPPORT_WHATSAPP'),
};
