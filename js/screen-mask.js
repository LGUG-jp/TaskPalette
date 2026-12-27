// Display only. No save generation, backup fields or countdown settings change.
(() => {
  'use strict';
  const root = document.documentElement;
  const key = 'TaskPalette-screen-mask:' + PaletteStore.scope();
  const trigger = $('#hide-screen');
  const mask = $('#screen-mask-template').content.firstElementChild;
  const warning = mask.querySelector('#mask-warning');
  mask.querySelector('img').src = ICONS.mascot.src;
  let channel, current, released, selection;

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
      remember('localStorage', token);
      try { channel?.postMessage(token); }
      catch { canNotify = false; }
    }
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
  function receive(token) {
    // The same request can arrive by both transports. Neither can reveal a tab.
    if (typeof token === 'string' && token && token !== current && token !== released) cover(token);
  }
  mask.addEventListener('cancel', e => e.preventDefault());
  mask.addEventListener('keydown', e => {
    if (e.key === 'Escape') e.preventDefault();
  });
  mask.querySelector('button').onclick = () => {
    forget('sessionStorage');
    forget('localStorage');
    released = current;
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
    channel.onmessage = e => receive(e.data);
  } catch { /* The storage event can still carry the request. */ }
  window.addEventListener('storage', e => {
    if (e.key !== key) return;
    if (e.newValue) receive(e.newValue);
    else if (e.oldValue === current) retainForRestart(current);
  });
  const reconcile = () => receive(read('localStorage'));
  window.addEventListener('pageshow', reconcile);
  window.addEventListener('focus', reconcile);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) reconcile(); });

  // A peer may have released its screen during reload, before our storage
  // listener existed. Repair the missing marker before the first paint.
  const pinned = read('sessionStorage');
  retainForRestart(pinned);
  const initial = read('localStorage') || pinned;
  document.body.hidden = false;
  receive(initial);
})();
