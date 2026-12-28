'use strict';
// #66 / #67: real, offline application entry point and isolated synthetic data.
const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { pathToFileURL } = require('node:url');
const { resolve } = require('node:path');
const { chromium } = require('playwright');
const url = pathToFileURL(resolve(__dirname, '../../index.html')).href;
let browser;
before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });
});
after(async () => { await browser?.close(); });

async function withPage(run) {
  const context = await browser.newContext({ offline: true, locale: 'ja-JP', timezoneId: 'Asia/Tokyo',
    viewport: { width: 1920, height: 900 }, reducedMotion: 'reduce' });
  try {
    const p = await context.newPage();
    p.setDefaultTimeout(6000);
    const errors = [];
    p.on('pageerror', e => errors.push(e.message));
    await p.clock.install({ time: new Date('2026-12-22T08:28:00+09:00') });
    await p.clock.pauseAt(new Date('2026-12-22T08:29:00+09:00'));
    const stable = () => p.waitForFunction("!document.querySelector('main').inert && document.querySelector('#storage').textContent==='セーブ・ロード'", undefined, { polling: 50 });
    await p.goto(url);
    await stable();
    if (await p.locator('#welcome-start').isVisible()) await p.locator('#welcome-start').click();
    const modal = p.locator('dialog[open]');
    const field = name => modal.getByLabel(name, { exact: true });
    const click = name => modal.getByRole('button', { name, exact: true }).click();
    const close = () => modal.locator('form[method=dialog] button').click();
    const saved = async () => {
      await stable();
      return p.evaluate(async () => {
        const db = await PaletteStore.open();
        try { return await PaletteStore.read(db); } finally { db.close(); }
      });
    };
    async function addTask(name) {
      const input = p.locator('#add input');
      await input.fill(name); await input.press('Enter'); await stable();
    }
    async function addRoutine(name, time = '00:00') {
      await p.locator('#new-routine').click(); await field('ルーチン名').fill(name);
      await field('出現時刻').fill(time); await click('このルーチンを追加'); await stable();
    }
    await run({ p, modal, field, click, close, saved, stable, addTask, addRoutine });
    assert.deepEqual(errors, [], 'no uncaught browser errors');
  } finally { await context.close(); }
}

// A cancel must keep form-only values but not write the document. A deliberate
// save and later confirmed deletion must still work normally.
test('#66 task deletion cancel retains every edited field until Save', () => withPage(async ({ p, field, click, saved, stable, addTask }) => {
  await addTask('架空のタスク');
  const row = p.locator('#tasks .entry').first();
  const id = await row.getAttribute('data-item-id');
  const before = await saved();
  await row.locator('.name').click();
  await field('タスク名').fill('架空のタスク（変更）');
  await field('締め切り（任意）').fill('2027-03-02');
  await click('回答待ち'); await click('ヘビー');
  const draft = async () => [await field('タスク名').inputValue(), await field('締め切り（任意）').inputValue(),
    await p.locator('.task-choice[aria-pressed=true]').allTextContents()];
  const expected = ['架空のタスク（変更）', '2027-03-02', ['回答待ち', 'ヘビー']];
  for (let i = 0; i < 2; i++) {
    await click('削除'); await click('キャンセル');
    assert.deepEqual(await draft(), expected, 'cancel must only cancel deletion');
    assert.deepEqual(await saved(), before, 'cancel must not persist draft or record an action');
  }
  await click('保存'); await stable(); await p.reload(); await stable();
  const entry = JSON.parse((await saved()).json).items.find(t => t.id === id);
  assert.deepEqual([entry.name, entry.due, entry.progress, entry.weight], [expected[0], expected[1], 3, 2]);
  await row.locator('.name').click(); await field('タスク名').fill('保存しない別名');
  await click('削除'); await click('削除する'); await stable();
  assert.equal(await row.count(), 0);
  const removed = JSON.parse((await saved()).json).items.find(t => t.id === id);
  assert.ok(removed.deletedAt); assert.equal(removed.name, expected[0]);
}));

test('#66 routine deletion cancel retains schedule and holiday draft without writes', () => withPage(async ({ p, field, click, saved, stable, addRoutine }) => {
  await addRoutine('架空の日次ルーチン');
  const row = p.locator('#routines .entry').first();
  const id = await row.getAttribute('data-item-id');
  const before = await saved(); await row.locator('.name').click();
  await field('ルーチン名').fill('架空の月末ルーチン');
  await field('周期').selectOption('monthly'); await p.getByRole('radiogroup', { name: '指定日', exact: true }).getByRole('radio', { name: '月末', exact: true }).click();
  await field('休日の場合').selectOption('after'); await field('土日').uncheck();
  const draft = async () => [await field('ルーチン名').inputValue(), await field('周期').inputValue(),
    await p.locator('.routine-day-grid button[aria-checked=true]').getAttribute('data-value'), await field('休日の場合').inputValue(), await field('土日').isChecked(),
    await field('祝日').isChecked(), await p.locator('.routine-editor .preview').innerText()];
  const expected = await draft();
  assert.deepEqual(expected.slice(0, 6), ['架空の月末ルーチン', 'monthly', 'last', 'after', false, true]);
  await click('削除'); await click('キャンセル');
  assert.deepEqual(await draft(), expected); assert.deepEqual(await saved(), before);
  await click('保存'); await stable(); await p.reload(); await stable();
  const entry = JSON.parse((await saved()).json).items.find(t => t.id === id);
  assert.deepEqual([entry.name, entry.frequency, entry.monthDay, entry.holidayMode, entry.weekend, entry.holidays], expected.slice(0, 6));
  await p.locator('#waiting').click();
  await p.locator('#routine-waiting .name').filter({ hasText: expected[0] }).click();
  await field('ルーチン名').fill('保存しない別名'); await click('削除'); await click('削除する'); await stable();
  assert.equal(await p.locator('#routine-waiting .name').count(), 0);
  const removed = JSON.parse((await saved()).json).items.find(t => t.id === id);
  assert.ok(removed.deletedAt); assert.equal(removed.name, expected[0]);
}));

test('#95 Escape cancels only deletion and restores the editor and its focused control', () => withPage(async ({ p, modal, field, click, saved, stable, addTask, addRoutine }) => {
  await addTask('架空のタスク'); await addRoutine('架空のルーチン');
  for (const [row, name, original] of [
    ['#tasks .name', 'タスク名', '架空のタスク'],
    ['#routines .name', 'ルーチン名', '架空のルーチン']
  ]) {
    const before = await saved();
    await p.locator(row).first().click();
    await field(name).fill('未保存の変更');
    await field('メモ（任意）').fill('架空の編集中メモ');
    if (name === 'ルーチン名') await field('周期').selectOption('monthly');
    else await field('締め切り（任意）').fill('2027-03-02');
    const deleteButton = modal.getByRole('button', { name: '削除', exact: true });
    for (let i = 0; i < 2; i++) {
      await deleteButton.click();
      assert.ok(await modal.getByRole('button', {name:'キャンセル',exact:true}).evaluate(e=>e===document.activeElement));
      await p.keyboard.press('Escape');
      assert.equal(await modal.count(), 1, 'Esc must leave the editor open');
      assert.equal(await field(name).inputValue(), '未保存の変更');
      assert.equal(await field('メモ（任意）').inputValue(), '架空の編集中メモ');
      assert.equal(await (name === 'ルーチン名' ? field('周期') : field('締め切り（任意）')).inputValue(), name==='ルーチン名'?'monthly':'2027-03-02');
      assert.ok(await deleteButton.evaluate(e=>e===document.activeElement));
      assert.deepEqual(await saved(), before);
    }
    // A further Esc in the ordinary editor closes it without saving.
    await p.keyboard.press('Escape');
    assert.equal(await modal.count(),0);
    assert.deepEqual(await saved(), before);
    await p.locator(row).first().click();
    assert.equal(await field(name).inputValue(),original);
    await p.keyboard.press('Escape');
  }
}));

test('#66 a waiting routine released during delete confirmation resumes with current status', () => withPage(async ({ p, modal, field, click, addRoutine }) => {
  await addRoutine('08:30の架空ルーチン', '08:30');
  await p.locator('#waiting').click();
  await p.locator('#routine-waiting .name').click();
  await field('ルーチン名').fill('未保存の編集');
  assert.ok(await modal.getByRole('button', { name: '今すぐ復活', exact: true }).isVisible());
  await click('削除'); await p.clock.fastForward(60010);
  await click('キャンセル');
  assert.equal(await field('ルーチン名').inputValue(), '未保存の編集');
  assert.match(await p.locator('.routine-editor .preview').innerText(), /^やること/);
  assert.ok(await modal.getByRole('button', { name: '今回はしない', exact: true }).isVisible());
}));

test('#67 an unrelated routine release preserves the focused task identity', () => withPage(async ({ p, field, click, close, addTask, addRoutine }) => {
  await addTask('同じ名前'); await addTask('同じ名前'); await addRoutine('08:30の架空ルーチン', '08:30');
  const id = await p.locator('#tasks .entry').nth(1).getAttribute('data-item-id');
  const target = p.locator('#tasks [data-item-id="' + id + '"] .name');
  await target.click(); await field('締め切り（任意）').fill('2027-03-02'); await click('保存');
  await target.focus();
  const focused = () => target.evaluate(e => e === document.activeElement);
  assert.equal(await p.locator('#routines .entry').count(), 0);
  assert.ok(await focused());
  await p.clock.fastForward(59000); assert.ok(await focused());
  await p.clock.fastForward(1010);
  assert.equal(await p.locator('#routines .entry').count(), 1);
  assert.ok(await focused(), 'same task/control remains focused after scheduled redraw');
  await p.keyboard.press('Enter'); assert.equal(await field('タスク名').inputValue(), '同じ名前');
  // Opening via Enter must address the same row, even for duplicate names.
  assert.equal(await field('締め切り（任意）').inputValue(), '2027-03-02');
  await close();
}));

test('#67 routine release does not steal focus from static input or modal editor', () => withPage(async ({ p, field, close, addTask, addRoutine }) => {
  await addTask('架空のタスク'); await addRoutine('08:30', '08:30'); await addRoutine('08:31', '08:31');
  const input = p.locator('#add input');
  await input.fill('未登録の入力'); await input.focus();
  await p.clock.fastForward(60010);
  assert.equal(await p.locator('#routines .entry').count(), 1);
  assert.ok(await input.evaluate(e => e === document.activeElement));
  assert.equal(await input.inputValue(), '未登録の入力');
  await p.locator('#tasks .name').first().click();
  const name = field('タスク名'); await name.fill('未保存の編集'); await name.focus();
  await p.clock.fastForward(60000);
  assert.equal(await p.locator('#routines .entry').count(), 2);
  assert.ok(await name.evaluate(e => e === document.activeElement));
  assert.equal(await name.inputValue(), '未保存の編集'); await close();
}));

test('#70 insertion guide stays visible at both list edges in forced colors', () => withPage(async ({ p, addTask, addRoutine }) => {
  for (const name of ['架空A', '架空B', '架空C']) { await addTask(name); await addRoutine(name); }
  await p.emulateMedia({ forcedColors: 'active' });
  for (const list of ['#tasks', '#routines']) {
    const rows = p.locator(list + ' .entry');
    const bounds = () => rows.evaluateAll(es => es.map(e => [e.offsetTop, e.offsetHeight]));
    for (const atStart of [true, false]) {
      const before = await bounds(), edge = atStart ? rows.first() : rows.last();
      const transfer = await p.evaluateHandle(() => new DataTransfer());
      try {
        await rows.nth(1).locator('.task-grip').dispatchEvent('dragstart', { dataTransfer: transfer });
        const dst = await edge.boundingBox();
        await edge.dispatchEvent('dragover', { dataTransfer: transfer, clientX: dst.x + 80,
          clientY: dst.y + (atStart ? 4 : dst.height - 4) });
        const marker = p.locator(list + (atStart ? ' .entry:first-child.drop-before' : ' .entry:last-child.drop-after'));
        await marker.waitFor();
        const visible = await marker.evaluate((row, pseudo) => {
          const s = getComputedStyle(row, pseudo), bg = getComputedStyle(row).backgroundColor;
          const distinct = c => c !== bg && c !== 'transparent' && !(c.startsWith('rgba(') && c.endsWith(', 0)'));
          return distinct(s.backgroundColor) || (parseFloat(s.borderTopWidth) > 0 && distinct(s.borderTopColor));
        }, atStart ? '::before' : '::after');
        assert.ok(visible, list + ': the insertion mark must contrast with the forced row background');
        assert.deepEqual(await bounds(), before, 'guide must not shift list rows');
      } finally { await rows.nth(1).dispatchEvent('dragend', { dataTransfer: transfer }); await transfer.dispose(); }
    }
  }
}));


test('#82 item notes: Unicode boundary, error visible beside input, no-op, cancel and persisted text', () => withPage(async ({ p, modal, field, click, close, saved, stable, addTask, addRoutine }) => {
  await addTask('架空タスクメモ');
  await p.locator('#new-routine').click(); await field('ルーチン名').fill('架空ルーチンメモ');
  await field('周期').selectOption('monthly');
  await p.getByRole('radiogroup',{name:'指定日'}).getByRole('radio',{name:'22日',exact:true}).click();
  await click('このルーチンを追加'); await stable();
  await p.locator('#new-countdown').click(); await field('予定名').fill('架空予定メモ');
  const note=()=>field('メモ（任意）');
  await note().fill('登録メモ'); await click('予定を追加'); await stable();
  const geometry=()=>p.locator('main .panel').evaluateAll(es=>es.map(e=>[e.offsetLeft,e.offsetTop,e.offsetWidth,e.offsetHeight]));
  const fixed=await geometry();
  const body='先頭  \n<script>alert(1)</script>\nhttps://example.invalid/\n'+ '🐣'.repeat(40);
  const value5000='🐣'.repeat(5000);
  const cases=[
    ['#tasks .name','タスク名','削除'],
    ['#routines .name','ルーチン名','削除'],
    ['#plans .name','予定名','削除'],
  ];
  for(const [row,name,del] of cases){
    const before=await saved(); await p.locator(row).first().click();
    const start=await note().inputValue();
    await note().fill('第一行'); await note().press('Enter'); await note().press('A');
    assert.equal(await note().inputValue(),'第一行\nA');
    assert.ok(await note().isVisible(),'textarea Enter does not submit');
    await note().fill(body);
    await click(del); await click('キャンセル');
    assert.equal(await note().inputValue(),body);
    assert.deepEqual(await saved(),before);
    await close(); await p.locator(row).first().click(); assert.equal(await note().inputValue(),start);
    await click('保存'); assert.deepEqual(await saved(),before,'unchanged memo does not write');
    await p.locator(row).first().click(); await note().fill(value5000+'🐣');
    await p.setViewportSize({width:375,height:650});
    if(row.startsWith('#plans')){
      await modal.locator('.plan-form summary').click();
      await modal.locator('.icon-choice').last().scrollIntoViewIfNeeded();
    }
    await click('保存');
    assert.equal(await note().inputValue(),value5000+'🐣');
    assert.equal(await note().getAttribute('aria-invalid'),'true');
    const error=modal.getByText('メモは5,000文字以内で入力してください。',{exact:true});
    assert.ok(await error.isVisible());
    assert.ok(await error.evaluate(el=>{
      const rect=el.getBoundingClientRect(),d=el.closest('dialog').getBoundingClientRect();
      return rect.top>=el.closest('dialog').querySelector('.line').getBoundingClientRect().bottom-1 && rect.bottom<=d.bottom+1;
    }),'error must be visible without searching in a scrolled dialog');
    assert.deepEqual(await saved(),before);
    await note().fill(value5000); await click('保存'); await stable();
    await p.locator(row).first().click(); assert.equal(await note().inputValue(),value5000);
    await note().fill(body); await click('保存'); await stable();
    await p.setViewportSize({width:1920,height:900}); assert.deepEqual(await geometry(),fixed);
    assert.doesNotMatch(await p.locator(row).first().ariaSnapshot(),/example\.invalid|alert\(1\)/);
    await p.reload(); await stable(); await p.locator(row).first().click();
    assert.equal(await note().inputValue(),body);
    await note().fill(''); await click('保存'); await stable();
    const current=JSON.parse((await saved()).json);
    assert.equal('note' in current.items.find(i=>i.name===awaitedName(name)),false);
  }
  function awaitedName(fieldName){
    return {'タスク名':'架空タスクメモ','ルーチン名':'架空ルーチンメモ','予定名':'架空予定メモ'}[fieldName];
  }
}));


test('#96 task fields and badge buttons remain visible during forward and reverse keyboard navigation', () => withPage(async ({p,modal,field,close,addTask})=>{
  await addTask('架空のフォーカス確認');
  const assertFocusVisible=async()=>{
    const b=await p.evaluate(()=>{
      const active=document.activeElement, box=document.querySelector('#contents');
      if(!box.contains(active))return null;
      const rect=active.getBoundingClientRect(),dialog=document.querySelector('dialog[open]');
      return {label:active.getAttribute('aria-label')||active.textContent||active.tagName,
        top:rect.top,bottom:rect.bottom,header:dialog.querySelector('.line').getBoundingClientRect().bottom,
        limit:dialog.getBoundingClientRect().bottom};
    });
    if(b)assert.ok(b.top>=b.header-1&&b.bottom<=b.limit+1,JSON.stringify(b));
  };
  for(const [width,height] of [[1920,1080],[1280,720],[960,540]]){
    await p.setViewportSize({width,height});
    await p.locator('#tasks .name').first().click();
    const name=field('タスク名');
    await name.focus();
    for(let i=0;i<14;i++){
      await p.keyboard.press('Tab');await assertFocusVisible();
    }
    for(let i=0;i<14;i++){
      await p.keyboard.press('Shift+Tab');await assertFocusVisible();
    }
    assert.ok(await name.evaluate(e=>e===document.activeElement));
    await close();
    await p.locator('#badges-open').click();
    await modal.getByRole('button',{name:'閉じる',exact:true}).focus();
    for(let i=0;i<28;i++){
      await p.keyboard.press('Tab');await assertFocusVisible();
    }
    for(let i=0;i<16;i++){
      await p.keyboard.press('Shift+Tab');await assertFocusVisible();
    }
    await close();
  }
}));

test('#82 JSON round-trip, failed save retry, history and sample separation', () => withPage(async ({ p, modal, field, click, close, saved, stable, addTask, addRoutine }) => {
  await addTask('架空タスク'); await addRoutine('架空手順');
  await p.locator('#new-countdown').click(); await field('予定名').fill('架空予定');
  await click('予定を追加'); await stable();
  const inputs=[
    ['#tasks .name','架空タスク用メモ\n  インデント'],
    ['#routines .name','架空ルーチン用メモ\n行2'],
    ['#plans .name','架空予定用メモ🐣'],
  ];
  const previous=JSON.parse((await saved()).json);
  for(const [row,value] of inputs){
    await p.locator(row).first().click();
    const note=field('メモ（任意）');
    await note.fill(value);
    // Simulate the conversion-confirmation event sequence without claiming
    // native Windows IME coverage.
    await note.evaluate(el=>{
      el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:'か'}));
      el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true}));
      el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'仮'}));
    });
    assert.ok(await note.isVisible()); assert.equal(await note.inputValue(),value);
    await p.evaluate(()=>{
      const write=PaletteStore.write;
      PaletteStore.write=async (...args)=>{PaletteStore.write=write;throw Error('架空保存拒否');};
    });
    await click('保存');
    await p.locator('#storage').filter({hasText:'未保存・対処'}).waitFor();
    const rejected=await p.evaluate(async ()=>{
      const db=await PaletteStore.open();try{return JSON.parse((await PaletteStore.read(db)).json);}finally{db.close();}
    });
    assert.ok(!rejected.items.some(i=>i.note===value),'failed write kept the old document');
    await p.locator(row).first().click(); assert.equal(await note.inputValue(),value,'draft survives in memory');
    await close(); await p.locator('#storage').click(); await click('保存を再試行');
    await modal.getByText('端末内に保存済み',{exact:true}).waitFor(); await close(); await stable();
  }
  const committed=JSON.parse((await saved()).json);
  assert.deepEqual(committed.events,previous.events,'memo-only edits do not add actions or XP');
  assert.deepEqual(committed.badgeFacts,previous.badgeFacts,'memo-only edits do not add sticky memo or icon facts');
  assert.deepEqual(committed.items.map(i=>i.note),inputs.map(([,value])=>value));

  // 完了履歴 does not expose the note; cancellation reopens the same item.
  await p.locator('#tasks .entry input[type=checkbox]').first().click(); await stable();
  await p.locator('#history').click();
  assert.doesNotMatch(await modal.ariaSnapshot(),/架空タスク用メモ/);
  await click('取消'); await stable(); await close();
  await p.locator('#tasks .name').first().click();
  assert.equal(await field('メモ（任意）').inputValue(),inputs[0][1]); await close();

  await p.locator('#guide').click(); await p.locator('#mode').selectOption('many'); await close();
  assert.doesNotMatch(await p.locator('main').ariaSnapshot(),/架空タスク用メモ|架空ルーチン用メモ|架空予定用メモ/);
  // The edited memo lives in the value property, not a textarea text node.
  // Inspect even closed dialogs so sample mode cannot leave a personal draft behind.
  const memoValues=await p.locator('dialog textarea').evaluateAll(elements=>elements.map(element=>element.value));
  for (const value of memoValues)
    assert.doesNotMatch(value,/架空タスク用メモ|架空ルーチン用メモ|架空予定用メモ/);
  await p.locator('#mode-exit').click();
  await p.locator('#plans .name').first().click();
  assert.equal(await field('メモ（任意）').inputValue(),inputs[2][1]); await close();

  await p.locator('#storage').click();
  const [dl]=await Promise.all([p.waitForEvent('download'),click('セーブデータ(JSON)を保存')]);
  const file=await require('node:fs/promises').readFile(await dl.path());
  const backup=JSON.parse(file);
  assert.deepEqual(backup.items.map(i=>i.note),inputs.map(([,value])=>value));
  assert.ok(backup.events.every(e=>!Object.hasOwn(e,'note')));
  const restore=async doc=>{
    await field('ロードするデータ(JSON)を選択').setInputFiles({name:'synthetic.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
    await click('全件を置き換える'); await modal.getByText('復元しました。',{exact:true}).waitFor();
  };
  const legacy=structuredClone(backup);
  legacy.items.forEach(i=>delete i.note);
  await restore(legacy); await close(); await stable();
  await p.locator('#tasks .name').first().click(); assert.equal(await field('メモ（任意）').inputValue(),'');await close();
  await p.locator('#storage').click(); await restore(backup); await close(); await stable();
  await p.reload(); await stable();
  for(const [row,value] of inputs){
    await p.locator(row).first().click();assert.equal(await field('メモ（任意）').inputValue(),value);await close();
  }
  // A valid restored item need not have an icon-selection fact. Editing
  // only a note is not evidence of selecting that illustration today.
  const imported=structuredClone(backup);
  imported.items.find(i=>i.kind==='countdown').iconId='event-star';
  imported.badgeFacts=(imported.badgeFacts||[]).filter(f=>f.kind!=='icons');
  await p.locator('#storage').click();await restore(imported);await close();await stable();
  await p.locator('#plans .name').first().click();
  await field('メモ（任意）').fill('更新した架空予定メモ');await click('保存');await stable();
  assert.deepEqual(JSON.parse((await saved()).json).badgeFacts.filter(f=>f.kind==='icons'),[],
    'a memo-only save must not credit an unrelated icon selection');
  await p.locator('#plans .name').first().click();
  await modal.locator('.plan-form summary').click(); await click('音符');await click('保存');await stable();
  assert.equal(JSON.parse((await saved()).json).badgeFacts.filter(f=>f.kind==='icons').length,1);
}));

const focused = locator => locator.evaluate(node => node === document.activeElement);
async function tabTo(p, target) {
  for (let i=0; i<25; i++) {
    await p.keyboard.press('Tab');
    if (await focused(target)) return;
  }
  assert.fail('Tab did not reach the intended control');
}

for (const [direction, expected] of [
  ['上へ', ['朝イチ','会議','資料','集計']],
  ['下へ', ['朝イチ','資料','集計','会議']],
]) test('#117 move one row '+direction+' from the new position after a release', () => withPage(async ({ p, modal, click, close, addRoutine, stable }) => {
  await addRoutine('朝イチ','08:30');
  for (const title of ['資料','会議','集計']) await addRoutine(title);
  const grip=p.locator('#routines .entry').filter({hasText:'会議'}).locator('.task-grip');
  const names=()=>p.locator('#routines .name').allTextContents();
  await grip.click();
  await p.clock.fastForward(60010);
  assert.deepEqual(await names(),['朝イチ','資料','会議','集計']);
  await click(direction);await stable();
  assert.deepEqual(await names(),expected);
  assert.ok(await focused(grip));
  await p.reload();await stable();
  assert.deepEqual(await names(),expected);
  await grip.click();
  assert.equal(await modal.getByRole('button',{name:'下へ'}).isDisabled(),direction==='下へ');
  await close();
}));

test('#117 a former first row gains an enabled Up button while the dialog is open', () => withPage(async ({ p, modal, click, addRoutine }) => {
  await addRoutine('朝イチ','08:30');await addRoutine('資料');
  await p.locator('#routines .task-grip').click();
  const up=modal.getByRole('button',{name:'上へ'});
  assert.ok(await up.isDisabled());
  await p.clock.fastForward(60010);
  assert.ok(await up.isEnabled());
  await click('上へ');
  assert.deepEqual(await p.locator('#routines .name').allTextContents(),['資料','朝イチ']);
}));

test('#120 keyboard position follows the selected plan until the list becomes private', () => withPage(async ({ p, modal, addRoutine, stable }) => {
  await addRoutine('朝イチ','08:30');
  await p.setViewportSize({width:1280,height:640});
  for (let i=0;i<16;i++) {
    await p.locator('#new-countdown').click();
    await modal.locator('#plan-form input[type=text]').fill('架空の予定'+i);
    await modal.locator('.plan-submit').click();await stable();
  }
  await p.locator('#all').click();
  const plans=modal.locator('[data-plan-id]');
  const target=plans.nth(14);
  await tabTo(p,target);
  const id=await target.getAttribute('data-plan-id');
  const y=await modal.evaluate(e=>e.scrollTop);
  assert.ok(y>0);
  await p.clock.fastForward(60010);
  assert.ok(await focused(target));
  assert.equal(await target.getAttribute('data-plan-id'),id);
  assert.equal(await modal.evaluate(e=>e.scrollTop),y);
  await p.keyboard.press('Tab');
  assert.ok(await focused(plans.nth(15)));
  await p.evaluate(()=>window.dispatchEvent(new StorageEvent('storage',{
    storageArea:localStorage,key:'TaskPalette-pending-mask:'+PaletteStore.scope(),newValue:'qa'
  })));
  assert.equal(await plans.count(),0);
  assert.doesNotMatch(await modal.innerText(),/架空の予定/);
  assert.ok(await focused(modal.locator('form[method=dialog] button')));
}));

test('#120 keyboard focus stays on the same undo until the day changes', () => withPage(async ({ p, modal, addTask, addRoutine, stable }) => {
  await addRoutine('朝イチ','08:30');
  for (const title of ['資料','会議']) {
    await addTask(title);await p.locator('#tasks .entry input').first().click();await stable();
  }
  await p.locator('#history').click();
  const undo=modal.locator('.history-row button').last();
  await tabTo(p,undo);
  const title=await undo.getAttribute('title');
  const y=await modal.evaluate(e=>e.scrollTop);
  await p.clock.fastForward(60010);
  assert.ok(await focused(undo));
  assert.equal(await undo.getAttribute('title'),title);
  assert.equal(await modal.evaluate(e=>e.scrollTop),y);
  await p.clock.fastForward(16*60*60*1000);
  await stable();
  assert.equal(await modal.locator('.history-row button').count(),0);
  assert.ok(await focused(modal.getByLabel('履歴の日付')));
}));

test('#121 defer, skip and revive protect unsaved notes and retain invalid input', () => withPage(async ({ p, modal, click, field, addTask, addRoutine, saved, stable }) => {
  await addTask('資料');await addRoutine('会議');
  await p.locator('#waiting').click();
  for (const [selector,label,op] of [
    ['#tasks .name','今日はしない','hide'],
    ['#routines .name','今回はしない','skip'],
    ['#routine-waiting .name','今すぐ復活','return'],
  ]) {
    const row=p.locator(selector);
    const note=field('メモ（任意）');
    await row.click();await note.fill('保存済み');await click('保存');await stable();
    const before=await saved();
    await row.click();
    const invalid='あ'.repeat(5001);
    await note.fill(invalid);await click('保存');
    await click(label);
    const resume=modal.getByRole('button',{name:'編集に戻る',exact:true});
    assert.ok(await resume.isVisible());
    assert.ok(await focused(resume));
    await p.keyboard.press('Escape');
    assert.equal(await note.inputValue(),invalid);
    assert.equal(await note.getAttribute('aria-invalid'),'true');
    assert.match(await modal.locator('.task-error').innerText(),/5,000/);
    assert.ok(await focused(modal.getByRole('button',{name:label,exact:true})));
    await note.fill('保存済み＋追記');
    await click(label);await resume.click();
    assert.equal(await note.inputValue(),'保存済み＋追記');
    assert.deepEqual(await saved(),before);
    await click(label);await click('破棄して進む');
    assert.equal(await modal.count(),0);
    const after=JSON.parse((await saved()).json);
    const events=after.events.slice(JSON.parse(before.json).events.length);
    assert.deepEqual(events.map(e=>e.op),[op]);
    assert.equal(after.items.find(t=>t.id===events[0].target).note,'保存済み');
  }
}));

test('#121 confirm only effective changes and recheck a pending revival when its time arrives', () => withPage(async ({ p, modal, click, field, addTask, addRoutine, saved }) => {
  await addTask('資料');await addRoutine('朝イチ','08:30');
  await p.locator('#tasks .name').click();
  await field('締め切り（任意）').fill('2027-01-01');await click('今日はしない');await click('編集に戻る');
  assert.equal(await field('締め切り（任意）').inputValue(),'2027-01-01');
  await field('締め切り（任意）').fill('');await click('今日はしない');
  assert.equal(await modal.count(),0);
  await p.locator('#waiting').click();await p.locator('#routine-waiting .name').click();
  await field('出現時刻').fill('09:00');await click('今すぐ復活');
  await p.clock.fastForward(60010);await click('破棄して進む');
  assert.equal(await field('出現時刻').inputValue(),'09:00');
  assert.ok(await modal.getByRole('button',{name:'今回はしない'}).isVisible());
  await field('出現時刻').fill('08:30');await click('今回はしない');
  assert.equal(await modal.count(),0);
  const d=JSON.parse((await saved()).json);
  assert.equal(d.items.find(t=>t.kind==='routine').time,'08:30');
  assert.deepEqual(d.events.filter(e=>['return','skip'].includes(e.op)).map(e=>e.op),['skip']);
}));

test('#121 revival uses one instant and a rejected model action keeps the draft',()=>withPage(async({p,modal,field,click,addRoutine,saved})=>{
  await addRoutine('朝','08:30');
  await p.locator('#waiting').click();
  await p.locator('#routine-waiting .name').click();
  await field('メモ（任意）').fill('下書き');
  await click('今すぐ復活');
  const before=await saved();
  await p.clock.fastForward(59999);
  await p.evaluate(()=>{
    const revive=PaletteRoutines.revive;
    PaletteRoutines.revive=(d,t,at)=>{
      PaletteRoutines.revive=revive;
      window.requestedAt=at?.getTime();
      return revive(d,t,new Date('2026-12-22T08:30:00+09:00'));
    };
  });
  await click('破棄して進む');
  assert.equal(await modal.count(),1);
  assert.equal(await p.evaluate(()=>window.requestedAt),Date.parse('2026-12-22T08:29:59.999+09:00'));
  assert.equal(await field('メモ（任意）').inputValue(),'下書き');
  assert.deepEqual(await saved(),before);
}));

test('#135 header actions fit, survive confirmation and submit only the editor', () =>
  withPage(async ({ p, modal, field, click, stable, addTask, addRoutine }) => {
    await addTask('架空のタスク');
    await addRoutine('架空のルーチン');
    await p.locator('#new-countdown').click();
    await field('予定名').fill('架空の予定');
    await click('予定を追加'); await stable();
    for (const [list, name, secondary] of [
      ['#tasks', 'タスク名', '今日はしない'],
      ['#routines', 'ルーチン名', '今回はしない'],
      ['#plans', '予定名', null],
    ]) {
      await p.locator(list + ' .name').first().click();
      const expected = [...(secondary ? [secondary] : []), '削除', '保存', '閉じる'];
      const header = modal.locator('.line button');
      const remove = modal.getByRole('button', { name: '削除', exact: true });
      for (const [width, height] of [[1920, 1080], [420, 450], [320, 450]]) {
        await p.setViewportSize({ width, height });
        assert.deepEqual(await header.allTextContents(), expected);
        assert.equal(await remove.locator('svg[aria-hidden=true]').count(), 1);
        assert.ok(await modal.evaluate(d => {
          const buttons = [...d.querySelectorAll('.line button')];
          const rects = buttons.map(b => b.getBoundingClientRect());
          const box = d.getBoundingClientRect(), mask = d.querySelector('.hide-screen').getBoundingClientRect();
          const separated = (a,b) => a.bottom <= b.top || b.bottom <= a.top || a.right < b.left || b.right < a.left;
          const oneLine = rects.every(r => Math.abs(r.top - rects[0].top) < 2);
          return (innerWidth < 640 || oneLine) && d.scrollWidth <= d.clientWidth
            && buttons.at(-2).form === d.querySelector('#contents form')
            && buttons.at(-1).form.method === 'dialog' && d.querySelector('.line .task-danger')
            && rects.every((r,i) => r.left >= box.left && r.right <= box.right && r.top >= box.top
              && r.bottom <= box.bottom && separated(r,mask) && (!i || separated(rects[i-1],r)));
        }), list + ' at ' + width);
        await remove.click();
        assert.deepEqual(await header.allTextContents(), ['閉じる']);
        await p.keyboard.press('Escape');
        assert.ok(await remove.evaluate(b => b === document.activeElement));
      }
      await field(name).fill(name + '更新');
      await field(name).press('Enter'); await stable();
      assert.equal(await modal.count(), 0);
      assert.ok((await p.locator(list + ' .name').first().textContent()).includes(name + '更新'));
    }
  }));

test('#135 long hidden names scroll inside the card and return by ID without losing focus', () =>
  withPage(async ({ p, addTask, click, stable }) => {
    const long = '架空の長いタスク' + 'a'.repeat(110);
    for (let i = 0; i < 3; i++) await addTask(long);
    const ids = await p.locator('#tasks .entry').evaluateAll(rows => rows.map(row => row.dataset.itemId));
    await p.setViewportSize({width:320, height:568});
    const toggle = p.locator('#hidden-list'), panel = p.locator('#hidden-tasks');
    const card = p.locator('.panel').first();
    const size = () => card.evaluate(n => [n.offsetWidth,n.offsetHeight]);
    const before = await size();
    await toggle.click();
    for (const id of ids) {
      await p.locator('#tasks .entry[data-item-id="' + id + '"] .name').click();
      await click('今日はしない'); await stable();
    }
    assert.deepEqual(await size(), before);
    assert.ok(await panel.evaluate(n => n.scrollWidth <= n.clientWidth && n.scrollHeight > n.clientHeight));
    const rows = panel.locator('.hidden-task');
    await rows.nth(1).locator('.hidden-task-return').press('Enter'); await stable();
    assert.equal(await p.locator('#tasks .entry').getAttribute('data-item-id'), ids[1]);
    assert.deepEqual(await rows.evaluateAll(ns => ns.map(n => n.dataset.itemId)), [ids[0], ids[2]]);
    assert.ok(await focused(rows.last().locator('.hidden-task-return')));
  }));

test('#139 hidden task names open editor, preserve hidden state on save, and handle return/delete/focus by ID', () =>
  withPage(async ({ p, modal, field, click, close, saved, stable, addTask }) => {
    await addTask('同じ名前');
    await addTask('同じ名前');
    const ids = await p.locator('#tasks .entry').evaluateAll(rows => rows.map(row => row.dataset.itemId));
    const toggle = p.locator('#hidden-list'), panel = p.locator('#hidden-tasks');
    for (const id of ids) {
      await p.locator('#tasks .entry[data-item-id="' + id + '"] .name').click();
      await click('今日はしない'); await stable();
    }
    await toggle.click();
    const rowById = id => panel.locator('.hidden-task[data-item-id="' + id + '"]');

    // Open the second duplicate by keyboard Space, verify header actions and layout across viewports.
    await rowById(ids[1]).locator('.name').focus();
    await p.keyboard.press('Space');
    assert.deepEqual(await modal.locator('.line button').allTextContents(), ['今日に戻す', '削除', '保存', '閉じる']);
    for (const [width, height] of [[1920, 1080], [420, 568], [320, 568]]) {
      await p.setViewportSize({ width, height });
      assert.ok(await modal.evaluate(d => d.scrollWidth <= d.clientWidth), 'no horizontal scroll in editor at ' + width);
      assert.ok(await panel.evaluate(n => n.scrollWidth <= n.clientWidth), 'no horizontal scroll in hidden list at ' + width);
    }
    await p.setViewportSize({ width: 1920, height: 900 });

    // Edit all fields and save: task remains hidden and focus returns to the same hidden row.
    await field('タスク名').fill('同じ名前（2件目更新）');
    await field('締め切り（任意）').fill('2027-04-05');
    await field('メモ（任意）').fill('非表示タスクの架空メモ');
    await click('回答待ち');
    await click('ヘビー');
    await click('保存'); await stable();
    assert.equal(await p.locator('#tasks .entry').count(), 0);
    assert.equal(await rowById(ids[1]).locator('.name').textContent(), '同じ名前（2件目更新）');
    assert.equal(await rowById(ids[0]).locator('.name').textContent(), '同じ名前');
    assert.ok(await focused(rowById(ids[1]).locator('.name')));

    // Close via Escape and via 閉じる: focus returns to the same hidden row.
    await p.keyboard.press('Enter');
    assert.equal(await field('メモ（任意）').inputValue(), '非表示タスクの架空メモ');
    assert.equal(await field('締め切り（任意）').inputValue(), '2027-04-05');
    await p.keyboard.press('Escape');
    assert.equal(await modal.count(), 0);
    assert.ok(await focused(rowById(ids[1]).locator('.name')));
    await rowById(ids[1]).locator('.name').click();
    await close();
    assert.ok(await focused(rowById(ids[1]).locator('.name')));

    // Return with unsaved edits prompts confirmation; confirming discards draft and moves focus to active list.
    await rowById(ids[1]).locator('.name').click();
    await field('メモ（任意）').fill('破棄される変更');
    await click('今日に戻す');
    const resume = modal.getByRole('button', { name: '編集に戻る', exact: true });
    assert.ok(await resume.isVisible());
    assert.ok(await focused(resume));
    await resume.click();
    assert.equal(await field('メモ（任意）').inputValue(), '破棄される変更');
    await click('今日に戻す');
    await click('破棄して進む'); await stable();
    assert.equal(await modal.count(), 0);
    assert.equal(await p.locator('#tasks .entry').count(), 1);
    assert.ok(await focused(p.locator('#tasks .entry[data-item-id="' + ids[1] + '"] .name')));

    // Delete the remaining hidden task via confirmation (cancel preserves draft, confirm removes cleanly).
    await rowById(ids[0]).locator('.name').click();
    await field('タスク名').fill('保存しない別名');
    await click('削除');
    const cancel = modal.getByRole('button', { name: 'キャンセル', exact: true });
    assert.ok(await focused(cancel));
    await cancel.click();
    assert.equal(await field('タスク名').inputValue(), '保存しない別名');
    await click('削除');
    await click('削除する'); await stable();
    assert.equal(await panel.locator('.hidden-task').count(), 0);
    assert.ok(await focused(toggle));
    await p.reload(); await stable();
    const doc = JSON.parse((await saved()).json);
    assert.ok(doc.items.find(t => t.id === ids[0]).deletedAt);
    assert.equal(doc.items.find(t => t.id === ids[1]).note, '非表示タスクの架空メモ');
  }));

test('#139 midnight auto-return during hidden-task confirmation prevents duplicate return and updates action', () =>
  withPage(async ({ p, modal, field, click, saved, stable, addTask }) => {
    await addTask('日付またぎ架空タスク');
    await p.locator('#tasks .name').click();
    await click('今日はしない'); await stable();
    await p.locator('#hidden-list').click();
    await p.locator('#hidden-tasks .hidden-task .name').click();
    await field('メモ（任意）').fill('未保存メモ');
    await click('今日に戻す');
    // Advance past midnight so the task automatically returns while confirmation is open.
    await p.clock.fastForward(16 * 60 * 60 * 1000);
    await stable();
    await click('破棄して進む');
    // Must not execute a duplicate return; resumes editor with updated action label.
    assert.equal(await modal.count(), 1);
    assert.equal(await field('メモ（任意）').inputValue(), '未保存メモ');
    assert.deepEqual(await modal.locator('.line button').allTextContents(), ['今日はしない', '削除', '保存', '閉じる']);
    const doc = JSON.parse((await saved()).json);
    assert.equal(doc.events.filter(e => e.op === 'return').length, 1);
  }));

for (const inputMode of ['space', 'pointer', 'touch']) {
  test('#139 pressing 今日に戻す across midnight (' + inputMode + ') never reverses into 今日はしない', () =>
    withPage(async ({ p, modal, click, saved, stable, addTask }) => {
      await p.clock.setFixedTime(new Date('2026-12-28T23:59:59+09:00'));
      await addTask('境界架空タスク');
      await p.locator('#tasks .name').click();
      await click('今日はしない'); await stable();
      await p.locator('#hidden-list').click();
      await p.locator('#hidden-tasks .hidden-task .name').click();
      const secondary = modal.locator('.line button').first();
      assert.equal(await secondary.textContent(), '今日に戻す');
      let cdp;
      if (inputMode === 'space') {
        await secondary.focus();
        await p.keyboard.down('Space');
      } else if (inputMode === 'pointer') {
        const box = await secondary.boundingBox();
        await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await p.mouse.down();
      } else {
        const box = await secondary.boundingBox();
        cdp = await p.context().newCDPSession(p);
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchStart',
          touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 }],
        });
      }
      await p.clock.setFixedTime(new Date('2026-12-29T00:00:00+09:00'));
      await p.evaluate(() => window.dispatchEvent(new Event('pageshow')));
      await stable();
      assert.equal(await secondary.textContent(), '今日はしない');
      if (inputMode === 'space') await p.keyboard.up('Space');
      else if (inputMode === 'pointer') await p.mouse.up();
      else {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await cdp.detach();
      }
      await stable();
      // Activation started as 今日に戻す must be cancelled rather than running 今日はしない.
      assert.equal(await modal.count(), 1);
      assert.equal(await p.locator('#tasks .entry').count(), 1);
      assert.equal(await p.locator('#hidden-tasks .hidden-task').count(), 0);
      const doc = JSON.parse((await saved()).json);
      assert.deepEqual(
        doc.events.filter(e => ['register', 'hide', 'return'].includes(e.op)).map(e => [e.op, e.day]),
        [['register', '2026-12-28'], ['hide', '2026-12-28'], ['return', '2026-12-29']],
      );
      // A fresh explicit click on the updated button still works normally.
      await secondary.click(); await stable();
      assert.equal(await modal.count(), 0);
      assert.equal(await p.locator('#tasks .entry').count(), 0);
      assert.equal(await p.locator('#hidden-tasks .hidden-task').count(), 1);
    }));
}


