// Shared pointer guide, edge scrolling and drop ordering. Lists cannot exchange items.
// An optional alternate destination can consume a local drag without reordering.
function listReorder(list, getRows, onMove, {target, hint, onAlternateDrop, onCancel} = {}) {
  const type = 'application/x-taskpalette-row';
  let dragged = null,
    source = null,
    invalidated = false,
    frame = 0,
    pointerY = null,
    before = null,
    marker = null;
  let guidedY = null,
    guidedScroll = null;
  function clearGuide() {
    marker?.classList.remove('drop-before', 'drop-after');
    marker = null;
    before = null;
    guidedY = null;
    guidedScroll = null;
  }
  function pauseScroll() {
    cancelAnimationFrame(frame);
    frame = 0;
    pointerY = null;
    clearGuide();
  }
  function clearTarget() {
    target?.classList.remove('drop-target-ready','drop-target-over');
    hint?.remove();
  }
  function invalidate() {
    if (dragged === null) return;
    // A clock-driven refresh must not act on a stale insertion position.
    // Keep the source connected until the native gesture actually ends, so
    // its dragend and any deferred generation reconciliation are reliable.
    invalidated = true;
    pauseScroll();
    clearTarget();
  }
  function stop() {
    const wasDragging = dragged !== null;
    dragged = source = null;
    invalidated = false;
    pauseScroll();
    clearTarget();
    return wasDragging;
  }
  function cancel() { if (stop()) onCancel?.(); }
  const blocked = () => !!list.closest('[inert]') || document.hidden ||
    document.documentElement.hasAttribute('data-screen-masked') || !!document.querySelector('dialog[open]');
  function isLive() {
    if (dragged === null) return false;
    // A time-driven redraw or a replacement can detach the source before the
    // browser dispatches dragend. Never reinterpret that gesture for a new row.
    if (!source?.isConnected || !list.contains(source) || blocked()) {
      cancel();
      return false;
    }
    return !invalidated;
  }
  const accepting = e => isLive() && Array.from(e.dataTransfer?.types || []).includes(type);
  function guide(force = false) {
    const scrollTop = list.scrollTop;
    if (!force && guidedY === pointerY && guidedScroll === scrollTop && (!marker || marker.isConnected))
      return;
    clearGuide();
    guidedY = pointerY;
    guidedScroll = scrollTop;
    const peers = [...list.children].filter((r) => r.dataset.itemId !== dragged);
    const targetRow = peers.find((r) => {
      const b = r.getBoundingClientRect();
      return pointerY < b.top + b.height / 2;
    });
    marker = targetRow || peers.at(-1);
    before = targetRow?.dataset.itemId || null;
    marker?.classList.add(targetRow ? 'drop-before' : 'drop-after');
  }
  function scroll() {
    frame = 0;
    if (!isLive() || pointerY === null) return;
    const rect = list.getBoundingClientRect();
    if (pointerY < rect.top + 35) list.scrollTop -= 10;
    else if (pointerY > rect.bottom - 35) list.scrollTop += 10;
    guide();
    frame = requestAnimationFrame(scroll);
  }
  list.addEventListener('dragover', (e) => {
    if (!accepting(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    target?.classList.remove('drop-target-over');
    pointerY = e.clientY;
    guide();
    if (!frame) frame = requestAnimationFrame(scroll);
  });
  list.addEventListener('dragleave', (e) => {
    if (!list.contains(e.relatedTarget)) pauseScroll();
  });
  list.addEventListener('drop', (e) => {
    if (!accepting(e) || e.dataTransfer.getData(type) !== dragged) return;
    e.preventDefault();
    pointerY = e.clientY;
    guide(true);
    const id = dragged,
      others = getRows().filter((t) => t.id !== id);
    const pos = before ? others.findIndex((t) => t.id === before) : others.length;
    stop();
    onMove(id, pos);
  });
  if (target) {
    function over(e) {
      if (!accepting(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      // The separate destination owns this gesture; no insertion guide or
      // edge scroll may remain active while the pointer is above it.
      pauseScroll();
      target.classList.add('drop-target-over');
    }
    target.addEventListener('dragenter', over);
    target.addEventListener('dragover', over);
    target.addEventListener('dragleave', e => {
      if (!target.contains(e.relatedTarget)) target.classList.remove('drop-target-over');
    });
    target.addEventListener('drop', e => {
      if (!accepting(e) || e.dataTransfer.getData(type) !== dragged) return;
      e.preventDefault();
      const id = dragged;
      stop();
      onAlternateDrop?.(id);
    });
  }
  // Local drags are not text transfers. In particular, dropping on the memo
  // or a different card must not insert an item ID or invoke another list.
  document.addEventListener('drop', e => {
    if (dragged !== null) { e.preventDefault(); cancel(); }
  });
  document.addEventListener('dragend', cancel);
  document.addEventListener('keydown', e=>{ if(e.key==='Escape') cancel(); }, true);
  document.addEventListener('beforetoggle', e=>{
    if(e.newState==='open' && e.target.matches?.('dialog')) cancel();
  }, true);
  document.addEventListener('visibilitychange', ()=>{ if(document.hidden) cancel(); });
  window.addEventListener('pagehide', cancel);
  const bind = (grip, row, id) => {
    grip.ondragstart = (e) => {
      cancel();
      if (blocked() || !row.isConnected || !list.contains(row) || !e.dataTransfer) {
        e.preventDefault();
        return;
      }
      dragged = id;
      source = row;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData(type, id);
      e.dataTransfer.setDragImage(row, 12, row.clientHeight / 2);
      target?.classList.add('drop-target-ready');
      if (target && hint) target.append(hint);
    };
  };
  bind.cancel = cancel;
  bind.invalidate = invalidate;
  return bind;
}
