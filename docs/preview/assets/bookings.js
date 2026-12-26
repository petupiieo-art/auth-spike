/* bookings.js - the working screen: one day, add a booking, edit one. Every read and write goes through Data.*,
   and the backend decides what this person may see and change. */
(function () {
  'use strict';

  var MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  var DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  var STATUS_AR = { SCHEDULED: 'محجوز', COMPLETED: 'تم', CANCELLED: 'ملغي', NOSHOW: 'لم يحضر' };
  var STATUS_CLASS = { SCHEDULED: 'st', COMPLETED: 'st done', CANCELLED: 'st cancel', NOSHOW: 'st noshow' };

  var PRICE_MSG = 'السعر مطلوب — اكتب سعر الجلسة في خانة «السعر (ج.م)»، أو 0 لو الجلسة ببلاش.';

  var state = { date: '', today: '', data: null, editing: null, admin: false, patientCode: '', packageId: '', packages: [] };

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
    if (code === 'PATIENT_NOT_FOUND') return 'الكود ده مش موجود في مرضاك. اكتب الاسم واختار من القائمة.';
    if (code === 'PATIENT_AMBIGUOUS') return 'فيه أكتر من مريض بالاسم ده — اختار واحد من القائمة.';
    if (code === 'PACKAGE_EMPTY') return 'الباكدج ده خلص — مفيش جلسات فاضلة فيه.';
    if (code === 'PACKAGE_EXPIRED') return 'الباكدج ده عدّت مدته. سجّل الجلسة بسعرها العادي.';
    if (code === 'PACKAGE_NOT_FOUND') return 'الباكدج ده مش موجود للمريض ده. اختار باكدج تاني.';
    if (code === 'BOOKING_CLASH') return 'الميعاد ده محجوز بالفعل — غيّر الوقت أو الغرفة.';
    if (code === 'BAD_BOOKING') return 'راجع البيانات: الغرفة واسم العميل مطلوبين، والوقت مطلوب للحجز الجديد.';
    if (code === 'PRICE_REQUIRED') return PRICE_MSG;
    if (code === 'NOT_FOUND') return 'الحجز ده مش موجود أو مش بتاعك.';
    if (code === 'STORE_NOT_READY') return 'قاعدة بيانات المركز لسه مش متظبطة.';
    if (code === 'BUSY') return 'في حد بيحفظ في نفس اللحظة. جرّب تاني.';
    if (code === 'BAD_PAYMENT') return 'الجلسة دي ملهاش سعر، فمفيش مبلغ يتسجل. حدد السعر الأول.';
    return 'مش عارفين نحفظ دلوقتي (' + code + ').';
  }

  // Who is asking comes with the day itself, so opening this screen is one call instead of two.
  function applyWho(who) {
    who = who || {};
    state.admin = who.role === 'ADMIN' || Data.isDemo();
    el('meName').textContent = String(who.name || '').trim() || (who.email ? String(who.email).split('@')[0] : 'ميعاد');
    el('meRole').textContent = state.admin ? 'مدير المركز' : 'موظف';
    if (window.Data.showAdminTabs) Data.showAdminTabs(state.admin);
  }

  // What was saved, in the values the person typed, for the confirmation card.
  function describeRow(row) {
    if (!row) return '';
    var bits = [row.client || 'بدون اسم'];
    if (row.date) bits.push(shortDate(row.date));
    if (row.time) bits.push(clock(row.time));
    if (row.packageId) bits.push('من باكدج');
    else if (row.amount) bits.push(egp(row.amount));
    bits.push(STATUS_AR[row.status] || row.status);
    if (row.paid) bits.push('مدفوع');
    return bits.join(' · ');
  }

  // «شوفه في القايمة»: scrolls to that row and marks it, so the saved thing is found, not hunted.
  function showRow(bookingId) {
    if (!state.data) return;
    var list = state.data.bookings || [], at = -1, i;
    for (i = 0; i < list.length; i++) { if (list[i].bookingId === bookingId) { at = i; break; } }
    if (at < 0) return;
    var row = document.querySelector('#list .row[data-i="' + at + '"]');
    if (!row) return;
    row.scrollIntoView({ block: 'center' });
    row.className = row.className.replace(' flash', '') + ' flash';
  }

  // The server sends the row it wrote, so the day is patched rather than fetched all over again.
  function patchDay(row) {
    if (!state.data || !row) { return load(state.date); }
    var list = state.data.bookings || [], at = -1, i;
    for (i = 0; i < list.length; i++) { if (list[i].bookingId === row.bookingId) { at = i; break; } }
    if (row.date !== state.date) {           // it moved to another day: it no longer belongs on this one
      if (at >= 0) list.splice(at, 1);
      render();
      return;
    }
    if (at >= 0) list[at] = row; else list.push(row);
    list.sort(function (a, b) {
      var ta = a.time || '', tb = b.time || '';
      if (!ta !== !tb) return ta ? -1 : 1;
      return ta < tb ? -1 : ta > tb ? 1 : 0;
    });
    render();
  }

  // A tap on «حضر» or «دفع»: the row changes now, the server decides, and the bar offers the way back.
  function quickAct(button) {
    if (!state.data) return;
    var b = state.data.bookings[Number(button.getAttribute('data-i'))];
    if (!b) return;
    var kind = button.getAttribute('data-act');
    var card = Saved.begin(kind === 'attend' ? 'تسجيل حضور ' + (b.client || 'الجلسة') : 'تسجيل ' + egp(b.amount) + ' مدفوعة');
    Quick.tap(kind, b, {
      label: kind === 'attend' ? 'تم تسجيل حضور ' + (b.client || 'الجلسة') : 'تم تسجيل ' + egp(b.amount) + ' مدفوعة',
      apply: function (patch) {
        for (var k in patch) { if (Object.prototype.hasOwnProperty.call(patch, k)) b[k] = patch[k]; }
        render();
      },
      failed: function (code) { Saved.fail(card, { what: describeRow(b), note: errText(code) }); },
      undone: function () { say('رجعت زي ما كانت.'); }
    }).then(function (r) {
      Saved.ok(card, {
        what: describeRow(r && r.booking ? r.booking : b),
        onGo: function () { showRow(b.bookingId); }
      });
    }).catch(function () { /* the row is already back and the card says what did not happen */ });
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
      applyWho(d.me);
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
        '<div class="who"><b>' + esc(b.client || 'بدون اسم') + '</b>' + who +
          (b.patientCode ? '<span class="tnum pcode">' + esc(b.patientCode) + '</span>' : '') + '</div>' +
        '<div style="text-align:end"><span class="chip ' + (STATUS_CLASS[b.status] || 'st') + '">' + esc(STATUS_AR[b.status] || b.status) + '</span>' +
        '<div class="amt tnum" style="margin-top:4px">' + esc(egp(b.amount)) + paid + '</div></div>' +
        '<div class="acts">' + window.Quick.strip(b, i) + '</div>' +
        '</div>';
    }).join('');
  }

  function nameOf(employeeId) {
    var s = (state.data.staff || []).filter(function (x) { return x.employeeId === employeeId; })[0];
    return s ? s.name : employeeId;
  }

  // ---- the patient picker: a code matches exactly, a name comes back as a short list to choose from ----
  var pickTimer = null;

  function clearPicks() {
    el('pList').hidden = true;
    el('pList').innerHTML = '';
  }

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
    loadPackages(p.patientCode);
  }

  // The patient's usable packages, offered right there in the form: choosing one means this session is paid for
  // already, so it carries no price of its own.
  function loadPackages(code) {
    state.packageId = '';
    state.packages = [];
    el('pkgWrap').className = 'hidden';
    if (!code) return;
    Data.packages(code).then(function (d) {
      var list = (d && d.packages || []).filter(function (x) { return x.usable; });
      state.packages = list;
      if (!list.length) return;
      el('fPackage').innerHTML = '<option value="">بدون باكدج — جلسة بسعرها</option>' + list.map(function (x) {
        var when = x.expiresAt ? ' لحد ' + x.expiresAt : ' · مفتوح';
        return '<option value="' + esc(x.packageId) + '">باكدج ' + esc(x.size) + ' جلسات · باقي ' + esc(x.remaining) + when + '</option>';
      }).join('');
      el('pkgWrap').className = '';
    }).catch(function () { el('pkgWrap').className = 'hidden'; });
  }

  function applyPackage(id) {
    state.packageId = id || '';
    if (state.packageId) {
      el('fAmount').value = '0';
      el('fAmount').disabled = true;
      el('fPaid').value = '';
      el('methodWrap').className = 'hidden';
    } else {
      el('fAmount').disabled = false;
    }
  }

  function searchPatients(q) {
    Data.patientSearch(q).then(function (d) {
      var list = (d && d.results) || [];
      if (!list.length) {
        el('pList').hidden = false;
        // A number is a code, so say the code is not there. Only a name is offered as a new patient.
        el('pList').innerHTML = /^\d+$/.test(q)
          ? '<div class="pick none">الكود ده مش موجود عندك — راجع الرقم، أو اكتب الاسم.</div>'
          : '<div class="pick none">مفيش مريض بالاسم ده عندك — لو حفظت، هيتسجل باسم جديد.</div>';
        return;
      }
      el('pList').hidden = false;
      el('pList').innerHTML = list.map(function (p, i) {
        var owner = p.employeeId ? ' · ' + esc(nameOf(p.employeeId)) : '';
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

  function openSheet(booking) {
    state.editing = booking || null;
    say('');
    el('sheetTitle').textContent = booking ? 'تعديل الحجز' : 'حجز جديد';
    el('statusWrap').className = booking ? '' : 'hidden';
    el('fTime').value = booking ? booking.time : '';
    el('fDur').value = String(booking ? booking.durationMin : 60);
    el('fClient').value = booking ? booking.client : '';
    state.patientCode = booking ? (booking.patientCode || '') : '';
    state.packageId = '';
    state.packages = [];
    el('pkgWrap').className = 'hidden';
    el('fAmount').disabled = false;
    clearPicks();
    showChosen(state.patientCode, booking ? booking.client : '');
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
    // A session drawn against a package is already paid for, so it carries no price of its own.
    var onPackage = !!state.packageId;
    // An empty price is refused here, before anything is sent: the sheet must never record a zero nobody typed.
    if (!onPackage && String(el('fAmount').value).trim() === '') {
      say(PRICE_MSG);
      el('fAmount').focus();
      return;
    }
    var payload = {
      date: state.date,
      time: el('fTime').value,
      durationMin: Number(el('fDur').value),
      clientName: el('fClient').value.trim(),
      patientCode: state.patientCode || '',
      roomId: el('fRoom').value,
      amount: onPackage ? 0 : Number(el('fAmount').value || 0),
      paid: onPackage ? false : el('fPaid').value === '1',
      packageId: state.packageId || '',
      method: !onPackage && el('fPaid').value === '1' ? el('fMethod').value : ''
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
    var card = Saved.begin((state.editing ? 'تعديل ' : 'حجز جديد: ') + (payload.clientName || 'بدون اسم') + ' · ' + shortDate(payload.date) + ' ' + clock(payload.time));
    done.then(function (r) {
      el('save').disabled = false;
      closeSheet();
      if (r && r.booking) {
        patchDay(r.booking);
        Saved.ok(card, {
          what: describeRow(r.booking),
          onGo: function () { showRow(r.booking.bookingId); }
        });
        return;
      }
      Saved.ok(card, { what: (payload.clientName || '') + ' · ' + shortDate(payload.date) + ' ' + clock(payload.time) });
      return load(state.date);
    }).catch(function (e) {
      el('save').disabled = false;
      if (e.code === 'NO_TOKEN' || e.code === 'INVALID_TOKEN') { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); return; }
      Saved.fail(card, { what: (payload.clientName || '') + ' · ' + shortDate(payload.date) + ' ' + clock(payload.time), note: errText(e.code) });
    });
  }

  function boot() {
    if (!Data.isDemo() && !Data.hasToken()) { location.replace(window.CONFIG.SIGNIN_PAGE); return; }
    el('signOut').addEventListener('click', function () { Data.signOut(); location.replace(window.CONFIG.SIGNIN_PAGE); });
    el('prev').addEventListener('click', function () { load(shift(state.date || state.today, -1)); });
    el('next').addEventListener('click', function () { load(shift(state.date || state.today, 1)); });
    el('add').addEventListener('click', function () { openSheet(null); });
    // Typing searches his own patients: a code matches exactly, a name comes back as a list. Changing the text
    // drops the link, so a session can never carry a code the name no longer matches.
    el('fClient').addEventListener('input', function () {
      var q = el('fClient').value.trim();
      state.patientCode = '';
      showChosen('', '');
      state.packageId = '';
      state.packages = [];
      el('pkgWrap').className = 'hidden';
      el('fAmount').disabled = false;
      if (pickTimer) clearTimeout(pickTimer);
      if (q.length < 2) { clearPicks(); return; }
      pickTimer = setTimeout(function () { searchPatients(q); }, 250);
    });
    el('closeSheet').addEventListener('click', closeSheet);
    el('cancelSheet').addEventListener('click', closeSheet);
    el('save').addEventListener('click', save);
    el('fPackage').addEventListener('change', function () { applyPackage(el('fPackage').value); });
    el('fPaid').addEventListener('change', function () {
      el('methodWrap').className = el('fPaid').value === '1' ? '' : 'hidden';
    });
    el('unpay').addEventListener('click', function () {
      if (!state.editing) return;
      el('unpay').disabled = true;
      var card = Saved.begin('إلغاء دفعة ' + (state.editing.client || 'الجلسة'));
      Data.unpayBooking({ bookingId: state.editing.bookingId }).then(function (r) {
        el('unpay').disabled = false;
        closeSheet();
        if (r && r.booking) {
          patchDay(r.booking);
          Saved.ok(card, { what: describeRow(r.booking), onGo: function () { showRow(r.booking.bookingId); } });
          return;
        }
        Saved.ok(card, { what: state.editing.client || '' });
        return load(state.date);
      }).catch(function (e) {
        el('unpay').disabled = false;
        Saved.fail(card, { what: state.editing.client || '', note: errText(e.code) });
      });
    });
    el('list').addEventListener('click', function (ev) {
      var act = ev.target.closest ? ev.target.closest('.act') : null;
      if (act) { quickAct(act); return; }
      var row = ev.target.closest ? ev.target.closest('.row') : null;
      if (!row || !state.data) return;
      var b = state.data.bookings[Number(row.getAttribute('data-i'))];
      if (!b) return;
      // The record first, with what can be done to it; the form is one more tap, from inside it.
      Detail.open(b, {
        onChanged: function (row2) { patchDay(row2); },
        onEdit: function (row2) { openSheet(row2); }
      });
    });

    state.today = new Date().toLocaleDateString('en-CA');
    if (Data.isDemo()) {
      el('demoChip').className = 'chip amber';
      state.today = '2026-12-26';
    }
    load(state.today);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
