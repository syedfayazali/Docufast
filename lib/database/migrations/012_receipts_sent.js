// Migration 012: one payment receipt per WhatsApp print order.
// A row is written before the receipt is sent; if it already exists the receipt is not sent again
// (a payment webhook and the payment page can both report the same payment).
export default {
  id: '012_receipts_sent',
  statements: [
    [`CREATE TABLE IF NOT EXISTS receipts_sent (order_ref TEXT PRIMARY KEY, kind TEXT, sent_at TIMESTAMPTZ NOT NULL DEFAULT now())`],
    [`ALTER TABLE receipts_sent ENABLE ROW LEVEL SECURITY`],
  ],
};
