/* auth.js - Google sign-in, the only way in. The page never asks for a password and never trusts what the browser
   says about who the user is: the backend reads the ID token and answers with the role it has in the Users sheet. */
window.Auth = (function () {
  'use strict';

  function state(text, kind) {
    var el = document.getElementById('state');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'state' + (kind ? ' ' + kind : '');
  }

  function go(page) { location.replace(page); }

  function errText(code) {
    if (code === 'NOT_AUTHORIZED') return 'الحساب ده مش مسجل في النظام. كلّم المدير يضيفك.';
    if (code === 'IDENTITY_MISMATCH') return 'الإيميل ده مربوط بحساب Google تاني. كلّم المدير.';
    if (code === 'ROLE_INVALID' || code === 'EMPLOYEE_ID_MISSING' || code === 'USER_CONFIG_ERROR') return 'في مشكلة في إعدادات حسابك. كلّم المدير.';
    if (code === 'AUTH_UNAVAILABLE' || code === 'SERVER_ERROR' || code === 'BUSY') return 'الخدمة مش متاحة دلوقتي. جرّب تاني بعد شوية.';
    if (code === 'SERVER_NOT_CONFIGURED') return 'السيرفر مش متظبط. كلّم المدير.';
    return 'مش عارفين ندخّلك دلوقتي (' + code + '). جرّب تاني.';
  }

  function enter(credential) {
    state('بنتأكد من حسابك…');
    Data.signIn(credential).then(function () {
      go(window.CONFIG.APP_PAGE);
    }).catch(function (e) {
      Data.signOut();
      state(errText(e.code), 'err');
      renderButton();
    });
  }

  function renderButton() {
    var host = document.getElementById('gsi');
    if (!host) return;
    if (!window.google || !window.google.accounts || !window.google.accounts.id) return;
    window.google.accounts.id.initialize({
      client_id: window.CONFIG.GOOGLE_CLIENT_ID,
      callback: function (r) { enter(r.credential); },
      auto_select: false,
      cancel_on_tap_outside: true
    });
    window.google.accounts.id.renderButton(host, {
      theme: 'outline', size: 'large', shape: 'rectangular', text: 'signin_with',
      logo_alignment: 'center', locale: 'ar', width: 336
    });
  }

  function boot() {
    // This file belongs to the sign-in screen. On any other page it must do nothing at all: it used to redirect to
    // the app page whenever a token existed, which reloaded the dashboard before it could draw its numbers.
    if (!document.getElementById('gsi')) return;
    if (!window.CONFIG || /PASTE_/.test(String(window.CONFIG.WEB_APP_URL) + String(window.CONFIG.GOOGLE_CLIENT_ID))) {
      state('الصفحة دي لسه مش موصولة بالسيرفر. جرّب بعد شوية.', 'err');
      return;
    }
    if (Data.isDemo()) { go(window.CONFIG.APP_PAGE + '?demo=1'); return; }
    if (Data.hasToken()) {                       // a session from a few minutes ago: go straight in
      state('بندخلك…');
      Data.me().then(function () { go(window.CONFIG.APP_PAGE); })
        .catch(function () { Data.signOut(); renderButton(); });
      return;
    }
    var tries = 0;
    (function waitForGoogle() {
      if (window.google && window.google.accounts && window.google.accounts.id) { renderButton(); return; }
      if (++tries > 40) { state('تعذّر تحميل تسجيل الدخول من Google. اتأكد من النت وجرّب تحديث الصفحة.', 'err'); return; }
      setTimeout(waitForGoogle, 150);
    })();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  return { go: go };
})();
