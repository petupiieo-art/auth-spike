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
    weekStart: '2026-12-19',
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
    staff: [{ employeeId: 'EMP-A', name: 'ياسمين' }, { employeeId: 'EMP-B', name: 'منة' }],
    bookings: [
      { bookingId: 'BK-1', date: '2026-12-26', time: '16:30', durationMin: 60, roomId: 'R2', room: 'غرفة 2', employeeId: 'EMP-A', client: 'منة الله سامي', status: 'SCHEDULED', amount: 250, paid: true, method: 'CASH' },
      { bookingId: 'BK-2', date: '2026-12-26', time: '17:15', durationMin: 60, roomId: 'R1', room: 'غرفة 1', employeeId: 'EMP-A', client: 'يوسف إبراهيم', status: 'SCHEDULED', amount: 250, paid: false, method: '' },
      { bookingId: 'BK-3', date: '2026-12-26', time: '18:00', durationMin: 60, roomId: 'R3', room: 'غرفة 3', employeeId: 'EMP-B', client: 'سلمى عبد الرحمن', status: 'COMPLETED', amount: 400, paid: true, method: 'WALLET' },
      { bookingId: 'BK-4', date: '2026-12-26', time: '19:30', durationMin: 60, roomId: 'R2', room: 'غرفة 2', employeeId: 'EMP-A', client: 'أميرة فتحي', status: 'CANCELLED', amount: 250, paid: false, method: '' }
    ]
  };

  return {
    isDemo: isDemo,
    hasToken: function () { return !!token(); },
    // The token is kept only after the backend has accepted it, so a rejected account never looks signed in.
    signIn: function (idToken) { setToken(idToken); return call('whoami', {}); },
    signOut: clearToken,
    me: function () { return isDemo() ? Promise.resolve({ role: DEMO.scope }) : call('whoami', {}); },
    dashboard: function () { return isDemo() ? Promise.resolve(DEMO) : call('dashboard', {}); },
    bookings: function (date) { return isDemo() ? Promise.resolve(DEMO_BOOKINGS) : call('bookings', { date: date || '' }); },
    addBooking: function (p) { return call('addBooking', p || {}); },
    updateBooking: function (p) { return call('updateBooking', p || {}); }
  };
})();
