/* data.js - the only file in the front end that reads or writes data.
   Every screen calls Data.*; nothing else talks to the backend. Moving to another backend later means changing
   this file and nothing else, the same way Store.gs is the one place the backend touches the sheets. */
window.Data = (function () {
  'use strict';
  var TOKEN_KEY = 'miead.idToken';

  function token() { try { return sessionStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } }
  function setToken(t) { try { sessionStorage.setItem(TOKEN_KEY, t || ''); } catch (e) { /* private mode: the session just will not survive a reload */ } }
  function clearToken() { try { sessionStorage.removeItem(TOKEN_KEY); } catch (e) {} }

  function requestId() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    return 'r-' + Date.now() + '-' + Math.random().toString(16).slice(2);
  }

  function call(action, payload) {
    return fetch(window.CONFIG.WEB_APP_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },   // a simple request: no CORS preflight
      body: JSON.stringify({ action: action, payload: payload || {}, requestId: requestId(), idToken: token() })
    }).then(function (res) { return res.json(); }).then(function (j) {
      if (j && j.ok) return j.data;
      var err = new Error((j && j.error && j.error.code) || 'SERVER_ERROR');
      err.code = err.message;
      throw err;
    });
  }

  function isDemo() { return /[?&]demo=1(&|$)/.test(location.search); }

  // A sample day, used only when the page is opened with ?demo=1 so the layout can be seen before the centre
  // has any bookings. It never mixes with real data: in demo mode nothing is sent anywhere.
  var DEMO = {
    scope: 'ADMIN',
    today: '2026-12-26',
    weekday: 'السبت',
    weekStart: '2026-12-26',
    me: { name: 'ياسمين', room: 'غرفة 2', sharePct: 70 },
    todayStats: { sessions: 13, booked: 11, completed: 2, cancelled: 0, noshow: 0, capacity: 36, open: 23 },
    money: { today: 4850, week: 27900, todayPayments: 9, weekPayments: 48 },
    next: [
      { date: '2026-12-26', time: '16:30', client: 'منة الله سامي', room: 'غرفة 2', amount: 250, paid: true },
      { date: '2026-12-26', time: '17:15', client: 'يوسف إبراهيم', room: 'غرفة 1', amount: 250, paid: false },
      { date: '2026-12-26', time: '18:00', client: 'سلمى عبد الرحمن', room: 'غرفة 3', amount: 400, paid: true },
      { date: '2026-12-26', time: '19:30', client: 'أميرة فتحي', room: 'غرفة 2', amount: 250, paid: false },
      { date: '2026-12-27', time: '10:00', client: 'نور الدين حسن', room: 'غرفة 1', amount: 400, paid: false }
    ]
  };


  // The same sample day the dashboard shows in demo mode, so the bookings screen can be looked at before the
  // centre has entered anything. Nothing is sent anywhere in demo mode.
  var DEMO_BOOKINGS = {
    date: '2026-12-26',
    rooms: [{ roomId: 'R1', name: 'غرفة 1' }, { roomId: 'R2', name: 'غرفة 2' }, { roomId: 'R3', name: 'غرفة 3' }],
    staff: [{ employeeId: 'EMP-A', name: 'ياسمين', sharePct: 70 }, { employeeId: 'EMP-B', name: 'منة', sharePct: 65 }],
    bookings: [
      { bookingId: 'BK-1', date: '2026-12-26', time: '16:30', durationMin: 60, roomId: 'R2', room: 'غرفة 2', employeeId: 'EMP-A', client: 'منة الله سامي', status: 'SCHEDULED', amount: 250, paid: true, method: 'CASH', paymentId: 'PAY-1', paidDate: '2026-12-26', paidAmount: 250 },
      { bookingId: 'BK-2', date: '2026-12-26', time: '17:15', durationMin: 60, roomId: 'R1', room: 'غرفة 1', employeeId: 'EMP-A', client: 'يوسف إبراهيم', status: 'SCHEDULED', amount: 250, paid: false, method: '' },
      { bookingId: 'BK-3', date: '2026-12-26', time: '18:00', durationMin: 60, roomId: 'R3', room: 'غرفة 3', employeeId: 'EMP-B', client: 'سلمى عبد الرحمن', status: 'COMPLETED', amount: 400, paid: true, method: 'WALLET' },
      { bookingId: 'BK-4', date: '2026-12-26', time: '19:30', durationMin: 60, roomId: 'R2', room: 'غرفة 2', employeeId: 'EMP-A', client: 'أميرة فتحي', status: 'CANCELLED', amount: 250, paid: false, method: '' },
      // A session imported from the clinic sheet, which has no time on it: the day list has to say so plainly.
      { bookingId: 'BK-5', date: '2026-12-26', time: '', durationMin: 60, roomId: 'R1', room: 'غرفة 1', employeeId: 'EMP-A', client: 'هدى مصطفى', status: 'COMPLETED', amount: 500, paid: true, method: '' }
    ]
  };

  // A sample of the activity log, used only with ?demo=1 so the page can be looked at before the centre has a
  // backend. In demo mode nothing is sent anywhere and nothing is written.
  var DEMO_ACTIVITY = {
    total: 5, shown: 5, startsAt: '2026-12-26T20:12:41',
    rows: [
      { logId: 'LOG-1', at: '2026-12-26T20:41:07', actor: 'petupiieo@gmail.com', actorName: 'ياسين', role: 'ADMIN',
        action: 'payBooking', actionAr: 'سجّل دفع', target: 'payment', targetId: 'PAY-0001',
        summary: 'سجّل 620 ج.م لـسلمى الشرقاوي — كاش — جلسة 26 ديسمبر — 10:00 ص',
        details: { bookingId: 'BK-0001', paymentId: 'PAY-0001', amount: 620, method: 'CASH', employeeShare: 434, adminShare: 186 } },
      { logId: 'LOG-2', at: '2026-12-26T20:38:12', actor: 'gmail2@gmail.com', actorName: 'ياسمين', role: 'EMPLOYEE',
        action: 'updateBooking', actionAr: 'عدّل جلسة', target: 'session', targetId: 'BK-0002',
        summary: 'عدّل جلسة منة الله سامي — الحالة لسه جاي بقى تم',
        details: { bookingId: 'BK-0002', changes: [{ field: 'الحالة', from: 'لسه جاي', to: 'تم' }] } },
      { logId: 'LOG-3', at: '2026-12-26T19:55:03', actor: 'gmail2@gmail.com', actorName: 'ياسمين', role: 'EMPLOYEE',
        action: 'addBooking', actionAr: 'أضاف جلسة', target: 'session', targetId: 'BK-0003',
        summary: 'أضاف جلسة ليوسف إبراهيم — 27 ديسمبر — 5:15 م — 250 ج.م',
        details: { bookingId: 'BK-0003', patient: 'يوسف إبراهيم', amount: 250, roomId: 'R1', employeeId: 'EMP-A' } },
      { logId: 'LOG-4', at: '2026-12-26T18:20:44', actor: 'petupiieo@gmail.com', actorName: 'ياسين', role: 'ADMIN',
        action: 'addExpense', actionAr: 'سجّل مصروف', target: 'expense', targetId: 'EXP-0001',
        summary: 'سجّل مصروف كهربا — مرافق — 300 ج.م',
        details: { expenseId: 'EXP-0001', date: '2026-12-26', item: 'كهربا', category: 'مرافق', amount: 300 } },
      { logId: 'LOG-5', at: '2026-12-26T18:02:10', actor: 'petupiieo@gmail.com', actorName: 'ياسين', role: 'ADMIN',
        action: 'unpayBooking', actionAr: 'شال دفع', target: 'payment', targetId: 'BK-0004',
        summary: 'شال الدفع عن جلسة أميرة فتحي — كان 250 ج.م',
        details: { bookingId: 'BK-0004', removedRows: 1, removedTotal: 250 } }
    ]
  };

  var DEMO_CARD = {
    patientCode: 'PT-0042', name: 'منة الله سامي', phone: '01001234567', employeeId: 'EMP-A',
    sessionCount: 3, completedCount: 2, paidTotal: 900, lastVisit: '2026-12-20',
    packages: [{ packageId: 'PKG-1', size: 4, price: 2000, purchasedAt: '2026-11-30', expiresAt: '2027-02-28', remaining: 2 }],
    sessions: [
      { bookingId: 'BK-9', date: '2026-12-20', time: '16:30', status: 'COMPLETED', amount: 400, paid: true, employeeId: 'EMP-A', employeeName: 'ياسمين', room: 'غرفة 2' },
      { bookingId: 'BK-8', date: '2026-12-13', time: '16:30', status: 'COMPLETED', amount: 400, paid: true, employeeId: 'EMP-A', employeeName: 'ياسمين', room: 'غرفة 2' },
      { bookingId: 'BK-7', date: '2026-12-27', time: '17:00', status: 'SCHEDULED', amount: 0, paid: false, employeeId: 'EMP-A', employeeName: 'ياسمين', room: 'غرفة 1' }
    ]
  };

  // Arabic counts a noun differently at one, two, three to ten, and eleven and up. "1 حجوزات" is the kind of thing that
  // makes a screen look careless, so the count and the word are chosen together in one place.
  function counted(n, forms) {
    var v = Number(n) || 0;
    if (v === 1) return forms[0];
    if (v === 2) return forms[1];
    if (v >= 3 && v <= 10) return v.toLocaleString('en-US') + ' ' + forms[2];
    return v.toLocaleString('en-US') + ' ' + forms[3];
  }

  return {
    isDemo: isDemo,
    // The two money screens belong to the admin. The pages themselves refuse an employee too; this only keeps the
    // tabs out of his way.
    showAdminTabs: function (admin) {
      Array.prototype.forEach.call(document.querySelectorAll('.admin-only'), function (a) {
        if (admin) a.classList.remove('hidden'); else a.classList.add('hidden');
        // The gear in the top bar is an icon button, so it is shown and hidden by its own class.
        if (a.classList.contains('icon-btn')) {
          if (admin) a.classList.add('show'); else a.classList.remove('show');
        }
      });
    },
    counted: counted,
    hasToken: function () { return !!token(); },
    // The token is kept only after the backend has accepted it, so a rejected account never looks signed in.
    signIn: function (idToken) { setToken(idToken); return call('whoami', {}); },
    // Patients: a code or a name in, the employee's own matches out. The backend does the scoping, never the page.
    patientSearch: function (q) { return call('patientSearch', { q: q }); },
    patients: function () { return call('patients', {}); },
    // Expenses and the report: the centre's money, read and written through this one module like everything else.
    expenses: function (from, to) { return call('expenses', { from: from || '', to: to || '' }); },
    addExpense: function (p) { return call('addExpense', p || {}); },
    report: function (from, to) { return call('report', { from: from || '', to: to || '' }); },
    // A package is 2, 4 or 8 sessions, priced at the sale, three months or open.
    sellPackage: function (p) { return call('sellPackage', p || {}); },
    packages: function (patientCode) { return call('packages', { patientCode: patientCode || '' }); },
    // المرضى: the list a screen browses, and one patient opened with their sessions and packages.
    patientCard: function (code) { return isDemo() ? Promise.resolve(DEMO_CARD) : call('patientCard', { code: code }); },
    // A patient's name and phone, corrected. The code and the owner are not fields on this form.
    updatePatient: function (p) { return isDemo() ? Promise.resolve(DEMO_CARD) : call('updatePatient', p || {}); },
    // الإعدادات: the employees' percentages. One write, admin only, and it re-splits that employee's payment rows.
    setShares: function (shares) { return isDemo() ? Promise.resolve({ changed: 0, employees: [] }) : call('setShares', { shares: shares || [] }); },
    // سجل التحركات: every change in the app, newest first. The admin's screen; the backend refuses an employee.
    activity: function () { return isDemo() ? Promise.resolve(DEMO_ACTIVITY) : call('activity', {}); },
    signOut: clearToken,
    me: function () { return isDemo() ? Promise.resolve({ role: DEMO.scope }) : call('whoami', {}); },
    dashboard: function () { return isDemo() ? Promise.resolve(DEMO) : call('dashboard', {}); },
    bookings: function (date) { return isDemo() ? Promise.resolve(DEMO_BOOKINGS) : call('bookings', { date: date || '' }); },
    // In demo mode nothing leaves the page: a save closes the sheet and redraws the sample day, so the form can be
    // tried before the centre has a backend to write to.
    addBooking: function (p) { return isDemo() ? Promise.resolve({ bookingId: 'BK-DEMO' }) : call('addBooking', p || {}); },
    updateBooking: function (p) { return isDemo() ? Promise.resolve({ bookingId: (p && p.bookingId) || 'BK-DEMO' }) : call('updateBooking', p || {}); },
    // The money is its own record: paying writes a payment row, undoing takes it back out.
    payBooking: function (p) { return isDemo() ? Promise.resolve({ amount: (p && p.amount) || 0 }) : call('payBooking', p || {}); },
    unpayBooking: function (p) { return isDemo() ? Promise.resolve({ removed: 1 }) : call('unpayBooking', p || {}); }
  };
})();
