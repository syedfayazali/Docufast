// Migration 013: the rider's profile and ID card. A selfie that customers see beside the rider's name,
// vehicle and RC details, driving licence details, an emergency contact, and the office's "checked" mark.
// Photos (selfie, licence front and back, RC) are kept in rider_files, one row per kind; licence and RC
// photos are only ever shown to the rider and the DocuFast office.
export default {
  id: '013_rider_profile',
  statements: [
    [`ALTER TABLE delivery_executives ADD COLUMN IF NOT EXISTS rider_no SERIAL`],
    [`ALTER TABLE delivery_executives ADD COLUMN IF NOT EXISTS vehicle_type TEXT`],
    [`ALTER TABLE delivery_executives ADD COLUMN IF NOT EXISTS vehicle_model TEXT`],
    [`ALTER TABLE delivery_executives ADD COLUMN IF NOT EXISTS vehicle_color TEXT`],
    [`ALTER TABLE delivery_executives ADD COLUMN IF NOT EXISTS rc_number TEXT`],
    [`ALTER TABLE delivery_executives ADD COLUMN IF NOT EXISTS dl_number TEXT`],
    [`ALTER TABLE delivery_executives ADD COLUMN IF NOT EXISTS dl_class TEXT`],
    [`ALTER TABLE delivery_executives ADD COLUMN IF NOT EXISTS dl_valid_till DATE`],
    [`ALTER TABLE delivery_executives ADD COLUMN IF NOT EXISTS dl_issued_by TEXT`],
    [`ALTER TABLE delivery_executives ADD COLUMN IF NOT EXISTS dob DATE`],
    [`ALTER TABLE delivery_executives ADD COLUMN IF NOT EXISTS blood_group TEXT`],
    [`ALTER TABLE delivery_executives ADD COLUMN IF NOT EXISTS emergency_name TEXT`],
    [`ALTER TABLE delivery_executives ADD COLUMN IF NOT EXISTS emergency_phone TEXT`],
    [`ALTER TABLE delivery_executives ADD COLUMN IF NOT EXISTS photo_at TIMESTAMPTZ`],
    [`ALTER TABLE delivery_executives ADD COLUMN IF NOT EXISTS docs_checked_at TIMESTAMPTZ`],
    [`CREATE TABLE IF NOT EXISTS rider_files (
      executive_id TEXT NOT NULL REFERENCES delivery_executives(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,                 -- selfie | dl_front | dl_back | rc
      data BYTEA NOT NULL,
      mime TEXT NOT NULL DEFAULT 'image/jpeg',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (executive_id, kind))`],
    [`ALTER TABLE rider_files ENABLE ROW LEVEL SECURITY`],
  ],
};
