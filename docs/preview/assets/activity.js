/* activity.js - سجل التحركات: every change made in the app, newest first, and the whole record of one change when a
   line is tapped. The backend writes these rows from one place, so nothing here decides what gets logged; this file
   only shows it, and says plainly when the log starts, because a change made before the log existed is not in it. */
(function () {
  'use strict';

  var MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  var WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  // The keys a row can carry, in the words the screens use. A key that is not here is shown as it came, never dropped.
  var FIELDS = {
    bookingId: 'الجلسة', patient: 'المريض', patientCode: 'كود المريض', date: 'التاريخ', time: 'الوقت',
    amount: 'المبلغ', roomId: 'الغرفة', employeeId: 'تبع', packageId: 'الباكدج', createdBy: 'سجّلها',
    paymentId: 'الدفعة', method: 'طريقة الدفع', employeeShare: 'نصيب الموظف', adminShare: 'نصيب المركز',
    sharePct: 'النسبة', replacedRows: 'دفعات اتستبدلت', removedRows: 'دفعات اتشالت', removedTotal: 'المبلغ اللي اتشال',
    paymentIds: 'أرقام الدفعات', expenseId: 'المصروف', month: 'الشهر', item: 'البند', category: 'التصنيف',
    notes: 'ملاحظات', size: 'عدد الجلسات', price: 'السعر', purchasedAt: 'اتشرى في', expiresAt: 'لحد', open: 'مفتوح',
    changes: 'التغييرات', employees: 'الموظفين', changedPayments: 'دفعات اتعدلت', created: 'اتعمل', linked: 'اتربط',
    already: 'متربط أصلاً', skipped: 'اتخطى', noAmount: 'من غير مبلغ', total: 'الإجمالي',
    employeeTotal: 'نصيب الموظفين', patients: 'المرضى', renamed: 'اتغير', relinked: 'اتنقل', tabs: 'تابات',
    orphan: 'من غير كود', tab: 'التاب', headers: 'العناوين', rows: 'الصفوف'
  };
  var state = { rows: [], total: 0, startsAt: '' };

  function el(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // The backend writes a Cairo wall-clock stamp: 2026-12-26T20:41:07. It is read as written, not converted, so the
  // time on the page is the time it happened where the centre is.
  function parts(at) {
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/.exec(String(at || ''));
    if (!m) return null;
    return { y: Number(m[1]), mo: Number(m[2]), d: Number(m[3]), h: Number(m[4]), mi: m[5], s: m[6] };
  }
  function clock12(h, rest) {
    var h12 = h % 12 === 0 ? 12 : h % 12;
    return h12 + ':' + rest + ' ' + (h >= 12 ? 'م' : 'ص');
  }
  function dayName(p) { return WEEKDAYS[new Date(p.y, p.mo - 1, p.d, 12).getDay()] || ''; }
  function shortWhen(at) {
    var p = parts(at);
    if (!p) return { time: '', date: '' };
    return { time: clock12(p.h, p.mi), date: p.d + ' ' + MONTHS[p.mo - 1] };
  }
  function fullWhen(at) {
    var p = parts(at);
    if (!p) return String(at || '');
    return dayName(p) + ' ' + p.d + ' ' + MONTHS[p.mo - 1] + ' ' + p.y + ' — ' + clock12(p.h, p.mi + ':' + p.s);
  }
  function who(r) {
    var n = String(r.actorName || '').trim();
    if (n) return n;
    var e = String(r.actor || '').trim();
    return e ? e.split('@')[0] : 'مش متسجل';
  }

  function errText(code) {
    if (code === 'FORBIDDEN') return 'السجل للمدير بس.';
    if (code === 'STORE_NOT_READY') return 'قاعدة بيانات المركز لسه مش متظبطة.';
    if (code === 'BUSY') return 'في حد بيحفظ في نفس اللحظة. جرّب تاني.';
    return 'مش عارفين نجيب السجل دلوقتي (' + code + ').';
  }

  function load() {
    el('list').innerHTML = '<div class="loading">بنجيب السجل…</div>';
    el('logCount').textContent = 'بنجيب السجل…';
    var settled = false;
    var timer = setTimeout(function () {
      if (!settled) el('list').innerHTML = '<div class="empty"><b>السيرفر بياخد وقت أطول من المعتاد.</b><p>جرّب تحديث الصفحة بعد شوية.</p></div>';
    }, 25000);
    return Data.activity().then(function (d) {
      settled = true; clearTimeout(timer);
      state.rows = (d && d.rows) || [];
      state.total = Number(d && d.total) || 0;
      state.startsAt = String((d && d.startsAt) || '');
      render();
    }).catch(function (e) {
      settled = true; clearTimeout(timer);
      if (e.code === 'NO_TOKEN' || e.code === 'INVALID_TOKEN') { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); return; }
      el('list').innerHTML = '<div class="empty"><b>' + esc(errText(e.code)) + '</b></div>';
      el('logCount').textContent = '';
    });
  }

  function render() {
    el('logCount').textContent = state.total
      ? Data.counted(state.total, ['تغيير واحد', 'تغييرين', 'تغييرات', 'تغيير']) + ' متسجل'
      : 'مفيش تغييرات متسجلة';
    if (!state.rows.length) {
      el('list').innerHTML = '<div class="empty"><b>مفيش أي تغيير متسجل لسه.</b><p>أول ما حد يعمل حاجة في التطبيق — حجز، دفع، تعديل، مصروف — هتلاقيها هنا في نفس اللحظة.</p></div>';
    } else {
      el('list').innerHTML = state.rows.map(function (r) {
        var w = shortWhen(r.at);
        var whoLine = who(r) + ' · ' + (r.actionAr || r.action || '');
        return '<div class="lrow" data-id="' + esc(r.logId) + '">' +
          '<div class="lwhen"><b>' + esc(w.time) + '</b><span>' + esc(w.date) + '</span></div>' +
          '<div class="lwhat"><b>' + esc(r.summary || r.actionAr || '') + '</b><span>' + esc(whoLine) + '</span></div>' +
        '</div>';
      }).join('');
    }
    // Where the log starts is part of the answer, not a footnote: nothing before it can be in here.
    var startsLine = state.startsAt
      ? 'التسجيل شغال من ' + fullWhen(state.startsAt) + '. أي تغيير حصل قبل كده مش موجود هنا، ومش بيتملى بأثر رجعي.'
      : 'السجل بيبدأ من أول تغيير بعد ما يتفتح، ومش بيتملى بأثر رجعي.';
    el('logNote').textContent = startsLine;
  }

  function detailRow(label, value, extra) {
    if (!value && value !== 0) return '';
    return '<div class="drow"><span>' + esc(label) + '</span><b' + (extra || '') + '>' + esc(value) + '</b></div>';
  }

  function valueText(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'object') { try { return JSON.stringify(v); } catch (x) { return ''; } }
    if (typeof v === 'boolean') return v ? 'آه' : 'لأ';
    return String(v);
  }

  function detailsHtml(details) {
    if (!details) return '';
    var keys = Object.keys(details);
    if (!keys.length) return '';
    var html = '';
    keys.forEach(function (k) {
      var label = FIELDS[k] || k;
      var v = details[k];
      if (k === 'changes' && v && v.length) {
        html += '<div class="drow"><span>' + esc(label) + '</span><b>' + v.length + '</b></div>';
        html += v.map(function (c) {
          return '<div class="dchange">' + esc(c.field || '') + ': ' + esc(c.from || 'فاضي') + ' بقى ' + esc(c.to || 'فاضي') + '</div>';
        }).join('');
        return;
      }
      if (v && typeof v === 'object') {
        var text = Array.isArray(v) ? v.map(valueText).join('، ') : valueText(v);
        html += '<div class="drow"><span>' + esc(label) + '</span><b>' + esc(text) + '</b></div>';
        return;
      }
      html += detailRow(label, valueText(v));
    });
    return '<div class="dsect">التفاصيل</div>' + html;
  }

  function openRow(id) {
    var r = state.rows.filter(function (x) { return x.logId === id; })[0];
    if (!r) return;
    el('aTitle').textContent = r.actionAr || r.action || 'تغيير';
    var html = '';
    html += detailRow('إمتى', fullWhen(r.at));
    html += detailRow('مين', who(r) + (r.actor ? ' — ' + r.actor : ''));
    html += detailRow('نوع الحساب', r.role === 'ADMIN' ? 'مدير المركز' : (r.role === 'EMPLOYEE' ? 'موظف' : r.role));
    html += detailRow('اللي حصل', r.summary);
    if (r.targetId) html += detailRow('رقم الحاجة', r.targetId);
    html += detailsHtml(r.details);
    el('aBody').innerHTML = html;
    el('aSheet').className = 'sheet open';
  }

  function build() {
    var sheet = el('aSheet');
    el('aClose').addEventListener('click', function () { sheet.className = 'sheet'; });
    sheet.addEventListener('click', function (ev) { if (ev.target === sheet) sheet.className = 'sheet'; });
    el('list').addEventListener('click', function (ev) {
      var row = ev.target.closest ? ev.target.closest('.lrow') : null;
      if (row) openRow(row.getAttribute('data-id'));
    });
  }

  function boot() {
    if (!Data.isDemo() && !Data.hasToken()) { location.replace(window.CONFIG.SIGNIN_PAGE); return; }
    el('signOut').addEventListener('click', function () { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); });
    build();
    Data.me().then(function (who_) {
      var admin = who_.role === 'ADMIN';
      el('meName').textContent = (who_ && String(who_.name || '').trim()) || (who_.email ? String(who_.email).split('@')[0] : 'ميعاد');
      el('meRole').textContent = admin ? 'مدير المركز' : 'موظف';
      if (window.Data.showAdminTabs) Data.showAdminTabs(admin);
      if (!admin) {
        document.querySelector('main.wrap').innerHTML = '<section class="panel"><div class="empty"><b>سجل التحركات للمدير بس.</b><p>الموظف بيشوف شغله من صفحة النهارده والحجوزات.</p></div></section>';
        return;
      }
      return load();
    }).catch(function (e) {
      if (e.code === 'NO_TOKEN' || e.code === 'INVALID_TOKEN') { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); return; }
      el('list').innerHTML = '<div class="empty"><b>' + esc(errText(e.code)) + '</b></div>';
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
