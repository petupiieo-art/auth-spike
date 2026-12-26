/* expenses.js - the centre's spending: one month at a time, one row per spend. Every read and write goes through
   Data.*, which is the only file that talks to the backend. */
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
  function isoToDate(iso) { var p = String(iso).split('-'); return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]), 12); }
  function dateToIso(d) {
    var m = ('0' + (d.getMonth() + 1)).slice(-2), day = ('0' + d.getDate()).slice(-2);
    return d.getFullYear() + '-' + m + '-' + day;
  }
  function shortDate(iso) { var p = String(iso || '').split('-'); return p.length === 3 ? Number(p[2]) + ' ' + (MONTHS[Number(p[1]) - 1] || '') : iso; }

  var state = { month: '', categories: [], admin: false };

  function say(text) {
    var box = el('formErr');
    if (!text) { box.className = 'formerr hidden'; box.textContent = ''; return; }
    box.className = 'formerr';
    box.textContent = text;
  }

  function errText(code) {
    if (code === 'AMOUNT_REQUIRED') return 'المبلغ مطلوب — اكتب المبلغ في خانة «المبلغ (ج.م)».';
    if (code === 'BAD_EXPENSE') return 'راجع البيانات: التاريخ والتصنيف والمبلغ مطلوبين، والمبلغ لازم يكون أكبر من صفر.';
    if (code === 'BAD_RANGE') return 'الفترة غلط: البداية بعد النهاية.';
    if (code === 'FORBIDDEN') return 'الشاشة دي للمدير بس.';
    if (code === 'STORE_NOT_READY') return 'قاعدة بيانات المركز لسه مش متظبطة.';
    if (code === 'BUSY') return 'في حد بيحفظ في نفس اللحظة. جرّب تاني.';
    return 'مش عارفين نحفظ دلوقتي (' + code + ').';
  }

  function monthBounds(month) {
    var p = month.split('-'), y = Number(p[0]), m = Number(p[1]);
    var first = month + '-01';
    var last = dateToIso(new Date(y, m, 0, 12));
    return { from: first, to: last };
  }

  function monthLabel(month) {
    var p = month.split('-');
    return (MONTHS[Number(p[1]) - 1] || '') + ' ' + p[0];
  }

  function shiftMonth(month, delta) {
    var p = month.split('-'), d = new Date(Number(p[0]), Number(p[1]) - 1 + delta, 1, 12);
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2);
  }

  function load(month) {
    el('monthLabel').textContent = monthLabel(month);
    el('list').innerHTML = '<div class="loading">بنجيب مصروفات الشهر…</div>';
    el('totalBox').innerHTML = '';
    var settled = false;
    var timer = setTimeout(function () {
      if (!settled) el('list').innerHTML = '<div class="empty"><b>السيرفر بياخد وقت أطول من المعتاد.</b><p>جرّب تحديث الصفحة بعد شوية.</p></div>';
    }, 25000);
    var b = monthBounds(month);
    return Data.expenses(b.from, b.to).then(function (d) {
      settled = true; clearTimeout(timer);
      state.month = month;
      state.categories = d.categories || [];
      render(d);
    }).catch(function (e) {
      settled = true; clearTimeout(timer);
      if (e.code === 'NO_TOKEN' || e.code === 'INVALID_TOKEN') { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); return; }
      el('list').innerHTML = '<div class="empty"><b>' + esc(errText(e.code)) + '</b></div>';
    });
  }

  // «شوفه في القايمة»: the new expense, marked, instead of a list to scan.
  function showExpense(expenseId) {
    if (!expenseId) return;
    var row = document.querySelector('#list .row[data-id="' + expenseId + '"]');
    if (!row) return;
    row.scrollIntoView({ block: 'center' });
    row.className = row.className.replace(' flash', '') + ' flash';
  }

  function render(d) {
    el('monthCount').textContent = d.count ? Data.counted(d.count, ['مصروف واحد', 'مصروفين', 'مصروفات', 'مصروف']) : 'مفيش مصروفات';
    el('totalBox').innerHTML = '<div class="mcard"><div class="k">إجمالي مصروفات ' + esc(monthLabel(state.month)) + '</div>' +
      '<div class="v tnum">' + esc(egp(d.total)) + '</div>' +
      '<div class="s">' + esc(Data.counted(d.count, ['مصروف واحد', 'مصروفين', 'مصروفات', 'مصروف'])) + '</div></div>';

    if (!d.expenses.length) {
      el('list').innerHTML = '<div class="empty"><b>مفيش مصروفات في الشهر ده</b><p>اضغط «مصروف جديد» وتضيف أول واحد.</p></div>';
      return;
    }
    el('list').innerHTML = d.expenses.map(function (x) {
      return '<div class="row" data-id="' + esc(x.expenseId || '') + '">' +
        '<div class="when"><b class="tnum">' + esc(shortDate(x.date)) + '</b><span>' + esc(x.category) + '</span></div>' +
        '<div class="who"><b>' + esc(x.item || x.category) + '</b><span>' + esc(x.notes || '') + '</span></div>' +
        '<div class="amt tnum">' + esc(egp(x.amount)) + '</div>' +
        '</div>';
    }).join('');
  }

  function openSheet() {
    say('');
    el('fDate').value = new Date().toLocaleDateString('en-CA');
    el('fAmount').value = '';
    el('fItem').value = '';
    el('fNotes').value = '';
    el('fCategory').innerHTML = state.categories.map(function (c) {
      return '<option value="' + esc(c) + '">' + esc(c) + '</option>';
    }).join('');
    el('sheet').className = 'sheet open';
    setTimeout(function () { el('fAmount').focus(); }, 120);
  }

  function closeSheet() { el('sheet').className = 'sheet'; }

  function save() {
    // An empty amount is refused here, before anything is sent: the sheet must never record a zero nobody typed.
    if (String(el('fAmount').value).trim() === '') {
      say(errText('AMOUNT_REQUIRED'));
      el('fAmount').focus();
      return;
    }
    var payload = {
      date: el('fDate').value,
      category: el('fCategory').value,
      amount: Number(el('fAmount').value),
      item: el('fItem').value.trim(),
      notes: el('fNotes').value.trim()
    };
    el('save').disabled = true;
    var what = (payload.item || payload.category) + ' · ' + egp(payload.amount) + ' · ' + shortDate(payload.date);
    var card = Saved.begin(what);
    Data.addExpense(payload).then(function (row) {
      el('save').disabled = false;
      closeSheet();
      Saved.ok(card, {
        what: what,
        onGo: function () { return load(state.month).then(function () { showExpense(row && row.expenseId); }); }
      });
      return load(state.month);
    }).catch(function (e) {
      el('save').disabled = false;
      if (e.code === 'NO_TOKEN' || e.code === 'INVALID_TOKEN') { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); return; }
      Saved.fail(card, { what: what, note: errText(e.code) });
    });
  }

  function boot() {
    if (!Data.isDemo() && !Data.hasToken()) { location.replace(window.CONFIG.SIGNIN_PAGE); return; }
    el('signOut').addEventListener('click', function () { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); });
    el('prev').addEventListener('click', function () { load(shiftMonth(state.month || currentMonth(), -1)); });
    el('next').addEventListener('click', function () { load(shiftMonth(state.month || currentMonth(), 1)); });
    el('add').addEventListener('click', openSheet);
    el('closeSheet').addEventListener('click', closeSheet);
    el('cancelSheet').addEventListener('click', closeSheet);
    el('save').addEventListener('click', save);

    Data.me().then(function (who) {
      state.admin = who.role === 'ADMIN';
      el('meName').textContent = (who && String(who.name || '').trim()) || (who.email ? String(who.email).split('@')[0] : 'ميعاد');
      el('meRole').textContent = state.admin ? 'مدير المركز' : 'موظف';
      if (window.Data.showAdminTabs) Data.showAdminTabs(state.admin);
      if (!state.admin) {
        // The centre's spending is not an employee's business: say so instead of showing an empty screen.
        document.querySelector('main.wrap').innerHTML = '<section class="panel"><div class="empty"><b>الشاشة دي للمدير بس.</b><p>المصروفات بتاعة المركز مش بتظهر للموظفين.</p></div></section>';
        el('add').style.display = 'none';
        return;
      }
      return load(currentMonth());
    }).catch(function (e) {
      if (e.code === 'NO_TOKEN' || e.code === 'INVALID_TOKEN') { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); return; }
      el('list').innerHTML = '<div class="empty"><b>' + esc(errText(e.code)) + '</b></div>';
    });
  }

  function currentMonth() { return new Date().toLocaleDateString('en-CA').slice(0, 7); }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
