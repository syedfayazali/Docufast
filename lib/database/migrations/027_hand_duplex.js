// Migration 027: both sides on a one-side printer ("by hand"), print additions build 2.
// - jobs.hand_of: on the back-sides job, the code of its front-sides job (both made from one file).
// - jobs.turned_at: staff turned the printed fronts and pressed "Print back sides"; the backs print then.
// The shop turns it on with shops.cap_duplex = 'hand'; Bond, Legal and A3 paper use jobs.paper and the
// existing jobs.paper_ready_at ("Paper loaded").
export default {
  id: '027_hand_duplex',
  statements: [
    [`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS hand_of TEXT`],
    [`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS turned_at TIMESTAMPTZ`],
    [`CREATE INDEX IF NOT EXISTS jobs_hand_of_idx ON jobs (hand_of) WHERE hand_of IS NOT NULL`],
  ],
};
