// Shop photos manager, used on the shop dashboard and the owner dashboard.
// Photos are shrunk in the browser (max 1280 px, JPEG) before upload.
(function () {
  const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function shrink(file) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const max = 1280, k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(img.src);
        let q = 0.8, out = c.toDataURL('image/jpeg', q);
        while (out.length > 900000 && q > 0.4) { q -= 0.1; out = c.toDataURL('image/jpeg', q); }
        resolve(out);
      };
      img.onerror = () => reject(new Error('Could not read ' + file.name));
      img.src = URL.createObjectURL(file);
    });
  }
  window.ShopPhotos = {
    // opts: { headers: () => ({...}), shopId?: string }
    mount(box, opts) {
      const q = opts.shopId ? '?shopId=' + encodeURIComponent(opts.shopId) : '';
      const call = (method, body) => fetch('/api/shop-photos' + q, { method, credentials: 'same-origin', headers: { ...(opts.headers ? opts.headers() : {}), 'Content-Type': 'application/json' }, body: body ? JSON.stringify({ ...body, shopId: opts.shopId }) : undefined })
        .then(async r => ({ ok: r.ok, data: await r.json().catch(() => ({})) }));
      async function render(msg) {
        const r = await call('GET');
        const photos = r.ok ? r.data.photos : [];
        box.innerHTML = `
          <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:10px;margin-top:8px;">
            ${photos.map(p => `<div style="position:relative;aspect-ratio:4/3;border-radius:10px;overflow:hidden;border:1px solid #E2E6EE;background:#F5F6F9;">
              <img src="${esc(p.url)}" alt="Shop photo" style="width:100%;height:100%;object-fit:cover;">
              <button type="button" data-del="${p.id}" title="Remove" style="position:absolute;top:6px;right:6px;width:26px;height:26px;border-radius:50%;border:none;background:rgba(0,0,0,.6);color:#fff;font-size:15px;line-height:26px;cursor:pointer;">×</button></div>`).join('')}
            ${photos.length < 6 ? `<label style="aspect-ratio:4/3;border:1.5px dashed #C9CEDB;border-radius:10px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;cursor:pointer;color:#0A2E6E;font-size:12.5px;font-weight:600;background:#fff;">
              <span style="font-size:22px;line-height:1;">+</span>Add photo<input type="file" accept="image/*" multiple style="display:none;"></label>` : ''}
          </div>
          <div style="font-size:12px;color:#5B6478;margin-top:8px;" data-msg>${esc(msg || `Up to 6 photos: shop front, counter, printer. Customers see them in "Print near you". ${photos.length}/6 added.`)}</div>`;
        box.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
          if (!(await dfConfirm('Remove this photo?'))) return;
          await call('DELETE', { id: +b.dataset.del }); render('Photo removed.');
        });
        const inp = box.querySelector('input[type=file]');
        if (inp) inp.onchange = async () => {
          const files = [...inp.files].slice(0, 6 - photos.length);
          const m = box.querySelector('[data-msg]');
          for (let i = 0; i < files.length; i++) {
            m.textContent = `Uploading ${i + 1} of ${files.length}…`;
            try {
              const image = await shrink(files[i]);
              const r = await call('POST', { image });
              if (!r.ok) { render(r.data.error || 'Could not upload.'); return; }
            } catch (e) { render(e.message); return; }
          }
          render(files.length ? 'Photos added.' : undefined);
        };
      }
      render();
    },
  };
})();
