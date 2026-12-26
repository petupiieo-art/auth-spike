/* saved.js - the one place a save reports back.
   Every write on every screen says three things, in this order: that it is saving, exactly what was saved with the
   values, and that anyone who opens the app now sees it. Nothing here invents a wait: the card changes the moment the
   server answers, and if the answer takes longer than four seconds it says it is still saving rather than guessing.
   A failed save is as loud as a good one, and says what did not happen. */
window.Saved = (function () {
  'use strict';

  var state = null;   // {slowTimer, hideTimer}

  function el(id) { return document.getElementById(id); }

  function clearTimers() {
    if (!state) return;
    if (state.slowTimer) clearTimeout(state.slowTimer);
    if (state.hideTimer) clearTimeout(state.hideTimer);
    state = null;
  }

  function hide() {
    var card = el('saved');
    clearTimers();
    if (card) card.className = 'saved hidden';
  }

  function wire() {
    var card = el('saved');
    if (!card || card.getAttribute('data-wired')) return;
    card.setAttribute('data-wired', '1');
    var close = el('savedClose');
    if (close) close.addEventListener('click', hide);
  }

  // begin(what) -> handle. «بيتحفظ…» at once; after four seconds it adds that the server is still working.
  function begin(what) {
    wire();
    clearTimers();
    var card = el('saved');
    if (!card) return null;
    el('savedTitle').textContent = 'بيتحفظ…';
    el('savedWhat').textContent = what || '';
    el('savedNote').textContent = '';
    var go = el('savedGo');
    if (go) { go.className = 'hidden'; go.onclick = null; }
    card.className = 'saved saving';
    var slow = setTimeout(function () {
      if (el('savedTitle') && el('savedTitle').textContent === 'بيتحفظ…') {
        el('savedNote').textContent = 'السيرفر بياخد وقت أطول من المعتاد — لسه بيتحفظ، متقفلش الصفحة.';
      }
    }, 4000);
    state = { slowTimer: slow, hideTimer: null };
    return { at: Date.now() };
  }

  // ok(handle, {what, title, note, onGo, goLabel})
  function ok(handle, opts) {
    opts = opts || {};
    clearTimers();
    var card = el('saved');
    if (!card) return;
    el('savedTitle').textContent = opts.title || 'اتحفظ';
    el('savedWhat').textContent = opts.what || '';
    el('savedNote').textContent = opts.note || 'ظاهر دلوقتي لأي حد يفتح التطبيق.';
    var go = el('savedGo');
    if (go) {
      if (opts.onGo) {
        go.className = 'saved-go';
        go.textContent = opts.goLabel || 'شوفه في القايمة';
        go.onclick = function () { hide(); opts.onGo(); };
      } else {
        go.className = 'hidden';
        go.onclick = null;
      }
    }
    card.className = 'saved done';
    state = { slowTimer: null, hideTimer: setTimeout(hide, 12000) };
  }

  // fail(handle, {what, title, note}). A failure stays until it is dismissed or the next save replaces it.
  function fail(handle, opts) {
    opts = opts || {};
    clearTimers();
    var card = el('saved');
    if (!card) return;
    el('savedTitle').textContent = opts.title || 'ماحصلش حفظ';
    el('savedWhat').textContent = opts.what || '';
    el('savedNote').textContent = opts.note || 'اللي كتبته لسه على الشاشة — صحّحه وجرّب تاني.';
    var go = el('savedGo');
    if (go) { go.className = 'hidden'; go.onclick = null; }
    card.className = 'saved failed';
    state = { slowTimer: null, hideTimer: null };
  }

  return { begin: begin, ok: ok, fail: fail, hide: hide };
})();
