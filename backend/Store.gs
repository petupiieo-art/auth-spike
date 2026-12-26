/**
 * STORE - the only file that reads or writes application data.  Revision 11.
 *
 * Code.gs asks this file for an answer and never touches a business sheet itself. Rooms, staff, bookings and money
 * all come from here, so moving the data to a real database later means rewriting the bodies in this file and
 * leaving every caller unchanged.
 *
 * WHERE THE DATA LIVES
 *   A workbook of its own, not the auth workbook. Its ID is the Script Property MEEAD_DB_ID. If the property, the
 *   workbook, a tab or a header is missing, the answer is STORE_NOT_READY: a configuration fault, never a
 *   plausible-looking zero.
 *
 * TABS - the header row is the schema. Column order does not matter; the names do.
 *   Staff     EmployeeID | Name | RoomID | EmployeeSharePct | Status
 *   Rooms     RoomID | Name | OpenFrom | OpenTo
 *   Bookings  BookingID | Date | Time | DurationMin | RoomID | EmployeeID | ClientName | Status | Amount | Paid | Method | Notes
 *   Payments  PaymentID | Date | BookingID | Amount | Method | EmployeeID | EmployeeShare | AdminShare | RecordedAt
 *
 * CONVENTIONS
 *   Date is yyyy-mm-dd text and Time is HH:mm text, so no locale can reorder them; a real date or time typed into
 *   the sheet is normalized on read. Money is a number of EGP. "Now" is Africa/Cairo, because that is where the
 *   place is, whatever timezone the script or the phone is set to. The week starts on Saturday.
 *   A booking's Status is SCHEDULED, COMPLETED, CANCELLED or NOSHOW. Anything else counts as neither booked nor
 *   completed, so a typo can never make the day look fuller than it is.
 *
 * SCOPING
 *   The scope comes from the signed-in user, never from the browser. An EMPLOYEE sees only rows whose EmployeeID
 *   is their own, and money as their own share; an ADMIN sees the whole place.
 */

var STORE_TZ = 'Africa/Cairo';
var STORE_PROP_DB = 'MEEAD_DB_ID';
var STORE_STATUSES = ['SCHEDULED', 'COMPLETED', 'CANCELLED', 'NOSHOW'];
var STORE_NEXT_LIMIT = 5;
var STORE_BOOKING_HEADERS = ['BookingID', 'Date', 'Time', 'DurationMin', 'RoomID', 'EmployeeID', 'ClientName',
                             'Status', 'Amount', 'Paid', 'Method', 'Notes', 'PatientCode'];
var STORE_TABS = {
  staff:    ['Staff',    ['EmployeeID', 'Name', 'RoomID', 'EmployeeSharePct', 'Status', 'BookingsTab']],
  rooms:    ['Rooms',    ['RoomID', 'Name', 'OpenFrom', 'OpenTo']],
  payments: ['Payments', ['PaymentID', 'Date', 'BookingID', 'Amount', 'Method', 'EmployeeID', 'EmployeeShare',
                          'AdminShare', 'RecordedAt']],
  patients: ['Patients', ['PatientCode', 'Name', 'Phone', 'EmployeeID', 'CreatedAt']]
};
var STORE_WEEKDAYS_AR = { 1: 'الاثنين', 2: 'الثلاثاء', 3: 'الأربعاء', 4: 'الخميس', 5: 'الجمعة', 6: 'السبت', 7: 'الأحد' };

/* ---------- the one read the product screens make ---------- */

function storeDashboard_(user) {
  var now = storeNow_();
  var staff = storeRows_('staff'), rooms = storeRows_('rooms');
  var bookings = storeBookingRows_(staff), payments = storeRows_('payments');
  var isAdmin = user.role === 'ADMIN';
  var me = storeStaff_(staff, user.employeeId);
  // An employee whose EmployeeID is not in Staff has nothing of their own. Zeros would read as a quiet day, so say it.
  if (!isAdmin && !me) throw fail_('NOT_LINKED');
  var myRoom = me ? storeRoom_(rooms, me.RoomID) : null;
  var roomsInScope = isAdmin ? rooms : (myRoom ? [myRoom] : []);

  // Scope comes from the session. An employee without an EmployeeID has nothing of their own to see.
  var inScope = function (row) {
    return isAdmin || (!!user.employeeId && String(row.EmployeeID).trim() === user.employeeId);
  };

  var today = bookings.filter(function (b) { return storeIso_(b.Date) === now.iso && inScope(b); });
  var count = function (status) {
    return today.filter(function (b) { return storeStatus_(b.Status) === status; }).length;
  };
  var capacity = storeCapacity_(roomsInScope);
  var booked = count('SCHEDULED'), completed = count('COMPLETED');

  var payToday = payments.filter(function (p) { return storeIso_(p.Date) === now.iso && inScope(p); });
  var payWeek = payments.filter(function (p) {
    var d = storeIso_(p.Date);
    return d >= now.weekStart && d <= now.iso && inScope(p);
  });

  var next = bookings.filter(function (b) {
    if (!inScope(b) || storeStatus_(b.Status) !== 'SCHEDULED') return false;
    var d = storeIso_(b.Date);
    return d > now.iso || (d === now.iso && storeHhmm_(b.Time) >= now.hhmm);
  }).sort(function (a, b) {
    var ka = storeIso_(a.Date) + ' ' + storeHhmm_(a.Time), kb = storeIso_(b.Date) + ' ' + storeHhmm_(b.Time);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  }).slice(0, STORE_NEXT_LIMIT).map(function (b) {
    var room = storeRoom_(rooms, b.RoomID);
    return {
      date: storeIso_(b.Date),
      time: storeHhmm_(b.Time),
      client: String(b.ClientName || '').trim(),
      room: room ? String(room.Name) : String(b.RoomID || '').trim(),
      amount: storeMoney_(b.Amount),
      paid: storeBool_(b.Paid)
    };
  });

  return {
    scope: isAdmin ? 'ADMIN' : 'EMPLOYEE',
    today: now.iso,
    weekday: now.weekdayAr,
    weekStart: now.weekStart,
    me: {
      name: storeDisplayName_(user, staff),
      room: myRoom ? String(myRoom.Name).trim() : '',
      sharePct: me ? storeNum_(me.EmployeeSharePct) : null
    },
    todayStats: {
      sessions: today.length,
      booked: booked,
      completed: completed,
      cancelled: count('CANCELLED'),
      noshow: count('NOSHOW'),
      capacity: capacity,
      open: Math.max(0, capacity - booked - completed)
    },
    money: {
      today: storeSum_(payToday, isAdmin),
      week: storeSum_(payWeek, isAdmin),
      todayPayments: payToday.length,
      weekPayments: payWeek.length
    },
    next: next
  };
}

/* ---------- reading the workbook ---------- */

// One tab as objects keyed by header name. A missing tab or a missing header is STORE_NOT_READY: the screens must
// never answer with numbers built from a schema they only half understand.
function storeRows_(key) {
  var def = STORE_TABS[key];
  var sh = storeSheet_(def[0]);
  var values = sh.getDataRange().getValues();
  if (!values || !values.length) throw fail_('STORE_NOT_READY');
  var header = values[0].map(function (x) { return String(x).trim(); });
  var at = {};
  for (var i = 0; i < def[1].length; i++) {
    at[def[1][i]] = header.indexOf(def[1][i]);
    if (at[def[1][i]] === -1) throw fail_('STORE_NOT_READY');
  }
  var out = [];
  for (var r = 1; r < values.length; r++) {
    var row = values[r], rec = {}, blank = true;
    for (var c = 0; c < def[1].length; c++) {
      var v = row[at[def[1][c]]];
      rec[def[1][c]] = (v === undefined || v === null) ? '' : v;
      if (String(rec[def[1][c]]).trim() !== '') blank = false;
    }
    if (!blank) { rec._row = r + 1; out.push(rec); }
  }
  return out;
}

function storeSheet_(name) {
  var id = PropertiesService.getScriptProperties().getProperty(STORE_PROP_DB);
  if (!id) throw fail_('STORE_NOT_READY');
  var ss = null;
  try { ss = SpreadsheetApp.openById(id); } catch (x) { throw fail_('STORE_NOT_READY'); }
  var sh = ss ? ss.getSheetByName(name) : null;
  if (!sh) throw fail_('STORE_NOT_READY');
  return sh;
}

/* ---------- one session tab per employee ---------- */

// Each employee's sessions live in their own tab. The tab name is data, kept in Staff.BookingsTab, so renaming a tab
// is a one-cell edit and a missing tab is a loud STORE_NOT_READY instead of a person's rows quietly leaving every
// total. Two employees may never share a tab: the tab is what says whose row it is.
function storeBookingTabs_(staff) {
  var tabs = [], seen = {};
  staff.forEach(function (s) {
    var id = String(s.EmployeeID || '').trim();
    if (!id) return;
    var tab = String(s.BookingsTab || '').trim();
    if (!tab) throw fail_('STORE_NOT_READY');
    if (seen[tab]) throw fail_('STORE_NOT_READY');
    seen[tab] = true;
    tabs.push({ employeeId: id, tab: tab });
  });
  if (!tabs.length) throw fail_('STORE_NOT_READY');
  return tabs;
}

// Any tab as objects keyed by header name, with its row number kept for a later update.
function storeTabRows_(tab, headers) {
  var sh = storeSheet_(tab);
  var values = sh.getDataRange().getValues();
  if (!values || !values.length) throw fail_('STORE_NOT_READY');
  var head = values[0].map(function (x) { return String(x).trim(); });
  var at = {};
  for (var i = 0; i < headers.length; i++) {
    at[headers[i]] = head.indexOf(headers[i]);
    if (at[headers[i]] === -1) throw fail_('STORE_NOT_READY');
  }
  var out = [];
  for (var r = 1; r < values.length; r++) {
    var row = values[r], rec = {}, blank = true;
    for (var c = 0; c < headers.length; c++) {
      var v = row[at[headers[c]]];
      rec[headers[c]] = (v === undefined || v === null) ? '' : v;
      if (String(rec[headers[c]]).trim() !== '') blank = false;
    }
    if (!blank) { rec._row = r + 1; out.push(rec); }
  }
  return out;
}

// Every employee's sessions, merged, each row tagged with the employee whose tab it came from.
function storeBookingRows_(staff) {
  var out = [];
  storeBookingTabs_(staff).forEach(function (t) {
    storeTabRows_(t.tab, STORE_BOOKING_HEADERS).forEach(function (b) {
      b.EmployeeID = t.employeeId;
      b._tab = t.tab;
      out.push(b);
    });
  });
  return out;
}

/* ---------- patients: each employee's own list, one row per patient ---------- */
// A patient belongs to the employee who registered them. Every read goes through storePatientScope_, so opening a
// patient up to a second employee later means changing that one function, not the screens.
function storePatientScope_(user) {
  var me = String(user.employeeId || '').trim();
  return function (p) {
    return user.role === 'ADMIN' || String(p.EmployeeID || '').trim() === me;
  };
}

function storePatientOut_(p, showOwner) {
  var out = {
    patientCode: String(p.PatientCode || '').trim(),
    name: String(p.Name || '').trim(),
    phone: String(p.Phone || '').trim()
  };
  if (showOwner) out.employeeId = String(p.EmployeeID || '').trim();
  return out;
}

function storePatientByCode_(user, code) {
  var c = String(code || '').trim().toUpperCase();
  if (!c) return null;
  var hit = storeRows_('patients').filter(function (p) {
    return String(p.PatientCode || '').trim().toUpperCase() === c && storePatientScope_(user)(p);
  });
  return hit.length ? hit[0] : null;
}

// A code matches exactly and wins outright; a name matches as a substring and comes back as a short list to pick from.
function storePatientSearch_(user, query) {
  var q = String(query || '').trim();
  if (!q) return [];
  var scope = storePatientScope_(user), showOwner = user.role === 'ADMIN';
  var rows = storeRows_('patients').filter(scope);
  var exact = rows.filter(function (p) { return String(p.PatientCode || '').trim().toUpperCase() === q.toUpperCase(); });
  if (exact.length) return exact.slice(0, 1).map(function (p) { return storePatientOut_(p, showOwner); });
  var needle = q.toLowerCase();
  return rows.filter(function (p) { return String(p.Name || '').toLowerCase().indexOf(needle) > -1; })
    .slice(0, 10)
    .map(function (p) { return storePatientOut_(p, showOwner); });
}

function storePatientList_(user) {
  var showOwner = user.role === 'ADMIN';
  return storeRows_('patients').filter(storePatientScope_(user))
    .map(function (p) { return storePatientOut_(p, showOwner); });
}

function storePatientMax_(rows) {
  var max = 0;
  rows.forEach(function (p) {
    var m = /^PT-(\d+)$/.exec(String(p.PatientCode || '').trim().toUpperCase());
    if (m) max = Math.max(max, Number(m[1]));
  });
  return max;
}

function storePatientCode_(n) {
  return 'PT-' + ('0000' + n).slice(-4);
}

function storePatientAppend_(name, phone, employeeId) {
  var rows = storeRows_('patients');
  var code = storePatientCode_(storePatientMax_(rows) + 1);
  storeBookingAppend_(STORE_TABS.patients[0], {
    PatientCode: code, Name: name, Phone: phone || '', EmployeeID: employeeId, CreatedAt: storeNow_().iso
  });
  // Sheet shape, like every other row this module hands back internally.
  return { PatientCode: code, Name: name, Phone: phone || '', EmployeeID: employeeId };
}

function storeBookingTabFor_(staff, employeeId) {
  var id = String(employeeId || '').trim();
  var hit = storeBookingTabs_(staff).filter(function (t) { return t.employeeId === id; })[0];
  if (!hit) throw fail_('STORE_NOT_READY');
  return hit.tab;
}

function storeBookingAppend_(tab, obj) {
  var sh = storeSheet_(tab);
  var width = sh.getLastColumn();
  var head = sh.getRange(1, 1, 1, width).getValues()[0].map(function (x) { return String(x).trim(); });
  var row = head.map(function (h) {
    return storeAsText_(h, Object.prototype.hasOwnProperty.call(obj, h) ? obj[h] : '');
  });
  sh.getRange(sh.getLastRow() + 1, 1, 1, width).setValues([row]);
}

function storeBookingUpdate_(tab, rowIndex, obj) {
  var sh = storeSheet_(tab);
  var width = sh.getLastColumn();
  var head = sh.getRange(1, 1, 1, width).getValues()[0].map(function (x) { return String(x).trim(); });
  var current = sh.getRange(rowIndex, 1, 1, width).getValues()[0];
  head.forEach(function (h, i) {
    if (Object.prototype.hasOwnProperty.call(obj, h)) current[i] = storeAsText_(h, obj[h]);
  });
  sh.getRange(rowIndex, 1, 1, width).setValues([current]);
}

/* ---------- small readers: one place for the awkward shapes a sheet returns ---------- */

function storeNow_() {
  var now = new Date();
  var iso = Utilities.formatDate(now, STORE_TZ, 'yyyy-MM-dd');
  var dow = Number(Utilities.formatDate(now, STORE_TZ, 'u'));      // 1 = Monday ... 7 = Sunday
  var back = (dow + 1) % 7;                                        // days since the last Saturday
  return {
    iso: iso,
    hhmm: Utilities.formatDate(now, STORE_TZ, 'HH:mm'),
    weekStart: Utilities.formatDate(new Date(now.getTime() - back * 86400000), STORE_TZ, 'yyyy-MM-dd'),
    weekdayAr: STORE_WEEKDAYS_AR[dow] || ''
  };
}

// The name a screen puts next to the account. Staff owns an employee's name; an admin has no Staff row, so Google's
// name from the token is used, and the email prefix only stands in when neither exists.
function storeDisplayName_(user, staffRows) {
  // 1) the DisplayName column, when the sheet has one and the row sets it  2) the employee's name in Staff
  // 3) Google's name from the verified token  4) the email prefix.
  if (String(user.displayName || '').trim()) return String(user.displayName).trim();
  var staff = staffRows || storeRows_('staff');
  var me = storeStaff_(staff, user.employeeId);
  if (me && String(me.Name).trim()) return String(me.Name).trim();
  return String(user.name || '').trim() || storeNameFromEmail_(user.email);
}

// whoami answers before any store read, and a name is cosmetic: if the store is unreadable the screen still gets an
// answer (the dashboard and the bookings list fail loudly on their own reads).
function storeDisplayNameSafe_(user) {
  try { return storeDisplayName_(user); } catch (e) {
    return String(user.name || '').trim() || storeNameFromEmail_(user.email);
  }
}

function storeStaff_(staff, employeeId) {
  var id = String(employeeId || '').trim();
  if (!id) return null;
  var found = staff.filter(function (s) { return String(s.EmployeeID).trim() === id; });
  return found.length ? found[0] : null;
}

function storeRoom_(rooms, roomId) {
  var id = String(roomId || '').trim();
  if (!id) return null;
  var found = rooms.filter(function (r) { return String(r.RoomID).trim() === id; });
  return found.length ? found[0] : null;
}

function storeCapacity_(rooms) {
  var slots = 0;
  for (var i = 0; i < rooms.length; i++) {
    var from = storeMinutes_(rooms[i].OpenFrom), to = storeMinutes_(rooms[i].OpenTo);
    if (from !== null && to !== null && to > from) slots += Math.floor((to - from) / 60);
  }
  return slots;
}

function storeSum_(rows, wholeAmount) {
  var total = 0;
  for (var i = 0; i < rows.length; i++) total += storeMoney_(wholeAmount ? rows[i].Amount : rows[i].EmployeeShare);
  return Math.round(total * 100) / 100;
}

function storeStatus_(v) {
  var s = String(v === undefined || v === null ? '' : v).trim().toUpperCase();
  return STORE_STATUSES.indexOf(s) === -1 ? '' : s;
}

function storeIsDate_(v) { return Object.prototype.toString.call(v) === '[object Date]'; }

function storeIso_(v) {
  if (storeIsDate_(v)) return Utilities.formatDate(v, STORE_TZ, 'yyyy-MM-dd');
  var s = String(v === undefined || v === null ? '' : v).trim();
  var m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  var d = s.match(/^(\d{1,2})[\/.](\d{1,2})[\/.](\d{4})$/);       // 25/12/2026, the way it gets typed here
  if (d) return d[3] + '-' + ('0' + d[2]).slice(-2) + '-' + ('0' + d[1]).slice(-2);
  return '';
}

function storeHhmm_(v) {
  if (storeIsDate_(v)) return Utilities.formatDate(v, STORE_TZ, 'HH:mm');
  var s = String(v === undefined || v === null ? '' : v).trim();
  var m = s.match(/^(\d{1,2}):(\d{2})/);
  if (m) return ('0' + (Number(m[1]) % 24)).slice(-2) + ':' + m[2];
  var n = Number(s);
  if (s && isFinite(n) && n >= 0 && n < 1) {                       // a Sheets time value, a fraction of a day
    var mins = Math.round(n * 1440);
    return ('0' + Math.floor(mins / 60)).slice(-2) + ':' + ('0' + (mins % 60)).slice(-2);
  }
  return '';
}

function storeMinutes_(v) {
  var h = storeHhmm_(v);
  if (!h) return null;
  var p = h.split(':');
  return Number(p[0]) * 60 + Number(p[1]);
}

function storeMoney_(v) {
  var n = Number(String(v === undefined || v === null ? '' : v).replace(/[^\d.\-]/g, ''));
  return isFinite(n) ? n : 0;
}

function storeNum_(v) {
  var n = Number(v);
  return isFinite(n) ? n : null;
}

function storeBool_(v) {
  var s = String(v === true ? 'TRUE' : v === false ? 'FALSE' : (v === undefined || v === null ? '' : v)).trim().toUpperCase();
  return s === 'TRUE' || s === 'YES' || s === '1';
}

function storeNameFromEmail_(email) {
  return String(email || '').split('@')[0];
}

/* ---------- bookings: the working screen (add, edit, today's list) ---------- */

// Every write takes the lock, because two people can press save at the same second on a phone.
function storeBookings_(user, dateIso) {
  var date = storeIso_(dateIso) || storeNow_().iso;
  var rooms = storeRows_('rooms');
  var staff = storeRows_('staff');
  // Same rule as the dashboard: an employee who is not in Staff is told, not handed an empty day.
  if (user.role !== 'ADMIN' && !storeStaff_(staff, user.employeeId)) throw fail_('NOT_LINKED');
  var payments = storeRows_('payments');
  // A session can have more than one payment row (a deposit, then the rest). The day list shows the total taken for
  // the session and the date of the last payment, not just one of the rows.
  var payBy = {};
  payments.forEach(function (p) {
    var id = String(p.BookingID).trim();
    var prev = payBy[id];
    var date = storeIso_(p.Date);
    if (!prev) {
      payBy[id] = { PaymentID: p.PaymentID, Date: p.Date, Amount: storeMoney_(p.Amount), _last: date };
      return;
    }
    prev.Amount = Math.round((prev.Amount + storeMoney_(p.Amount)) * 100) / 100;
    if (date >= prev._last) { prev.Date = p.Date; prev._last = date; prev.PaymentID = p.PaymentID; }
  });
  var list = storeBookingRows_(staff)
    .filter(function (b) { return storeIso_(b.Date) === date && storeInScope_(user, b); })
    // A session with a time comes first, in time order; the imported ones with no time follow, so a day reads in the
    // order it happened instead of starting with everything the sheet never timed.
    .sort(function (a, b) {
      var ta = storeHhmm_(a.Time), tb = storeHhmm_(b.Time);
      if (!ta !== !tb) return ta ? -1 : 1;
      return ta < tb ? -1 : ta > tb ? 1 : 0;
    })
    .map(function (b) { return storeBookingOut_(b, rooms, payBy[String(b.BookingID).trim()]); });
  // The form needs the rooms and the people it may book for; an employee only ever gets themselves.
  return {
    date: date,
    bookings: list,
    rooms: rooms.map(function (r) { return { roomId: String(r.RoomID).trim(), name: String(r.Name).trim() }; }),
    // The picker carries each person's own percentage, read from the sheet on every load: what he edits in the Staff
    // tab is what the split uses, with nothing cached in between.
    staff: staff.filter(function (s) { return storeInScope_(user, s); })
      .map(function (s) {
        var pct = storeNum_(s.EmployeeSharePct);
        return {
          employeeId: String(s.EmployeeID).trim(),
          name: String(s.Name).trim(),
          sharePct: isFinite(pct) && pct >= 0 && pct <= 100 ? pct : null
        };
      })
  };
}

function storeAddBooking_(user, payload) {
  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (x) { throw fail_('BUSY'); }
  try {
    var rooms = storeRows_('rooms');
    var staff = storeRows_('staff');
    var rows = storeBookingRows_(staff);
    var input = storeBookingInput_(user, payload, rooms, rows, null);
    var id = storeNextBookingId_(rows);
    storeBookingAppend_(storeBookingTabFor_(staff, input.employeeId), {
      BookingID: id, Date: input.date, Time: input.time, DurationMin: input.durationMin,
      RoomID: input.roomId, EmployeeID: input.employeeId, ClientName: input.clientName,
      Status: 'SCHEDULED', Amount: input.amount, Paid: 'FALSE', Method: '', Notes: '',
      PatientCode: input.patientCode
    });
    return { bookingId: id };
  } finally {
    lock.releaseLock();
  }
}

function storeUpdateBooking_(user, payload) {
  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (x) { throw fail_('BUSY'); }
  try {
    var rooms = storeRows_('rooms');
    var staff = storeRows_('staff');
    var rows = storeBookingRows_(staff);
    var id = String(payload.bookingId || '').trim();
    var row = rows.filter(function (b) { return String(b.BookingID).trim() === id && storeInScope_(user, b); })[0];
    if (!row) throw fail_('NOT_FOUND');           // someone else's booking looks exactly like a missing one
    var input = storeBookingInput_(user, payload, rooms, rows, row);
    var wasPaid = storeBool_(row.Paid);
    storeBookingUpdate_(row._tab, row._row, {
      Date: input.date, Time: input.time, DurationMin: input.durationMin, RoomID: input.roomId,
      EmployeeID: input.employeeId, ClientName: input.clientName, Status: input.status,
      Amount: input.amount, Paid: input.paid ? 'TRUE' : 'FALSE', Method: input.method
    });
    // The flag and the money move together. A session with no amount on it has nothing to record.
    if (input.paid) {
      if (storeMoney_(input.amount) > 0) storeSettleBooking_(user, { bookingId: id }, { method: input.method });
    } else if (wasPaid) {
      storeUnsettleBooking_(user, id);
    }
    return { bookingId: id };
  } finally {
    lock.releaseLock();
  }
}

// One place for what a booking may be. An employee can never write onto another employee's row, whatever the
// payload says: the employee id comes from the session, not from the browser.
// The names already sitting in the employee tabs become patients, each owned by the employee whose tab it is, and
// every row gets its patient's code. Safe to run again: a row that already has a code is left alone.
function storeBackfillPatients_(user) {
  if (user.role !== 'ADMIN') throw fail_('FORBIDDEN');
  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (x) { throw fail_('BUSY'); }
  try {
    var staff = storeRows_('staff');
    var tabs = storeBookingTabs_(staff);
    var existing = storeRows_('patients');
    var byKey = {};
    existing.forEach(function (p) {
      var k = String(p.EmployeeID || '').trim() + '|' + String(p.Name || '').trim().toLowerCase();
      if (!byKey[k]) byKey[k] = String(p.PatientCode || '').trim();
    });
    var max = storePatientMax_(existing);
    var created = 0, linked = 0, already = 0;
    var newRows = [];
    tabs.forEach(function (t) {
      var sh = storeSheet_(t.tab);
      var values = sh.getDataRange().getValues();
      if (!values.length) return;
      var head = values[0].map(function (x) { return String(x).trim(); });
      var iName = head.indexOf('ClientName'), iCode = head.indexOf('PatientCode');
      if (iName === -1) throw fail_('STORE_NOT_READY');
      if (iCode === -1) {                       // an older tab: add the column, then read the grid again
        sh.getRange(1, head.length + 1).setValue('PatientCode');
        values = sh.getDataRange().getValues();
        head = values[0].map(function (x) { return String(x).trim(); });
        iCode = head.indexOf('PatientCode');
      }
      var changed = false;
      for (var r = 1; r < values.length; r++) {
        if (String(values[r][iCode] || '').trim()) { already++; continue; }
        var name = String(values[r][iName] || '').trim();
        if (!name) continue;
        var key = t.employeeId + '|' + name.toLowerCase();
        var code = byKey[key];
        if (!code) {
          code = storePatientCode_(++max);
          byKey[key] = code;
          newRows.push([code, name, '', t.employeeId, storeNow_().iso]);
          created++;
        }
        values[r][iCode] = code;
        changed = true;
        linked++;
      }
      if (changed) {
        sh.getRange(1, iCode + 1, values.length, 1).setValues(values.map(function (row, idx) {
          return [idx === 0 ? 'PatientCode' : row[iCode]];
        }));
      }
    });
    if (newRows.length) {
      var psh = storeSheet_(STORE_TABS.patients[0]);
      psh.getRange(psh.getLastRow() + 1, 1, newRows.length, STORE_TABS.patients[1].length).setValues(newRows);
    }
    return { created: created, linked: linked, already: already };
  } finally {
    lock.releaseLock();
  }
}

function storeBookingInput_(user, payload, rooms, rows, existing) {
  var isAdmin = user.role === 'ADMIN';
  var base = existing || {};
  var pick = function (key, fallback) {
    return Object.prototype.hasOwnProperty.call(payload, key) ? payload[key] : fallback;
  };
  var date = storeIso_(pick('date', base.Date));
  if (!date) throw fail_('BAD_BOOKING');
  var time = storeHhmm_(pick('time', base.Time));
  // A session imported from the clinic sheet may have no time on it. Editing one - to mark it paid, say - must not
  // force a time that was never recorded. A new booking still needs one.
  if (!time && !(existing && !storeHhmm_(base.Time))) throw fail_('BAD_BOOKING');
  var roomId = String(pick('roomId', base.RoomID) || '').trim();
  if (!storeRoom_(rooms, roomId)) throw fail_('BAD_BOOKING');
  var employeeId = isAdmin ? String(pick('employeeId', base.EmployeeID) || '').trim() : String(user.employeeId || '');
  if (isAdmin && !employeeId) throw fail_('BAD_BOOKING');

  // The patient behind the session. A code must be one of this employee's own patients; a name is looked up in that
  // same list, and a name with no match becomes a new patient owned by the employee the session belongs to.
  var nameIn = String(pick('clientName', base.ClientName) || '').trim();
  var codeIn = String(pick('patientCode', base.PatientCode) || '').trim();
  var owned = storeRows_('patients').filter(function (p) { return String(p.EmployeeID || '').trim() === employeeId; });
  var patient = null;
  if (codeIn) {
    patient = owned.filter(function (p) { return String(p.PatientCode || '').trim().toUpperCase() === codeIn.toUpperCase(); })[0];
    if (!patient) throw fail_('PATIENT_NOT_FOUND');
  } else if (!existing && nameIn) {
    var same = owned.filter(function (p) { return String(p.Name || '').trim().toLowerCase() === nameIn.toLowerCase(); });
    if (same.length === 1) patient = same[0];
    else if (same.length > 1) throw fail_('PATIENT_AMBIGUOUS');   // the picker asks which one; never guess
    else patient = storePatientAppend_(nameIn, '', employeeId);
  }
  var clientName = patient ? String(patient.Name || '').trim() : nameIn;
  var patientCode = patient ? String(patient.PatientCode || '').trim() : String(base.PatientCode || '').trim();
  if (!clientName) throw fail_('BAD_BOOKING');
  var amount = storeMoney_(pick('amount', base.Amount));
  if (amount < 0) throw fail_('BAD_BOOKING');
  var duration = Number(pick('durationMin', base.DurationMin)) || 60;
  if (!(duration >= 15 && duration <= 480)) throw fail_('BAD_BOOKING');
  var status = existing ? storeStatus_(pick('status', base.Status)) : 'SCHEDULED';
  if (existing && !status) throw fail_('BAD_BOOKING');

  // No two live bookings in one room, and none doubled up on one person, at the same minute.
  var self = String(base.BookingID || '').trim();
  var clash = !time ? [] : rows.filter(function (b) {
    if (String(b.BookingID).trim() === self) return false;
    var s = storeStatus_(b.Status);
    if (s === 'CANCELLED' || s === 'NOSHOW') return false;
    if (storeIso_(b.Date) !== date || storeHhmm_(b.Time) !== time) return false;
    return String(b.RoomID).trim() === roomId || String(b.EmployeeID).trim() === employeeId;
  });
  if (clash.length) throw fail_('BOOKING_CLASH');

  return {
    date: date, time: time, durationMin: duration, roomId: roomId, employeeId: employeeId,
    clientName: clientName, patientCode: patientCode, amount: amount, status: status,
    paid: storeBool_(pick('paid', base.Paid)), method: String(pick('method', base.Method) || '').trim()
  };
}

function storeBookingOut_(b, rooms, payment) {
  var room = storeRoom_(rooms, b.RoomID);
  return {
    bookingId: String(b.BookingID).trim(),
    date: storeIso_(b.Date),
    time: storeHhmm_(b.Time),
    durationMin: Number(b.DurationMin) || 60,
    roomId: String(b.RoomID).trim(),
    room: room ? String(room.Name).trim() : '',
    employeeId: String(b.EmployeeID).trim(),
    client: String(b.ClientName).trim(),
    patientCode: String(b.PatientCode || '').trim(),
    status: storeStatus_(b.Status),
    amount: storeMoney_(b.Amount),
    paid: storeBool_(b.Paid),
    method: String(b.Method || '').trim(),
    // The payment behind the flag, when there is one, so the screen can show what was actually taken and when.
    paymentId: payment ? String(payment.PaymentID).trim() : '',
    paidDate: payment ? storeIso_(payment.Date) : '',
    paidAmount: payment ? storeMoney_(payment.Amount) : 0
  };
}

/* ---------- payments: the one place money is written ---------- */

// A room may carry its own share percentage in an optional EmployeeSharePct column on Rooms: an online session pays
// the practitioner in full, the way the clinic sheet does, while a clinic session pays the employee's own percentage.
// The column is optional, so a store without it keeps working on the employee's percentage alone.
function storeRoomPct_(rooms) {
  var def = STORE_TABS.rooms, sh = storeSheet_(def[0]);
  var width = sh.getLastColumn();
  if (!width) return {};
  var header = sh.getRange(1, 1, 1, width).getValues()[0].map(function (x) { return String(x).trim(); });
  var atId = header.indexOf('RoomID'), atPct = header.indexOf('EmployeeSharePct');
  if (atId === -1 || atPct === -1) return {};
  var values = sh.getDataRange().getValues(), out = {};
  for (var r = 1; r < values.length; r++) {
    var id = String(values[r][atId] || '').trim();
    var pct = String(values[r][atPct] === undefined || values[r][atPct] === null ? '' : values[r][atPct]).trim();
    if (id && pct !== '' && isFinite(Number(pct))) out[id] = Number(pct);
  }
  return out;
}

// The split of one payment: the employee's share and the centre's, in EGP, to the piastre.
function storeSplit_(amount, pct) {
  var total = Math.round(storeMoney_(amount) * 100) / 100;
  var p = Number(pct);
  if (!isFinite(p) || p < 0) p = 0;
  if (p > 100) p = 100;
  var employee = Math.round(total * p) / 100;
  return { total: total, employee: employee, admin: Math.round((total - employee) * 100) / 100, pct: p };
}

function storePctFor_(booking, rooms, staff) {
  var roomPct = storeRoomPct_(rooms);
  var id = String(booking.RoomID || '').trim();
  if (Object.prototype.hasOwnProperty.call(roomPct, id)) return roomPct[id];
  var me = storeStaff_(staff, booking.EmployeeID);
  var pct = me ? storeNum_(me.EmployeeSharePct) : 0;
  return isFinite(pct) && pct >= 0 && pct <= 100 ? pct : 0;
}

function storePaymentId_(rows) {
  var day = storeNow_().iso.replace(/-/g, '');
  var taken = {};
  rows.forEach(function (p) { taken[String(p.PaymentID).trim()] = true; });
  for (var i = 0; i < 50; i++) {
    var id = 'PAY-' + day + '-' + Utilities.getUuid().replace(/-/g, '').slice(0, 4).toUpperCase();
    if (!taken[id]) return id;
  }
  throw fail_('BUSY');
}

// Record the money for one session: one payment row, the split worked out here, and the session marked paid in the
// same step so the flag and the money can never disagree. Paying a session that already has a payment replaces it
// rather than adding a second one.
function storeSettleBooking_(user, booking, opts) {
  opts = opts || {};
  var rooms = storeRows_('rooms'), staff = storeRows_('staff');
  var rows = storeBookingRows_(staff), payments = storeRows_('payments');
  var id = String(booking.bookingId || booking.BookingID || '').trim();
  var row = rows.filter(function (b) { return String(b.BookingID).trim() === id && storeInScope_(user, b); })[0];
  if (!row) throw fail_('NOT_FOUND');
  var amount = opts.amount === undefined || opts.amount === null || opts.amount === ''
    ? storeMoney_(row.Amount) : storeMoney_(opts.amount);
  if (!(amount > 0)) throw fail_('BAD_PAYMENT');
  var method = String(opts.method === undefined ? row.Method : opts.method || '').trim();
  var date = storeIso_(opts.date) || storeNow_().iso;
  var split = storeSplit_(amount, storePctFor_(row, rooms, staff));

  var existing = payments.filter(function (p) { return String(p.BookingID).trim() === id; });
  var payload = {
    Date: date, BookingID: id, Amount: split.total, Method: method,
    EmployeeID: String(row.EmployeeID).trim(), EmployeeShare: split.employee, AdminShare: split.admin,
    RecordedAt: Utilities.formatDate(new Date(), STORE_TZ, "yyyy-MM-dd'T'HH:mm:ss")
  };
  var paymentId;
  if (existing.length) {
    paymentId = String(existing[0].PaymentID).trim();
    storeUpdate_('payments', existing[0]._row, payload);
    for (var i = 1; i < existing.length; i++) storeRemoveRow_('payments', existing[i]._row);
  } else {
    paymentId = storePaymentId_(payments);
    payload.PaymentID = paymentId;
    storeAppend_('payments', payload);
  }
  storeBookingUpdate_(row._tab, row._row, { Paid: 'TRUE', Method: method });
  return {
    paymentId: paymentId, bookingId: id, amount: split.total, method: method, date: date,
    employeeShare: split.employee, adminShare: split.admin, sharePct: split.pct
  };
}

// Undo the money without touching the session: its payment rows go, the session stays exactly as it is except for
// the paid flag, which follows the money.
function storeUnsettleBooking_(user, bookingId) {
  var staff = storeRows_('staff');
  var rows = storeBookingRows_(staff), payments = storeRows_('payments');
  var id = String(bookingId || '').trim();
  var row = rows.filter(function (b) { return String(b.BookingID).trim() === id && storeInScope_(user, b); })[0];
  if (!row) throw fail_('NOT_FOUND');
  var mine = payments.filter(function (p) { return String(p.BookingID).trim() === id; });
  mine.forEach(function (p) { storeRemoveRow_('payments', p._row); });
  storeBookingUpdate_(row._tab, row._row, { Paid: 'FALSE', Method: '' });
  return { bookingId: id, removed: mine.length };
}

// One-time: a payment row for every session already marked paid that has none. Safe to run twice: a session that
// already has a payment is skipped. The date is the session's own date, so history lands where it happened.
function storeBackfillPayments_(user) {
  var staff = storeRows_('staff'), rooms = storeRows_('rooms');
  var rows = storeBookingRows_(staff), payments = storeRows_('payments');
  var have = {};
  payments.forEach(function (p) { have[String(p.BookingID).trim()] = true; });
  var created = 0, skipped = 0, noAmount = 0, total = 0, employeeTotal = 0;
  rows.forEach(function (b) {
    if (!storeInScope_(user, b) || !storeBool_(b.Paid)) return;
    var id = String(b.BookingID).trim();
    if (have[id]) { skipped++; return; }
    var amount = storeMoney_(b.Amount);
    if (!(amount > 0)) { noAmount++; return; }
    var split = storeSplit_(amount, storePctFor_(b, rooms, staff));
    storeAppend_('payments', {
      PaymentID: storePaymentId_(payments), Date: storeIso_(b.Date) || storeNow_().iso, BookingID: id,
      Amount: split.total, Method: String(b.Method || '').trim(), EmployeeID: String(b.EmployeeID).trim(),
      EmployeeShare: split.employee, AdminShare: split.admin,
      RecordedAt: Utilities.formatDate(new Date(), STORE_TZ, "yyyy-MM-dd'T'HH:mm:ss")
    });
    payments.push({ BookingID: id });
    have[id] = true;
    created++; total = Math.round((total + split.total) * 100) / 100;
    employeeTotal = Math.round((employeeTotal + split.employee) * 100) / 100;
  });
  return { created: created, skipped: skipped, noAmount: noAmount, total: total, employeeTotal: employeeTotal,
           adminTotal: Math.round((total - employeeTotal) * 100) / 100 };
}

function storeInScope_(user, row) {
  if (user.role === 'ADMIN') return true;
  return !!user.employeeId && String(row.EmployeeID).trim() === user.employeeId;
}

// Readable, sortable, and never reused: BK-20261226-4F2A.
function storeNextBookingId_(rows) {
  var day = storeNow_().iso.replace(/-/g, '');
  var taken = {};
  rows.forEach(function (b) { taken[String(b.BookingID).trim()] = true; });
  for (var i = 0; i < 50; i++) {
    var id = 'BK-' + day + '-' + Utilities.getUuid().replace(/-/g, '').slice(0, 4).toUpperCase();
    if (!taken[id]) return id;
  }
  throw fail_('BUSY');
}

// A date or a time has to land in the sheet as the text that was typed. Written as a plain string, Sheets turns
// "14:00" into a time value and hands it back as a Date, which is then read in another timezone: a booking typed at
// 14:00 came back as 16:00. The leading apostrophe tells Sheets it is text, and it is not part of the value.
function storeAsText_(header, value) {
  if (header !== 'Date' && header !== 'Time') return value;
  if (value === '' || value === null || value === undefined) return '';
  return "'" + String(value);
}

function storeRemoveRow_(key, rowIndex) {
  var def = STORE_TABS[key], sh = storeSheet_(def[0]);
  var width = sh.getLastColumn();
  if (width > 0) sh.getRange(rowIndex, 1, 1, width).clearContent();
}

function storeAppend_(key, obj) {
  var def = STORE_TABS[key], sh = storeSheet_(def[0]);
  var width = sh.getLastColumn();
  var header = sh.getRange(1, 1, 1, width).getValues()[0].map(function (x) { return String(x).trim(); });
  var row = header.map(function (h) {
    return storeAsText_(h, Object.prototype.hasOwnProperty.call(obj, h) ? obj[h] : '');
  });
  sh.getRange(sh.getLastRow() + 1, 1, 1, width).setValues([row]);
}

function storeUpdate_(key, rowIndex, obj) {
  var def = STORE_TABS[key], sh = storeSheet_(def[0]);
  var width = sh.getLastColumn();
  var header = sh.getRange(1, 1, 1, width).getValues()[0].map(function (x) { return String(x).trim(); });
  var current = sh.getRange(rowIndex, 1, 1, width).getValues()[0];
  header.forEach(function (h, i) {
    if (Object.prototype.hasOwnProperty.call(obj, h)) current[i] = storeAsText_(h, obj[h]);
  });
  sh.getRange(rowIndex, 1, 1, width).setValues([current]);
}
