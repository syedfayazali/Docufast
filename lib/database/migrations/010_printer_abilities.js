// Migration 010: what a shop's printer can do, so customers are only offered what it can print.
// - printers.caps: what the DocuFast PC app found out from Windows ({ color, duplex }: true/false/null).
// - shops.cap_color / cap_duplex: the owner's choice in the shop portal: 'auto' (use what the
//   printer reports), 'yes' or 'no'.
export default {
  id: '010_printer_abilities',
  statements: [
    [`ALTER TABLE printers ADD COLUMN IF NOT EXISTS caps JSONB`],
    [`ALTER TABLE shops ADD COLUMN IF NOT EXISTS cap_color TEXT NOT NULL DEFAULT 'auto'`],
    [`ALTER TABLE shops ADD COLUMN IF NOT EXISTS cap_duplex TEXT NOT NULL DEFAULT 'auto'`],
  ],
};
