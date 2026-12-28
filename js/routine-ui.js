// Personal routines UI; domain/date functions are shared by the preview, display and actions.
function routineControls({ getDoc, commit, button, confirmEditorAction, cancelDrag }) {
  const C = PaletteCalendar,
    R = PaletteRoutines,
    list = $('#routines'),
    waiting = $('#routine-waiting');
  const labels = {
    annual: '年次',
    semiannual: '半期',
    quarterly: '四半期',
    monthly: '月次',
    weekly: '週次',
    daily: '日次',
  };
  const modeLabels = {
    none: '調整しない',
    before: '直前に前倒し',
    after: '直後に繰り越し',
    skip: '今回はスキップ',
  };
  let expanded = false, refreshOpenEditor = null, previewTimer;
  function refreshPreview() {
    clearTimeout(previewTimer);
    refreshOpenEditor?.();
  }
  dialog.addEventListener('close', () => {
    if (!dialog.open) {
      clearTimeout(previewTimer);
      refreshOpenEditor = null;
    }
  });
  const now = () => new Date();
  const active = () => R.list(getDoc()).active.map((x) => x.t);
  const live = (id) => getDoc().items.find((x) => x.kind === 'routine' && !x.deletedAt && x.id === id);
  const focus = (id, sel = '.task-grip') => {
    const row =
      [...list.children].find((x) => x.dataset.itemId === id) ||
      (waiting.hidden ? null : [...waiting.children].find((x) => x.dataset.itemId === id));
    (row?.querySelector(sel) || $('#new-routine')).focus();
  };
  const move = (id, pos, at = now()) => {
    if (R.move(getDoc(), id, pos, at)) {
      commit();
      focus(id);
    }
  };
  function shift(id, delta) {
    // Use one clock reading for both lists even at a release boundary.
    const at = now();
    const rows = R.list(getDoc(), at).active;
    const index = rows.findIndex(({t}) => t.id === id);
    if (index < 0 || !rows[index + delta]) {
      refreshMove(rows);
      return;
    }
    if (dialog.open) dialog.close();
    move(id, index + delta, at);
  }
  function refreshMove(rows) {
    if (!dialog.open) return;
    const actions = $('#contents').querySelector('[data-move-routine]');
    if (!actions) return;
    const index = rows.findIndex(({t}) => t.id === actions.dataset.moveRoutine);
    const previous = document.activeElement;
    for (const control of actions.children)
      control.disabled = index < 0 || !rows[index + Number(control.dataset.delta)];
    if (actions.contains(previous) && previous.disabled)
      (actions.querySelector('button:enabled') || dialog.querySelector('form[method=dialog] button')).focus();
  }
  const bind = listReorder(list, active, move, {onCancel:cancelDrag});
  function content(title) {
    show(title, []);
    const box = $('#contents');
    box.replaceChildren();
    return box;
  }
  function details(s) {
    if (!s.origin) return s.reason;
    const clock = ' ' + s.time;
    if (s.uncertain) return '祝日調整未確定：元の指定日 ' + s.origin + clock + ' で暫定表示';
    return s.origin === s.day
      ? '指定日時：' + s.day + clock
      : '元の指定日：' + s.origin + ' → 出現：' + s.day + clock;
  }
  function action(id, op, completedRow, at = now()) {
    const t = live(id);
    if (!t) return;
    const changed = op === 'return' ? R.revive(getDoc(), t, at) : R.take(getDoc(), t, op, at);
    if (changed) commit(op === 'complete' ? completedRow : null);
    return changed;
  }
  function edit(id) {
    const old = live(id),
      initial = { ...C.defaults(), ...(old || {}) };
    if (id && !old) return;
    const box = content(old ? 'ルーチンの編集' : 'ルーチン追加'),
      form = element('form', '', 'routine-editor');
    form.noValidate = true;
    box.append(form);
    function section(heading, rows) {
      const sec = element('section', '', 'routine-section');
      const group = element('div', '', 'routine-group');
      group.append(...rows);
      sec.append(element('h3', heading, 'routine-heading'), group);
      return sec;
    }
    function field(title, input, cls = 'routine-row-stack') {
      const label = element('label', '', cls);
      label.append(element('span', title, 'routine-row-title'), input);
      input.setAttribute('aria-label', title);
      return [label, input];
    }
    function select(title, opts, value) {
      const s = document.createElement('select');
      for (const [val, text] of opts) {
        const o = element('option', text);
        o.value = String(val);
        s.append(o);
      }
      s.value = String(value);
      return field(title, s, 'routine-row routine-select-row');
    }
    function checks(legend, opts, checked) {
      const f = element('fieldset', '', 'routine-subrow checks');
      f.append(element('legend', legend));
      const wrap = element('div', '', 'routine-checks');
      const inputs = opts.map(([val, text]) => {
        const l = element('label', ''),
          i = document.createElement('input');
        i.type = 'checkbox';
        i.value = String(val);
        i.checked = checked.includes(val);
        l.append(i, text);
        wrap.append(l);
        return i;
      });
      f.append(wrap);
      return [f, inputs];
    }
    const [nameRow, name] = field('ルーチン名', document.createElement('input'));
    name.type = 'text';
    name.value = old?.name || '';
    name.required = true;
    name.placeholder = '例：メール確認、月次レポートの作成';
    const [noteRow, note] = field('メモ（任意）', document.createElement('textarea'));
    note.rows = 3;
    note.className = 'item-note';
    note.placeholder = '手順や注意点があれば記入（任意）';
    note.value = (old?.note || '').replace(/\r\n?/g, '\n');
    const [freqRow, freq] = select('周期', Object.entries(labels).reverse(), initial.frequency);
    const [timeRow, time] = field('出現時刻', document.createElement('input'), 'routine-row routine-time-row');
    time.type = 'time';
    time.value = initial.time;
    const [week, days] = checks(
      '曜日',
      [
        [1, '月'],
        [2, '火'],
        [3, '水'],
        [4, '木'],
        [5, '金'],
        [6, '土'],
        [0, '日'],
      ],
      initial.weekdays,
    );
    const [monthRow, month] = select(
      '指定月',
      Array.from({ length: 12 }, (_, i) => [i + 1, i + 1 + '月']),
      initial.month,
    );
    let selectedMonthDay = String(initial.monthDay);
    const dom = element('fieldset', '', 'routine-subrow routine-day-picker');
    dom.setAttribute('role', 'radiogroup');
    const dayLegend = element('legend', '指定日');
    dayLegend.id = 'routine-day-label';
    dom.setAttribute('aria-labelledby', dayLegend.id);
    dom.append(dayLegend);
    const domGrid = element('div', '', 'routine-day-grid');
    const domOptions = [
      ...Array.from({ length: 31 }, (_, i) => [String(i + 1), String(i + 1), i + 1 + '日']),
      ['last', '月末', '月末'],
    ];
    const dayButtons = [];
    function chooseDay(val) {
      if (selectedMonthDay === val) return;
      selectedMonthDay = val;
      for (const x of dayButtons) {
        const checked = x.dataset.value === val;
        x.setAttribute('aria-checked', String(checked));
        x.tabIndex = checked ? 0 : -1;
      }
      update();
    }
    for (const [val, text, aria] of domOptions) {
      const b = button(text, () => chooseDay(val));
      b.dataset.value = val;
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-label', aria);
      b.setAttribute('aria-checked', String(selectedMonthDay === val));
      b.tabIndex = selectedMonthDay === val ? 0 : -1;
      if (val === 'last') b.className = 'routine-day-last';
      dayButtons.push(b);
      domGrid.append(b);
    }
    domGrid.onkeydown = (e) => {
      const index = dayButtons.indexOf(e.target);
      if (index < 0 || e.altKey || e.ctrlKey || e.metaKey) return;
      let next;
      // Arrow keys follow the visual seven-column grid. 月末 occupies columns 4–7.
      const row = Math.floor(index / 7), col = index % 7;
      switch (e.key) {
        case 'ArrowLeft': next = (index + 31) % 32; break;
        case 'ArrowRight': next = (index + 1) % 32; break;
        case 'ArrowUp': next = Math.min(31, ((row + 4) % 5) * 7 + col); break;
        case 'ArrowDown': next = Math.min(31, ((row + 1) % 5) * 7 + col); break;
        case 'Home': next = 0; break;
        case 'End': next = 31; break;
        default: return;
      }
      e.preventDefault();
      chooseDay(dayButtons[next].dataset.value);
      dayButtons[next].focus({preventScroll:true});
      revealInDialog(dayButtons[next]);
    };
    dom.append(domGrid);
    const [modeRow, mode] = select('休日の場合', Object.entries(modeLabels), initial.holidayMode);
    const [targets, flags] = checks(
      '調整対象',
      [
        ['weekend', '土日'],
        ['holidays', '祝日'],
      ],
      ['weekend', 'holidays'].filter((k) => initial[k]),
    );
    const basicSec = section('基本情報', [nameRow, noteRow]);
    const schedSec = section('繰り返し設定', [freqRow, timeRow, week, monthRow, dom, modeRow, targets]);
    const preview = element('p', '', 'preview');
    preview.setAttribute('aria-live', 'polite');
    const previewTag = element('span', '', 'routine-preview-tag');
    const previewText = element('span', '', 'routine-preview-text');
    preview.append(previewTag, previewText);
    function setPreview(tag, text, isError = false) {
      // Passive refreshes must not repeat the same aria-live announcement.
      if (previewTag.textContent !== tag) previewTag.textContent = tag;
      previewTag.classList.toggle('is-error', isError);
      if (previewText.textContent !== text) previewText.textContent = text;
    }
    const err = element('span', '', 'task-error');
    err.setAttribute('role', 'alert');
    const save = element('button', old ? '保存' : 'このルーチンを追加', old ? 'plan-submit task-save' : 'plan-submit');
    save.type = 'submit';
    const actions = element('div', '', old ? 'task-actions routine-actions' : 'routine-actions is-add');
    let refreshAction = () => {};
    if (old) {
      let op;
      const editor = { isLive: () => live(id), onResume: refreshPreview };
      function hasChanges() {
        const spec = opts();
        if (!name.value.trim() || !C.valid(spec)) return true;
        // Use the same normalization as Save, including hidden schedule fields.
        // An invalid draft (e.g. an overlong note) needs protection too.
        try { return R.edit({ ...old }, name.value, { ...spec, note: note.value }); }
        catch { return true; }
      }
      const act = button('', () => {
        const current = live(id), requested = op;
        if (!current) { dialog.close(); return; }
        const apply = () => {
          // Do not silently turn a revival into a skip while the dialog is open.
          const at = now();
          if (R.describe(live(id), at).active !== (requested === 'skip')) return false;
          if (!action(id, requested, null, at)) return false;
          dialog.close();
          focus(requested === 'return' ? id : null, '.name');
        };
        if (!hasChanges()) {
          if (apply() === false) refreshPreview();
          return;
        }
        confirmEditorAction({
          ...editor, savedName: current.name, apply, discard: true,
          question: '未保存の変更を破棄して「' + act.textContent + '」を実行しますか？'
        });
      });
      refreshAction = () => {
        op = R.describe(live(id) || old).active ? 'skip' : 'return';
        act.textContent = op === 'skip' ? '今回はしない' : '今すぐ復活';
      };
      refreshAction();
      const del = button('削除…', () => {
        const current = live(id);
        if (!current) { dialog.close(); return; }
        confirmEditorAction({
          ...editor, question: 'ルーチンを削除しますか？', savedName: current.name,
          apply() {
            if (R.remove(getDoc(), live(id), now())) commit();
            dialog.close();
            $('#new-routine').focus();
          }
        });
      });
      del.className = 'task-danger';
      actions.append(act, del, save);
    } else {
      actions.append(save);
    }
    form.append(basicSec, schedSec, preview, err, actions);
    const opts = () => ({
      frequency: freq.value,
      time: freq.value === 'daily' ? time.value : '00:00',
      weekdays: freq.value === 'weekly' ? days.filter((i) => i.checked).map((i) => +i.value) : [],
      monthDay: selectedMonthDay === 'last' ? 'last' : Number(selectedMonthDay),
      month: Number(month.value),
      holidayMode: mode.value,
      weekend: flags[0].checked,
      holidays: flags[1].checked,
    });
    function update() {
      const v = opts();
      timeRow.hidden = v.frequency !== 'daily';
      week.hidden = v.frequency !== 'weekly';
      monthRow.hidden = !['quarterly', 'semiannual', 'annual'].includes(v.frequency);
      dom.hidden = ['daily', 'weekly'].includes(v.frequency);
      targets.hidden = v.holidayMode === 'none';
      err.textContent = '';
      note.removeAttribute('aria-invalid');
      refreshPreview();
    }
    refreshOpenEditor = () => {
      // Recompute only derived content, preserving values, selection, focus
      // and any existing validation message. The editor may be detached in
      // a confirmation or replaced by another dialog.
      if (!dialog.open || !form.isConnected) return;
      const v = opts(), at = now(), midnight = new Date(at);
      midnight.setHours(24,0,0,0);
      let wakeAt = midnight.getTime();
      const schedule = () => {
        clearTimeout(previewTimer);
        if (Number.isFinite(wakeAt)) previewTimer = setTimeout(refreshPreview, Math.max(1, wakeAt-Date.now()));
      };
      refreshAction();
      if (!C.valid(v)) {
        schedule();
        setPreview('確認', '曜日・時刻または休日の調整対象を選んでください。', true);
        return;
      }
      // Same migration/edit rule as saving. Never mutate the live item while previewing.
      const t = old ? { ...old } : R.initialize({ ...v, created: at.toISOString() }, at);
      if (old) {
        try {
          R.edit(t, old.name, v, at);
        } catch (error) {
          setPreview('確認', error.message, true);
          schedule();
          return;
        }
      }
      const s = R.describe(t, at);
      setPreview(s.active ? 'やること' : '次回', details(s));
      if (!s.active && s.at > at.getTime()) wakeAt = Math.min(wakeAt, s.at);
      schedule();
    };
    form.onchange = form.oninput = update;
    update();
    let composing = false,
      locked = false,
      lockTimer;
    function guardEnter() {
      locked = true;
      clearTimeout(lockTimer);
      lockTimer = setTimeout(() => {
        locked = false;
      }, 0);
    }
    name.oncompositionstart = () => {
      composing = true;
    };
    name.oncompositionend = () => {
      composing = false;
      guardEnter();
    };
    name.onkeydown = (e) => {
      if (e.key === 'Enter' && (e.isComposing || composing || e.keyCode === 229)) guardEnter();
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      if (composing || locked) return;
      if (!name.value.trim() || !C.valid(opts())) {
        preview.after(err);
        err.textContent = '名前と周期の設定を確認してください。';
        revealInDialog(err);
        return;
      }
      if (!PaletteData.validItemNote(note.value)) {
        basicSec.after(err);
        err.textContent = 'メモは5,000文字以内で入力してください。';
        note.setAttribute('aria-invalid', 'true');
        note.focus();
        revealInDialog(err);
        return;
      }
      const spec = { ...opts(), note: note.value };
      let targetId = id;
      if (old) {
        const t = live(id);
        let changed;
        try {
          changed = t && R.editDocument(getDoc(), t, name.value, spec);
        } catch (error) {
          preview.after(err);
          err.textContent = error.message;
          revealInDialog(err);
          return;
        }
        if (!changed) {
          dialog.close();
          focus(id, '.name');
          return;
        }
      } else {
        targetId = R.add(getDoc(), name.value, spec).id;
      }
      dialog.close();
      commit();
      focus(targetId, '.name');
    };
    name.focus();
  }
  function render() {
    bind.cancel(); // also covers a direct waiting-list toggle
    const groups = R.list(getDoc());
    refreshMove(groups.active);
    list.replaceChildren();
    waiting.replaceChildren();
    for (const { t, s } of groups.active) {
      appendRow(list, t.name, ['', labels[t.frequency] + (s.uncertain ? '・未確定' : '')]);
      const row = list.lastElementChild;
      row.dataset.itemId = t.id;
      row.dataset.cycle = t.frequency;
      const title = row.querySelector('.name');
      title.title = t.name + '／' + details(s);
      title.onclick = () => edit(t.id);
      const grip = button('⠿', () => {
        const b = content('並び替え'), actions = element('div', '', 'task-actions');
        actions.dataset.moveRoutine = t.id;
        for (const [caption, delta] of [
          ['上へ', -1],
          ['下へ', 1],
        ]) {
          const btn = button(caption, () => shift(t.id, delta));
          btn.dataset.delta = delta;
          actions.append(btn);
        }
        b.append(element('p', t.name, 'task-dialog-name'), actions);
        refreshMove(R.list(getDoc()).active);
      });
      grip.className = 'task-grip';
      grip.draggable = true;
      grip.title = '並び替え（上下キーでも移動）';
      grip.setAttribute('aria-label', t.name + '：' + grip.title);
      grip.onkeydown = (e) => {
        if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
          e.preventDefault();
          shift(t.id, e.key === 'ArrowUp' ? -1 : 1);
        }
      };
      bind(grip, row, t.id);
      row.prepend(grip);
      row.querySelector('input').onchange = () => {
        const next = (row.nextElementSibling || row.previousElementSibling)?.dataset.itemId;
        action(t.id, 'complete', row);
        focus(next, 'input');
      };
    }
    $('#waiting').textContent = (expanded ? '▾' : '▸') + ' 待機中 ' + groups.waiting.length + '件';
    $('#waiting').setAttribute('aria-expanded', String(expanded));
    waiting.hidden = !expanded;
    if (expanded) {
      for (const { t, s } of groups.waiting) {
        const row = element('div', '', 'routine-wait-row'),
          name = button(t.name, () => edit(t.id)),
          back = button('今すぐ復活', () => {
            action(t.id, 'return');
            focus(t.id, '.name');
          });
        row.dataset.cycle = t.frequency;
        row.dataset.itemId = t.id;
        name.className = 'name';
        name.title = t.name;
        row.append(
          name,
          back,
          element('span', labels[t.frequency] + '／' + s.reason + '／' + details(s), 'detail'),
        );
        waiting.append(row);
      }
      if (!groups.waiting.length) waiting.textContent = '待機中のルーチンはありません。';
    }
    return groups.waiting[0]?.s.at ?? Infinity;
  }
  return {
    edit,
    render,
    cancelDrag:bind.cancel,
    invalidateDrag:bind.invalidate,
    refreshPreview,
    toggle() {
      expanded = !expanded;
      render();
    },
    reset() {
      clearTimeout(previewTimer);
      refreshOpenEditor = null;
      expanded = false;
      waiting.hidden = true;
      waiting.replaceChildren();
      $('#waiting').setAttribute('aria-expanded', 'false');
    },
  };
}
