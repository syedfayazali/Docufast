// Migration 028: manual rider jobs from the DocuFast customer app's admin (counter bills sent by doorstep
// delivery, and application orders: deliver documents to the customer or collect them). They go straight to
// the chosen rider (no offer), carry no delivery fee and no map point, and the rider confirms pick-up and
// hand-over by scanning the label's barcode (scan_code) instead of the customer's 4-digit code.
export default {
  id: '028_manual_jobs',
  statements: [
    [`ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'print'`],   // print | manual
    [`ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS kind TEXT`],            // bill_delivery | app_delivery | app_collect
    [`ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS ext_ref TEXT`],         // the app's bill no. (DF-0143) or application reference
    [`ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS scan_code TEXT`],       // the barcode on the label (docket no. or reference)
    [`ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS collect_amount INTEGER`],   // rupees to collect in cash at the door (bills)
    [`ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS manual_pay INTEGER`],   // paise: the fixed pay for this manual job
    [`ALTER TABLE deliveries ALTER COLUMN lat DROP NOT NULL`],
    [`ALTER TABLE deliveries ALTER COLUMN lng DROP NOT NULL`],
    [`CREATE INDEX IF NOT EXISTS deliveries_manual_ref ON deliveries (ext_ref) WHERE source = 'manual'`],
  ],
};
