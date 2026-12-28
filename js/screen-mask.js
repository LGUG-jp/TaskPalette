// Display only. No save generation, backup fields or countdown settings change.
(() => {
  'use strict';
  const root = document.documentElement;
  const key = 'TaskPalette-screen-mask:' + PaletteStore.scope();
  const trigger = $('#hide-screen');
  const mask = $('#screen-mask-template').content.firstElementChild;
  const warning = mask.querySelector('#mask-warning');
  mask.querySelector('img').src = ICONS.mascot.src;
  // Each request may arrive twice, even after later requests were released.
  // Keep IDs only for this page's lifetime, never in the saved document.
  const handled = new Set();
  let channel, current, selection;

  function read(area) {
    try { return window[area].getItem(key); }
    catch { return null; }
  }
  function remember(area, token) {
    try {
      window[area].setItem(key, token);
      return read(area) === token;
    } catch { return false; }
  }
  function forget(area) {
    try {
      if (read(area) === current) window[area].removeItem(key);
    } catch { /* A retained marker safely covers the next visit. */ }
  }
  function retainForRestart(token) {
    // Reuse the same ID so released peers stay visible. Never replace a newer request.
    if (token && !read('localStorage')) remember('localStorage', token);
  }

  function cover(token, publish = false) {
    handled.add(token);
    current = token;
    if (!mask.open) {
      const field = document.activeElement;
      if (field?.selectionStart != null)
        selection = { field, start:field.selectionStart, end:field.selectionEnd, direction:field.selectionDirection };
      document.body.append(mask);
      // Stack above the existing modal without closing or rebuilding its form.
      mask.showModal();
      root.setAttribute('data-screen-masked', '');
    }
    // Cover first. Storage and notifications can fail independently.
    let canNotify = !!channel;
    if (publish) {
      const stored = remember('localStorage', token);
      try { channel?.postMessage(stored ? token : { unsaved: token }); }
      catch { canNotify = false; }
    } else retainForRestart(token);
    // Keep this tab covered across reloads even after a peer clears the shared marker.
    const pinned = remember('sessionStorage', token);
    const messages = [];
    if (read('localStorage') !== token)
      messages.push('目隠しを保存できません。再読み込み・再起動後は画面を確認してください。');
    else if (!pinned)
      messages.push('このタブの目隠しを再読み込み後に維持できない場合があります。');
    if (!canNotify) messages.push('タブ間の通知が制限されています。');
    if (messages.length) messages.push('共有前に別タブでも目隠しを確認してください。');
    warning.textContent = messages.join(' ');
  }
  function reconcile(notification, unsaved = false) {
    // Delivery order across storage and BroadcastChannel is not guaranteed.
    // Prefer the live marker; remember superseded IDs so a delayed duplicate
    // cannot re-hide this page after an explicit release.
    const shared = read('localStorage');
    // A failed write can leave an old, already released marker in storage.
    // Still hide visible tabs on the sender's channel-only request.
    const token = unsaved && !current ? notification : shared || notification;
    if (token && !handled.has(token)) cover(token);
    else if (!shared) retainForRestart(current);
    if (notification) handled.add(notification);
  }
  mask.addEventListener('cancel', e => e.preventDefault());
  mask.addEventListener('keydown', e => {
    if (e.key === 'Escape') e.preventDefault();
  });
  mask.querySelector('button').onclick = () => {
    forget('sessionStorage');
    forget('localStorage');
    current = null;
    root.removeAttribute('data-screen-masked');
    mask.close();
    mask.remove();
    // Chromium restores focus, but can reset a previously selected range to 0.
    if (selection && document.activeElement === selection.field)
      selection.field.setSelectionRange(selection.start, selection.end, selection.direction);
    selection = null;
    warning.textContent = '';
  };
  function bind(button) {
    // Keep a pointer click from moving focus away from an in-progress edit.
    button.onmousedown = e => { if (e.button === 0) e.preventDefault(); };
    button.onclick = () => cover(PaletteData.uid(), true);
  }
  bind(trigger);
  // Native showModal() makes the header inert. Keep the same command available
  // inside each dialog without closing it or rebuilding any draft.
  document.addEventListener('beforetoggle', e => {
    const sheet = e.target;
    if (e.newState !== 'open' || sheet === mask || !sheet.matches('dialog') || sheet.querySelector('.hide-screen')) return;
    const button = trigger.cloneNode(true);
    button.removeAttribute('id');
    bind(button);
    sheet.append(button);
  }, true);

  try {
    channel = new BroadcastChannel(key);
    channel.onmessage = ({data}) => {
      if (typeof data === 'string' && data) reconcile(data);
      else if (typeof data?.unsaved === 'string' && data.unsaved) reconcile(data.unsaved, true);
    };
  } catch { /* The storage event can still carry the request. */ }
  window.addEventListener('storage', e => {
    if (e.key === key) reconcile(e.newValue);
  });
  window.addEventListener('pageshow', () => reconcile());
  window.addEventListener('focus', () => reconcile());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) reconcile(); });

  // A peer may have released its screen during reload, before our storage
  // listener existed. Repair the missing marker before the first paint.
  const pinned = read('sessionStorage');
  document.body.hidden = false;
  reconcile(pinned);
})();
