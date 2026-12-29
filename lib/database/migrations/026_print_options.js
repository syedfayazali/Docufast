// Migration 026: print additions (Dec 2026).
// - jobs.layout: what the server did to the customer's PDF before printing, for the shop and the customer:
//   { nup, selected, ofPages, fitted, booklet, colourPart: 'bw'|'color'|null, colourPages }. NULL = printed as sent.
// - jobs.finish_extra: hand finishing beyond spiral and lamination:
//   { staples, covers, hard, hardColour, hardWords, booklet } (counts per order). NULL = none.
//   A printed order with any of these waits in "To finish" until the shop presses Ready, like spiral.
export default {
  id: '026_print_options',
  statements: [
    [`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS layout JSONB`],
    [`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS finish_extra JSONB`],
  ],
};
