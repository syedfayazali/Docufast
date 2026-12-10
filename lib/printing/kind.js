// Which kind of printer an order needs. Shops on PC Pro can give each kind its own printer
// in the DocuFast PC app (for example a laser for B&W and a photo printer with glossy paper).
//   photo: glossy paper orders, passport photo sheets and photo collages (made with the photo tools)
//   color: other colour prints
//   bw:    everything else
export const PHOTO_SERVICES = ['tool-passport-photo', 'tool-photo-collage'];

export function printKind(job) {
  if (job && (job.paper === 'glossy' || PHOTO_SERVICES.includes(job.service_id))) return 'photo';
  return job && job.color_mode === 'color' ? 'color' : 'bw';
}
