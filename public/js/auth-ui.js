/* Sign-in box shared by the exam and study pages.
 *   MSCAuth.init({ lang: 'el'|'en', mount: 'login-box', next: '/study.html', onUser: function (user) {...} })
 *   MSCAuth.logout()      MSCAuth.watermark('name@example.com')
 */
(function () {
  var L = {
    el: {
      lead: 'Συνδεθείτε με τον λογαριασμό σας για να συνεχίσετε.',
      google: 'Συνέχεια με Google', microsoft: 'Συνέχεια με Microsoft (Outlook / Hotmail)', apple: 'Συνέχεια με Apple',
      or: 'ή με σύνδεσμο στο email σας', emailPh: 'το email σας', send: 'Αποστολή συνδέσμου', sending: 'Αποστολή…',
      sent: 'Σας στείλαμε έναν σύνδεσμο σύνδεσης. Ελέγξτε το email σας (και τον φάκελο ανεπιθύμητων). Ισχύει για 15 λεπτά.',
      badEmail: 'Εισάγετε ένα έγκυρο email.', fail: 'Δεν ήταν δυνατή η αποστολή. Δοκιμάστε ξανά αργότερα.', none: 'Η σύνδεση δεν είναι διαθέσιμη αυτή τη στιγμή.',
      terms: 'Συνδεόμενοι αποδέχεστε την Πολιτική Απορρήτου.', privacy: 'https://medserbiaconsultings.gr/privacy-policy.html', privacyLabel: 'Πολιτική Απορρήτου',
      errors: { state: 'Η σύνδεση έληξε. Δοκιμάστε ξανά.', denied: 'Η σύνδεση ακυρώθηκε.', provider: 'Ο πάροχος δεν απάντησε σωστά. Δοκιμάστε ξανά.', token: 'Η σύνδεση απέτυχε. Δοκιμάστε ξανά.', nonce: 'Η σύνδεση απέτυχε. Δοκιμάστε ξανά.', verify: 'Η σύνδεση απέτυχε. Δοκιμάστε ξανά.', noemail: 'Ο λογαριασμός δεν δίνει διεύθυνση email. Δοκιμάστε άλλον τρόπο σύνδεσης.', unverified: 'Το email του λογαριασμού δεν είναι επαληθευμένο.', blocked: 'Ο λογαριασμός έχει αποκλειστεί.', workacct: 'Οι λογαριασμοί εργασίας/σχολής δεν υποστηρίζονται. Χρησιμοποιήστε προσωπικό λογαριασμό Microsoft ή τον σύνδεσμο μέσω email.' },
      logout: 'Αποσύνδεση'
    },
    en: {
      lead: 'Sign in with your account to continue.',
      google: 'Continue with Google', microsoft: 'Continue with Microsoft (Outlook / Hotmail)', apple: 'Continue with Apple',
      or: 'or with a link sent to your email', emailPh: 'your email', send: 'Send link', sending: 'Sending…',
      sent: 'We sent you a sign-in link. Check your email (and the spam folder). It is valid for 15 minutes.',
      badEmail: 'Please enter a valid email.', fail: 'Could not send the link. Please try again later.', none: 'Sign-in is not available right now.',
      terms: 'By signing in you accept the Privacy Policy.', privacy: 'https://medserbiaconsultings.gr/en/privacy-policy.html', privacyLabel: 'Privacy Policy',
      errors: { state: 'The sign-in expired. Please try again.', denied: 'Sign-in was cancelled.', provider: 'The provider did not answer correctly. Please try again.', token: 'Sign-in failed. Please try again.', nonce: 'Sign-in failed. Please try again.', verify: 'Sign-in failed. Please try again.', noemail: 'This account does not provide an email address. Try another way to sign in.', unverified: 'The email of this account is not verified.', blocked: 'This account has been blocked.', workacct: 'Work or school accounts are not supported. Use a personal Microsoft account or the e-mail link.' },
      logout: 'Sign out'
    }
  };
  var ICON = {
    google: '<svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.5 5.8c4.4-4.1 7.1-10.1 7.1-17.5z"/><path fill="#FBBC05" d="M10.5 28.7c-.5-1.5-.8-3.1-.8-4.7s.3-3.2.8-4.7l-7.9-6.1C.9 16.4 0 20.1 0 24s.9 7.6 2.6 10.8l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.9 2.3-8.4 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z"/></svg>',
    microsoft: '<svg width="20" height="20" viewBox="0 0 23 23" aria-hidden="true"><rect width="11" height="11" fill="#F25022"/><rect x="12" width="11" height="11" fill="#7FBA00"/><rect y="12" width="11" height="11" fill="#00A4EF"/><rect x="12" y="12" width="11" height="11" fill="#FFB900"/></svg>',
    apple: '<svg width="20" height="20" viewBox="0 0 384 512" aria-hidden="true"><path fill="currentColor" d="M318.7 268.7c-.2-36.7 16.4-64.4 50-84.8-18.8-26.9-47.2-41.7-84.7-44.6-35.5-2.8-74.3 20.7-88.5 20.7-15 0-49.4-19.7-76.4-19.7C63.3 141.2 4 184.8 4 273.5q0 39.3 14.4 81.2c12.8 36.7 59 126.7 107.2 125.2 25.2-.6 43-17.9 75.8-17.9 31.8 0 48.3 17.9 76.4 17.9 48.6-.7 90.4-82.5 102.6-119.3-65.2-30.7-61.7-90-61.7-91.9zm-56.6-164.2c27.3-32.4 24.8-61.9 24-72.5-24.1 1.4-52 16.4-67.9 34.9-17.5 19.8-27.8 44.3-25.6 71.9 26.1 2 49.9-11.4 69.5-34.3z"/></svg>'
  };
  var CSS = '.msc-login{max-width:420px;margin:0 auto}.msc-login p{margin:0 0 1rem;color:#64748b}.msc-btn{display:flex;align-items:center;justify-content:center;gap:.7rem;width:100%;padding:.8rem 1rem;margin-bottom:.6rem;border:1px solid #cbd5e1;border-radius:12px;background:#fff;color:#1a1a2e;font:600 .95rem/1.2 Inter,system-ui,Arial,sans-serif;text-decoration:none;cursor:pointer}.msc-btn:hover{background:#f8fafc;border-color:#94a3b8}.msc-btn.apple{background:#000;color:#fff;border-color:#000}.msc-btn.apple:hover{background:#222}.msc-or{display:flex;align-items:center;gap:.75rem;margin:1rem 0;color:#94a3b8;font-size:.8rem}.msc-or:before,.msc-or:after{content:"";flex:1;height:1px;background:#e2e8f0}.msc-login input[type=email]{width:100%;padding:.8rem 1rem;border:1px solid #cbd5e1;border-radius:12px;font:inherit;margin-bottom:.6rem;box-sizing:border-box}.msc-send{width:100%;padding:.8rem 1rem;border:0;border-radius:12px;background:#0f172a;color:#fff;font:700 .95rem Inter,system-ui,Arial,sans-serif;cursor:pointer}.msc-send:disabled{opacity:.6;cursor:wait}.msc-note{font-size:.8rem;color:#94a3b8;margin-top:1rem}.msc-note a{color:#3b82f6}.msc-msg{padding:.7rem 1rem;border-radius:10px;margin-bottom:1rem;font-size:.9rem}.msc-msg.err{background:#fef2f2;color:#991b1b;border:1px solid #fecaca}.msc-msg.ok{background:#f0fdf4;color:#166534;border:1px solid #bbf7d0}';

  function el(tag, attrs, html) { var e = document.createElement(tag); for (var k in (attrs || {})) e.setAttribute(k, attrs[k]); if (html != null) e.innerHTML = html; return e; }

  window.MSCAuth = {
    init: function (o) {
      var lang = o.lang === 'en' ? 'en' : 'el', t = L[lang], next = o.next || '/';
      if (!document.getElementById('msc-auth-css')) { var st = el('style', { id: 'msc-auth-css' }, CSS); document.head.appendChild(st); }
      fetch('/api/me', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
        if (d && d.user) { MSCAuth.user = d.user; o.onUser(d.user); return; }
        render();
      }).catch(render);

      function render() {
        var box = document.getElementById(o.mount || 'login-box');
        if (!box) return;
        box.innerHTML = '';
        var wrap = el('div', { 'class': 'msc-login' });
        var qs = new URLSearchParams(location.search), err = qs.get('login_error');
        if (err) {
          wrap.appendChild(el('div', { 'class': 'msc-msg err', role: 'alert' }, (t.errors[err] || t.errors.verify)));
          qs.delete('login_error'); history.replaceState(null, '', location.pathname + (qs.toString() ? '?' + qs.toString() : ''));
        }
        wrap.appendChild(el('p', {}, t.lead));
        fetch('/api/auth/providers').then(function (r) { return r.json(); }).then(function (cfg) {
          var any = false;
          (cfg.providers || []).forEach(function (p) {
            any = true;
            var a = el('a', { 'class': 'msc-btn' + (p.id === 'apple' ? ' apple' : ''), href: '/auth/' + p.id + '/start?lang=' + lang + '&next=' + encodeURIComponent(next) }, (ICON[p.id] || '') + '<span>' + t[p.id] + '</span>');
            wrap.appendChild(a);
          });
          if (cfg.email) {
            any = true;
            if (cfg.providers && cfg.providers.length) wrap.appendChild(el('div', { 'class': 'msc-or' }, t.or));
            var form = el('form', { novalidate: 'novalidate' });
            var inp = el('input', { type: 'email', required: 'required', autocomplete: 'email', placeholder: t.emailPh, 'aria-label': t.emailPh, maxlength: '160' });
            var btn = el('button', { type: 'submit', 'class': 'msc-send' }, t.send);
            var msg = el('div', { 'class': 'msc-msg', style: 'display:none;margin:.75rem 0 0' });
            form.appendChild(inp); form.appendChild(btn); form.appendChild(msg);
            form.addEventListener('submit', function (ev) {
              ev.preventDefault();
              var email = inp.value.trim();
              msg.style.display = 'none';
              if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { msg.className = 'msc-msg err'; msg.textContent = t.badEmail; msg.style.display = 'block'; return; }
              btn.disabled = true; btn.textContent = t.sending;
              fetch('/api/auth/email/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: email, lang: lang, next: next }) })
                .then(function (r) { if (!r.ok) throw new Error('x'); msg.className = 'msc-msg ok'; msg.textContent = t.sent; })
                .catch(function () { msg.className = 'msc-msg err'; msg.textContent = t.fail; })
                .then(function () { msg.style.display = 'block'; btn.disabled = false; btn.textContent = t.send; });
            });
            wrap.appendChild(form);
          }
          if (!any) wrap.appendChild(el('div', { 'class': 'msc-msg err' }, t.none));
          wrap.appendChild(el('p', { 'class': 'msc-note' }, t.terms.replace(t.privacyLabel, '<a href="' + t.privacy + '" target="_blank" rel="noopener">' + t.privacyLabel + '</a>')));
        }).catch(function () { wrap.appendChild(el('div', { 'class': 'msc-msg err' }, t.none)); });
        box.appendChild(wrap);
      }
    },
    logout: function () {
      return fetch('/api/auth/logout', { method: 'POST' }).then(function () { location.reload(); });
    },
    // faint, repeated e-mail address over the questions: a deterrent against screenshots and makes any leaked copy traceable
    watermark: function (text) {
      if (document.getElementById('msc-wm')) return;
      var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><text x="10" y="100" fill="#1e3a5f" fill-opacity="0.07" font-family="Arial" font-size="15" transform="rotate(-22 160 90)">' +
        String(text).replace(/[&<>"]/g, '') + '</text></svg>';
      var d = el('div', { id: 'msc-wm', 'aria-hidden': 'true' });
      d.style.cssText = 'position:fixed;inset:0;z-index:40;pointer-events:none;background-image:url("data:image/svg+xml;utf8,' + encodeURIComponent(svg) + '");';
      document.body.appendChild(d);
    }
  };
})();
