// A paid scan is handed over already (the customer has the file): its order is collected,
// so DF Shop never asks to collect the money a second time. Fixes the scans paid before this.
export default {
  id: '025_scan_collected',
  statements: [
    [`UPDATE jobs SET collected_at = COALESCE(printed_at, created_at) WHERE service_id = 'scan' AND collected_at IS NULL`],
  ],
};
