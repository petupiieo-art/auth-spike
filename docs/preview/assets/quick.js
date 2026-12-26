/* quick.js - the two taps on a session row: «حضر» and «دفع».
   Both call the same two actions the booking form calls, so nothing here decides anything about money or status:
   the server does, exactly as before. What this file adds is the tap itself: the row changes at once, the server's
   answer replaces it, and a bar at the bottom offers the way back for eight seconds.
   One rule it keeps: a tap that the server refuses puts the row back exactly as it was, and says why. */
window.Quick = (function () {
  'use strict';

  var current = null;          // {undo: fn, timer: id}
  var inFlight = null;         // the tap's own call, so an undo can never race past it

  function el(id) { return document.getElementById(id); }

  function hideBar() {
    var bar = el('undo');
    if (bar) bar.className = 'undo hidden';
    current = null;
  }

  function offer(message, undoFn) {
    var bar = el('undo'), text = el('undoText'), button = el('undoBtn');
    if (!bar || !text || !button) return;
    if (current && current.timer) clearTimeout(current.timer);
    text.textContent = message;
    bar.className = 'undo';
    current = { undo: undoFn, timer: setTimeout(hideBar, 8000) };
  }

  // The bar is one button for the whole page, wired once.
  function wire() {
    var button = el('undoBtn');
    if (!button || button.getAttribute('data-wired')) return;
    button.setAttribute('data-wired', '1');
    button.addEventListener('click', function () {
      if (!current) return;
      var undoFn = current.undo;
      if (current.timer) clearTimeout(current.timer);
      hideBar();
      undoFn();
    });
  }

  // The fields a row shows, taken from the row the server sends back after a write.
  function fromRow(row) {
    return {
      status: row.status,
      paid: row.paid,
      amount: row.amount,
      paidAmount: row.paidAmount,
      method: row.method,
      paymentId: row.paymentId,
      paidDate: row.paidDate
    };
  }

  // kind is 'attend' or 'pay'. handlers: { apply(patch), failed(code), label }
  function tap(kind, booking, handlers) {
    handlers = handlers || {};
    var apply = handlers.apply || function () {};
    var failed = handlers.failed || function () {};
    wire();
    var before = { status: booking.status, paid: booking.paid, amount: booking.amount, method: booking.method || '' };
    // The row moves first so the tap feels like a tap; the server's answer is what stays. The way back is offered at
    // the same moment, not after the round trip: waiting for the server would leave a change on screen with no undo
    // for as long as the call takes, which is the worst of both.
    apply(kind === 'attend' ? { status: 'COMPLETED' } : { paid: true, paidAmount: booking.amount, method: 'CASH' });
    offer(handlers.label || 'تم', function () { undo(kind, booking, before, handlers); });
    var call = kind === 'attend'
      ? Data.updateBooking({ bookingId: booking.bookingId, status: 'COMPLETED' })
      : Data.payBooking({ bookingId: booking.bookingId, amount: booking.amount, method: 'CASH' });
    inFlight = call;
    return call.then(function (r) {
      if (r && r.booking) apply(fromRow(r.booking));
      return r;
    }).catch(function (e) {
      apply(before);                        // back to exactly what the row said before the tap
      hideBar();                            // there is nothing to undo: the change never happened
      failed(e && e.code);
      throw e;
    });
  }

  function undo(kind, booking, before, handlers) {
    var apply = handlers.apply || function () {};
    var failed = handlers.failed || function () {};
    apply(before);
    // The undo waits for the tap's own call to finish. Reversing something the server has not finished writing is
    // how you end up with a payment row and an unpaid session: the two writes land in whatever order they like.
    var start = inFlight || Promise.resolve();
    var call = start.catch(function () {}).then(function () {
      return kind === 'attend'
        ? Data.updateBooking({ bookingId: booking.bookingId, status: before.status })
        : Data.unpayBooking({ bookingId: booking.bookingId });
    });
    return call.then(function (r) {
      if (r && r.booking) apply(fromRow(r.booking));
      if (handlers.undone) handlers.undone();
      return r;
    }).catch(function (e) {
      // The undo itself failed: put the row back where it was, and say so rather than pretend.
      apply(kind === 'attend' ? { status: 'COMPLETED' } : { paid: true, paidAmount: booking.amount });
      failed(e && e.code);
      throw e;
    });
  }

  // What the strip under a row offers, from the row itself. A session already done gets no «حضر», a session with no
  // price on it gets no «دفع»: there is nothing to record, and a zero would be a number nobody typed.
  function actionsFor(b, index) {
    var out = [];
    if (b.status === 'SCHEDULED') out.push({ act: 'attend', index: index, label: 'حضر' });
    if (!b.paid && b.amount > 0) out.push({ act: 'pay', index: index, label: 'دفع' });
    return out;
  }

  function strip(b, index) {
    return actionsFor(b, index).map(function (a) {
      return '<button type="button" class="act act-' + a.act + '" data-act="' + a.act + '" data-i="' + a.index + '"' +
        ' aria-label="' + (a.act === 'attend' ? 'تأكيد حضور ' : 'تسجيل دفع ') + '">' + a.label + '</button>';
    }).join('');
  }

  return { tap: tap, strip: strip, actionsFor: actionsFor, fromRow: fromRow, hideBar: hideBar };
})();
