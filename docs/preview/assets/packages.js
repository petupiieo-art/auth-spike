/* packages.js - selling a package and seeing what is left on it. 2, 4 or 8 sessions, the price typed at the sale,
   three months or open. Every read and write goes through Data.*. */
(function () {
  'use strict';

  var MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  var state = { patientCode: '', admin: false };

  function el(id) { return document.getElementById(id); }
  function num(n) { return Number(n || 0).toLocaleString('en-US'); }
  function egp(n) { return num(n) + ' ج.م'; }
  function esc(s) {
    return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function shortDate(iso) { var p = String(iso || '').split('-'); return p.length === 3 ? Number(p[2]) + ' ' + (MONTHS[Number(p[1]) - 1] || '') + ' ' + p[0] : iso; }

  function say(text) {
    var box = el('formErr');
    if (!text) { box.className = 'formerr hidden'; box.textContent = ''; return; }
    box.className = 'formerr';
    box.textContent = text;
  }

  function errText(code) {
    if (code === 'PATIENT_NOT_FOUND') return 'الكود ده مش موجود في مرضاك. اكتب الاسم واختار من القائمة.';
    if (code === 'AMOUNT_REQUIRED') return 'السعر مطلوب — اكتب سعر الباكدج في خانة «السعر (ج.م)».';
    if (code === 'BAD_PACKAGE') return 'راجع البيانات: اختار 2 أو 4 أو 8 جلسات، والسعر لازم يكون أكبر من صفر.';
    if (code === 'BUSY') return 'في حد بيحفظ في نفس اللحظة. جرّب تاني.';
    if (code === 'STORE_NOT_READY') return 'قاعدة بيانات المركز لسه مش متظبطة.';
    return 'مش عارفين نحفظ دلوقتي (' + code + ').';
  }

  function load() {
    el('list').innerHTML = '<div class="loading">بنجيب الباكدجات…</div>';
    var settled = false;
    var timer = setTimeout(function () {
      if (!settled) el('list').innerHTML = '<div class="empty"><b>السيرفر بياخد وقت أطول من المعتاد.</b><p>جرّب تحديث الصفحة بعد شوية.</p></div>';
    }, 25000);
    Data.packages().then(function (d) {
      settled = true; clearTimeout(timer);
      render(d.packages || []);
    }).catch(function (e) {
      settled = true; clearTimeout(timer);
      if (e.code === 'NO_TOKEN' || e.code === 'INVALID_TOKEN') { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); return; }
      el('list').innerHTML = '<div class="empty"><b>' + esc(errText(e.code)) + '</b></div>';
    });
  }

  // «شوفه في القايمة»: the package just sold, marked.
  function showPackage(packageId) {
    if (!packageId) return;
    var row = document.querySelector('#list .row[data-id="' + packageId + '"]');
    if (!row) return;
    row.scrollIntoView({ block: 'center' });
    row.className = row.className.replace(' flash', '') + ' flash';
  }

  function render(list) {
    el('pkgCount').textContent = list.length ? Data.counted(list.length, ['باكدج واحد', 'باكدجين', 'باكدجات', 'باكدج']) : 'مفيش باكدجات';
    if (!list.length) {
      el('list').innerHTML = '<div class="empty"><b>مفيش باكدجات لسه</b><p>اضغط «باكدج جديد» وتعمل أول واحد.</p></div>';
      return;
    }
    el('list').innerHTML = list.map(function (p) {
      var chip = p.usable ? '<span class="chip st done">متاح</span>'
        : p.expired ? '<span class="chip st noshow">منتهي</span>'
        : '<span class="chip st cancel">خلص</span>';
      var when = p.expiresAt ? 'لحد ' + shortDate(p.expiresAt) : 'مفتوح — ملهاش مدة';
      return '<div class="row" data-id="' + esc(p.packageId || '') + '">' +
        '<div class="when"><b class="tnum">' + esc(num(p.remaining) + '/' + num(p.size)) + '</b><span>' + esc(egp(p.price)) + '</span></div>' +
        '<div class="who"><b>' + esc(p.patientName || ('مريض ' + p.patientCode)) + '</b><span>' + esc(when) + '</span></div>' +
        '<div style="text-align:end">' + chip + '</div>' +
        '</div>';
    }).join('');
  }

  // ---- the patient picker: a code matches exactly, a name comes back as a short list to choose from ----
  var pickTimer = null;
  function clearPicks() { el('pList').hidden = true; el('pList').innerHTML = ''; }
  function showChosen(code, name) {
    var box = el('pChosen');
    if (!code) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    box.innerHTML = 'مربوط بـ <b class="tnum">' + esc(code) + '</b> · ' + esc(name || '');
  }
  function choosePatient(p) {
    state.patientCode = p.patientCode;
    el('fClient').value = p.name;
    showChosen(p.patientCode, p.name);
    clearPicks();
  }
  function searchPatients(q) {
    Data.patientSearch(q).then(function (d) {
      var list = (d && d.results) || [];
      if (!list.length) {
        el('pList').hidden = false;
        el('pList').innerHTML = /^\d+$/.test(q)
          ? '<div class="pick none">الكود ده مش موجود عندك — راجع الرقم، أو اكتب الاسم.</div>'
          : '<div class="pick none">مفيش مريض بالاسم ده عندك — لازم المريض يكون مسجل الأول.</div>';
        return;
      }
      el('pList').hidden = false;
      el('pList').innerHTML = list.map(function (p, i) {
        var owner = p.employeeId ? ' · ' + esc(p.employeeId) : '';
        return '<button type="button" class="pick" data-pick="' + i + '"><b>' + esc(p.name) + '</b>' +
          '<span class="tnum">' + esc(p.patientCode) + owner + '</span></button>';
      }).join('');
      Array.prototype.forEach.call(el('pList').querySelectorAll('[data-pick]'), function (b) {
        b.addEventListener('click', function () { choosePatient(list[Number(b.getAttribute('data-pick'))]); });
      });
    }).catch(function (e) {
      if (e.code === 'NO_TOKEN' || e.code === 'INVALID_TOKEN') { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); return; }
      clearPicks();
    });
  }

  function openSheet() {
    say('');
    state.patientCode = '';
    el('fClient').value = '';
    showChosen('', '');
    clearPicks();
    el('fPrice').value = '';
    el('fSize').value = '4';
    el('fValidity').value = '3';
    el('fDate').value = new Date().toLocaleDateString('en-CA');
    el('sheet').className = 'sheet open';
    setTimeout(function () { el('fClient').focus(); }, 120);
  }

  function closeSheet() { el('sheet').className = 'sheet'; }

  function save() {
    if (String(el('fPrice').value).trim() === '') {
      say(errText('AMOUNT_REQUIRED'));
      el('fPrice').focus();
      return;
    }
    if (!state.patientCode) {
      say('اختار المريض الأول من القائمة — اكتب الكود أو الاسم.');
      el('fClient').focus();
      return;
    }
    var payload = {
      patientCode: state.patientCode,
      size: Number(el('fSize').value),
      price: Number(el('fPrice').value),
      purchasedAt: el('fDate').value,
      open: el('fValidity').value === 'open'
    };
    el('save').disabled = true;
    var who = (el('fClient').value || '').trim() || 'مريض';
    var what = who + ' · ' + payload.size + ' جلسات · ' + egp(payload.price) +
      (payload.open ? ' · مفتوح' : ' · ' + shortDate(payload.purchasedAt));
    var card = Saved.begin(what);
    Data.sellPackage(payload).then(function (row) {
      el('save').disabled = false;
      closeSheet();
      var line = (row && row.patientName ? row.patientName : who) + ' · ' + payload.size + ' جلسات · ' + egp(payload.price) +
        (row && row.expiresAt ? ' · لحد ' + shortDate(row.expiresAt) : ' · مفتوح — ملهاش مدة');
      Saved.ok(card, { what: line, onGo: function () { return load().then(function () { showPackage(row && row.packageId); }); } });
      return load();
    }).catch(function (e) {
      el('save').disabled = false;
      if (e.code === 'NO_TOKEN' || e.code === 'INVALID_TOKEN') { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); return; }
      Saved.fail(card, { what: what, note: errText(e.code) });
    });
  }

  function boot() {
    if (!Data.isDemo() && !Data.hasToken()) { location.replace(window.CONFIG.SIGNIN_PAGE); return; }
    el('signOut').addEventListener('click', function () { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); });
    el('add').addEventListener('click', openSheet);
    el('closeSheet').addEventListener('click', closeSheet);
    el('cancelSheet').addEventListener('click', closeSheet);
    el('save').addEventListener('click', save);
    el('fClient').addEventListener('input', function () {
      var q = el('fClient').value.trim();
      state.patientCode = '';
      showChosen('', '');
      if (pickTimer) clearTimeout(pickTimer);
      if (q.length < 2) { clearPicks(); return; }
      pickTimer = setTimeout(function () { searchPatients(q); }, 250);
    });

    Data.me().then(function (who) {
      state.admin = who.role === 'ADMIN';
      el('meName').textContent = (who && String(who.name || '').trim()) || (who.email ? String(who.email).split('@')[0] : 'ميعاد');
      el('meRole').textContent = state.admin ? 'مدير المركز' : 'موظف';
      if (window.Data.showAdminTabs) Data.showAdminTabs(state.admin);
      return load();
    }).catch(function (e) {
      if (e.code === 'NO_TOKEN' || e.code === 'INVALID_TOKEN') { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); return; }
      el('list').innerHTML = '<div class="empty"><b>' + esc(errText(e.code)) + '</b></div>';
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
