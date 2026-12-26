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
 *   السجل     LogID | At | Actor | ActorName | Role | Action | Target | TargetID | Summary | Details
 *
 * THE ACTIVITY LOG
 *   Every write path writes one row here through storeLog_ after the sheet accepted the change, and the dispatcher
 *   writes a row for any write action whose path did not, so a change cannot be silent. Reads are never logged.
 *   The log starts the day it is first written: nothing before that can be reconstructed, and the page says so.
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
                             'Status', 'Amount', 'Paid', 'Method', 'Notes', 'PatientCode', 'PackageID', 'CreatedBy'];
var STORE_TABS = {
  staff:    ['Staff',    ['EmployeeID', 'Name', 'RoomID', 'EmployeeSharePct', 'Status', 'BookingsTab']],
  rooms:    ['Rooms',    ['RoomID', 'Name', 'OpenFrom', 'OpenTo']],
  payments: ['Payments', ['PaymentID', 'Date', 'BookingID', 'Amount', 'Method', 'EmployeeID', 'EmployeeShare',
                          'AdminShare', 'RecordedAt']],
  patients: ['Patients', ['PatientCode', 'Name', 'Phone', 'EmployeeID', 'CreatedAt']],
  expenses: ['المصروفات', ['ExpenseID', 'Date', 'Month', 'Item', 'Category', 'Amount', 'Method', 'Notes']],
  packages: ['Packages', ['PackageID', 'PatientCode', 'EmployeeID', 'Size', 'Price', 'PurchasedAt', 'ExpiresAt',
                          'Remaining', 'Status']],
  // The activity log. Written only by storeLog_ below, one row per change, and never read by a business screen.
  log:      ['السجل',    ['LogID', 'At', 'Actor', 'ActorName', 'Role', 'Action', 'Target', 'TargetID', 'Summary',
                          'Details']]
};

// A package is 2, 4 or 8 sessions. Its price is set at the sale, never by the app, and it lasts three months unless
// it was sold as open, with no expiry at all.
var STORE_PACKAGE_SIZES = [2, 4, 8];
var STORE_PACKAGE_MONTHS = 3;

// The nine categories his own sheet already uses, in its order. A category outside this list is refused, so the
// month summary can never grow a column nobody agreed on.
var STORE_EXPENSE_CATEGORIES = ['إيجار', 'مرتبات', 'مرافق', 'أدوات ومستلزمات', 'اشتراكات وبرامج', 'مواصلات', 'ملابس',
                                'أكل ومشروبات', 'أخرى'];
var STORE_EXPENSE_METHODS = ['CASH', 'TRANSFER', 'WALLET'];
var STORE_WEEKDAYS_AR = { 1: 'الاثنين', 2: 'الثلاثاء', 3: 'الأربعاء', 4: 'الخميس', 5: 'الجمعة', 6: 'السبت', 7: 'الأحد' };
var STORE_MONTHS_AR = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر',
                       'نوفمبر', 'ديسمبر'];
// A log line is read by a person, so the words it uses live here once instead of inside every write path.
var STORE_STATUS_AR = { SCHEDULED: 'لسه جاي', COMPLETED: 'تم', CANCELLED: 'ملغي', NOSHOW: 'لم يحضر' };
var STORE_METHOD_AR = { CASH: 'كاش', TRANSFER: 'تحويل', WALLET: 'محفظة' };
var STORE_LOG_ACTION_AR = {
  addBooking: 'أضاف جلسة', updateBooking: 'عدّل جلسة', payBooking: 'سجّل دفع', unpayBooking: 'شال دفع',
  sellPackage: 'باع باكدج', addExpense: 'سجّل مصروف', setShares: 'غيّر نسب الموظفين',
  backfillPatients: 'تعبئة المرضى', migratePatientCodes: 'ترقيم المرضى', backfillPayments: 'تعبئة المدفوعات',
  setupExpenses: 'جهّز تاب المصروفات', setupLog: 'جهّز تاب السجل'
};
var STORE_LOG_DETAILS_MAX = 4000;

/* ---------- the one read the product screens make ---------- */

function storeDashboard_(user) {
  var now = storeNow_();
  var staff = storeRows_('staff'), rooms = storeRows_('rooms');
  var isAdmin = user.role === 'ADMIN';
  var bookings = storeBookingRows_(staff, isAdmin ? '' : String(user.employeeId || '')), payments = storeRows_('payments');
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
    var who = storeStaff_(staff, String(b.EmployeeID || '').trim());
    var pay = storePaymentFor_(b.BookingID);
    // Everything the screen needs to open this session and act on it, so a tap costs no extra call.
    return {
      bookingId: String(b.BookingID).trim(),
      date: storeIso_(b.Date),
      time: storeHhmm_(b.Time),
      client: String(b.ClientName || '').trim(),
      room: room ? String(room.Name) : String(b.RoomID || '').trim(),
      amount: storeMoney_(b.Amount),
      paid: storeBool_(b.Paid),
      patientCode: String(b.PatientCode || '').trim(),
      patientPhone: storePatientPhone_(b.PatientCode),
      status: storeStatus_(b.Status),
      durationMin: Number(b.DurationMin) || 60,
      employeeId: String(b.EmployeeID || '').trim(),
      employeeName: who ? String(who.Name || '').trim() : '',
      recordedBy: String(b.CreatedBy || '').trim(),
      method: String(b.Method || '').trim(),
      paymentId: pay ? String(pay.PaymentID).trim() : '',
      paidDate: pay ? storeIso_(pay.Date) : '',
      paidAmount: pay ? storeMoney_(pay.Amount) : 0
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
  var cached = storeCacheRead_('rows:' + def[0]);
  if (cached) return cached;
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
  storeCacheWrite_('rows:' + def[0], out);
  return out;
}

// Opening the workbook costs about as much as reading a tab (both ~250ms inside Apps Script), so a screen that reads
// nine tabs used to pay for nine opens and nine reads on every load. The workbook is opened once per request, each
// tab is read once, and the result is kept for a short while in the shared cache.
// Every write bumps the cache version, so a read that follows a write can never come from before it.
var STORE_SS = null;
var STORE_MEM = {};
var STORE_CACHE_VERSION_KEY = 'storeVersion';
var STORE_CACHE_SECONDS = 180;
var STORE_CACHE_CHUNK = 90000;   // CacheService refuses a value over 100KB, so a big tab is stored in pieces
var STORE_CACHE_PIECES = 12;

function storeSpreadsheet_() {
  if (STORE_SS) return STORE_SS;
  var id = PropertiesService.getScriptProperties().getProperty(STORE_PROP_DB);
  if (!id) throw fail_('STORE_NOT_READY');
  try { STORE_SS = SpreadsheetApp.openById(id); } catch (x) { throw fail_('STORE_NOT_READY'); }
  return STORE_SS;
}

function storeSheet_(name) {
  var sh = storeSpreadsheet_().getSheetByName(name);
  if (!sh) throw fail_('STORE_NOT_READY');
  return sh;
}

function storeCache_() {
  try { return (typeof CacheService === 'undefined') ? null : CacheService.getScriptCache(); } catch (x) { return null; }
}

// The version is read once per request: every key carries it, so one bump makes every older entry unreachable.
function storeCacheVersion_() {
  if (STORE_MEM.version) return STORE_MEM.version;
  var cache = storeCache_(), v = '0';
  if (cache) { try { v = cache.get(STORE_CACHE_VERSION_KEY) || '0'; } catch (x) { v = '0'; } }
  STORE_MEM.version = v;
  return v;
}

// Called after every write. The rows on screen must never be older than the write that just happened.
function storeCacheBust_() {
  STORE_MEM = {};
  var cache = storeCache_();
  if (!cache) return;
  // A counter, not a timestamp: two writes in the same millisecond must still make the older entry unreachable.
  try {
    var n = Number(cache.get(STORE_CACHE_VERSION_KEY) || '0') + 1;
    cache.put(STORE_CACHE_VERSION_KEY, String(n), 21600);
  } catch (x) { /* no cache is only slower */ }
}

function storeCacheRead_(key) {
  if (STORE_MEM[key]) return STORE_MEM[key].slice();
  var cache = storeCache_();
  if (!cache) return null;
  var full = key + '@' + storeCacheVersion_();
  try {
    var pieces = cache.get(full + ':n');
    if (!pieces) return null;
    var n = Number(pieces) || 0, raw = '';
    for (var i = 0; i < n; i++) {
      var part = cache.get(full + ':' + i);
      if (part === null || part === undefined) return null;   // a piece expired: treat the whole tab as a miss
      raw += part;
    }
    var rows = JSON.parse(raw);
    if (!rows || !rows.length) return null;
    STORE_MEM[key] = rows;
    return rows.slice();
  } catch (x) { return null; }
}

function storeCacheWrite_(key, rows) {
  STORE_MEM[key] = rows;
  var cache = storeCache_();
  if (!cache) return;
  try {
    var full = key + '@' + storeCacheVersion_();
    var raw = JSON.stringify(rows);
    var n = Math.ceil(raw.length / STORE_CACHE_CHUNK) || 1;
    if (n > STORE_CACHE_PIECES) return;   // too big to keep: reading it again beats a broken cache
    for (var i = 0; i < n; i++) {
      cache.put(full + ':' + i, raw.substr(i * STORE_CACHE_CHUNK, STORE_CACHE_CHUNK), STORE_CACHE_SECONDS);
    }
    cache.put(full + ':n', String(n), STORE_CACHE_SECONDS);
  } catch (x) { /* no cache is only slower */ }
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
  var cached = storeCacheRead_('tab:' + tab);
  if (cached) return cached;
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
  storeCacheWrite_('tab:' + tab, out);
  return out;
}

// Every employee's sessions, merged, each row tagged with the employee whose tab it came from.
function storeBookingRows_(staff, onlyEmployeeId) {
  var out = [];
  storeBookingTabs_(staff).forEach(function (t) {
    // An employee's day lives in their own tab. Reading the other five would cost five reads nobody looks at.
    if (onlyEmployeeId && String(t.employeeId) !== String(onlyEmployeeId)) return;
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
  var want = storePatientNumber_(code);
  if (want === null) return null;
  var hit = storeRows_('patients').filter(function (p) {
    return storePatientNumber_(p.PatientCode) === want && storePatientScope_(user)(p);
  });
  return hit.length ? hit[0] : null;
}

// A code matches exactly and wins outright; a name matches as a substring and comes back as a short list to pick from.
function storePatientSearch_(user, query) {
  var q = String(query || '').trim();
  if (!q) return [];
  var scope = storePatientScope_(user), showOwner = user.role === 'ADMIN';
  var rows = storeRows_('patients').filter(scope);
  // A plain number is a code and nothing else: it matches exactly, or it matches no one. Only text is a name.
  var want = storePatientNumber_(q);
  if (want !== null) {
    return rows.filter(function (p) { return storePatientNumber_(p.PatientCode) === want; })
      .slice(0, 1).map(function (p) { return storePatientOut_(p, showOwner); });
  }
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

// A patient code is a plain number: 60, not PT-0060, no dashes and no leading zeros. The old PT- form is still
// read so a half-migrated sheet cannot point at nothing, but nothing writes it any more.
function storePatientNumber_(v) {
  var raw = String(v === undefined || v === null ? '' : v).trim().toUpperCase();
  var m = /^(?:PT-)?(\d+)$/.exec(raw);
  return m ? Number(m[1]) : null;
}

function storePatientMax_(rows) {
  var max = 0;
  rows.forEach(function (p) {
    var n = storePatientNumber_(p.PatientCode);
    if (n !== null) max = Math.max(max, n);
  });
  return max;
}

// The one place the type is decided: a code is a number in the sheet, not text that looks like one.
function storePatientCode_(n) {
  return Number(n);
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

// One-off and safe to run again: a patient's code becomes its own row number (1, 2, 3 ...), and every session row
// that still points at an old code is moved to the new one in the same pass. A code that already equals its row
// number is left alone, so a second run changes nothing and reports zeros.
function storeMigratePatientCodes_(user) {
  if (user.role !== 'ADMIN') throw fail_('FORBIDDEN');
  var lock = LockService.getScriptLock();
  try { lock.waitLock(30000); } catch (x) { throw fail_('BUSY'); }
  try {
    var staff = storeRows_('staff');
    var psh = storeSheet_(STORE_TABS.patients[0]);
    var grid = psh.getDataRange().getValues();
    // Numbered by row, so a blank row in the middle keeps its place instead of shifting everyone below it.
    var map = {}, renamed = 0, numbers = [], n = 0;
    for (var r = 1; r < grid.length; r++) {
      var row = grid[r] || [], any = false;
      for (var c = 0; c < row.length; c++) { if (String(row[c] === undefined || row[c] === null ? '' : row[c]).trim() !== '') { any = true; break; } }
      if (!any) { numbers.push([row[0] === undefined ? '' : row[0]]); continue; }
      n++;
      var old = String(row[0] === undefined || row[0] === null ? '' : row[0]).trim();
      numbers.push([n]);
      if (old !== String(n)) {
        if (old) map[old] = n;
        renamed++;
      }
    }
    if (numbers.length) psh.getRange(2, 1, numbers.length, 1).setValues(numbers);

    var relinked = 0, orphan = 0, tabs = 0;
    storeBookingTabs_(staff).forEach(function (t) {
      var sh = storeSheet_(t.tab);
      var values = sh.getDataRange().getValues();
      tabs++;
      if (!values || values.length < 2) return;
      var head = values[0].map(function (x) { return String(x).trim(); });
      var at = head.indexOf('PatientCode');
      if (at === -1) throw fail_('STORE_NOT_READY');
      var out = [], touched = 0;
      for (var r = 1; r < values.length; r++) {
        var cell = values[r][at];
        var old = String(cell === undefined || cell === null ? '' : cell).trim();
        var next = cell;
        if (old) {
          if (Object.prototype.hasOwnProperty.call(map, old)) { next = map[old]; touched++; }
          else if (storePatientNumber_(old) === null) orphan++;
        }
        out.push([next]);
      }
      if (touched) sh.getRange(2, at + 1, out.length, 1).setValues(out);
      relinked += touched;
    });
    storeLog_(user, {
      action: 'migratePatientCodes', target: 'patients', targetId: '',
      summary: 'شغّل ترقيم المرضى — ' + n + ' مريض، ' + relinked + ' جلسة اتحركت معاهم',
      details: { patients: n, renamed: renamed, relinked: relinked, tabs: tabs, orphan: orphan }
    });
    return { patients: n, renamed: renamed, relinked: relinked, tabs: tabs, orphan: orphan };
  } finally {
    lock.releaseLock();
  }
}

// A share change is a money change: the percentage in Staff and the split on that employee's existing payment rows
// move together, in one locked pass, so every payment still adds up to the amount that was actually taken. Running it
// again with the same percentages writes the same numbers back and reports zero changed rows.
function storeSetShares_(user, payload) {
  if (user.role !== 'ADMIN') throw fail_('FORBIDDEN');
  var want = (payload && payload.shares) || [];
  if (!want.length) throw fail_('BAD_SHARE');
  // A room may pay a different share, and a payment row does not say which room it came from. If any room carries
  // its own percentage, a per-employee recompute would silently mis-split those rows, so say so instead.
  var rooms = storeRows_('rooms');
  if (Object.keys(storeRoomPct_(rooms)).length) throw fail_('ROOM_SHARE_SET');
  var lock = LockService.getScriptLock();
  try { lock.waitLock(30000); } catch (x) { throw fail_('BUSY'); }
  try {
    var pctById = {};
    want.forEach(function (w) {
      var id = String(w && w.employeeId || '').trim();
      var p = Number(w && w.pct);
      if (!id || !isFinite(p) || p < 0 || p > 100) throw fail_('BAD_SHARE');
      pctById[id] = Math.round(p * 100) / 100;
    });

    var staffSh = storeSheet_(STORE_TABS.staff[0]);
    var staffVals = staffSh.getDataRange().getValues();
    var sh = staffVals[0].map(function (x) { return String(x).trim(); });
    var iId = sh.indexOf('EmployeeID'), iPct = sh.indexOf('EmployeeSharePct');
    if (iId === -1 || iPct === -1) throw fail_('STORE_NOT_READY');
    var seen = {};
    for (var r = 1; r < staffVals.length; r++) {
      var id = String(staffVals[r][iId] === undefined || staffVals[r][iId] === null ? '' : staffVals[r][iId]).trim();
      if (!id || !Object.prototype.hasOwnProperty.call(pctById, id)) continue;
      staffVals[r][iPct] = pctById[id];
      seen[id] = true;
    }
    Object.keys(pctById).forEach(function (id) { if (!seen[id]) throw fail_('NOT_FOUND'); });
    staffSh.getRange(1, 1, staffVals.length, staffVals[0].length).setValues(staffVals);

    var paySh = storeSheet_(STORE_TABS.payments[0]);
    var payVals = paySh.getDataRange().getValues();
    var ph = payVals[0].map(function (x) { return String(x).trim(); });
    var iEmp = ph.indexOf('EmployeeID'), iAmt = ph.indexOf('Amount');
    var iEmpShare = ph.indexOf('EmployeeShare'), iAdm = ph.indexOf('AdminShare');
    if (iEmp === -1 || iAmt === -1 || iEmpShare === -1 || iAdm === -1) throw fail_('STORE_NOT_READY');
    var empCol = [], admCol = [], per = {}, changed = 0;
    for (var k = 1; k < payVals.length; k++) {
      var row = payVals[k] || [];
      var emp = String(row[iEmp] === undefined || row[iEmp] === null ? '' : row[iEmp]).trim();
      if (!emp || !Object.prototype.hasOwnProperty.call(pctById, emp)) {
        empCol.push([row[iEmpShare]]); admCol.push([row[iAdm]]);
        continue;
      }
      var split = storeSplit_(row[iAmt], pctById[emp]);
      if (Number(row[iEmpShare]) !== split.employee || Number(row[iAdm]) !== split.admin) changed++;
      empCol.push([split.employee]); admCol.push([split.admin]);
      var p = per[emp] || (per[emp] = { employeeId: emp, pct: pctById[emp], payments: 0, employeeShare: 0, adminShare: 0, total: 0 });
      p.payments++;
      p.employeeShare = Math.round((p.employeeShare + split.employee) * 100) / 100;
      p.adminShare = Math.round((p.adminShare + split.admin) * 100) / 100;
      p.total = Math.round((p.total + split.total) * 100) / 100;
    }
    var n = payVals.length - 1;
    if (n > 0) {
      paySh.getRange(2, iEmpShare + 1, n, 1).setValues(empCol);
      paySh.getRange(2, iAdm + 1, n, 1).setValues(admCol);
    }
    var out = Object.keys(per).map(function (k) { return per[k]; });
    out.forEach(function (p) {
      p.balanced = Math.round((p.employeeShare + p.adminShare) * 100) / 100 === p.total;
    });
    storeLog_(user, {
      action: 'setShares', target: 'shares', targetId: '',
      summary: 'غيّر نسب الموظفين: ' + out.map(function (p) { return p.employeeId + ' ' + p.pct + '%'; }).join('، ')
        + (changed ? ' — ' + changed + ' دفعة اتعدلت' : ' — مفيش دفعة اتعدلت'),
      details: { employees: out, changedPayments: changed }
    });
    return { changed: changed, employees: out };
  } finally {
    lock.releaseLock();
  }
}

/* ---------- packages: sessions bought up front, paid once at the sale ---------- */

function storePackageOut_(p) {
  var remaining = Number(p.Remaining);
  // Sheets hands a date back as a Date, so it goes through the same ISO formatter every other date uses: an open
  // package stays an empty string, which is what "no expiry" means.
  var expiresRaw = String(p.ExpiresAt === undefined || p.ExpiresAt === null ? '' : p.ExpiresAt).trim();
  var expires = expiresRaw ? storeIso_(p.ExpiresAt) : '';
  return {
    packageId: String(p.PackageID || '').trim(),
    patientCode: storePatientNumber_(p.PatientCode),
    employeeId: String(p.EmployeeID || '').trim(),
    size: Number(p.Size) || 0,
    price: storeMoney_(p.Price),
    purchasedAt: storeIso_(p.PurchasedAt),
    expiresAt: expires,
    remaining: isFinite(remaining) ? remaining : 0,
    status: String(p.Status || '').trim()
  };
}

// Calendar arithmetic on the date itself: no Date object, so the month a package expires in cannot depend on a
// machine's timezone. A month with fewer days clamps to its last day.
function storeDaysInMonth_(y, m) {
  var days = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
  var leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  return m === 2 && leap ? 29 : days;
}

function storePackageAddMonths_(iso, months) {
  var p = String(iso).split('-');
  var y = Number(p[0]), m = Number(p[1]), d = Number(p[2]);
  var total = (y * 12 + (m - 1)) + Number(months);
  var ny = Math.floor(total / 12), nm = (total % 12) + 1;
  var nd = Math.min(d, storeDaysInMonth_(ny, nm));
  return ny + '-' + ('0' + nm).slice(-2) + '-' + ('0' + nd).slice(-2);
}

function storePackageById_(rows, id) {
  var want = String(id || '').trim();
  if (!want) return null;
  var hit = rows.filter(function (p) { return String(p.PackageID || '').trim() === want; });
  return hit.length ? hit[0] : null;
}

// A package is usable when it still has sessions on it and has not run out. An open package has no expiry.
function storePackageUsable_(p, today) {
  var out = storePackageOut_(p);
  if (out.remaining <= 0) throw fail_('PACKAGE_EMPTY');
  if (out.expiresAt && out.expiresAt < today) throw fail_('PACKAGE_EXPIRED');
  return out;
}

function storeSellPackage_(user, payload) {
  var input = payload || {};
  var size = Number(input.size);
  if (STORE_PACKAGE_SIZES.indexOf(size) === -1) throw fail_('BAD_PACKAGE');
  var raw = input.price;
  if (String(raw === undefined || raw === null ? '' : raw).trim() === '') throw fail_('AMOUNT_REQUIRED');
  var price = storeMoney_(raw);
  if (!(price > 0)) throw fail_('BAD_PACKAGE');
  var today = storeNow_().iso;
  var purchasedAt = storeIso_(input.purchasedAt) || today;
  var open = storeBool_(input.open);

  var lock = LockService.getScriptLock();
  try { lock.waitLock(30000); } catch (x) { throw fail_('BUSY'); }
  try {
    var patient = storePatientByCode_(user, input.patientCode);
    if (!patient) throw fail_('PATIENT_NOT_FOUND');
    var rows = storeRows_('packages');
    var id = 'PKG-' + today.replace(/-/g, '') + '-' + Utilities.getUuid().replace(/-/g, '').slice(0, 4).toUpperCase();
    var row = {
      PackageID: id,
      PatientCode: patient.PatientCode,
      EmployeeID: String(patient.EmployeeID || '').trim(),
      Size: size,
      Price: price,
      PurchasedAt: purchasedAt,
      ExpiresAt: open ? '' : storePackageAddMonths_(purchasedAt, STORE_PACKAGE_MONTHS),
      Remaining: size,
      Status: 'ACTIVE'
    };
    storeBookingAppend_(STORE_TABS.packages[0], row);
    storeLog_(user, {
      action: 'sellPackage', target: 'package', targetId: id,
      summary: 'باع باكدج ' + size + ' جلسات لـ' + String(patient.Name || '').trim() + ' بـ' + storeMoneyAr_(price)
        + (open ? ' — مفتوح' : ' — لحد ' + storeLogWhen_(row.ExpiresAt, '')),
      details: { packageId: id, patient: String(patient.Name || '').trim(), patientCode: patient.PatientCode,
                 size: size, price: price, purchasedAt: purchasedAt, expiresAt: row.ExpiresAt, open: open }
    });
    var out = storePackageOut_(row);
    out.patientName = String(patient.Name || '').trim();
    out.open = open;
    return out;
  } finally {
    lock.releaseLock();
  }
}

function storePackages_(user, payload) {
  var scope = storePatientScope_(user);
  var byCode = {};
  storeRows_('patients').filter(scope).forEach(function (p) {
    byCode[storePatientNumber_(p.PatientCode)] = String(p.Name || '').trim();
  });
  var today = storeNow_().iso;
  var list = storeRows_('packages').map(storePackageOut_).filter(function (p) {
    return Object.prototype.hasOwnProperty.call(byCode, p.patientCode);
  }).map(function (p) {
    p.patientName = byCode[p.patientCode] || '';
    p.expired = !!p.expiresAt && p.expiresAt < today;
    p.usable = p.remaining > 0 && !p.expired;
    return p;
  }).sort(function (a, b) { return a.purchasedAt < b.purchasedAt ? 1 : -1; });
  var onlyPatient = payload && payload.patientCode ? storePatientNumber_(payload.patientCode) : null;
  if (onlyPatient !== null) list = list.filter(function (p) { return p.patientCode === onlyPatient; });
  return { packages: list, sizes: STORE_PACKAGE_SIZES, months: STORE_PACKAGE_MONTHS };
}

// A session drawn against a package carries no amount of its own: the money was taken when the package was sold.
function storePackageSpend_(id, today) {
  var rows = storeRows_('packages');
  var row = storePackageById_(rows, id);
  if (!row) throw fail_('PACKAGE_NOT_FOUND');
  var pkg = storePackageUsable_(row, today);
  var sh = storeSheet_(STORE_TABS.packages[0]);
  var head = sh.getDataRange().getValues()[0].map(function (x) { return String(x).trim(); });
  var at = head.indexOf('Remaining'), iId = head.indexOf('PackageID');
  if (at === -1 || iId === -1) throw fail_('STORE_NOT_READY');
  var values = sh.getDataRange().getValues();
  for (var r = 1; r < values.length; r++) {
    if (String(values[r][iId] || '').trim() === pkg.packageId) {
      sh.getRange(r + 1, at + 1).setValue(pkg.remaining - 1);
      break;
    }
  }
  return pkg;
}

/* ---------- expenses: the centre's own money, one row per spend ---------- */

// The tab is data like any other: created once by an admin action, then read and written through this module only.
function storeEnsureExpenses_() {
  var id = PropertiesService.getScriptProperties().getProperty(STORE_PROP_DB);
  if (!id) throw fail_('STORE_NOT_READY');
  var ss = SpreadsheetApp.openById(id);
  var name = STORE_TABS.expenses[0];
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  var head = sh.getRange(1, 1, 1, STORE_TABS.expenses[1].length).getValues()[0];
  var want = STORE_TABS.expenses[1];
  var ok = true;
  for (var i = 0; i < want.length; i++) { if (String(head[i] || '').trim() !== want[i]) { ok = false; break; } }
  if (!ok) sh.getRange(1, 1, 1, want.length).setValues([want]);
  return sh;
}

function storeSetupExpenses_(user) {
  if (user.role !== 'ADMIN') throw fail_('FORBIDDEN');
  var sh = storeEnsureExpenses_();
  var out = { tab: STORE_TABS.expenses[0], headers: STORE_TABS.expenses[1], rows: Math.max(0, sh.getLastRow() - 1) };
  storeLog_(user, { action: 'setupExpenses', target: 'expenses', targetId: '', summary: 'جهّز تاب المصروفات', details: out });
  return out;
}

// What a spend may be. An empty amount is refused with its own code, exactly like an empty price on a session:
// nothing lands in the sheet as a real-looking zero.
function storeExpenseInput_(payload) {
  var date = storeIso_(payload && payload.date);
  if (!date) throw fail_('BAD_EXPENSE');
  var raw = payload && payload.amount;
  var blank = String(raw === undefined || raw === null ? '' : raw).trim() === '';
  if (blank) throw fail_('AMOUNT_REQUIRED');
  var amount = storeMoney_(raw);
  if (!(amount > 0)) throw fail_('BAD_EXPENSE');
  var category = String((payload && payload.category) || '').trim();
  if (STORE_EXPENSE_CATEGORIES.indexOf(category) === -1) throw fail_('BAD_EXPENSE');
  var method = String((payload && payload.method) || 'CASH').trim().toUpperCase();
  if (STORE_EXPENSE_METHODS.indexOf(method) === -1) throw fail_('BAD_EXPENSE');
  return {
    date: date,
    month: date.slice(0, 7),
    item: String((payload && payload.item) || '').trim(),
    category: category,
    amount: amount,
    method: method,
    notes: String((payload && payload.notes) || '').trim()
  };
}

function storeExpenseId_(rows) {
  var day = storeNow_().iso.replace(/-/g, '');
  var taken = {};
  rows.forEach(function (e) { taken[String(e.ExpenseID || '').trim()] = true; });
  for (var i = 0; i < 50; i++) {
    var id = 'EXP-' + day + '-' + Utilities.getUuid().replace(/-/g, '').slice(0, 4).toUpperCase();
    if (!taken[id]) return id;
  }
  throw fail_('SERVER_ERROR');
}

function storeExpenseOut_(e) {
  return {
    expenseId: String(e.ExpenseID || '').trim(),
    date: storeIso_(e.Date),
    month: String(e.Month || '').trim(),
    item: String(e.Item || '').trim(),
    category: String(e.Category || '').trim(),
    amount: storeMoney_(e.Amount),
    method: String(e.Method || '').trim(),
    notes: String(e.Notes || '').trim()
  };
}

function storeAddExpense_(user, payload) {
  if (user.role !== 'ADMIN') throw fail_('FORBIDDEN');
  var input = storeExpenseInput_(payload);
  var lock = LockService.getScriptLock();
  try { lock.waitLock(30000); } catch (x) { throw fail_('BUSY'); }
  try {
    var rows = storeRows_('expenses');
    var id = storeExpenseId_(rows);
    storeBookingAppend_(STORE_TABS.expenses[0], {
      ExpenseID: id, Date: input.date, Month: input.month, Item: input.item,
      Category: input.category, Amount: input.amount, Method: input.method, Notes: input.notes
    });
    storeLog_(user, {
      action: 'addExpense', target: 'expense', targetId: id,
      summary: 'سجّل مصروف ' + (input.item || 'من غير بند') + ' — ' + input.category + ' — '
        + storeMoneyAr_(input.amount),
      details: { expenseId: id, date: input.date, month: input.month, item: input.item, category: input.category,
                 amount: input.amount, method: input.method, notes: input.notes }
    });
    return storeExpenseOut_({
      ExpenseID: id, Date: input.date, Month: input.month, Item: input.item,
      Category: input.category, Amount: input.amount, Method: input.method, Notes: input.notes
    });
  } finally {
    lock.releaseLock();
  }
}

// The month a date falls in, as the sheet writes it: 2026-12.
function storeMonthOf_(iso) { return String(iso || '').slice(0, 7); }

function storeRange_(payload) {
  var from = storeIso_(payload && payload.from);
  var to = storeIso_(payload && payload.to);
  if (!from || !to) {
    var now = storeNow_();
    from = from || (storeMonthOf_(now.iso) + '-01');
    to = to || now.iso;
  }
  if (from > to) throw fail_('BAD_RANGE');
  return { from: from, to: to };
}

function storeExpenses_(user, payload) {
  if (user.role !== 'ADMIN') throw fail_('FORBIDDEN');
  var range = storeRange_(payload);
  var rows = storeRows_('expenses')
    .map(storeExpenseOut_)
    .filter(function (e) { return e.date >= range.from && e.date <= range.to; })
    .sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; });
  var byCategory = {};
  STORE_EXPENSE_CATEGORIES.forEach(function (c) { byCategory[c] = 0; });
  var total = 0;
  rows.forEach(function (e) {
    total = Math.round((total + e.amount) * 100) / 100;
    if (Object.prototype.hasOwnProperty.call(byCategory, e.category)) {
      byCategory[e.category] = Math.round((byCategory[e.category] + e.amount) * 100) / 100;
    }
  });
  return {
    from: range.from, to: range.to, count: rows.length, total: total,
    categories: STORE_EXPENSE_CATEGORIES, byCategory: byCategory, expenses: rows
  };
}

/* ---------- the report: the same rows the dashboard adds up, for any period ---------- */

function storeReport_(user, payload) {
  if (user.role !== 'ADMIN') throw fail_('FORBIDDEN');
  var range = storeRange_(payload);
  var staff = storeRows_('staff');
  var payments = storeRows_('payments').filter(function (p) {
    var d = storeIso_(p.Date);
    return d >= range.from && d <= range.to;
  });
  var perEmployee = {};
  staff.forEach(function (s) {
    perEmployee[String(s.EmployeeID).trim()] = {
      employeeId: String(s.EmployeeID).trim(),
      name: String(s.Name || '').trim(),
      pct: storeNum_(s.EmployeeSharePct),
      payments: 0, employeeShare: 0, adminShare: 0
    };
  });
  var revenue = 0, employeeTotal = 0, centreTotal = 0;
  payments.forEach(function (p) {
    var id = String(p.EmployeeID || '').trim();
    var amount = storeMoney_(p.Amount), share = storeMoney_(p.EmployeeShare), centre = storeMoney_(p.AdminShare);
    revenue = Math.round((revenue + amount) * 100) / 100;
    employeeTotal = Math.round((employeeTotal + share) * 100) / 100;
    centreTotal = Math.round((centreTotal + centre) * 100) / 100;
    var row = perEmployee[id];
    if (!row) {
      row = perEmployee[id] = { employeeId: id, name: id, pct: null, payments: 0, employeeShare: 0, adminShare: 0 };
    }
    row.payments++;
    row.employeeShare = Math.round((row.employeeShare + share) * 100) / 100;
    row.adminShare = Math.round((row.adminShare + centre) * 100) / 100;
  });
  var expenseRows = storeRows_('expenses').map(storeExpenseOut_).filter(function (e) {
    return e.date >= range.from && e.date <= range.to;
  });
  var expenses = 0;
  var byCategory = {};
  STORE_EXPENSE_CATEGORIES.forEach(function (c) { byCategory[c] = 0; });
  expenseRows.forEach(function (e) {
    expenses = Math.round((expenses + e.amount) * 100) / 100;
    if (Object.prototype.hasOwnProperty.call(byCategory, e.category)) {
      byCategory[e.category] = Math.round((byCategory[e.category] + e.amount) * 100) / 100;
    }
  });
  return {
    from: range.from, to: range.to,
    revenue: revenue, employeeTotal: employeeTotal, centreTotal: centreTotal,
    expenses: expenses,
    // What the centre actually kept: its share of what was taken, less what it spent.
    net: Math.round((centreTotal - expenses) * 100) / 100,
    paymentCount: payments.length, expenseCount: expenseRows.length,
    employees: Object.keys(perEmployee).map(function (k) { return perEmployee[k]; })
      .sort(function (a, b) { return a.employeeId < b.employeeId ? -1 : 1; }),
    categories: STORE_EXPENSE_CATEGORIES, byCategory: byCategory
  };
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
  var list = storeBookingRows_(staff, user.role === 'ADMIN' ? '' : String(user.employeeId || ''))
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
    me: { role: user.role, name: storeDisplayName_(user, staff) },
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
    // A session drawn against a package must belong to that package: the same patient, the same employee, and it
    // must still have sessions left and not have run out.
    if (input.packageId) {
      var pkg = storePackageById_(storeRows_('packages'), input.packageId);
      if (!pkg) throw fail_('PACKAGE_NOT_FOUND');
      if (String(pkg.EmployeeID || '').trim() !== String(input.employeeId || '').trim()) throw fail_('PACKAGE_NOT_FOUND');
      if (storePatientNumber_(pkg.PatientCode) !== storePatientNumber_(input.patientCode)) throw fail_('PACKAGE_NOT_FOUND');
      storePackageUsable_(pkg, storeNow_().iso);
    }
    var id = storeNextBookingId_(rows);
    storeBookingAppend_(storeBookingTabFor_(staff, input.employeeId), {
      BookingID: id, Date: input.date, Time: input.time, DurationMin: input.durationMin,
      RoomID: input.roomId, EmployeeID: input.employeeId, ClientName: input.clientName,
      Status: 'SCHEDULED', Amount: input.amount, Paid: 'FALSE', Method: '', Notes: '',
      PatientCode: input.patientCode, PackageID: input.packageId || '', CreatedBy: String(user.email || '')
    });
    if (input.packageId) storePackageSpend_(input.packageId, storeNow_().iso);
    storeLog_(user, {
      action: 'addBooking', target: 'session', targetId: id,
      summary: 'أضاف جلسة لـ' + input.clientName + ' — ' + storeLogWhen_(input.date, input.time) + ' — '
        + storeMoneyAr_(input.amount) + (input.packageId ? ' (من باكدج ' + input.packageId + ')' : ''),
      details: { bookingId: id, patient: input.clientName, patientCode: input.patientCode, date: input.date,
                 time: input.time, amount: input.amount, roomId: input.roomId, employeeId: input.employeeId,
                 packageId: input.packageId || '', createdBy: String(user.email || '') }
    });
    storeCacheBust_();                     // the next read must be the sheet, not a copy from before the write
    // The row just written is the row to reply with: reading the tab again would only cost another round trip.
    var wrote = {
      BookingID: id, Date: input.date, Time: input.time, DurationMin: input.durationMin, RoomID: input.roomId,
      EmployeeID: input.employeeId, ClientName: input.clientName, Status: 'SCHEDULED', Amount: input.amount,
      Paid: 'FALSE', Method: '', Notes: '', PatientCode: input.patientCode, PackageID: input.packageId || '',
      CreatedBy: String(user.email || '')
    };
    return { bookingId: id, packageId: input.packageId || '', booking: storeBookingOut_(wrote, rooms, null) };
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
    var wasAmount = storeMoney_(row.Amount);
    storeBookingUpdate_(row._tab, row._row, {
      Date: input.date, Time: input.time, DurationMin: input.durationMin, RoomID: input.roomId,
      EmployeeID: input.employeeId, ClientName: input.clientName, Status: input.status,
      Amount: input.amount, Paid: input.paid ? 'TRUE' : 'FALSE', Method: input.method
    });
    // An edit is logged as what it changed, not as a copy of the whole row: «الحالة لسه جاي بقى تم».
    var changes = storeLogChanges_(row, input);
    storeLog_(user, {
      action: 'updateBooking', target: 'session', targetId: id,
      summary: 'عدّل جلسة ' + input.clientName + ' — ' + storeLogChangesText_(changes),
      details: { bookingId: id, patient: input.clientName, changes: changes }
    });
    // The flag and the money move together. A session with no amount on it has nothing to record, and a session that
    // was already paid at the same amount needs no new payment row: marking it attended must not touch the money.
    if (input.paid) {
      if (storeMoney_(input.amount) > 0 && (!wasPaid || storeMoney_(input.amount) !== wasAmount)) {
        storeSettleBooking_(user, { bookingId: id }, { method: input.method });
      }
    } else if (wasPaid) {
      storeUnsettleBooking_(user, id);
    }
    storeCacheBust_();
    return { bookingId: id, booking: storeBookingRowById_(user, id, storeRowAfter_(row, input)) };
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
    storeLog_(user, {
      action: 'backfillPatients', target: 'patients', targetId: '',
      summary: 'شغّل تعبئة المرضى — ' + created + ' مريض جديد، ' + linked + ' جلسة اتربطت',
      details: { created: created, linked: linked, already: already }
    });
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
    var wantCode = storePatientNumber_(codeIn);
    patient = wantCode === null ? null : owned.filter(function (p) {
      return storePatientNumber_(p.PatientCode) === wantCode;
    })[0];
    if (!patient) throw fail_('PATIENT_NOT_FOUND');
  } else if (!existing && nameIn) {
    var same = owned.filter(function (p) { return String(p.Name || '').trim().toLowerCase() === nameIn.toLowerCase(); });
    if (same.length === 1) patient = same[0];
    else if (same.length > 1) throw fail_('PATIENT_AMBIGUOUS');   // the picker asks which one; never guess
    else patient = storePatientAppend_(nameIn, '', employeeId);
  }
  var clientName = patient ? String(patient.Name || '').trim() : nameIn;
  // The code keeps its own type: a patient's code is a number, so the session row holds the same number the Patients
  // row does, not a text copy of it.
  var patientCode = patient ? patient.PatientCode : String(base.PatientCode || '').trim();
  if (!clientName) throw fail_('BAD_BOOKING');
  // A price has to be said, not assumed. An empty field must never land in the sheet as a real-looking zero: a zero
  // the employee typed is an answer and stays, but silence is refused with its own code so the screen can name it.
  // A session drawn against a package carries no amount of its own: the money was taken when the package was sold.
  var packageId = String(pick('packageId', base.PackageID) || '').trim();
  var amountIn = pick('amount', base.Amount);
  var amountSent = Object.prototype.hasOwnProperty.call(payload, 'amount');
  var amountBlank = String(amountIn === undefined || amountIn === null ? '' : amountIn).trim() === '';
  if (!packageId && amountBlank && (amountSent || !existing)) throw fail_('PRICE_REQUIRED');
  var amount = packageId ? 0 : storeMoney_(amountIn);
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
    clientName: clientName, patientCode: patientCode, packageId: packageId, amount: amount, status: status,
    paid: storeBool_(pick('paid', base.Paid)), method: String(pick('method', base.Method) || '').trim()
  };
}

// The patient's phone, from the Patients tab, so a session can be opened and acted on without hunting for it.
function storePatientPhone_(code) {
  var n = storePatientNumber_(code);
  if (n === null) return '';
  var hit = storeRows_('patients').filter(function (p) { return storePatientNumber_(p.PatientCode) === n; })[0];
  return hit ? String(hit.Phone || '').trim() : '';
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
    patientPhone: storePatientPhone_(b.PatientCode),
    // Who put this session in, when the row says: rows written before the column existed leave it empty.
    recordedBy: String(b.CreatedBy || '').trim(),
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
  storeLog_(user, {
    action: 'payBooking', target: 'payment', targetId: paymentId,
    summary: 'سجّل ' + storeMoneyAr_(split.total) + ' لـ' + String(row.ClientName || '').trim()
      + (method ? ' — ' + (STORE_METHOD_AR[method.toUpperCase()] || method) : '')
      + ' — جلسة ' + storeLogWhen_(row.Date, row.Time),
    details: { bookingId: id, paymentId: paymentId, amount: split.total, method: method, date: date,
               employeeId: String(row.EmployeeID || '').trim(), employeeShare: split.employee,
               adminShare: split.admin, sharePct: split.pct, patient: String(row.ClientName || '').trim(),
               replacedRows: existing.length }
  });
  storeCacheBust_();
  return {
    paymentId: paymentId, bookingId: id, amount: split.total, method: method, date: date,
    employeeShare: split.employee, adminShare: split.admin, sharePct: split.pct,
    booking: storeBookingRowById_(user, id, storeRowAfter_(row, { paid: true, method: method }))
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
  var removedTotal = 0;
  mine.forEach(function (p) { removedTotal = Math.round((removedTotal + storeMoney_(p.Amount)) * 100) / 100; });
  mine.forEach(function (p) { storeRemoveRow_('payments', p._row); });
  storeBookingUpdate_(row._tab, row._row, { Paid: 'FALSE', Method: '' });
  storeLog_(user, {
    action: 'unpayBooking', target: 'payment', targetId: id,
    summary: 'شال الدفع عن جلسة ' + String(row.ClientName || '').trim()
      + (removedTotal > 0 ? ' — كان ' + storeMoneyAr_(removedTotal) : '') + ' — جلسة ' + storeLogWhen_(row.Date, row.Time),
    details: { bookingId: id, removedRows: mine.length, removedTotal: removedTotal,
               paymentIds: mine.map(function (p) { return String(p.PaymentID || '').trim(); }) }
  });
  storeCacheBust_();
  return { bookingId: id, removed: mine.length, booking: storeBookingRowById_(user, id, storeRowAfter_(row, { paid: false, method: '' })) };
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
  storeLog_(user, {
    action: 'backfillPayments', target: 'payments', targetId: '',
    summary: 'شغّل تعبئة المدفوعات — ' + created + ' دفعة، ' + storeMoneyAr_(total),
    details: { created: created, skipped: skipped, noAmount: noAmount, total: total, employeeTotal: employeeTotal }
  });
  return { created: created, skipped: skipped, noAmount: noAmount, total: total, employeeTotal: employeeTotal,
           adminTotal: Math.round((total - employeeTotal) * 100) / 100 };
}


// One session in the shape the screens use, read after a write so the reply carries the row as the sheet now holds it.
// The money behind it is summed the same way the day list sums it: a deposit plus the rest reads as one amount.
function storePaymentFor_(bookingId) {
  var id = String(bookingId || '').trim();
  var mine = storeRows_('payments').filter(function (p) { return String(p.BookingID).trim() === id; });
  if (!mine.length) return null;
  var amount = 0, last = '', paymentId = '';
  mine.forEach(function (p) {
    amount = Math.round((amount + storeMoney_(p.Amount)) * 100) / 100;
    var d = storeIso_(p.Date);
    if (!last || d >= last) { last = d; paymentId = String(p.PaymentID).trim(); }
  });
  return { PaymentID: paymentId, Date: last, Amount: amount };
}

// The row as the write left it, worked out from the row that was read and the fields the write changed. This keeps
// the reply honest without paying for another tab read; the payment is still read fresh, because money is not guessed.
function storeRowAfter_(row, input) {
  var out = {};
  Object.keys(row).forEach(function (k) { out[k] = row[k]; });
  if (input.status !== undefined) out.Status = input.status;
  if (input.date !== undefined) out.Date = input.date;
  if (input.time !== undefined) out.Time = input.time;
  if (input.durationMin !== undefined) out.DurationMin = input.durationMin;
  if (input.roomId !== undefined) out.RoomID = input.roomId;
  if (input.employeeId !== undefined) out.EmployeeID = input.employeeId;
  if (input.clientName !== undefined) out.ClientName = input.clientName;
  if (input.patientCode !== undefined) out.PatientCode = input.patientCode;
  if (input.packageId !== undefined) out.PackageID = input.packageId;
  if (input.amount !== undefined) out.Amount = input.amount;
  if (input.paid !== undefined) out.Paid = input.paid ? 'TRUE' : 'FALSE';
  if (input.method !== undefined) out.Method = input.method;
  return out;
}

function storeBookingRowById_(user, bookingId, known) {
  var rooms = storeRows_('rooms'), staff = storeRows_('staff');
  var id = String(bookingId || '').trim();
  var row = known || storeBookingRows_(staff, user.role === 'ADMIN' ? '' : String(user.employeeId || ''))
    .filter(function (b) { return String(b.BookingID).trim() === id; })[0];
  if (!row) return null;
  return storeBookingOut_(row, rooms, storePaymentFor_(id));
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
  if (header !== 'Date' && header !== 'Time' && header !== 'At') return value;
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

/* ---------- the activity log: every change, who made it, and when ---------- */

// One row per change, written by the write path that made it, after the sheet accepted the change. Nothing else
// writes here and no read is logged. The dispatcher in Code.gs makes sure a write action cannot finish without a
// row: if the write path did not write its own, the dispatcher writes what it knows and says the details are
// missing, so a new write path can be forgetful but cannot be silent.
// A change that failed leaves no row: the log never claims something happened that did not.
var STORE_LOGGED = 0;

function storeLogReset_() { STORE_LOGGED = 0; }

// The tab is created on first use, so the log cannot be missing on the day it is first needed.
function storeEnsureLog_() {
  var ss = storeSpreadsheet_();
  var name = STORE_TABS.log[0], want = STORE_TABS.log[1];
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  var head = sh.getRange(1, 1, 1, want.length).getValues()[0];
  var ok = true;
  for (var i = 0; i < want.length; i++) { if (String(head[i] || '').trim() !== want[i]) { ok = false; break; } }
  if (!ok) sh.getRange(1, 1, 1, want.length).setValues([want]);
  return sh;
}

function storeSetupLog_(user) {
  if (user.role !== 'ADMIN') throw fail_('FORBIDDEN');
  var sh = storeEnsureLog_();
  var out = { tab: STORE_TABS.log[0], headers: STORE_TABS.log[1], rows: Math.max(0, sh.getLastRow() - 1) };
  storeLog_(user, { action: 'setupLog', target: 'log', targetId: '', summary: 'جهّز تاب السجل', details: out });
  return out;
}

// The one writer. entry = {action, target, targetId, summary, details}.
// A failure to write the log never fails the change the person just made: the change is already in the sheet, and
// answering "it failed" would only make him do it twice. The failure is reported in the execution log instead.
function storeLog_(user, entry) {
  STORE_LOGGED = 1;
  try {
    var row = {
      LogID: storeLogId_(),
      At: Utilities.formatDate(new Date(), STORE_TZ, "yyyy-MM-dd'T'HH:mm:ss"),
      Actor: String((user && user.email) || ''),
      ActorName: storeLogActor_(user),
      Role: String((user && user.role) || ''),
      Action: String((entry && entry.action) || ''),
      Target: String((entry && entry.target) || ''),
      TargetID: String((entry && entry.targetId) || ''),
      Summary: String((entry && entry.summary) || ''),
      Details: storeLogDetails_(entry && entry.details)
    };
    storeEnsureLog_();
    storeAppend_('log', row);
    delete STORE_MEM['rows:' + STORE_TABS.log[0]];   // a read later in this same request must see this row
    return true;
  } catch (x) {
    console.error('activity log failed: ' + ((x && x.message) ? x.message : x));
    return false;
  }
}

// The dispatcher's safety net, called after every write action.
function storeLogCover_(user, action, payload, data) {
  if (STORE_LOGGED) return data;
  var details = {};
  Object.keys(payload || {}).forEach(function (k) {
    if (k === 'idToken') return;
    var v = payload[k];
    details[k] = (v === null || v === undefined || typeof v !== 'object') ? v : '…';
  });
  storeLog_(user, {
    action: action, target: '', targetId: '',
    summary: 'تغيير «' + action + '» — التفاصيل مش متسجلة من الكود', details: details
  });
  return data;
}

// The page. Newest first. Admin only: a log line names an employee and an amount, so it is the owner's screen.
function storeActivity_(user, payload) {
  if (user.role !== 'ADMIN') throw fail_('FORBIDDEN');
  storeEnsureLog_();
  var all = storeRows_('log');
  var limit = Number(payload && payload.limit);
  if (!isFinite(limit) || limit <= 0) limit = 200;
  if (limit > 500) limit = 500;
  var start = Math.max(0, all.length - limit);
  var out = [];
  for (var i = all.length - 1; i >= start; i--) out.push(storeLogOut_(all[i]));
  var startedAt = '';
  for (var j = 0; j < all.length; j++) {
    var a = storeStamp_(all[j].At);
    if (a) { startedAt = a; break; }
  }
  return { rows: out, total: all.length, shown: out.length, startsAt: startedAt, tab: STORE_TABS.log[0] };
}

function storeLogOut_(r) {
  var details = null, raw = String(r.Details || '').trim();
  if (raw) { try { details = JSON.parse(raw); } catch (x) { details = { raw: raw }; } }
  var action = String(r.Action || '').trim();
  return {
    logId: String(r.LogID || '').trim(),
    at: storeStamp_(r.At),
    actor: String(r.Actor || '').trim(),
    actorName: String(r.ActorName || '').trim(),
    role: String(r.Role || '').trim(),
    action: action,
    actionAr: STORE_LOG_ACTION_AR[action] || action,
    target: String(r.Target || '').trim(),
    targetId: String(r.TargetID || '').trim(),
    summary: String(r.Summary || '').trim(),
    details: details
  };
}

// A log stamp is text, but a cell can still arrive as a Date (typed by hand, or written by an older revision). It is
// read back as the same Cairo wall-clock stamp rather than as a JavaScript Date, so the page never shows a raw object.
function storeStamp_(v) {
  if (storeIsDate_(v)) return Utilities.formatDate(v, STORE_TZ, "yyyy-MM-dd'T'HH:mm:ss");
  var s = String(v === undefined || v === null ? '' : v).trim();
  // A date that came back through the JSON cache is an ISO instant, so it is turned back into Cairo wall-clock time
  // instead of being shown as UTC. One place, so a row written before this revision reads like a row written after it.
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(s)) {
    return Utilities.formatDate(new Date(s), STORE_TZ, "yyyy-MM-dd'T'HH:mm:ss");
  }
  return s;
}

function storeLogId_() {
  return 'LOG-' + Utilities.formatDate(new Date(), STORE_TZ, 'yyyyMMdd') + '-'
    + Utilities.getUuid().replace(/-/g, '').slice(0, 4).toUpperCase();
}

function storeLogActor_(user) {
  try { return storeDisplayNameSafe_(user); } catch (x) { return String((user && user.email) || ''); }
}

function storeLogDetails_(details) {
  if (details === undefined || details === null) return '';
  var s;
  try { s = JSON.stringify(details); } catch (x) { return ''; }
  if (!s || s === 'null') return '';
  return s.length > STORE_LOG_DETAILS_MAX ? s.slice(0, STORE_LOG_DETAILS_MAX) + '…' : s;
}

// A money figure the way a line of Arabic reads it.
function storeMoneyAr_(n) { return String(Math.round(storeMoney_(n) * 100) / 100) + ' ج.م'; }

// A date and time the way a person says them: 26 ديسمبر — 10:00 ص.
function storeLogWhen_(dateIso, hhmm) {
  var d = storeIso_(dateIso);
  if (!d) return 'من غير تاريخ';
  var p = d.split('-');
  var day = Number(p[2]) + ' ' + (STORE_MONTHS_AR[Number(p[1]) - 1] || p[1]);
  var h = storeHhmm_(hhmm);
  if (!h) return day;
  var hh = Number(h.split(':')[0]), mm = h.split(':')[1];
  var h12 = hh % 12 === 0 ? 12 : hh % 12;
  return day + ' — ' + h12 + ':' + mm + ' ' + (hh >= 12 ? 'م' : 'ص');
}

// What an edit actually changed, field by field, in the words the screen uses. An unchanged field is left out, so a
// save that changes nothing logs "nothing changed" instead of a wall of identical values.
function storeLogChanges_(before, after) {
  var out = [];
  function add(label, from, to) {
    var a = String(from === undefined || from === null ? '' : from);
    var b = String(to === undefined || to === null ? '' : to);
    if (a === b) return;
    out.push({ field: label, from: a, to: b });
  }
  var wasStatus = storeStatus_(before.Status), isStatus = String(after.status || '').trim();
  var wasMethod = String(before.Method || '').trim().toUpperCase();
  var isMethod = String(after.method || '').trim().toUpperCase();
  add('التاريخ', storeIso_(before.Date), after.date);
  add('الوقت', storeHhmm_(before.Time), after.time);
  add('المدة', storeNum_(before.DurationMin), after.durationMin);
  add('الغرفة', String(before.RoomID || '').trim(), after.roomId);
  add('تبع', String(before.EmployeeID || '').trim(), after.employeeId);
  add('الاسم', String(before.ClientName || '').trim(), after.clientName);
  add('الحالة', STORE_STATUS_AR[wasStatus] || wasStatus, STORE_STATUS_AR[isStatus] || isStatus);
  add('السعر', storeMoney_(before.Amount), after.amount);
  add('مدفوع', storeBool_(before.Paid) ? 'آه' : 'لأ', after.paid ? 'آه' : 'لأ');
  add('طريقة الدفع', STORE_METHOD_AR[wasMethod] || wasMethod, STORE_METHOD_AR[isMethod] || isMethod);
  return out;
}

// One change written as a sentence: «الحالة لسه جاي بقى تم، السعر 250 بقى 400».
function storeLogChangesText_(changes) {
  if (!changes || !changes.length) return 'من غير ما يتغير حاجة';
  return changes.map(function (c) {
    return c.field + ' ' + (c.from || 'فاضي') + ' بقى ' + (c.to || 'فاضي');
  }).join('، ');
}

/* ---------- one patient, opened: their sessions, their packages, and the two fields that can be corrected ---------- */

// The card behind one patient. Scoped exactly like every other read: an employee opening a code that is not theirs
// gets NOT_FOUND, the same answer as a code that does not exist, so the screen can never confirm that it exists.
function storePatientCard_(user, payload) {
  var code = String((payload && payload.code) || '').trim();
  if (!code) throw fail_('BAD_PATIENT');
  var patient = storePatientByCode_(user, code);
  if (!patient) throw fail_('NOT_FOUND');
  var staff = storeRows_('staff'), rooms = storeRows_('rooms');
  var number = storePatientNumber_(patient.PatientCode);
  var mine = storeBookingRows_(staff).filter(function (b) {
    return storePatientNumber_(b.PatientCode) === number;
  });
  mine.sort(function (a, b) {
    var da = storeIso_(a.Date), db = storeIso_(b.Date);
    if (da !== db) return da < db ? 1 : -1;
    return storeHhmm_(a.Time) < storeHhmm_(b.Time) ? 1 : -1;
  });
  var sessions = [], completed = 0, paidTotal = 0;
  mine.forEach(function (b) {
    var status = storeStatus_(b.Status);
    if (status === 'COMPLETED') completed++;
    if (storeBool_(b.Paid)) paidTotal = Math.round((paidTotal + storeMoney_(b.Amount)) * 100) / 100;
    if (sessions.length < 60) {
      sessions.push({
        bookingId: String(b.BookingID || '').trim(), date: storeIso_(b.Date), time: storeHhmm_(b.Time),
        durationMin: storeNum_(b.DurationMin), room: (storeRoom_(rooms, b.RoomID) || {}).Name || String(b.RoomID || ''),
        employeeId: String(b.EmployeeID || '').trim(), employeeName: (storeStaff_(staff, b.EmployeeID) || {}).Name || '',
        status: status, amount: storeMoney_(b.Amount), paid: storeBool_(b.Paid),
        method: String(b.Method || '').trim(), packageId: String(b.PackageID || '').trim()
      });
    }
  });
  var packages = [];
  try {
    packages = storePackages_(user, { patientCode: patient.PatientCode }).packages || [];
  } catch (x) { packages = []; }        // a package tab that is not there yet must not hide the patient
  var out = storePatientOut_(patient, user.role === 'ADMIN');
  out.sessions = sessions;
  out.sessionCount = mine.length;
  out.completedCount = completed;
  out.paidTotal = paidTotal;
  out.packages = packages;
  out.lastVisit = '';
  for (var i = 0; i < mine.length; i++) {
    if (storeStatus_(mine[i].Status) === 'COMPLETED') { out.lastVisit = storeIso_(mine[i].Date); break; }
  }
  return out;
}

// A patient's name and phone, corrected. Nothing else about a patient is editable here: the code is what the sessions
// point at, and the owner is what keeps one employee's list theirs, so neither is a field on this form.
function storeUpdatePatient_(user, payload) {
  var code = String((payload && payload.code) || '').trim();
  if (!code) throw fail_('BAD_PATIENT');
  var patient = storePatientByCode_(user, code);
  if (!patient) throw fail_('NOT_FOUND');
  var name = payload && payload.name !== undefined ? String(payload.name || '').trim() : String(patient.Name || '').trim();
  var phone = payload && payload.phone !== undefined ? String(payload.phone || '').trim() : String(patient.Phone || '').trim();
  if (!name) throw fail_('BAD_PATIENT');
  if (phone && !/^[0-9+\-\s()]{5,20}$/.test(phone)) throw fail_('BAD_PHONE');
  var wasName = String(patient.Name || '').trim(), wasPhone = String(patient.Phone || '').trim();
  if (name !== wasName || phone !== wasPhone) {
    storeUpdate_('patients', patient._row, { Name: name, Phone: phone });
    storeCacheBust_();
  }
  var changes = [];
  if (name !== wasName) changes.push({ field: 'الاسم', from: wasName, to: name });
  if (phone !== wasPhone) changes.push({ field: 'التليفون', from: wasPhone, to: phone });
  storeLog_(user, {
    action: 'updatePatient', target: 'patient', targetId: String(patient.PatientCode || '').trim(),
    summary: 'عدّل بيانات ' + wasName + ' — ' + storeLogChangesText_(changes),
    details: { patientCode: String(patient.PatientCode || '').trim(), changes: changes }
  });
  return storePatientCard_(user, { code: patient.PatientCode });
}
