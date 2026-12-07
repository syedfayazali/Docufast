// Migration 007: result of the digital-signature check done on the customer's phone (Protected PDF tool),
// shown to the shop as a badge and on the receipt. Informational only; never used for money.
export default {
  id: '007_file_signature',
  statements: [
    [`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS sig_status TEXT`],
    [`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS sig_signer TEXT`],
  ],
};
