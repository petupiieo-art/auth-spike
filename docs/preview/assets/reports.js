/* reports.js - the money for a period: revenue, the employees' share, the centre's share, the expenses and the net.
   Everything comes from Data.report(), which reads the same payment rows and the same المصروفات tab the other
   screens use, so a report can never disagree with the dashboard. */
(function () {
  'use strict';

  var MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

  function el(id) { return document.getElementById(id); }
  function num(n) { return Number(n || 0).toLocaleString('en-US'); }
  function egp(n) { return num(n) + ' ج.م'; }
  function esc(s) {
    return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function dateToIso(d) {
    var m = ('0' + (d.getMonth() + 1)).slice(-2), day = ('0' + d.getDate()).slice(-2);
    return d.getFullYear() + '-' + m + '-' + day;
  }
  function shortDate(iso) { var p = String(iso || '').split('-'); return p.length === 3 ? Number(p[2]) + ' ' + (MONTHS[Number(p[1]) - 1] || '') : iso; }
  function monthLabel(month) { var p = String(month).split('-'); return (MONTHS[Number(p[1]) - 1] || '') + ' ' + p[0]; }

  // The periods a clinic actually asks about: this month, last month, this week, and everything so far.
  function periodFor(kind, offset) {
    var today = new Date();
    var y = today.getFullYear(), m = today.getMonth();
    if (kind === 'week') {
      // The clinic's week starts on Saturday.
      var dow = (today.getDay() + 1) % 7;                    // Saturday = 0
      var start = new Date(y, m, today.getDate() - dow, 12);
      var end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6, 12);
      return { kind: kind, from: dateToIso(start), to: dateToIso(end), label: 'الأسبوع ده' };
    }
    if (kind === 'all') {
      return { kind: kind, from: '2020-01-01', to: dateToIso(today), label: 'من الأول' };
    }
    var mm = m + (offset || 0);
    var d = new Date(y, mm, 1, 12);
    var first = dateToIso(d);
    var last = dateToIso(new Date(d.getFullYear(), d.getMonth() + 1, 0, 12));
    return { kind: 'month', offset: (offset || 0), from: first, to: last, label: monthLabel(first.slice(0, 7)) };
  }

  var state = { period: null };

  function errorText(code) {
    if (code === 'FORBIDDEN') return 'التقارير للمدير بس.';
    if (code === 'BAD_RANGE') return 'الفترة غلط: البداية بعد النهاية.';
    if (code === 'STORE_NOT_READY') return 'قاعدة بيانات المركز لسه مش متظبطة.';
    return 'مش عارفين نحمّل التقرير (' + code + ').';
  }

  function card(k, v, s, dot) {
    return '<div class="stat"><div class="k"><i class="dot ' + (dot || '') + '"></i>' + esc(k) + '</div>' +
      '<div class="v tnum">' + esc(v) + '</div><div class="s">' + esc(s) + '</div></div>';
  }

  function render(d) {
    el('periodLabel').textContent = state.period.label;
    el('periodSub').textContent = shortDate(d.from) + ' — ' + shortDate(d.to);

    el('cards').innerHTML =
      '<div class="mcard"><div class="k">الإيراد</div><div class="v tnum">' + esc(egp(d.revenue)) + '</div>' +
      '<div class="s">' + esc(Data.counted(d.paymentCount, ['دفعة واحدة', 'دفعتين', 'دفعات', 'دفعة'])) + '</div></div>' +
      '<div class="mcard"><div class="k">نصيب الموظفين</div><div class="v tnum">' + esc(egp(d.employeeTotal)) + '</div>' +
      '<div class="s">من الإيراد</div></div>' +
      '<div class="mcard"><div class="k">نصيب المركز</div><div class="v tnum">' + esc(egp(d.centreTotal)) + '</div>' +
      '<div class="s">قبل المصروفات</div></div>' +
      '<div class="mcard"><div class="k">المصروفات</div><div class="v tnum">' + esc(egp(d.expenses)) + '</div>' +
      '<div class="s">' + esc(Data.counted(d.expenseCount, ['مصروف واحد', 'مصروفين', 'مصروفات', 'مصروف'])) + '</div></div>' +
      '<div class="mcard"><div class="k">الصافي</div><div class="v tnum">' + esc(egp(d.net)) + '</div>' +
      '<div class="s">نصيب المركز − المصروفات</div></div>';

    var rows = (d.employees || []).filter(function (x) { return x.payments > 0; });
    el('staffTable').innerHTML = rows.length ? rows.map(function (x) {
      return '<div class="row">' +
        '<div class="when"><b>' + esc(x.name || x.employeeId) + '</b><span>' + esc(x.pct === null || x.pct === undefined ? '' : num(x.pct) + '%') + '</span></div>' +
        '<div class="who"><span>' + esc(Data.counted(x.payments, ['جلسة واحدة', 'جلستين', 'جلسات', 'جلسة'])) + '</span></div>' +
        '<div style="text-align:end"><div class="amt tnum">' + esc(egp(x.employeeShare)) + '</div>' +
        '<div class="s">منها للمركز ' + esc(egp(x.adminShare)) + '</div></div>' +
        '</div>';
    }).join('') : '<div class="empty"><b>مفيش دفعات في الفترة دي</b></div>';

    var cats = (d.categories || []).map(function (c) {
      return { name: c, amount: Number((d.byCategory || {})[c] || 0) };
    }).filter(function (c) { return c.amount > 0; });
    el('catTable').innerHTML = cats.length ? cats.map(function (c) {
      return '<div class="row"><div class="when"><b>' + esc(c.name) + '</b></div>' +
        '<div class="who"></div><div class="amt tnum">' + esc(egp(c.amount)) + '</div></div>';
    }).join('') : '<div class="empty"><b>مفيش مصروفات في الفترة دي</b></div>';
  }

  function load(period) {
    state.period = period;
    el('periodLabel').textContent = period.label;
    el('periodSub').textContent = shortDate(period.from) + ' — ' + shortDate(period.to);
    el('cards').innerHTML = '<div class="loading">بنجهّز التقرير…</div>';
    el('staffTable').innerHTML = '';
    el('catTable').innerHTML = '';
    var settled = false;
    var timer = setTimeout(function () {
      if (!settled) el('cards').innerHTML = '<div class="empty"><b>السيرفر بياخد وقت أطول من المعتاد.</b><p>جرّب تحديث الصفحة بعد شوية.</p></div>';
    }, 25000);
    Data.report(period.from, period.to).then(function (d) {
      settled = true; clearTimeout(timer);
      render(d);
    }).catch(function (e) {
      settled = true; clearTimeout(timer);
      if (e.code === 'NO_TOKEN' || e.code === 'INVALID_TOKEN') { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); return; }
      el('cards').innerHTML = '<div class="empty"><b>' + esc(errorText(e.code)) + '</b></div>';
    });
  }

  function boot() {
    if (!Data.isDemo() && !Data.hasToken()) { location.replace(window.CONFIG.SIGNIN_PAGE); return; }
    el('signOut').addEventListener('click', function () { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); });
    el('prev').addEventListener('click', function () {
      var p = state.period || periodFor('month', 0);
      if (p.kind !== 'month') { load(periodFor('month', 0)); return; }
      load(periodFor('month', (p.offset || 0) - 1));
    });
    el('next').addEventListener('click', function () {
      var p = state.period || periodFor('month', 0);
      if (p.kind !== 'month') { load(periodFor('month', 0)); return; }
      load(periodFor('month', Math.min(0, (p.offset || 0) + 1)));
    });

    Data.me().then(function (who) {
      var admin = who.role === 'ADMIN';
      el('meName').textContent = (who && String(who.name || '').trim()) || (who.email ? String(who.email).split('@')[0] : 'ميعاد');
      el('meRole').textContent = admin ? 'مدير المركز' : 'موظف';
      if (window.Data.showAdminTabs) Data.showAdminTabs(admin);
      if (!admin) {
        document.querySelector('main.wrap').innerHTML = '<section class="panel"><div class="empty"><b>التقارير للمدير بس.</b><p>الموظف بيشوف نصيبه من صفحة النهارده.</p></div></section>';
        return;
      }
      return load(periodFor('month', 0));
    }).catch(function (e) {
      if (e.code === 'NO_TOKEN' || e.code === 'INVALID_TOKEN') { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); return; }
      el('cards').innerHTML = '<div class="empty"><b>' + esc(errorText(e.code)) + '</b></div>';
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
