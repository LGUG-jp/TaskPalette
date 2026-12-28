// Optional browser QA. Run from the repository root; CHROMIUM_PATH can select a local executable.
const assert = require('node:assert/strict');
const { readFile, mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const url = pathToFileURL(resolve('index.html')).href;
const options = {
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
};
const jsonFile = (name, buffer) => ({ name, mimeType: 'application/json', buffer: Buffer.from(buffer) });
async function withProfile(run, launchOptions = {}) {
  const profile = await mkdtemp(join(tmpdir(), 'taskpalette-tasks-'));
  try {
    const ctx = await chromium.launchPersistentContext(profile, { ...options, ...launchOptions });
    try { await run(ctx); } finally { await ctx.close(); }
  } finally { await rm(profile, { recursive: true, force: true }); }
}
async function exportJSON(p) {
  const [dl] = await Promise.all([
    p.waitForEvent('download'),
    p.getByRole('button', { name: 'セーブデータ(JSON)を保存' }).click(),
  ]);
  return readFile(await dl.path());
}
async function run(ctx) {
  const p = await ctx.newPage();
  p.setDefaultTimeout(6000);
  const errors = [];
  p.on('pageerror', e => errors.push(String(e)));
  await p.goto(url);
  await p.waitForFunction("!document.querySelector('main').inert");
  if (await p.locator('#welcome-dialog').count()) await p.locator('#welcome-start').click();
  const saved = () => p.waitForFunction("!document.querySelector('main').inert && document.querySelector('#storage').textContent==='セーブ・ロード'");
  const close = () => p.locator('dialog form[method=dialog] button').click();
  const add = async s => {
    await p.locator('#add input').fill(s);
    await p.locator('#add input').press('Enter');
  };
  const counts = () => p.locator('#tasks .entry').count();
  const geometry = () => p.locator('main .panel').evaluateAll(es => es.map(e => [e.offsetLeft, e.offsetTop, e.offsetWidth, e.offsetHeight]));
  await p.setViewportSize({ width: 1536, height: 720 });
  const start = await geometry();
  assert.equal(await counts(), 0);
  // Accepting a composition must not add, but a subsequent deliberate Enter should.
  await p.locator('#add input').fill('会議 <付箋>');
  await p.locator('#add input').evaluate(el => {
    el.dispatchEvent(new CompositionEvent('compositionstart'));
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
    el.form.requestSubmit();
    el.dispatchEvent(new CompositionEvent('compositionend'));
  });
  assert.equal(await counts(), 0);
  await p.waitForTimeout(50);
  await p.locator('#add input').press('Enter');
  assert.equal(await counts(), 1);
  const row = p.locator('#tasks .entry').first();
  await row.locator('.name').click();
  assert.deepEqual(
    await p.locator('.task-choice-field').nth(1).locator('button').allTextContents(),
    ['未設定', 'ライト', 'ミドル', 'ヘビー', '超ヘビー'],
  );
  assert.deepEqual(await p.locator('dialog .line button').allTextContents(),
    ['今日はしない', '削除', '保存', '閉じる']);
  await p.getByLabel('締め切り（任意）').fill('2028-02-29');
  await p.getByRole('button', { name: '保存', exact: true }).click();
  assert.equal(await row.evaluate(r => r.querySelector('.task-progress')?.nextElementSibling === r.querySelector('.task-weight')), true);
  await row.locator('.task-progress').click();
  assert.equal(await p.locator('#contents .task-dialog-name').innerText(), '会議 <付箋>');
  await p.getByRole('button', { name: '回答待ち', exact: true }).click();
  await row.locator('.task-weight').click();
  assert.equal(await p.locator('#contents .task-dialog-name').innerText(), '会議 <付箋>');
  await p.getByRole('button', { name: 'ヘビー', exact: true }).click();
  // Edit dialog: cancel discards progress/weight changes, save commits them together.
  await row.locator('.name').click();
  await p.getByRole('button', { name: '保留中', exact: true }).click();
  await p.getByRole('button', { name: 'ライト', exact: true }).click();
  await close();
  assert.match(await row.locator('.task-progress').getAttribute('title'), /回答待ち/);
  assert.match(await row.locator('.task-weight').getAttribute('title'), /ヘビー/);
  await row.locator('.name').click();
  await p.getByRole('button', { name: '着手中', exact: true }).click();
  await p.getByRole('button', { name: 'ミドル', exact: true }).click();
  await p.getByRole('button', { name: '保存', exact: true }).click();
  assert.match(await row.locator('.task-progress').getAttribute('title'), /着手中/);
  assert.match(await row.locator('.task-weight').getAttribute('title'), /ミドル/);
  await row.locator('.name').click();
  await p.getByRole('button', { name: '回答待ち', exact: true }).click();
  await p.getByRole('button', { name: 'ヘビー', exact: true }).click();
  await p.getByRole('button', { name: '保存', exact: true }).click();
  const weight = await row.locator('.weight-icon img').getAttribute('src');
  await p.locator('#guide').click();
  await p.getByLabel('重さのテーマ').selectOption({ index: 1 });
  await close();
  assert.notEqual(await row.locator('.weight-icon img').getAttribute('src'), weight);
  await row.locator('.name').click();
  await p.getByRole('button', { name: '今日はしない' }).click();
  assert.equal(await counts(), 0);
  await p.locator('#hidden-list').click();
  await p.getByRole('button', { name: '今日に戻す' }).click();
  await p.locator('#hidden-list').click();
  assert.equal(await counts(), 1);
  assert.match(await row.locator('.task-progress').getAttribute('title'), /回答待ち/);
  await row.locator('input').click();
  assert.equal(await counts(), 0);
  assert.equal(await p.locator('output').innerText(), '1');
  await p.locator('#history').click();
  assert.equal(await p.locator('.done-dot').evaluate(e => getComputedStyle(e).color), 'rgb(65, 129, 67)');
  await p.getByRole('button', { name: '取消' }).click();
  await close();
  assert.equal(await counts(), 1);
  await row.locator('.name').click();
  await p.getByRole('button', { name: '削除' }).click();
  assert.ok(await p.locator('#contents .task-actions button').evaluateAll(([a, b]) => b.getBoundingClientRect().left - a.getBoundingClientRect().right > 0));
  await p.getByRole('button', { name: 'キャンセル' }).click();
  await close();
  await row.locator('.task-grip').click();
  assert.ok(await p.locator('#contents .task-actions button').evaluateAll(([a, b]) => b.getBoundingClientRect().left - a.getBoundingClientRect().right > 0));
  await close();
  assert.equal(await counts(), 1);
  for (let i = 0; i < 9; i++) await add('予定' + i);
  assert.equal(await counts(), 10);
  assert.deepEqual(await geometry(), start);
  for (const [width, height] of [[1536, 720], [1920, 900]]) {
    await p.setViewportSize({ width, height });
    assert.ok(await p.$eval('#tasks', e => e.clientHeight / e.firstChild.offsetHeight) >= 9.5);
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await p.setViewportSize({ width: 1536, height: 720 });
  // Fill the remaining fixture through the normal form handler.
  await p.locator('#add').evaluate(f => {
    for (let i = 10; i < 104; i++) {
      f.querySelector('input').value = i<45 ? String(i)+'あ'.repeat(90) : '同名';
      f.requestSubmit();
    }
  });
  async function visibleAdded() {
    assert.ok(await p.locator('#tasks').evaluate(list=>{
      const area=list.getBoundingClientRect(), row=list.firstElementChild.getBoundingClientRect();
      return row.top>=area.top-1 && row.bottom<=area.bottom+1;
    }), 'the newly added row is visible without manually scrolling');
    assert.ok(await p.locator('#add input').evaluate(e=>e===document.activeElement));
  }
  await visibleAdded();
  await saved();
  await p.locator('#guide').click();
  await p.getByRole('checkbox',{name:'達成演出を表示する',exact:true}).uncheck();
  await close();await saved();
  // Starting from the bottom with a long list: verify reduced animation settings
  // and that only the task list scrolls.
  await p.locator('#tasks').evaluate(list=>list.scrollTop=list.scrollHeight);
  await p.locator('#add input').focus();
  const otherScroll=()=>p.evaluate(()=>[window.scrollX,window.scrollY,...Array.from(document.querySelectorAll('.list:not(#tasks), .note textarea, #plans'),e=>e.scrollTop)]);
  const beforeScroll=await otherScroll();
  await add('最後の架空タスク'+'あ'.repeat(90));
  await visibleAdded();
  assert.deepEqual(await otherScroll(),beforeScroll);
  assert.equal(await counts(), 105);
  assert.deepEqual(await geometry(), start);
  const last = await p.locator('#tasks .entry').last().getAttribute('data-item-id');
  const first = await row.getAttribute('data-item-id');
  await row.locator('.task-grip').focus();
  await p.keyboard.press('ArrowDown');
  assert.equal(await p.locator('#tasks .entry').nth(1).getAttribute('data-item-id'), first);
  await p.keyboard.press('ArrowUp');
  // Drag from the viewport start into the lower edge until it scrolls to the end.
  const h = await row.locator('.task-grip').boundingBox();
  const area = await p.locator('#tasks').boundingBox();
  const x = h.x + 8, y = h.y + 10;
  await p.mouse.move(x, y);
  await p.mouse.down();
  await p.mouse.move(x + 8, y + 6, { steps: 5 });
  await p.mouse.move(x + 60, area.y + area.height - 2, { steps: 12 });
  await p.waitForFunction("document.querySelector('#tasks').scrollTop>30");
  await p.waitForFunction(() => {
    const e = document.querySelector('#tasks');
    return e.scrollHeight - e.clientHeight - e.scrollTop < 3;
  }, null, { timeout: 18000 });
  await p.evaluate(() => {
    const list = document.querySelector('#tasks'), rect = Element.prototype.getBoundingClientRect;
    window.idleRowMeasurements = 0;
    for (const row of list.children) row.getBoundingClientRect = () => {
      window.idleRowMeasurements++; return rect.call(row);
    };
  });
  await p.waitForTimeout(140);
  const measurements = await p.evaluate(() => window.idleRowMeasurements);
  assert.equal(measurements, 0, `${measurements} row measurements while drag was stationary at the scroll limit`);
  await p.mouse.move(x + 61, area.y + area.height - 1);
  await p.mouse.up();
  await saved();
  await p.reload();
  await p.waitForFunction("document.querySelectorAll('#tasks .entry').length===105");
  assert.equal(await p.locator('#tasks .entry').last().getAttribute('data-item-id'), first);
  assert.equal(await p.locator('#tasks .entry').nth(103).getAttribute('data-item-id'), last);
  assert.deepEqual(await geometry(), start);
  await p.locator('#storage').click();
  const content = await exportJSON(p);
  const props = JSON.parse(content.toString('utf8'));
  const t = props.items.find(v => v.id === last);
  assert.deepEqual([t.priority, t.progress, t.weight, t.due], [1, 3, 2, '2028-02-29']);
  await p.getByLabel('ロードするデータ(JSON)を選択').setInputFiles(jsonFile('test.json', content));
  await p.getByRole('button', { name: '全件を置き換える' }).click();
  await p.getByText('復元しました。', { exact: true }).waitFor();
  await close();
  assert.equal(await counts(), 105);
  assert.equal(await p.locator('#tasks .entry').last().getAttribute('data-item-id'), first);
  await row.locator('.name').click();
  await p.getByRole('button', { name: '削除' }).click();
  await p.getByRole('button', { name: '削除する' }).click();
  assert.equal(await counts(), 104);
  assert.equal(await p.locator('output').innerText(), '0');
  // Synthetic local date at year boundary: survive a sleeping tab and a closed page.
  await p.clock.setFixedTime('2026-12-31T12:00:00');
  const target = p.locator('#tasks .entry').last();
  await target.locator('.name').click();
  await p.getByLabel('締め切り（任意）').fill('2026-12-31');
  await p.getByRole('button', { name: '保存', exact: true }).click();
  assert.equal(await target.locator('.badge').innerText(), '本日まで');
  await target.locator('.name').click();
  await p.getByRole('button', { name: '今日はしない' }).click();
  await saved();
  await p.clock.setFixedTime('2027-01-01T12:00:00');
  await p.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
  assert.equal(await counts(), 104);
  assert.equal(await target.locator('.badge').innerText(), '1日超過');
  await target.locator('.name').click();
  await p.getByRole('button', { name: '今日はしない' }).click();
  await saved();
  await p.clock.setFixedTime('2027-01-02T12:00:00');
  await p.reload();
  await p.waitForFunction("document.querySelectorAll('#tasks .entry').length===104");
  assert.equal(await target.locator('.badge').innerText(), '2日超過');
  // Failed write retains task edits and is never reported as saved.
  await saved();
  await p.evaluate(() => { PaletteStore.write = async () => { throw new DOMException('quota', 'QuotaExceededError'); }; });
  await add('未保存の入力');
  await p.getByText('未保存・対処', { exact: true }).waitFor();
  assert.equal(await p.locator('#tasks .name').first().innerText(), '未保存の入力');
  assert.deepEqual(errors, []);
  console.log('PASS file: CRUD, IME events, status/weight, hide/restore, completion/undo, 105 rows, scrolling DnD, keyboard, JSON, 2 viewports');
}
async function reviewRegressions(ctx) {
  const p = await ctx.newPage();
  p.setDefaultTimeout(6000);
  const errors = [];
  p.on('pageerror', e => errors.push(String(e)));
  await p.addInitScript(() => {
    const interval = window.setInterval;
    window.setInterval = (f, ms, ...args) => {
      if (ms === 60000) window.runMinuteCheck = f;
      return interval(f, ms, ...args);
    };
  });
  await p.goto(url);
  const ready = () => p.waitForFunction("!document.querySelector('main').inert && document.querySelector('#storage').textContent==='セーブ・ロード'");
  const close = () => p.locator('dialog form[method=dialog] button').click();
  await ready();
  if (await p.locator('#welcome-dialog').count()) await p.locator('#welcome-start').click();
  // Preserve the fixture's visible A/B/C order with new tasks prepended (#130).
  for (const name of ['架空C', '架空B', '架空A']) {
    await p.locator('#add input').fill(name);
    await p.locator('#add input').press('Enter');
  }
  await ready();
  const instrument = () => {
    window.writes = window.scans = window.resumes = 0;
    const write = PaletteStore.write, replay = PaletteData.replay, resume = PaletteTasks.resume;
    PaletteStore.write = (...args) => { window.writes++; return write(...args); };
    PaletteData.replay = (...args) => { window.scans++; return replay(...args); };
    PaletteTasks.resume = (...args) => { window.resumes++; return resume(...args); };
  };
  await p.evaluate(instrument);
  await p.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('pageshow'));
    document.dispatchEvent(new Event('visibilitychange'));
    window.runMinuteCheck();
  });
  assert.deepEqual(await p.evaluate(() => [window.writes, window.scans, window.resumes]), [0, 0, 0], 'same-day checks scanned history');
  const row = p.locator('#tasks .entry').first();
  await row.locator('.name').click();
  await p.getByRole('button', { name: '保存', exact: true }).click();
  await ready();
  assert.equal(await p.evaluate(() => window.writes), 0, 'no-op edit wrote a new version');
  // A selected choice is a draft, not a write or a badge award. Returning to null/zero is a no-op.
  const choice = name => p.getByRole('dialog').getByRole('button', {name, exact:true});
  const stored = () => p.evaluate(async () => {
    const db = await PaletteStore.open();
    try { return JSON.parse((await PaletteStore.read(db)).json); } finally { db.close(); }
  });
  await row.locator('.name').click();
  await choice('保留中').click(); await choice('ライト').click();
  await choice('未着手').click(); await choice('未設定').click();
  await choice('保存').click(); await ready();
  assert.equal(await p.evaluate(() => window.writes), 0);
  assert.ok(!(await stored()).badgeFacts.some(f => f.kind === 'hold'));
  await row.locator('.name').click();
  await choice('保留中').click(); await choice('ライト').click();
  await choice('保存').click(); await ready();
  assert.equal(await p.evaluate(() => window.writes), 1);
  const committed = await stored();
  const ids = await p.locator('#tasks .entry').evaluateAll(es=>es.map(e=>e.dataset.itemId));
  const target = committed.items.find(item=>item.id===ids[0]);
  assert.equal(target.name,'架空A');
  assert.deepEqual([target.progress, target.weight], [2, 0]);
  assert.equal(committed.badgeFacts.filter(f => f.kind === 'hold').length, 1);
  // Capture handlers from the rendered document, then replace it through the real restore UI.
  await row.locator('.task-progress').click();
  await p.getByRole('button', { name: '回答待ち', exact: true }).evaluate(b => { window.applyOldProgress = b.onclick; });
  await close();
  await row.locator('.name').click();
  await p.getByRole('dialog').getByLabel('タスク名').fill('架空 A 改');
  await p.locator('form.task-editor').evaluate(f => { window.applyOldName = f.onsubmit; });
  await close();
  await p.locator('#storage').click();
  const raw = (await exportJSON(p)).toString('utf8');
  const fixture = await p.evaluate(({raw,ids}) => {
    const doc = PaletteData.parse(raw);
    const target = doc.items.find(item=>item.id===ids[0]);
    target.due = '2028-02-29';
    target.weight = 3;
    PaletteData.action(doc, ids[1], 'hide', new Date('2000-01-01T12:00:00'));
    PaletteData.action(doc, ids[2], 'hide');
    return JSON.stringify(doc);
  }, {raw,ids});
  await p.getByLabel('ロードするデータ(JSON)を選択').setInputFiles(jsonFile('review.json', fixture));
  await p.getByRole('button', { name: '全件を置き換える' }).click();
  await p.getByText('復元しました。', { exact: true }).waitFor();
  await close();
  await ready();
  await p.waitForFunction("document.querySelectorAll('#tasks .entry').length===2");
  assert.deepEqual(await p.locator('#tasks .name').allInnerTexts(), ['架空A', '架空B'], 'same-day restore did not resume prior-day task');
  await p.evaluate(() => { window.applyOldProgress(); window.applyOldName(new Event('submit')); });
  await ready();
  assert.equal(await row.locator('.name').innerText(), '架空 A 改');
  assert.match(await row.locator('.task-progress').getAttribute('title'), /回答待ち/);
  await row.locator('.name').click();
  assert.equal(await choice('超ヘビー').getAttribute('aria-pressed'), 'true', 'stale edit overwrote the restored weight');
  let dueInput = p.getByLabel('締め切り（任意）');
  assert.equal(await dueInput.inputValue(), '2028-02-29', 'untouched due date from restored doc was overwritten');
  assert.equal(await dueInput.getAttribute('min'), '0001-01-01');
  assert.equal(await dueInput.getAttribute('max'), '9999-12-31');
  // IME Enter in edit dialog must not submit prematurely.
  let writes = await p.evaluate(() => window.writes);
  await p.getByRole('dialog').getByLabel('タスク名').evaluate(el => {
    el.value = '変換中';
    const save = el.form.querySelector('button[type=submit]');
    el.dispatchEvent(new CompositionEvent('compositionstart'));
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
    // Implicit Enter can submit through the default Save button.
    el.form.requestSubmit(save);
    el.dispatchEvent(new CompositionEvent('compositionend'));
    el.form.requestSubmit(save);
  });
  assert.equal(await p.locator('dialog[open]').count(), 1);
  assert.equal(await row.locator('.name').innerText(), '架空 A 改');
  assert.equal(await p.evaluate(() => window.writes), writes, 'IME Enter wrote to storage');
  await p.getByRole('dialog').getByLabel('タスク名').fill('架空 A 改');
  // Reject 5-digit year without writing or altering existing due date.
  writes = await p.evaluate(() => window.writes);
  await dueInput.evaluate(el => { el.value = '10000-01-01'; });
  await p.getByRole('button', { name: '保存', exact: true }).click();
  assert.equal(await p.locator('dialog[open]').count(), 1);
  assert.match(await p.locator('.task-error').innerText(), /0001-01-01/);
  assert.equal(await dueInput.getAttribute('aria-invalid'), 'true');
  assert.equal(await p.evaluate(() => window.writes), writes, 'invalid 5-digit year wrote to storage');
  await close();
  await row.locator('.name').click();
  assert.equal(await p.getByLabel('締め切り（任意）').inputValue(), '2028-02-29', 'invalid due edit mutated stored due');
  // Partial/invalid date input (validity.badInput) must not silently clear existing due date.
  dueInput = p.getByLabel('締め切り（任意）');
  await dueInput.focus();
  await p.keyboard.press('Backspace');
  if (await dueInput.evaluate(el => el.validity.badInput)) {
    await p.getByRole('button', { name: '保存', exact: true }).click();
    assert.equal(await p.locator('dialog[open]').count(), 1);
    assert.equal(await dueInput.getAttribute('aria-invalid'), 'true');
    assert.equal(await p.evaluate(() => window.writes), writes, 'badInput date wrote to storage');
  }
  await close();
  await row.locator('input').click();
  await ready();
  writes = await p.evaluate(() => window.writes);
  await p.evaluate(() => { window.applyOldProgress(); window.applyOldName(new Event('submit')); });
  await ready();
  assert.equal(await p.evaluate(() => window.writes), writes, 'stale handlers while task is inactive must not write');
  assert.deepEqual(await p.locator('#tasks .name').allInnerTexts(), ['架空B']);
  // Boundary years 0001-01-01 and 9999-12-31 save and reload cleanly, and clearing due still works.
  for (const boundary of ['0001-01-01', '9999-12-31']) {
    await row.locator('.name').click();
    await p.getByLabel('締め切り（任意）').fill(boundary);
    await p.getByRole('button', { name: '保存', exact: true }).click();
    await ready();
    await p.reload();
    await ready();
    await row.locator('.name').click();
    assert.equal(await p.getByLabel('締め切り（任意）').inputValue(), boundary);
    await close();
  }
  await row.locator('.name').click();
  await p.getByLabel('締め切り（任意）').fill('');
  await p.getByRole('button', { name: '保存', exact: true }).click();
  await ready();
  assert.equal(await row.locator('.badge').count(), 0);
  await p.reload();
  await ready();
  assert.equal(await row.locator('.badge').count(), 0);
  // Re-capture stale handlers after reloads to verify removed-ID safety.
  await row.locator('.task-progress').click();
  await p.getByRole('button', { name: '回答待ち', exact: true }).evaluate(b => { window.applyOldProgress = b.onclick; });
  await close();
  await row.locator('.name').click();
  await p.getByRole('dialog').getByLabel('タスク名').fill('削除後');
  await p.locator('form.task-editor').evaluate(f => { window.applyOldName = f.onsubmit; });
  await close();
  await p.evaluate(instrument);
  await p.locator('#storage').click();
  const fresh = await p.evaluate(() => JSON.stringify(PaletteData.empty()));
  await p.getByLabel('ロードするデータ(JSON)を選択').setInputFiles(jsonFile('empty.json', fresh));
  await p.getByRole('button', { name: '全件を置き換える' }).click();
  await p.getByText('復元しました。', { exact: true }).waitFor();
  await close();
  await ready();
  writes = await p.evaluate(() => window.writes);
  await p.evaluate(() => { window.applyOldProgress(); window.applyOldName(new Event('submit')); });
  assert.equal(await p.evaluate(() => window.writes), writes, 'stale handlers for a removed ID must not write');
  assert.equal(await p.locator('#tasks .name').count(), 0);
  assert.deepEqual(errors, []);
  await p.close();
  console.log('PASS review: same-day scans/writes=0, same-day JSON restore, due bounds/clear, edit IME, stale dialog identity, inactive/no-op writes=0');
}
async function taskNameLayout(ctx) {
  const p=await ctx.newPage();
  p.setDefaultTimeout(6000);
  await p.clock.setFixedTime('2026-12-28T10:00:00');
  await p.goto(url);
  await p.locator('#welcome-start').click();
  const names=['会議資料を印刷する','市民アンケート集計結果を関係各課に送付する','照会メールに返信する','長いタスク名'.repeat(20)];
  for(const name of [...names].reverse()){
    const input=p.locator('#add input');
    await input.fill(name);await input.press('Enter');
  }
  const labels=p.locator('#tasks .name');
  for(const due of [false,true]){
    if(due) for(const label of await labels.all()){
      await label.click();
      await p.getByLabel('締め切り（任意）').fill('2026-12-28');
      await p.locator('.task-save').click();
    }
    for(const [width,height] of [[1440,900],[1366,768],[1152,720],[960,540]]){
      await p.setViewportSize({width,height});
      const rows=await labels.evaluateAll(nodes=>nodes.map(n=>{
        const row=n.closest('.entry'), rect=row.getBoundingClientRect();
        const parts=[...row.children].map(c=>c.getBoundingClientRect());
        const r=n.getBoundingClientRect(), style=getComputedStyle(n);
        return {
          font:style.fontSize,height:rect.height,labelHeight:r.height,
          centered:parts.every(box=>Math.abs(box.top+box.height/2-rect.top-rect.height/2)<1),
          fits:parts.every((box,i)=>box.top>=rect.top && box.bottom<=rect.bottom &&
            (!i || parts[i-1].right<=box.left)) && row.scrollWidth<=row.clientWidth,
          clipped:n.scrollHeight>n.clientHeight+1 || n.scrollWidth>n.clientWidth+1,
          lines:r.height/parseFloat(style.lineHeight),clamp:style.webkitLineClamp
        };
      }));
      const context=JSON.stringify({width,due,rows});
      assert.ok(rows.every(r=>r.centered && r.fits && r.height===rows[0].height),context);
      assert.ok(Math.abs(rows[3].lines-2)<.05 && rows[3].clipped && rows[3].clamp==='2',context);
      if(width===1440){
        assert.equal(rows[0].height,54);
        assert.ok(rows.every(r=>r.font==='18px'));
        assert.ok(rows[0].labelHeight<rows[1].labelHeight && rows[2].labelHeight===rows[0].labelHeight,context);
        assert.ok(Math.abs(rows[1].lines-2)<.05 && !rows[1].clipped,context);
      }
    }
  }
  assert.ok((await labels.last().getAttribute('title')).includes(names[3]));
  await labels.last().click();
  assert.equal(await p.locator('.task-editor input[type=text]').inputValue(),names[3]);
  await p.close();
  console.log('PASS #127: one and two lines, clamping, deadlines, control alignment and full edit text at four sizes');
}

async function hiddenListRollover(ctx) {
  const p=await ctx.newPage();
  p.setDefaultTimeout(6000);
  await p.clock.install({time:new Date('2026-12-31T23:58:00+09:00')});
  await p.clock.pauseAt(new Date('2026-12-31T23:59:00+09:00'));
  await p.goto(url);
  const ready=()=>p.waitForFunction("!document.querySelector('main').inert && document.querySelector('#storage').textContent==='セーブ・ロード'",undefined,{polling:50});
  await ready();
  if(await p.locator('#welcome-start').isVisible()) await p.locator('#welcome-start').click();
  const names=['架空の非表示A','架空の非表示B'];
  for(const name of [...names].reverse()){
    const input=p.locator('#add input');await input.fill(name);await input.press('Enter');await ready();
  }
  await p.getByRole('button',{name:names[0],exact:true}).click();
  await p.getByLabel('締め切り（任意）').fill('2026-12-31');
  await p.locator('.task-save').click();await ready();
  const guide='今日だけ非表示にしています。明日、一覧に戻ります。締め切りは変わりません。';
  const toggle=p.locator('#hidden-list'), panel=p.locator('#hidden-tasks');
  assert.equal(await toggle.getAttribute('aria-controls'),'hidden-tasks');
  assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  await toggle.press('Space');
  assert.equal(await panel.innerText(),'非表示のタスクはありません。');
  await toggle.press('Enter');
  assert.ok(await panel.isHidden());
  for(const wake of ['manual','timer','pageshow']){
    for(const name of names){
      await p.getByRole('button',{name,exact:true}).click();
      await p.getByRole('button',{name:'今日はしない',exact:true}).click();await ready();
    }
    await toggle.press('Enter');
    assert.equal(await p.locator('dialog[open]').count(),0);
    assert.equal(await toggle.getAttribute('aria-expanded'),'true');
    assert.match(await toggle.innerText(),/▾.*2件/);
    const returns=panel.getByRole('button',{name:'今日に戻す',exact:true});
    assert.equal(await returns.count(),2);
    assert.equal(await panel.getByText(guide,{exact:true}).count(),1);
    assert.ok((await panel.innerText()).indexOf(guide)<(await panel.innerText()).indexOf(names[0]));
    await returns.last().focus();
    await p.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
    assert.ok(await returns.last().evaluate(e=>e===document.activeElement));
    if(wake==='manual'){
      await returns.first().click();await ready();
      assert.equal(await panel.getByText(guide,{exact:true}).count(),1);
      await returns.click();
    }else if(wake==='timer') await p.clock.fastForward(60100);
    else{
      await p.clock.setSystemTime(new Date('2027-01-02T00:00:00+09:00'));
      await p.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
    }
    await ready();
    assert.deepEqual(await p.locator('#tasks .name').allInnerTexts(),names);
    assert.match(await p.locator('#hidden-list').innerText(),/0件/);
    assert.ok(await panel.isVisible());
    assert.equal(await returns.count(),0,'returned tasks must not remain in the expanded list');
    assert.match(await panel.innerText(),/非表示のタスクはありません。/);
    assert.equal(await panel.getByText(guide,{exact:true}).count(),0);
    assert.deepEqual(await p.locator('#tasks .badge').allTextContents(),
      [{manual:'本日まで',timer:'1日超過',pageshow:'2日超過'}[wake]]);
    assert.ok(await toggle.evaluate(e=>e===document.activeElement));
    await p.evaluate(()=>window.dispatchEvent(new Event('pageshow')));await ready();
    const events=await p.evaluate(async()=>{
      const db=await PaletteStore.open();
      try{return JSON.parse((await PaletteStore.read(db)).json).events.filter(e=>e.op==='return');}
      finally{db.close();}
    });
    assert.equal(events.length,{manual:2,timer:4,pageshow:6}[wake],'each hidden task returns exactly once');
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  }
  // Switching to a sample must clear personal rows even while the list is open.
  await p.locator('#tasks .name').first().click();
  await p.getByRole('button',{name:'今日はしない',exact:true}).click();await ready();
  await toggle.click();
  assert.equal(await panel.locator('.hidden-task span').textContent(),names[0]);
  await p.locator('#guide').click();
  await p.locator('#mode').selectOption('many');
  await p.locator('dialog form[method=dialog] button').click();
  assert.equal(await panel.textContent(),'');
  await toggle.click();
  assert.ok(!(await panel.textContent()).includes(names[0]));
  await p.locator('#mode-exit').click();
  assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  assert.equal(await panel.textContent(),'');
  await toggle.click();
  assert.equal(await panel.locator('.hidden-task span').textContent(),names[0]);
  await p.close();
  console.log('PASS #89/#126: explanation, deadlines, manual return, scheduled midnight and pageshow, focus, exactly-once automatic return');
}

(async () => {
  await withProfile(taskNameLayout);
  await withProfile(hiddenListRollover,{locale:'ja-JP',timezoneId:'Asia/Tokyo'});
  await withProfile(run);
  await withProfile(reviewRegressions);
})().catch(error => { console.error(error); process.exitCode = 1; });
