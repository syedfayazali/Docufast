/** Address of a rider's selfie. It changes when they take a new one, so phones never show an old one. */
export const riderPhotoPath = (id, photoAt) => (photoAt ? `/api/rider-photo?id=${encodeURIComponent(id)}&v=${new Date(photoAt).getTime()}` : null);
