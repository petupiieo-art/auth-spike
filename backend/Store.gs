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
var STORE_TABS = {
  staff:    ['Staff',    ['EmployeeID', 'Name', 'RoomID', 'EmployeeSharePct', 'Status']],
  rooms:    ['Rooms',    ['RoomID', 'Name', 'OpenFrom', 'OpenTo']],
  bookings: ['Bookings', ['BookingID', 'Date', 'Time', 'DurationMin', 'RoomID', 'EmployeeID', 'ClientName',
                          'Status', 'Amount', 'Paid', 'Method', 'Notes']],
  payments: ['Payments', ['PaymentID', 'Date', 'BookingID', 'Amount', 'Method', 'EmployeeID', 'EmployeeShare',
                          'AdminShare', 'RecordedAt']]
};
var STORE_WEEKDAYS_AR = { 1: 'الاثنين', 2: 'الثلاثاء', 3: 'الأربعاء', 4: 'الخميس', 5: 'الجمعة', 6: 'السبت', 7: 'الأحد' };

/* ---------- the one read the product screens make ---------- */

function storeDashboard_(user) {
  var now = storeNow_();
  var staff = storeRows_('staff'), rooms = storeRows_('rooms');
  var bookings = storeRows_('bookings'), payments = storeRows_('payments');
  var isAdmin = user.role === 'ADMIN';
  var me = storeStaff_(staff, user.employeeId);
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
      name: me && String(me.Name).trim() ? String(me.Name).trim() : storeNameFromEmail_(user.email),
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
    if (!blank) out.push(rec);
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
