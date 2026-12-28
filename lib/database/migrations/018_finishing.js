// Migration 018: finishing (spiral binding and lamination).
// The shop's prices live in shops.prices: spiral (paise per book), laminate (paise per sheet),
// spiralMaxSheets (most sheets in one book), finishMinutes (extra time shown to customers).
// - jobs.finish_spiral_books / finish_laminate_sheets: what the customer ordered and paid for.
// - jobs.finish_amount: the finishing part of jobs.amount (paise), for the shop's reports.
// - jobs.finished_at: the shop pressed "Ready" after binding/laminating. Until then a printed
//   order with finishing is "To finish" and is not handed over or announced as ready.
export default {
  id: '018_finishing',
  statements: [
    [`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS finish_spiral_books INTEGER`],
    [`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS finish_laminate_sheets INTEGER`],
    [`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS finish_amount INTEGER`],
    [`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS finished_at TIMESTAMPTZ`],
  ],
};
