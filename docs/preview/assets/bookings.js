/* bookings.js - the working screen: one day, add a booking, edit one. Every read and write goes through Data.*,
   and the backend decides what this person may see and change. */
(function () {
  'use strict';

  var MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  var DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  var STATUS_AR = { SCHEDULED: 'محجوز', COMPLETED: 'تم', CANCELLED: 'ملغي', NOSHOW: 'لم يحضر' };
  var STATUS_CLASS = { SCHEDULED: 'st', COMPLETED: 'st done', CANCELLED: 'st cancel', NOSHOW: 'st noshow' };

  var state = { date: '', today: '', data: null, editing: null, admin: false };

  function el(id) { return document.getElementById(id); }
  function num(n) { return Number(n || 0).toLocaleString('en-US'); }
  function egp(n) { return num(n) + ' ج.م'; }
  function clock(hhmm) {
    var raw = String(hhmm === undefined || hhmm === null ? '' : hhmm).trim();
    if (!raw || raw.indexOf(':') === -1) return '';
    var p = raw.split(':'), h = Number(p[0]);
    if (isNaN(h)) return '';
    var s = h < 12 ? 'ص' : 'م', h12 = h % 12; if (h12 === 0) h12 = 12;
    return h12 + ':' + p[1] + ' ' + s;
  }
  function isoToDate(iso) { var p = String(iso).split('-'); return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]), 12); }
  function dateToIso(d) {
    var m = ('0' + (d.getMonth() + 1)).slice(-2), day = ('0' + d.getDate()).slice(-2);
    return d.getFullYear() + '-' + m + '-' + day;
  }
  function shift(iso, days) { var d = isoToDate(iso); d.setDate(d.getDate() + days); return dateToIso(d); }
  function longLabel(iso) { var d = isoToDate(iso); return DAYS[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear(); }
  function esc(s) {
    return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function say(text) {
    var box = el('formErr');
    if (!text) { box.className = 'formerr hidden'; box.textContent = ''; return; }
    box.className = 'formerr';
    box.textContent = text;
  }

  function errText(code) {
    if (code === 'NOT_LINKED') return 'حسابك مش مربوط بموظف. كلّم المدير يربط حسابك بموظف في شيت الموظفين.';
    if (code === 'BOOKING_CLASH') return 'الميعاد ده محجوز بالفعل — غيّر الوقت أو الغرفة.';
    if (code === 'BAD_BOOKING') return 'راجع البيانات: الغرفة واسم العميل مطلوبين، والوقت مطلوب للحجز الجديد.';
    if (code === 'NOT_FOUND') return 'الحجز ده مش موجود أو مش بتاعك.';
    if (code === 'STORE_NOT_READY') return 'قاعدة بيانات المركز لسه مش متظبطة.';
    if (code === 'BUSY') return 'في حد بيحفظ في نفس اللحظة. جرّب تاني.';
    if (code === 'BAD_PAYMENT') return 'الجلسة دي ملهاش سعر، فمفيش مبلغ يتسجل. حدد السعر الأول.';
    return 'مش عارفين نحفظ دلوقتي (' + code + ').';
  }

  function load(date) {
    el('list').innerHTML = '<div class="loading">بنجيب حجوزات اليوم…</div>';
    // A request that never answers must not leave the page looking like it is still loading: say so instead.
    var settled = false;
    var timer = setTimeout(function () {
      if (!settled) el('list').innerHTML = '<div class="empty"><b>السيرفر بياخد وقت أطول من المعتاد.</b><p>جرّب تحديث الصفحة بعد شوية.</p></div>';
    }, 25000);
    return Data.bookings(date).then(function (d) {
      settled = true; clearTimeout(timer);
      state.date = d.date || date;
      state.data = d;
      render();
    }).catch(function (e) {
      settled = true; clearTimeout(timer);
      if (e.code === 'NO_TOKEN' || e.code === 'INVALID_TOKEN') {
        Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); return;
      }
      el('list').innerHTML = '<div class="empty"><b>' + esc(errText(e.code)) + '</b></div>';
    });
  }

  function render() {
    var d = state.data;
    state.today = state.today || d.date;
    el('dayLabel').textContent = state.date === state.today ? 'النهارده' : longLabel(state.date);
    if (state.date === state.today) el('dayLabel').textContent = 'النهارده · ' + longLabel(state.date);
    el('dayCount').textContent = d.bookings.length
      ? Data.counted(d.bookings.length, ['حجز واحد', 'حجزين', 'حجوزات', 'حجز'])
      : 'مفيش حجوزات';

    if (!d.bookings.length) {
      el('list').innerHTML = '<div class="empty">' +
        '<div class="ic"><svg viewBox="0 0 24 24"><rect x="3" y="4.5" width="18" height="16" rx="4"></rect><path d="M3 9.5h18M8 3v3M16 3v3"></path></svg></div>' +
        '<b>مفيش حجوزات في اليوم ده</b><p>اضغط «حجز جديد» وتضيف أول واحد.</p></div>';
      return;
    }

    el('list').innerHTML = d.bookings.map(function (b, i) {
      var who = state.admin && b.employeeId ? '<span>' + esc(b.room) + ' · ' + esc(nameOf(b.employeeId)) + '</span>' : '<span>' + esc(b.room) + '</span>';
      var paid = b.paid ? '<span class="paid">مدفوع</span>' : '<span class="unpaid">لسه</span>';
      return '<div class="row" data-i="' + i + '">' +
        '<div class="when"><b class="tnum">' + esc(clock(b.time) || 'بدون وقت') + '</b><span>' + esc(b.durationMin) + 'د</span></div>' +
        '<div class="who"><b>' + esc(b.client || 'بدون اسم') + '</b>' + who + '</div>' +
        '<div style="text-align:end"><span class="chip ' + (STATUS_CLASS[b.status] || 'st') + '">' + esc(STATUS_AR[b.status] || b.status) + '</span>' +
        '<div class="amt tnum" style="margin-top:4px">' + esc(egp(b.amount)) + paid + '</div></div>' +
        '</div>';
    }).join('');
  }

  function nameOf(employeeId) {
    var s = (state.data.staff || []).filter(function (x) { return x.employeeId === employeeId; })[0];
    return s ? s.name : employeeId;
  }

  function openSheet(booking) {
    state.editing = booking || null;
    say('');
    el('sheetTitle').textContent = booking ? 'تعديل الحجز' : 'حجز جديد';
    el('statusWrap').className = booking ? '' : 'hidden';
    el('fTime').value = booking ? booking.time : '';
    el('fDur').value = String(booking ? booking.durationMin : 60);
    el('fClient').value = booking ? booking.client : '';
    el('fAmount').value = booking ? booking.amount : '';
    el('fPaid').value = booking && booking.paid ? '1' : '';
    el('fMethod').value = booking && booking.method ? booking.method : 'CASH';
    el('methodWrap').className = booking && booking.paid ? '' : 'hidden';
    showPaid(booking);
    el('fStatus').value = booking ? booking.status : 'SCHEDULED';
    fillSelect(el('fRoom'), (state.data.rooms || []).map(function (r) { return { v: r.roomId, t: r.name }; }), booking ? booking.roomId : '');
    var staff = state.data.staff || [];
    el('empWrap').className = state.admin ? '' : 'hidden';
    if (state.admin) {
      // Each person is shown with the percentage he set for them in the Staff tab, so the split is visible before saving.
      fillSelect(el('fEmp'), staff.map(function (s) {
        return { v: s.employeeId, t: s.sharePct === null || s.sharePct === undefined ? s.name : s.name + ' · ' + s.sharePct + '%' };
      }), booking ? booking.employeeId : '');
    }
    el('sheet').className = 'sheet open';
    setTimeout(function () { el('fClient').focus(); }, 120);
  }

  // What was actually taken for this session: the payment row behind the flag, or nothing when it is unpaid.
  function showPaid(booking) {
    var box = el('paidBox');
    if (!booking || !booking.paid || !(booking.paidAmount > 0)) { box.className = 'hidden'; el('paidLine').textContent = ''; return; }
    box.className = '';
    var when = booking.paidDate ? ' · ' + shortDate(booking.paidDate) : '';
    el('paidLine').textContent = 'مدفوع ' + egp(booking.paidAmount) + (booking.method ? ' · ' + methodAr(booking.method) : '') + when;
  }

  function methodAr(m) {
    return ({ CASH: 'كاش', TRANSFER: 'تحويل', WALLET: 'محفظة' })[String(m).toUpperCase()] || m;
  }

  function shortDate(iso) {
    var p = String(iso || '').split('-');
    return p.length === 3 ? Number(p[2]) + ' ' + (MONTHS[Number(p[1]) - 1] || '') : iso;
  }

  function fillSelect(sel, items, value) {
    sel.innerHTML = items.map(function (i) {
      return '<option value="' + esc(i.v) + '"' + (i.v === value ? ' selected' : '') + '>' + esc(i.t) + '</option>';
    }).join('');
  }

  function closeSheet() { el('sheet').className = 'sheet'; state.editing = null; }

  function save() {
    var payload = {
      date: state.date,
      time: el('fTime').value,
      durationMin: Number(el('fDur').value),
      clientName: el('fClient').value.trim(),
      roomId: el('fRoom').value,
      amount: Number(el('fAmount').value || 0),
      paid: el('fPaid').value === '1',
      method: el('fPaid').value === '1' ? el('fMethod').value : ''
    };
    if (state.admin) payload.employeeId = el('fEmp').value;
    var done;
    if (state.editing) {
      payload.bookingId = state.editing.bookingId;
      payload.status = el('fStatus').value;
      done = Data.updateBooking(payload);
    } else {
      done = Data.addBooking(payload);
    }
    el('save').disabled = true;
    done.then(function () {
      el('save').disabled = false;
      closeSheet();
      return load(state.date);
    }).catch(function (e) {
      el('save').disabled = false;
      if (e.code === 'NO_TOKEN' || e.code === 'INVALID_TOKEN') { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); return; }
      say(errText(e.code));
    });
  }

  function boot() {
    if (!Data.isDemo() && !Data.hasToken()) { location.replace(window.CONFIG.SIGNIN_PAGE); return; }
    el('signOut').addEventListener('click', function () { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); });
    el('prev').addEventListener('click', function () { load(shift(state.date || state.today, -1)); });
    el('next').addEventListener('click', function () { load(shift(state.date || state.today, 1)); });
    el('add').addEventListener('click', function () { openSheet(null); });
    el('closeSheet').addEventListener('click', closeSheet);
    el('cancelSheet').addEventListener('click', closeSheet);
    el('save').addEventListener('click', save);
    el('fPaid').addEventListener('change', function () {
      el('methodWrap').className = el('fPaid').value === '1' ? '' : 'hidden';
    });
    el('unpay').addEventListener('click', function () {
      if (!state.editing) return;
      el('unpay').disabled = true;
      Data.unpayBooking({ bookingId: state.editing.bookingId }).then(function () {
        el('unpay').disabled = false;
        closeSheet();
        return load(state.date);
      }).catch(function (e) {
        el('unpay').disabled = false;
        say(errText(e.code));
      });
    });
    el('list').addEventListener('click', function (ev) {
      var row = ev.target.closest ? ev.target.closest('.row') : null;
      if (!row || !state.data) return;
      var b = state.data.bookings[Number(row.getAttribute('data-i'))];
      if (b) openSheet(b);
    });

    Data.me().then(function (who) {
      state.admin = who.role === 'ADMIN';
      state.today = new Date().toLocaleDateString('en-CA');
      el('meName').textContent = (who && String(who.name || '').trim()) || (who.email ? String(who.email).split('@')[0] : 'ميعاد');
      el('meRole').textContent = state.admin ? 'مدير المركز' : 'موظف';
      if (Data.isDemo()) {
        el('demoChip').className = 'chip amber';
        state.today = '2026-12-26';
        el('meName').textContent = 'ياسمين';
        el('meRole').textContent = 'مدير المركز';
      }
      return load(state.today);
    }).catch(function (e) {
      if (e.code === 'NO_TOKEN' || e.code === 'INVALID_TOKEN') { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); return; }
      el('list').innerHTML = '<div class="empty"><b>' + esc(errText(e.code)) + '</b></div>';
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
