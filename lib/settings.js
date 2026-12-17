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
  // Emergency switch: OWNER_SIGNIN_CODE_OFF=1 skips the emailed owner sign-in code (e.g. if email is down).
  ownerSigninCodeOff: () => env('OWNER_SIGNIN_CODE_OFF') === '1',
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

  // Push alerts to the DF Shop / DF Rider apps (Firebase Cloud Messaging). The server signs in to
  // Google with Vercel's own OIDC token (no key file anywhere); these values are not secrets.
  firebaseProjectId: () => env('FIREBASE_PROJECT_ID'),
  gcpProjectNumber: () => env('GCP_PROJECT_NUMBER'),
  gcpPoolId: () => env('GCP_WORKLOAD_IDENTITY_POOL_ID'),
  gcpProviderId: () => env('GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID'),
  gcpServiceAccount: () => env('GCP_SERVICE_ACCOUNT_EMAIL'),
  // The apps' Firebase client key (public by design: it ships inside every app). Set in Vercel by the owner.
  firebaseAndroidApiKey: () => env('FIREBASE_ANDROID_API_KEY'),
  // The DocuFast customer app: it sends alerts to customers about their print orders.
  customerAppUrl: () => (env('CUSTOMER_APP_URL') || 'https://app.docufastindia.com').replace(/\/$/, ''),
  // Automated tests only: pushes are written to this file instead of sent.
  testPushFile: () => (isProduction() ? null : env('DF_TEST_PUSH_FILE') || null),
  // Automated tests only: Google sign-in accepts "test:<email>" instead of a real Google token.
  testGoogle: () => !isProduction() && env('DF_TEST_GOOGLE') === '1',

  // Misc
  baseUrl: () => env('BASE_URL'),
  leanPoll: () => env('LEAN_POLL') === '1',
  supportWhatsapp: () => env('SUPPORT_WHATSAPP'),
};
