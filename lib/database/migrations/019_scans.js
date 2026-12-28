// Migration 019: scan at the shop.
// A customer starts a scan on their phone and shows a short code (S + 5 letters/digits) at the counter.
// The shop scans each page into it; the customer sees the pages arrive, pays (online or at the counter)
// and gets a PDF or one JPG per page. Pages and the PDF are deleted within a day.
// - scans: one scan request. token_hash = the customer's secret (only the phone that started it can see it).
// - scan_pages: one scanned image each, in order (n).
// - job_code: once paid, the scan is also written as a finished order in jobs, so shop earnings,
//   payouts and reports count it like a print. That order has no file, so it is never printed.
export default {
  id: '019_scans',
  statements: [
    [`CREATE TABLE IF NOT EXISTS scans (
        code TEXT PRIMARY KEY,
        shop_id TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'waiting',  -- waiting | scanning | done | counter | paid | sent | cancelled
        price INTEGER NOT NULL,                   -- paise per page, fixed when the scan starts
        amount INTEGER,                           -- paise, set at checkout
        format TEXT,                              -- pdf | jpg
        file_name TEXT,
        email TEXT,
        want_whatsapp BOOLEAN NOT NULL DEFAULT FALSE,
        payment_provider TEXT,                    -- razorpay | counter
        razorpay_order_id TEXT,
        razorpay_payment_id TEXT,
        job_code TEXT,
        pdf_url TEXT,
        emailed_at TIMESTAMPTZ,
        consent_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        joined_at TIMESTAMPTZ,
        done_at TIMESTAMPTZ,
        paid_at TIMESTAMPTZ,
        purged_at TIMESTAMPTZ
      )`],
    [`CREATE INDEX IF NOT EXISTS scans_shop_status ON scans (shop_id, status, created_at DESC)`],
    [`CREATE INDEX IF NOT EXISTS scans_rzp ON scans (razorpay_order_id)`],
    [`CREATE TABLE IF NOT EXISTS scan_pages (
        id BIGSERIAL PRIMARY KEY,
        scan_code TEXT NOT NULL REFERENCES scans(code) ON DELETE CASCADE,
        n INTEGER NOT NULL,
        blob_url TEXT NOT NULL,
        width INTEGER, height INTEGER, bytes INTEGER,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`],
    [`CREATE INDEX IF NOT EXISTS scan_pages_scan ON scan_pages (scan_code, n)`],
    [`ALTER TABLE scans ENABLE ROW LEVEL SECURITY`],
    [`ALTER TABLE scan_pages ENABLE ROW LEVEL SECURITY`],
  ],
};
