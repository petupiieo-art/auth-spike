/* settings.js - الإعدادات: the employees' percentages, edited here instead of in the sheet. One write (setShares)
   does the careful part: the percentage in Staff and the split on every one of that employee's existing payment rows
   move together, in one locked pass, and the reply says how many rows changed. The admin sees the whole centre; an
   employee never reaches this page (the backend refuses the write, and the page refuses to draw it). */
(function () {
  'use strict';

  var state = { staff: [], changed: 0 };

  function el(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function num(n) { return Number(n || 0).toLocaleString('en-US'); }
  function egp(n) { return num(n) + ' ج.م'; }

  function errText(code) {
    if (code === 'ROOM_SHARE_SET') return 'في غرفة لها نسبة لوحدها، فالنسبة دي مش هتتقسم صح. ظبّط نسب الغرف في الشيت الأول.';
    if (code === 'BAD_SHARE') return 'النسبة لازم تكون رقم من 0 لـ 100.';
    if (code === 'NOT_FOUND') return 'الموظف مش موجود في جدول الموظفين.';
    if (code === 'FORBIDDEN') return 'الشاشة دي للمدير بس.';
    if (code === 'STORE_NOT_READY') return 'قاعدة بيانات المركز لسه مش متظبطة.';
    if (code === 'BUSY') return 'في حد بيحفظ في نفس اللحظة. جرّب تاني.';
    return 'حصلت مشكلة (' + code + ').';
  }

  function render() {
    el('sCount').textContent = Data.counted(state.staff.length, ['موظف واحد', 'موظفين', 'موظفين', 'موظف']);
    el('list').innerHTML = state.staff.map(function (s, i) {
      return '<div class="srow" data-i="' + i + '">' +
        '<div class="sname"><b>' + esc(s.name || s.employeeId) + '</b><span>' + esc(s.employeeId) + '</span></div>' +
        '<input class="sinp" type="number" min="0" max="100" step="1" inputmode="numeric" value="' + esc(s.sharePct) + '" data-i="' + i + '">' +
        '<span class="spct">%</span>' +
      '</div>';
    }).join('') +
    '<div class="srow"><div class="sname"><b>حفظ النسب</b><span>بيتحسب على الدفعات القديمة كمان</span></div>' +
    '<button class="btn primary" type="button" id="sSave">حفظ</button></div>';
  }

  function load() {
    el('list').innerHTML = '<div class="loading">بنجيب الموظفين…</div>';
    return Data.bookings('').then(function (d) {
      state.staff = (d && d.staff) || [];
      render();
    }).catch(function (e) {
      if (e.code === 'NO_TOKEN' || e.code === 'INVALID_TOKEN') { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); return; }
      el('list').innerHTML = '<div class="empty"><b>' + esc(errText(e.code)) + '</b></div>';
      el('sCount').textContent = '';
    });
  }

  function save() {
    var inputs = [].slice.call(document.querySelectorAll('.sinp'));
    var shares = inputs.map(function (inp) {
      var i = Number(inp.getAttribute('data-i'));
      return { employeeId: state.staff[i].employeeId, pct: Number(inp.value) };
    });
    var card = Saved.begin('حفظ نسب ' + shares.length + ' موظف');
    var btn = el('sSave');
    if (btn) { btn.disabled = true; btn.textContent = 'بيتحفظ…'; }
    Data.setShares(shares).then(function (r) {
      var changed = Number((r && r.changed) || 0);
      var line = shares.map(function (s) { return s.employeeId + ' ' + s.pct + '%'; }).join(' · ');
      Saved.ok(card, { what: line + ' — ' + (changed ? changed + ' دفعة اتعدلت' : 'مفيش دفعة اتعدلت') });
      var employees = (r && r.employees) || [];
      el('sCentre').textContent = changed ? changed + ' دفعة اتحسبت من جديد' : 'مفيش تغيير في الدفعات';
      el('centre').innerHTML = employees.map(function (e) {
        return '<div class="srow"><div class="sname"><b>' + esc(e.employeeId) + '</b>' +
          '<span>' + esc(num(e.payments) + ' دفعة · ' + egp(e.total)) + '</span></div>' +
          '<span class="spct">' + esc(num(e.employeeShare) + ' / ' + num(e.adminShare)) + '</span></div>';
      }).join('') + (employees.length ? '<div class="srow"><div class="sname"><span>نصيب الموظف / نصيب المركز</span></div></div>' : '');
      if (btn) { btn.disabled = false; btn.textContent = 'حفظ'; }
      return load();
    }).catch(function (e) {
      Saved.fail(card, { what: 'نسب الموظفين', note: errText(e && e.code) });
      if (btn) { btn.disabled = false; btn.textContent = 'حفظ'; }
    });
  }

  function boot() {
    if (!Data.isDemo() && !Data.hasToken()) { location.replace(window.CONFIG.SIGNIN_PAGE); return; }
    el('signOut').addEventListener('click', function () { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); });
    el('list').addEventListener('click', function (ev) {
      if (ev.target && ev.target.id === 'sSave') save();
    });
    Data.me().then(function (who) {
      var admin = who.role === 'ADMIN';
      el('meName').textContent = (who && String(who.name || '').trim()) || (who.email ? String(who.email).split('@')[0] : 'ميعاد');
      el('meRole').textContent = admin ? 'مدير المركز' : 'موظف';
      if (window.Data.showAdminTabs) Data.showAdminTabs(admin);
      var gear = el('goSettings');
      if (gear) gear.className = 'icon-btn admin-only' + (admin ? ' show' : ' hidden');
      if (!admin) {
        document.querySelector('main.wrap').innerHTML = '<section class="panel"><div class="empty"><b>الإعدادات للمدير بس.</b><p>الموظف بيشوف شغله من صفحة النهارده والحجوزات.</p></div></section>';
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
