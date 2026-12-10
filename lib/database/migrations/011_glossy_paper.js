// Migration 011: glossy photo paper.
// - jobs.paper: NULL = normal paper, 'glossy' = glossy photo paper (the customer chose it and paid its price).
// - jobs.paper_ready_at: the shop pressed "Glossy paper loaded" (orders for a shop without a glossy
//   photo printer wait for this, so they never print on plain paper).
// The shop's glossy price lives in shops.prices.glossy (paise per page; unset = not offered).
export default {
  id: '011_glossy_paper',
  statements: [
    [`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS paper TEXT`],
    [`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS paper_ready_at TIMESTAMPTZ`],
  ],
};
