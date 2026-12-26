/* dashboard.js - draws the day for whoever is signed in. Every number comes from Data.dashboard(), which comes from
   the backend: nothing here decides what a person may see. */
(function () {
  'use strict';
  var shown = null;        // the last reply, so a tap can patch its row instead of refetching

  var MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  var DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

  function el(id) { return document.getElementById(id); }
  function num(n) { return Number(n || 0).toLocaleString('en-US'); }
  function egp(n) { return num(n) + ' ج.م'; }
  function parts(iso) { var p = String(iso || '').split('-'); return { y: p[0], m: Number(p[1]), d: Number(p[2]) }; }
  function dateLabel(iso) { var p = parts(iso); return p.d ? p.d + ' ' + (MONTHS[p.m - 1] || '') + ' ' + p.y : ''; }
  function dayOf(iso) { var p = parts(iso); return p.d ? DAYS[new Date(p.y + '-' + ('0' + p.m).slice(-2) + '-' + ('0' + p.d).slice(-2) + 'T12:00:00').getDay()] : ''; }
  function clock(hhmm) {
    var raw = String(hhmm === undefined || hhmm === null ? '' : hhmm).trim();
    if (!raw || raw.indexOf(':') === -1) return '';
    var p = raw.split(':'), h = Number(p[0]);
    if (isNaN(h)) return '';
    var suffix = h < 12 ? 'ص' : 'م';
    var h12 = h % 12; if (h12 === 0) h12 = 12;
    return h12 + ':' + p[1] + ' ' + suffix;
  }
  function relative(iso, today) {
    if (iso === today) return 'النهارده';
    var t = new Date(today + 'T12:00:00'), d = new Date(iso + 'T12:00:00');
    if (Math.round((d - t) / 86400000) === 1) return 'بكرة';
    return dayOf(iso);
  }
  function esc(s) {
    return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function fail(text, detail) {
    var wrap = document.querySelector('main.wrap');
    wrap.innerHTML = '<section class="panel"><div class="empty">' +
      '<div class="ic"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"></circle><path d="M12 8h.01M11 12h1v4h1"></path></svg></div>' +
      '<b>' + esc(text) + '</b><p>' + esc(detail || '') + '</p></div></section>';
  }

  function errorText(code) {
    if (code === 'NOT_LINKED') return ['حسابك مش مربوط بموظف.', 'كلّم المدير يربط حسابك بموظف في شيت الموظفين، وبعدها ادخل تاني.'];
    if (code === 'NOT_AUTHORIZED') return ['الحساب ده مش مسجل في النظام.', 'كلّم المدير يضيفك بالحساب ده، وبعدها ادخل تاني.'];
    if (code === 'STORE_NOT_READY') return ['قاعدة بيانات المركز لسه مش متظبطة.', 'ملف البيانات أو أحد تبويباته ناقص. كلّم المدير.'];
    if (code === 'USER_CONFIG_ERROR' || code === 'ROLE_INVALID' || code === 'EMPLOYEE_ID_MISSING') return ['في مشكلة في إعدادات حسابك.', 'كلّم المدير يظبط صلاحيتك أو رقم الموظف.'];
    if (code === 'AUTH_UNAVAILABLE' || code === 'SERVER_ERROR' || code === 'BUSY') return ['الخدمة مش متاحة دلوقتي.', 'جرّب تحديث الصفحة بعد شوية.'];
    return ['مش عارفين نحمّل بيانات النهارده.', '(' + code + ')'];
  }

  function statCard(k, v, s, dot) {
    return '<div class="stat"><div class="k"><i class="dot ' + (dot || '') + '"></i>' + esc(k) + '</div>' +
      '<div class="v tnum">' + esc(v) + '</div><div class="s">' + esc(s) + '</div></div>';
  }

  function render(d) {
    var admin = d.scope === 'ADMIN';
    var t = d.todayStats || {};
    var m = d.money || {};
    var me = d.me || {};

    if (window.Data.isDemo()) {
      var chip = el('demoChip');
      if (chip) chip.className = 'chip amber';
    }

    if (window.Data.showAdminTabs) Data.showAdminTabs(admin);
    el('meName').textContent = me.name || 'ميعاد';
    el('meRole').textContent = admin ? 'مدير المركز' : ('موظف' + (me.room ? ' · ' + me.room : ''));
    el('dayLabel').textContent = (d.weekday ? d.weekday + ' ' : '') + dateLabel(d.today);
    el('dayDate').textContent = 'أسبوع المركز من ' + dateLabel(d.weekStart);

    el('heroLabel').textContent = admin ? 'جلسات النهارده' : 'جلساتي النهارده';
    el('heroN').textContent = num(t.sessions);
    el('heroOf').textContent = 'من ' + num(t.capacity) + ' ميعاد';
    var pct = t.capacity ? Math.min(100, Math.round((t.sessions / t.capacity) * 100)) : 0;
    el('heroBar').style.width = pct + '%';
    el('heroSub').textContent = num(t.open) + ' لسه فاضي';
    el('heroSub2').textContent = admin
      ? num(t.booked) + ' محجوز · ' + num(t.completed) + ' تم'
      : (me.sharePct !== null && me.sharePct !== undefined ? 'نصيبك ' + num(me.sharePct) + '%' : num(t.booked) + ' محجوز');

    el('stats').innerHTML =
      statCard('محجوز', num(t.booked), 'لسه جاي', '') +
      statCard('تم', num(t.completed), 'خلصت خلاص', 'green') +
      statCard('لسه فاضي', num(t.open), 'من ' + num(t.capacity) + ' ميعاد', 'grey') +
      statCard('ملغي / لم يحضر', num((t.cancelled || 0) + (t.noshow || 0)), 'النهارده', 'red');

    el('money').innerHTML =
      '<div class="mcard"><div class="k">' + (admin ? 'إيراد النهارده' : 'نصيبي النهارده') + '</div>' +
      '<div class="v tnum">' + esc(egp(m.today)) + '</div><div class="s">' + Data.counted(m.todayPayments, ['دفعة واحدة', 'دفعتين', 'دفعات', 'دفعة']) + '</div></div>' +
      '<div class="mcard"><div class="k">' + (admin ? 'إيراد الأسبوع' : 'نصيبي الأسبوع ده') + '</div>' +
      '<div class="v tnum">' + esc(egp(m.week)) + '</div><div class="s">' + Data.counted(m.weekPayments, ['دفعة واحدة', 'دفعتين', 'دفعات', 'دفعة']) + ' من السبت</div></div>';

    shown = d;
    el('nextTitle').textContent = admin ? 'الجلسات الجاية' : 'جلساتي الجاية';
    el('nextMeta').textContent = (d.next && d.next.length) ? Data.counted(d.next.length, ['جلسة واحدة', 'جلستين', 'جلسات', 'جلسة']) : '';
    var list = el('nextList');
    if (!d.next || !d.next.length) {
      list.innerHTML = '<div class="empty">' +
        '<div class="ic"><svg viewBox="0 0 24 24"><rect x="3" y="4.5" width="18" height="16" rx="4"></rect><path d="M3 9.5h18M8 3v3M16 3v3"></path></svg></div>' +
        '<b>مفيش جلسات جاية</b><p>' + (admin ? 'أول ما تتحجز جلسة هتظهر هنا.' : 'مفيش حجوزات عليك بعد كده.') + '</p></div>';
    } else {
      list.innerHTML = d.next.map(function (x, i) {
        var paid = x.paid
          ? '<span class="paid">مدفوع</span>'
          : '<span class="unpaid">لسه</span>';
        // The same two taps as the day list, on today's sessions only: a future session is not attended yet.
        var acts = x.date === d.today ? window.Quick.strip({ status: 'SCHEDULED', paid: x.paid, amount: x.amount }, i) : '';
        return '<div class="row" data-i="' + i + '">' +
          '<div class="when"><b class="tnum">' + esc(clock(x.time) || 'بدون وقت') + '</b><span>' + esc(relative(x.date, d.today)) + '</span></div>' +
          '<div class="who"><b>' + esc(x.client || 'بدون اسم') + '</b><span>' + esc(x.room || '') + '</span></div>' +
          '<div class="amt tnum">' + esc(egp(x.amount)) + paid + '</div>' +
          '<div class="acts">' + acts + '</div></div>';
      }).join('');
    }

    el('scopeText').textContent = admin
      ? 'إنت شايف المركز كله: حجوزات كل الموظفين والغرف، والإيراد كامل.'
      : 'إنت بتشوف حجوزاتك إنت بس ونصيبك من الإيراد. حجوزات باقي المركز مش ظاهرة لك.';
    el('foot').textContent = 'آخر تحديث ' + clock(new Date().toTimeString().slice(0, 5)) + ' · البيانات من Google Sheets';
  }

  // The row changes at once, but the totals above it are the server's numbers: they are fetched again rather than
  // added up here, so nothing on this screen is a figure the backend did not say.
  var refreshTimer = null;
  function refreshSoon() {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(function () {
      Data.dashboard().then(function (d) { render(d); }).catch(function () { /* the row already shows the truth */ });
    }, 600);
  }

  function load() {
    var out = el('signOut');
    if (out) out.addEventListener('click', function () { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); });

    // A failure has to be visible. Before this, an error in the page left the shell on screen with no numbers and
    // no explanation, which reads exactly like a page still loading.
    window.addEventListener('error', function (ev) {
      fail('حصل خطأ في الصفحة.', String((ev && ev.message) || ''));
    });

    if (!window.Data.isDemo() && !Data.hasToken()) { location.replace(window.CONFIG.SIGNIN_PAGE); return; }

    var list = el('nextList');
    if (list) list.innerHTML = '<div class="loading">بنجيب بيانات النهارده…</div>';
    if (list && !list.getAttribute('data-wired')) {
      list.setAttribute('data-wired', '1');
      list.addEventListener('click', function (ev) {
        var rowEl = ev.target.closest ? ev.target.closest('.row') : null;
        var button = ev.target.closest ? ev.target.closest('.act') : null;
        if (!button) {
          // Opening a session from the dashboard: the whole record, and the actions, without leaving the page.
          if (!rowEl || !shown || !shown.next) return;
          var item = shown.next[Number(rowEl.getAttribute('data-i'))];
          if (!item) return;
          Detail.open(item, { onChanged: function () { refreshSoon(); } });
          return;
        }
        if (!shown || !shown.next) return;
        var x = shown.next[Number(button.getAttribute('data-i'))];
        if (!x) return;
        var b = { bookingId: x.bookingId, status: 'SCHEDULED', paid: x.paid, amount: x.amount, method: x.method || '' };
        var kind = button.getAttribute('data-act');
        var card = Saved.begin(kind === 'attend' ? 'تسجيل حضور ' + (x.client || 'الجلسة') : 'تسجيل ' + egp(x.amount) + ' مدفوعة');
        Quick.tap(kind, b, {
          label: kind === 'attend' ? 'تم تسجيل حضور ' + (x.client || 'الجلسة') : 'تم تسجيل ' + egp(x.amount) + ' مدفوعة',
          apply: function (patch) {
            for (var k in patch) { if (Object.prototype.hasOwnProperty.call(patch, k)) { b[k] = patch[k]; x[k] = patch[k]; } }
            render(shown);
          },
          failed: function (code) { Saved.fail(card, { what: (x.client || '') + ' · ' + egp(x.amount), note: errorText(code)[0] }); },
          undone: function () { refreshSoon(); }
        }).then(function (r) {
          var row = r && r.booking ? r.booking : x;
          var what = String(row.client || x.client || '');
          if (row.time || x.time) what += ' · ' + clock(row.time || x.time);
          what += ' · ' + egp(row.amount === undefined ? x.amount : row.amount);
          what += row.paid ? ' · مدفوع' : (row.status === 'COMPLETED' ? ' · تم' : '');
          Saved.ok(card, { what: what, onGo: function () { location.href = 'bookings.html'; } });
          refreshSoon();
        }).catch(function () { /* the row is already back */ });
      });
    }
    var settled = false;
    var timer = setTimeout(function () {
      if (!settled) fail('السيرفر بياخد وقت أطول من المعتاد.', 'جرّب تحديث الصفحة بعد شوية.');
    }, 25000);

    Data.dashboard().then(function (d) {
      settled = true; clearTimeout(timer);
      render(d);
    }).catch(function (e) {
      settled = true; clearTimeout(timer);
      if (e && (e.code === 'NO_TOKEN' || e.code === 'INVALID_TOKEN')) {
        Data.signOut();
        location.replace(window.CONFIG.SIGNIN_PAGE);
        return;
      }
      var msg = errorText(e && e.code);
      fail(msg[0], msg[1]);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load);
  else load();
})();
