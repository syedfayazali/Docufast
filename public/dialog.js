/* DocuFast dialogs: styled replacements for the browser's alert / confirm / prompt.
 *   await dfAlert('Saved.')                                  -> undefined
 *   if (!(await dfConfirm('Remove this photo?', { ok: 'Remove', danger: true }))) return;
 *   const v = await dfPrompt('PIN for Ravi', '', { placeholder: '6 digits' })   -> string, or null if cancelled
 * The first line of the message becomes the title when no title is given. One dialog at a time (queued).
 * window.alert is also replaced, so any leftover alert() looks the same (it no longer pauses the page).
 */
(function () {
  if (window.dfConfirm) return;
  var css = '' +
    '.dfd-back{position:fixed;inset:0;z-index:2147483000;background:rgba(10,20,45,.55);display:flex;align-items:flex-end;justify-content:center;padding:16px;animation:dfdFade .15s ease-out}' +
    '@media(min-width:560px){.dfd-back{align-items:center}}' +
    '.dfd{width:100%;max-width:420px;background:#fff;color:#0B1F4D;border-radius:22px;padding:22px 20px 16px;box-shadow:0 20px 50px rgba(0,0,0,.25);font:15px/1.45 Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;animation:dfdUp .18s ease-out;max-height:85vh;overflow:auto}' +
    '.dfd-ic{width:44px;height:44px;border-radius:14px;display:flex;align-items:center;justify-content:center;margin-bottom:12px;background:#FFF4DC;color:#9A5B00}' +
    '.dfd-ic.danger,.dfd-ic.error{background:#FDECEA;color:#B42318}.dfd-ic.ok{background:#E6F6EE;color:#0F7A4F}.dfd-ic.info{background:#EEF2FB;color:#0B1F4D}' +
    '.dfd h2{margin:0 0 6px;font-size:18px;font-weight:800;line-height:1.3}' +
    '.dfd p{margin:0;color:#4B5568;white-space:pre-line;word-break:break-word}' +
    '.dfd input{margin-top:14px;width:100%;box-sizing:border-box;height:48px;border:1.5px solid #D7DCE7;border-radius:14px;padding:0 14px;font:inherit;color:#0B1F4D;outline:none}' +
    '.dfd input:focus{border:2px solid #0B1F4D}' +
    '.dfd-row{display:flex;gap:10px;margin-top:20px}.dfd-col{flex-direction:column}.dfd-col button{flex:0 0 48px;min-height:48px}' +
    '.dfd-row button{flex:1;height:48px;border-radius:14px;border:0;font:700 15px Inter,system-ui,sans-serif;cursor:pointer}' +
    '.dfd-no{background:#F1F3F8;color:#0B1F4D}.dfd-yes{background:#0B1F4D;color:#fff}.dfd-yes.danger{background:#B42318}' +
    '.dfd-row button:focus-visible{outline:3px solid #F5A300;outline-offset:2px}' +
    '@keyframes dfdFade{from{opacity:0}}@keyframes dfdUp{from{transform:translateY(16px);opacity:.6}}' +
    '@media(prefers-color-scheme:dark){html.dark .dfd,body.dark .dfd{background:#141B2D;color:#E8ECF6}html.dark .dfd p{color:#B8C0D4}}';
  var ICON = {
    error: '<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>',
    warn: '<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>',
    danger: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
    ok: '<path d="M5 12l5 5 9-10"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 8h.01M11 12h1v5h1"/>',
    ask: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17h.01"/>',
  };
  var queue = Promise.resolve();
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function split(msg, o) {
    msg = String(msg == null ? '' : msg);
    if (o.title) return [o.title, msg];
    var i = msg.indexOf('\n');
    var first = i < 0 ? msg : msg.slice(0, i), rest = i < 0 ? '' : msg.slice(i + 1).replace(/^\n+/, '');
    if (first.length <= 70) return [first, rest];
    return ['', msg];
  }
  function guessTone(msg, kind) {
    var m = String(msg).toLowerCase();
    if (/fail|could not|couldn't|error|wrong|invalid|must be|not completed|denied|expired|problem/.test(m)) return 'error';
    if (/^(done|saved|refunded|copied|sent)|success/.test(m)) return 'ok';
    return kind === 'alert' ? 'info' : 'ask';
  }
  function show(kind, msg, def, o) {
    o = o || {};
    var run = function () {
      return new Promise(function (resolve) {
        if (!document.getElementById('dfd-css')) {
          var st = document.createElement('style'); st.id = 'dfd-css'; st.textContent = css; document.head.appendChild(st);
        }
        var parts = split(msg, o), tone = o.danger ? 'danger' : (o.tone || guessTone(msg, kind));
        var back = document.createElement('div');
        back.className = 'dfd-back';
        back.innerHTML =
          '<div class="dfd" role="' + (kind === 'alert' ? 'alertdialog' : 'dialog') + '" aria-modal="true">' +
          '<div class="dfd-ic ' + tone + '"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICON[tone] || ICON.info) + '</svg></div>' +
          (parts[0] ? '<h2>' + esc(parts[0]) + '</h2>' : '') +
          (parts[1] ? '<p>' + esc(parts[1]) + '</p>' : '') +
          (kind === 'prompt' ? '<input type="' + (o.type || 'text') + '"' + (o.inputmode ? ' inputmode="' + esc(o.inputmode) + '"' : '') + ' placeholder="' + esc(o.placeholder || '') + '" value="' + esc(def == null ? '' : def) + '" aria-label="' + esc(parts[0] || 'Answer') + '">' : '') +
          (kind === 'choose' ? '<div class="dfd-row dfd-col">' + o.choices.map(function (c, i) { return '<button type="button" class="dfd-yes" data-i="' + i + '">' + esc(c.label) + '</button>'; }).join('') + '<button type="button" class="dfd-no">' + esc(o.cancel || 'Cancel') + '</button></div>' :
          '<div class="dfd-row">' +
          (kind === 'alert' ? '' : '<button type="button" class="dfd-no">' + esc(o.cancel || 'Cancel') + '</button>') +
          '<button type="button" class="dfd-yes' + (o.danger ? ' danger' : '') + '">' + esc(o.ok || (kind === 'alert' ? 'OK' : kind === 'prompt' ? 'Save' : 'Yes')) + '</button>' +
          '</div>') + '</div>';
        var prevFocus = document.activeElement;
        document.body.appendChild(back);
        var box = back.firstChild, input = box.querySelector('input'), yes = box.querySelector('.dfd-yes'), no = box.querySelector('.dfd-no');
        var viaBack = false, marked = false;
        try { history.pushState(Object.assign({}, history.state || {}, { dfd: 1 }), ''); marked = true; } catch (e) { /* sandboxed */ }
        function onPop() { viaBack = true; done(cancelValue()); }
        window.addEventListener('popstate', onPop);
        function done(v) {
          window.removeEventListener('popstate', onPop);
          if (marked && !viaBack && history.state && history.state.dfd) { try { history.back(); } catch (e) { /* ignore */ } }
          document.removeEventListener('keydown', onKey, true);
          back.remove();
          try { prevFocus && prevFocus.focus && prevFocus.focus(); } catch (e) { /* gone */ }
          resolve(v);
        }
        function cancelValue() { return kind === 'alert' ? undefined : kind === 'prompt' || kind === 'choose' ? null : false; }
        function onKey(e) {
          if (e.key === 'Escape') { e.preventDefault(); done(cancelValue()); }
          else if (e.key === 'Enter' && kind !== 'choose' && (input ? document.activeElement === input : true)) { e.preventDefault(); yes.click(); }
          else if (e.key === 'Tab') {
            var f = [].slice.call(box.querySelectorAll('input,button'));
            var i = f.indexOf(document.activeElement);
            e.preventDefault(); f[(i + (e.shiftKey ? f.length - 1 : 1)) % f.length].focus();
          }
        }
        if (kind === 'choose') [].forEach.call(box.querySelectorAll('[data-i]'), function (b) { b.onclick = function () { done(o.choices[+b.getAttribute('data-i')].value); }; });
        else yes.onclick = function () { done(kind === 'alert' ? undefined : kind === 'prompt' ? input.value : true); };
        if (no) no.onclick = function () { done(cancelValue()); };
        back.addEventListener('click', function (e) { if (e.target === back) done(cancelValue()); });
        document.addEventListener('keydown', onKey, true);
        // the phone's Back button closes the dialog first (history step added above)
        var touch = window.matchMedia && matchMedia('(pointer: coarse)').matches;
        if (input) input.focus(); else if (!touch) yes.focus(); else { box.tabIndex = -1; box.style.outline = 'none'; box.focus(); }
        if (input) input.select();
      });
    };
    var p = queue.then(run);
    queue = p.catch(function () {});
    return p;
  }
  window.dfAlert = function (msg, o) { return show('alert', msg, null, o); };
  window.dfConfirm = function (msg, o) { return show('confirm', msg, null, o); };
  window.dfPrompt = function (msg, def, o) { return show('prompt', msg, def, o); };
  window.dfChoose = function (msg, choices, o) { o = o || {}; o.choices = choices; o.tone = o.tone || 'ask'; return show('choose', msg, null, o); };
  window.alert = function (msg) { window.dfAlert(msg); };
})();
