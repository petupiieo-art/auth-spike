/* detail.js - one session, opened. Tapping a session anywhere shows the whole record and the two or three things
   that can be done to it from there: attend, pay, cancel, and the way back (a done session goes back to not-done,
   a cancelled one goes back to booked). Every action is the same call the booking form makes, so the rules do not
   fork: the server decides, this file only shows the result and asks the page to redraw the row. */
window.Detail = (function () {
  'use strict';

  var sheet = null;        // the panel
  var booking = null;      // what is open
  var handlers = {};       // {onChanged(row), onEdit(booking)}

  function esc(s) {
    return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function num(n) { return Number(n || 0).toLocaleString('en-US'); }
  function egp(n) { return num(n) + ' ج.م'; }
  var MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  function shortDate(iso) {
    var p = String(iso || '').split('-');
    return p.length === 3 ? Number(p[2]) + ' ' + (MONTHS[Number(p[1]) - 1] || '') : iso;
  }
  function clock(hhmm) {
    var s = String(hhmm || '');
    if (!/^\d{1,2}:\d{2}$/.test(s)) return s;
    var h = Number(s.split(':')[0]), m = s.split(':')[1];
    var pm = h >= 12;
    var h12 = h % 12 === 0 ? 12 : h % 12;
    return h12 + ':' + m + ' ' + (pm ? 'م' : 'ص');
  }
  function methodAr(m) { return ({ CASH: 'كاش', TRANSFER: 'تحويل', WALLET: 'محفظة' })[String(m || '').toUpperCase()] || m || ''; }
  var STATUS = {
    SCHEDULED: ['لسه جاي', 'amber'], COMPLETED: ['تم', 'done'],
    CANCELLED: ['ملغي', 'cancel'], NOSHOW: ['لم يحضر', 'noshow']
  };

  function build() {
    if (sheet) return sheet;
    sheet = document.createElement('div');
    sheet.className = 'sheet';
    sheet.id = 'detailSheet';
    sheet.innerHTML =
      '<div class="sheet-card">' +
        '<div class="sheet-h"><b id="dTitle">الجلسة</b>' +
          '<button class="icon" type="button" id="dClose" aria-label="إغلاق">×</button></div>' +
        '<div id="dBody" class="dbody"></div>' +
        '<div id="dActs" class="dacts"></div>' +
      '</div>';
    document.body.appendChild(sheet);
    document.getElementById('dClose').addEventListener('click', close);
    sheet.addEventListener('click', function (ev) { if (ev.target === sheet) close(); });
    // One listener on the container: the buttons are redrawn with the row, the handler is not.
    document.getElementById('dActs').addEventListener('click', function (ev) {
      var btn = ev.target.closest ? ev.target.closest('.btn') : null;
      if (!btn) return;
      act(btn.getAttribute('data-do'));
    });
    return sheet;
  }

  function row(label, value, extra) {
    if (!value) return '';
    return '<div class="drow"><span>' + esc(label) + '</span><b' + (extra || '') + '>' + esc(value) + '</b></div>';
  }

  function render() {
    var b = booking;
    var st = STATUS[b.status] || [b.status, 'st'];
    document.getElementById('dTitle').textContent = b.client || 'بدون اسم';
    var paidLine = b.paid
      ? 'مدفوع ' + egp(b.paidAmount || b.amount) + (b.method ? ' · ' + methodAr(b.method) : '') + (b.paidDate ? ' · ' + shortDate(b.paidDate) : '')
      : 'لسه';
    var html = '';
    html += '<div class="dstatus"><span class="chip ' + st[1] + '">' + esc(st[0]) + '</span>' +
      '<span class="chip ' + (b.paid ? 'done' : 'amber') + '">' + esc(paidLine) + '</span></div>';
    html += row('الوقت', (b.date ? shortDate(b.date) : '') + (b.time ? ' · ' + clock(b.time) : '') + (b.durationMin ? ' · ' + b.durationMin + ' دقيقة' : ''));
    html += row('الغرفة', b.room || b.roomId);
    html += row('تبع', b.employeeName || b.employeeId);
    html += row('السعر', b.packageId ? 'من باكدج — مدفوع وقت الشراء' : egp(b.amount));
    if (b.packageId) html += row('الباكدج', b.packageId);
    html += row('كود المريض', b.patientCode);
    if (b.patientPhone) {
      html += '<div class="drow"><span>التليفون</span><b><a href="tel:' + esc(b.patientPhone) + '">' + esc(b.patientPhone) + '</a></b></div>';
    } else {
      html += row('التليفون', 'مش متسجل');
    }
    html += row('سجّلها', b.recordedBy || 'مش متسجل — الجلسة دي اتسجلت قبل ما التطبيق يحفظ الاسم');
    document.getElementById('dBody').innerHTML = html;

    var acts = '';
    if (b.status === 'SCHEDULED') {
      acts += '<button class="btn primary" type="button" data-do="attend">حضر</button>';
      if (!b.paid && b.amount > 0) acts += '<button class="btn ghost" type="button" data-do="pay">دفع ' + egp(b.amount) + '</button>';
      acts += '<button class="btn ghost danger" type="button" data-do="cancel">ملغي</button>';
    } else {
      var back = b.status === 'COMPLETED' ? 'رجّعه لسه متمش' : 'رجّعه محجوز';
      acts += '<button class="btn primary" type="button" data-do="restore">' + back + '</button>';
      if (b.status === 'COMPLETED' && !b.paid && b.amount > 0) {
        acts += '<button class="btn ghost" type="button" data-do="pay">دفع ' + egp(b.amount) + '</button>';
      }
    }
    if (handlers.onEdit) acts += '<button class="btn ghost" type="button" data-do="edit">تعديل البيانات</button>';
    document.getElementById('dActs').innerHTML = acts;
    sheet.className = 'sheet open';
  }

  function setStatus(status, note) {
    var card = Saved.begin(note);
    return Data.updateBooking({ bookingId: booking.bookingId, status: status }).then(function (r) {
      var row2 = r && r.booking ? r.booking : null;
      if (row2) { apply(row2); Saved.ok(card, { what: describe(row2), onGo: null }); }
      else { Saved.ok(card, { what: note }); }
      return r;
    }).catch(function (e) {
      Saved.fail(card, { what: note, note: errorText(e && e.code) });
      throw e;
    });
  }

  function describe(b) {
    var st = (STATUS[b.status] || [b.status])[0];
    return (b.client || '') + (b.time ? ' · ' + clock(b.time) : '') + (b.amount ? ' · ' + egp(b.amount) : '') + ' · ' + st;
  }

  function errorText(code) {
    return ({
      BOOKING_CLASH: 'الميعاد ده محجوز بالفعل — غيّر الوقت أو الغرفة.',
      NOT_FOUND: 'الجلسة مش موجودة أو مش من حقك.',
      BAD_PAYMENT: 'مفيش مبلغ يتسجل.',
      FORBIDDEN: 'مش من حقك تعمل كده.'
    })[code] || ('حصلت مشكلة (' + code + ').');
  }

  // The reply row is the truth: the panel and the list both take it.
  function apply(row2) {
    Object.keys(row2).forEach(function (k) { booking[k] = row2[k]; });
    if (handlers.onChanged) handlers.onChanged(booking);
    render();
  }

  function act(kind) {
    var b = booking;
    if (!b || !b.bookingId) return;
    if (kind === 'attend') return setStatus('COMPLETED', 'تسجيل حضور ' + (b.client || ''));
    if (kind === 'cancel') return setStatus('CANCELLED', 'إلغاء ' + (b.client || ''));
    if (kind === 'restore') return setStatus('SCHEDULED', 'رجوع ' + (b.client || '') + ' لسه جاي');
    if (kind === 'pay') {
      var card = Saved.begin('تسجيل ' + egp(b.amount) + ' مدفوعة');
      return Data.payBooking({ bookingId: b.bookingId, amount: b.amount, method: 'CASH' }).then(function (r) {
        if (r && r.booking) { apply(r.booking); Saved.ok(card, { what: describe(r.booking) }); }
        return r;
      }).catch(function (e) {
        Saved.fail(card, { what: describe(b), note: errorText(e && e.code) });
        throw e;
      });
    }
    if (kind === 'edit' && handlers.onEdit) { close(); handlers.onEdit(b); }
    return null;
  }

  function close() { if (sheet) sheet.className = 'sheet'; booking = null; }

  function open(b, opts) {
    build();
    handlers = opts || {};
    booking = {};
    Object.keys(b).forEach(function (k) { booking[k] = b[k]; });
    render();
  }

  return { open: open, close: close };
})();
