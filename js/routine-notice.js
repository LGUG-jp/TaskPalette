// A registration receipt is transient UI, never part of the saved document.
const PaletteRoutineNotice = (() => {
  'use strict';
  const R = typeof module === 'undefined' ? PaletteRoutines : require('./routine-model.js');
  function capture(items, events) {
    const ids = new Set(events.filter(e => e.op === 'register').map(e => e.target));
    if (!ids.size) return [];
    // Freeze the schedule in the write candidate: another edit can happen
    // while IndexedDB acknowledges the earlier generation.
    return items.filter(t => t.kind === 'routine' && !t.deletedAt && ids.has(t.id))
      .map(t => ({...t, weekdays:[...t.weekdays], heldDates:t.heldDates?.map(pair=>[...pair])}));
  }
  const sameSlot = (a, b) => a.active === b.active && a.day === b.day && a.time === b.time &&
    !!a.uncertain === !!b.uncertain && a.reason === b.reason;
  // Drop entries deleted or rescheduled in memory while the earlier save was in
  // flight. Never substitute the uncommitted edit itself as saved.
  function current(registered, items, now = new Date()) {
    if (!registered.length) return [];
    const live = new Map(items.filter(t => t.kind === 'routine' && !t.deletedAt).map(t => [t.id, t]));
    return registered.filter(snap => {
      const target = live.get(snap.id);
      return !!target && sameSlot(R.describe(snap, now), R.describe(target, now));
    });
  }
  const next = s => s.day ? ' ' + s.day.replaceAll('-', '/') + ' ' + s.time +
    (s.uncertain ? '・祝日調整未確定' : '') : '未定：' + s.reason;
  function message(registered, now = new Date()) {
    if (!registered.length) return '';
    const slots = registered.map(t => R.describe(t, now));
    const waiting = slots.filter(s => !s.active).sort((a,b)=>a.at-b.at);
    if (slots.length === 1) return 'ルーチンを登録しました' +
      (waiting.length ? '（待機中・次回' + next(waiting[0]) + '）' : '');
    const summary = 'ルーチンを' + slots.length + '件登録しました';
    return waiting.length ? summary + '（やること' + (slots.length-waiting.length) +
      '件・待機中' + waiting.length + '件・最短次回' + next(waiting[0]) + '）' : summary;
  }
  function create({enabled, motion}) {
    const node = document.createElement('div');
    node.className = 'routine-registration-toast';
    // Keep an initially empty live region in the DOM for screen readers.
    node.setAttribute('role', 'status');
    node.setAttribute('aria-live', 'polite');
    node.setAttribute('aria-atomic', 'true');
    document.body.append(node);
    let timer, shown = [];
    function clear() {
      clearTimeout(timer);
      timer = undefined;
      shown = [];
      if (node.textContent) node.textContent = '';
    }
    const blocked = () => !enabled() || document.hidden ||
      document.documentElement.hasAttribute('data-screen-masked') ||
      !!document.querySelector('dialog[open]');
    function sync() { if (blocked()) clear(); }
    // Discard instead of replaying a stale receipt after closing a dialog
    // or uncovering a shared screen. CSS also hides it in the same frame.
    document.addEventListener('beforetoggle', e => {
      if (e.newState === 'open' && e.target.matches?.('dialog')) clear();
    }, true);
    const observer = new MutationObserver(sync);
    observer.observe(document.body, {subtree:true, attributes:true, attributeFilter:['open']});
    observer.observe(document.documentElement, {attributes:true, attributeFilter:['data-screen-masked']});
    document.addEventListener('visibilitychange', sync);
    return {
      clear,
      reconcile(items, now = new Date()) {
        if (shown.length && current(shown, items, now).length !== shown.length) clear();
      },
      show(registered, now = new Date()) {
        if (!registered.length) return;
        if (blocked()) { clear(); return; }
        const text = message(registered, now);
        clear();
        shown = registered;
        node.classList.toggle('no-motion', !motion());
        node.textContent = text;
        timer = setTimeout(clear, 3600);
      }
    };
  }
  return {capture, current, message, create};
})();
if (typeof module !== 'undefined') module.exports = PaletteRoutineNotice;
