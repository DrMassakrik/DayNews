// DayNews — small progressive-enhancement script. The site works without it.
(function () {
  'use strict';
  var csrf = (document.querySelector('meta[name="csrf"]') || {}).content || '';

  document.addEventListener('click', function (e) {
    var copy = e.target.closest('[data-copy]');
    if (copy) {
      var text = copy.getAttribute('data-copy');
      var done = function () {
        var old = copy.textContent;
        copy.textContent = copy.getAttribute('data-done') || 'OK';
        setTimeout(function () { copy.textContent = old; }, 1800);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, done);
      else {
        var ta = document.createElement('textarea');
        ta.value = text; document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); } catch (err) { /* ignore */ }
        document.body.removeChild(ta); done();
      }
      return;
    }
    var save = e.target.closest('[data-save]');
    if (save) {
      e.preventDefault();
      save.disabled = true;
      fetch('/api/save/' + save.getAttribute('data-save'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: '{}',
        credentials: 'same-origin'
      }).then(function (r) { return r.json(); }).then(function (j) {
        if (typeof j.saved === 'boolean') {
          save.textContent = save.getAttribute(j.saved ? 'data-label-on' : 'data-label-off');
          save.setAttribute('aria-pressed', String(j.saved));
        }
      }).catch(function () { /* leave the button as it was */ }).then(function () { save.disabled = false; });
      return;
    }
    // close the regions dropdown / mobile menu when clicking elsewhere
    document.querySelectorAll('details.regnav[open], details.menu[open]').forEach(function (d) {
      if (!d.contains(e.target)) d.removeAttribute('open');
    });
  });

  // Position the fixed regions dropdown under its summary.
  document.querySelectorAll('details.regnav').forEach(function (d) {
    d.addEventListener('toggle', function () {
      var p = d.querySelector('.regnav-panel');
      if (!d.open || !p) return;
      var r = d.getBoundingClientRect();
      p.style.top = Math.round(r.bottom) + 'px';
      p.style.left = Math.max(8, Math.min(Math.round(r.left), window.innerWidth - p.offsetWidth - 8)) + 'px';
    });
  });
  window.addEventListener('scroll', function () {
    document.querySelectorAll('details.regnav[open]').forEach(function (d) { d.removeAttribute('open'); });
  }, { passive: true });
})();
