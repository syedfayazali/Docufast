// Migration 009: where a print order came from. NULL = the shop's own page / QR or the DocuFast app
// (told apart by app_ref); 'whatsapp' = placed on the DocuFast WhatsApp bot.
export default {
  id: '009_job_source',
  statements: [
    [`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS source TEXT`],
  ],
};
