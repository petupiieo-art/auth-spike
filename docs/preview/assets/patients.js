/* patients.js - المرضى: one card per patient, a search that never leaves the page, and one patient opened to show
   their sessions, their packages and the two fields that can be corrected (name and phone). Every read and write goes
   through Data.*, which is the only file that talks to the backend. The scope is the server's: an employee's list is
   their own patients, and a code that is not theirs answers exactly like a code that does not exist. */
(function () {
  'use strict';

  var MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  var STATUS = {
    SCHEDULED: ['لسه جاي', 'amber'], COMPLETED: ['تم', 'done'],
    CANCELLED: ['ملغي', 'cancel'], NOSHOW: ['لم يحضر', 'noshow']
  };
  var state = { all: [], shown: [], q: '', admin: false, card: null, editing: false };

  function el(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function num(n) { return Number(n || 0).toLocaleString('en-US'); }
  function egp(n) { return num(n) + ' ج.م'; }
  function shortDate(iso) { var p = String(iso || '').split('-'); return p.length === 3 ? Number(p[2]) + ' ' + (MONTHS[Number(p[1]) - 1] || '') : iso; }
  function clock(hhmm) {
    var s = String(hhmm || '');
    if (!/^\d{1,2}:\d{2}$/.test(s)) return s;
    var h = Number(s.split(':')[0]), m = s.split(':')[1];
    var h12 = h % 12 === 0 ? 12 : h % 12;
    return h12 + ':' + m + ' ' + (h >= 12 ? 'م' : 'ص');
  }
  function codeNumber(c) { var m = /^(?:PT-)?(\d+)$/i.exec(String(c || '').trim()); return m ? Number(m[1]) : null; }

  function errText(code) {
    if (code === 'NOT_FOUND') return 'المريض ده مش موجود أو مش من حقك.';
    if (code === 'BAD_PATIENT') return 'راجع البيانات: الاسم مطلوب.';
    if (code === 'BAD_PHONE') return 'رقم التليفون مش صحيح.';
    if (code === 'STORE_NOT_READY') return 'قاعدة بيانات المركز لسه مش متظبطة.';
    if (code === 'BUSY') return 'في حد بيحفظ في نفس اللحظة. جرّب تاني.';
    if (code === 'FORBIDDEN') return 'مش من حقك تعمل كده.';
    return 'حصلت مشكلة (' + code + ').';
  }

  // ---- the list ----
  function load() {
    el('list').innerHTML = '<div class="loading">بنجيب المرضى…</div>';
    var settled = false;
    var timer = setTimeout(function () {
      if (!settled) el('list').innerHTML = '<div class="empty"><b>السيرفر بياخد وقت أطول من المعتاد.</b><p>جرّب تحديث الصفحة بعد شوية.</p></div>';
    }, 25000);
    return Data.patients().then(function (d) {
      settled = true; clearTimeout(timer);
      state.all = (d && d.patients) || d || [];
      render();
    }).catch(function (e) {
      settled = true; clearTimeout(timer);
      if (e.code === 'NO_TOKEN' || e.code === 'INVALID_TOKEN') { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); return; }
      el('list').innerHTML = '<div class="empty"><b>' + esc(errText(e.code)) + '</b></div>';
      el('pcount').textContent = '';
    });
  }

  // A search that never leaves the page: the list is already here, so the filter runs on every keystroke with no call.
  // A number is a code and nothing else; anything else is a name.
  function match(p, q) {
    var needle = String(q || '').trim().toLowerCase();
    if (!needle) return true;
    var asCode = codeNumber(needle);
    if (asCode !== null) return codeNumber(p.patientCode) === asCode;
    return String(p.name || '').toLowerCase().indexOf(needle) !== -1;
  }

  function render() {
    state.shown = state.all.filter(function (p) { return match(p, state.q); });
    el('pcount').textContent = state.q
      ? Data.counted(state.shown.length, ['نتيجة واحدة', 'نتيجتين', 'نتائج', 'نتيجة'])
      : Data.counted(state.all.length, ['مريض واحد', 'مريضين', 'مرضى', 'مريض']);
    if (!state.all.length) {
      el('list').innerHTML = '<div class="empty"><b>مفيش مرضى لسه.</b><p>أول مريض بيتسجل لوحده أول ما تحجز له جلسة.</p></div>';
      return;
    }
    if (!state.shown.length) {
      el('list').innerHTML = '<div class="empty"><b>مفيش حد بالاسم أو الكود ده.</b><p>جرّب حروف أقل، أو اكتب الكود لوحده.</p></div>';
      return;
    }
    el('list').innerHTML = state.shown.map(function (p) {
      var sub = (p.employeeId && state.admin ? p.employeeId + ' · ' : '') + (p.phone || 'من غير تليفون');
      return '<div class="pcard" data-code="' + esc(p.patientCode) + '">' +
        '<div class="pname">' + esc(p.name || 'بدون اسم') + '</div>' +
        '<div class="pmeta"><span class="pcode">' + esc(p.patientCode || '') + '</span><span>' + esc(sub) + '</span></div>' +
      '</div>';
    }).join('');
  }

  // ---- one patient ----
  function row(label, value, extra) {
    if (!value && value !== 0) return '';
    return '<div class="drow"><span>' + esc(label) + '</span><b' + (extra || '') + '>' + esc(value) + '</b></div>';
  }

  function renderCard(card) {
    state.card = card;
    el('pTitle').textContent = card.name || 'المريض';
    var html = '';
    html += '<div class="dstatus"><span class="chip">' + esc(card.patientCode || '') + '</span>' +
      '<span class="chip ' + (card.sessionCount ? 'done' : 'amber') + '">' +
      esc(Data.counted(card.sessionCount || 0, ['جلسة واحدة', 'جلستين', 'جلسات', 'جلسة'])) + '</span>' +
      (card.paidTotal ? '<span class="chip done">مدفوع ' + esc(egp(card.paidTotal)) + '</span>' : '') + '</div>';
    if (card.phone) {
      html += '<div class="drow"><span>التليفون</span><b><a href="tel:' + esc(card.phone) + '">' + esc(card.phone) + '</a></b></div>';
    } else {
      html += row('التليفون', 'مش متسجل');
    }
    if (state.admin) html += row('تبع', card.employeeId || 'من غير مالك');
    html += row('آخر زيارة', card.lastVisit ? shortDate(card.lastVisit) : 'لسه مفيش');
    html += row('جلسات تمت', num(card.completedCount || 0));

    if (card.packages && card.packages.length) {
      html += '<div class="dsect">الباكدجات</div>';
      html += card.packages.map(function (k) {
        return '<div class="drow"><span>' + esc(k.size + ' جلسات · ' + shortDate(k.purchasedAt)) + '</span><b>' +
          esc((k.remaining || 0) + ' باقي · ' + egp(k.price)) + '</b></div>';
      }).join('');
    }

    html += '<div class="dsect">الجلسات</div>';
    if (!card.sessions || !card.sessions.length) {
      html += '<div class="psempty">مفيش جلسات متسجلة للمريض ده.</div>';
    } else {
      html += card.sessions.map(function (s) {
        var st = STATUS[s.status] || [s.status, 'st'];
        return '<div class="psess"><div class="pswhen"><b>' + esc(shortDate(s.date)) + '</b><span>' + esc(s.time ? clock(s.time) : 'من غير وقت') + '</span></div>' +
          '<div class="pswhat"><b>' + esc(s.employeeName || s.employeeId || '') + (s.room ? ' · ' + esc(s.room) : '') + '</b>' +
          '<span>' + esc(s.amount ? egp(s.amount) : 'من باكدج') + (s.paid ? ' · مدفوع' : '') + '</span></div>' +
          '<span class="chip ' + st[1] + '">' + esc(st[0]) + '</span></div>';
      }).join('');
    }
    el('pBody').innerHTML = html;
    el('pForm').innerHTML = '<div class="btnrow"><button class="btn primary" type="button" id="pEdit">تعديل الاسم والتليفون</button></div>';
    el('pForm').className = '';
    el('pForm').addEventListener('click', function (ev) {
      if (ev.target && ev.target.id === 'pEdit') openForm();
    });
    el('pSheet').className = 'sheet open';
  }

  function openForm() {
    var c = state.card;
    el('pForm').innerHTML =
      '<label class="f" for="fName">الاسم</label>' +
      '<input class="inp" id="fName" type="text" autocomplete="off" value="' + esc(c.name || '') + '">' +
      '<label class="f" for="fPhone">التليفون</label>' +
      '<input class="inp" id="fPhone" type="tel" autocomplete="off" inputmode="tel" value="' + esc(c.phone || '') + '">' +
      '<div id="pErr" class="formerr hidden"></div>' +
      '<div class="btnrow"><button class="btn ghost" type="button" id="pCancel">إلغاء</button>' +
      '<button class="btn primary" type="button" id="pSave">حفظ</button></div>';
    el('pForm').onclick = function (ev) {
      var id = ev.target && ev.target.id;
      if (id === 'pCancel') return renderCard(state.card);
      if (id === 'pSave') return save();
    };
    el('fName').focus();
  }

  function save() {
    var name = String(el('fName').value || '').trim();
    var phone = String(el('fPhone').value || '').trim();
    var err = el('pErr');
    if (!name) { err.className = 'formerr'; err.textContent = 'الاسم مطلوب.'; return; }
    var btn = el('pSave');
    btn.disabled = true; btn.textContent = 'بيتحفظ…';
    Data.updatePatient({ code: state.card.patientCode, name: name, phone: phone }).then(function (card) {
      renderCard(card);
      // The list behind the sheet takes the same correction, so a search right after it finds the new name.
      var at = state.all.map(function (p) { return String(p.patientCode); }).indexOf(String(card.patientCode));
      if (at !== -1) { state.all[at] = { patientCode: card.patientCode, name: card.name, phone: card.phone, employeeId: card.employeeId }; }
      render();
    }).catch(function (e) {
      err.className = 'formerr';
      err.textContent = errText(e && e.code);
      btn.disabled = false; btn.textContent = 'حفظ';
    });
  }

  function openCard(code) {
    el('pSheet').className = 'sheet open';
    el('pTitle').textContent = 'المريض';
    el('pBody').innerHTML = '<div class="loading">بنجيب بيانات المريض…</div>';
    el('pForm').innerHTML = '';
    Data.patientCard(code).then(renderCard).catch(function (e) {
      if (e.code === 'NO_TOKEN' || e.code === 'INVALID_TOKEN') { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); return; }
      el('pBody').innerHTML = '<div class="empty"><b>' + esc(errText(e.code)) + '</b></div>';
    });
  }

  function boot() {
    if (!Data.isDemo() && !Data.hasToken()) { location.replace(window.CONFIG.SIGNIN_PAGE); return; }
    el('signOut').addEventListener('click', function () { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); });
    el('pClose').addEventListener('click', function () { el('pSheet').className = 'sheet'; });
    el('pSheet').addEventListener('click', function (ev) { if (ev.target === el('pSheet')) el('pSheet').className = 'sheet'; });
    el('list').addEventListener('click', function (ev) {
      var card = ev.target.closest ? ev.target.closest('.pcard') : null;
      if (card) openCard(card.getAttribute('data-code'));
    });
    // Instant search: the filter runs on the list already in the page, with no request per keystroke.
    var timer = null;
    el('q').addEventListener('input', function () {
      var v = el('q').value;
      clearTimeout(timer);
      timer = setTimeout(function () { state.q = v; render(); }, 60);
    });
    Data.me().then(function (who) {
      var admin = who.role === 'ADMIN';
      state.admin = admin;
      el('meName').textContent = (who && String(who.name || '').trim()) || (who.email ? String(who.email).split('@')[0] : 'ميعاد');
      el('meRole').textContent = admin ? 'مدير المركز' : 'موظف';
      if (window.Data.showAdminTabs) Data.showAdminTabs(admin);
      return load();
    }).catch(function (e) {
      if (e.code === 'NO_TOKEN' || e.code === 'INVALID_TOKEN') { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); return; }
      el('list').innerHTML = '<div class="empty"><b>' + esc(errText(e.code)) + '</b></div>';
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
