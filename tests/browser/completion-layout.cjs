// PR #50: only paint a row snapshot while its original layout is still valid.
'use strict';
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require('playwright');

let browser;
before(async () => { browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu']}); });
after(async () => { await browser?.close(); });
const ready = p => p.waitForFunction(() => !document.querySelector('main').inert && document.querySelector('#storage').textContent === 'セーブ・ロード');
async function fixture(t) {
  const ctx = await browser.newContext({viewport:{width:1536,height:900}, reducedMotion:'no-preference', timezoneId:'Asia/Tokyo'});
  t.after(() => ctx.close());
  const p = await ctx.newPage(); p.setDefaultTimeout(6000);
  await p.addInitScript(() => { Math.random = () => .5; });
  await p.goto(pathToFileURL(path.resolve(__dirname,'../../index.html')).href);
  await ready(p);
  if (await p.locator('#welcome-dialog').count()) await p.locator('#welcome-start').click();
  return p;
}
async function addTask(p,name) {
  const input=p.getByLabel('タスク名',{exact:true});
  await input.fill(name); await input.press('Enter'); await ready(p);
}
async function addRoutine(p,name) {
  await p.locator('#new-routine').click();
  await p.getByLabel('ルーチン名',{exact:true}).fill(name);
  await p.getByLabel('周期',{exact:true}).selectOption('daily');
  await p.getByLabel('出現時刻',{exact:true}).fill('00:00');
  await p.getByRole('button',{name:'このルーチンを追加',exact:true}).click(); await ready(p);
}
test('保存待ちの画面サイズ変更後、古い位置に完了行を再描画しない',async t=>{
  const p=await fixture(t);
  // New tasks are prepended (#130); A must have a following row to hold a gap.
  await addTask(p,'架空B'); await addTask(p,'架空A');
  // Delay only the next acknowledgement, not the commit itself or the browser clock.
  await p.evaluate(()=>{
    const write=PaletteStore.write;
    PaletteStore.write=async(...args)=>{
      PaletteStore.write=write; const result=await write(...args);
      await new Promise(r=>{window.qaRelease=r;}); return result;
    };
  });
  await p.getByRole('checkbox',{name:'架空Aを完了',exact:true}).click();
  await p.waitForFunction(()=>window.qaRelease && document.querySelector('#tasks [data-completion-gap]'));
  await p.setViewportSize({width:1200,height:720});
  await p.waitForFunction(()=>!document.querySelector('#tasks [data-completion-gap]'));
  await p.evaluate(()=>window.qaRelease()); await ready(p);
  assert.equal(await p.locator('output').textContent(),'1');
  assert.equal(await p.locator('.completion-ghost').count(),0,'layout invalidation must also cancel the unpainted snapshot');
});
test('ルーチン完了直後に待機中リストを開いても次の行に重ならない',async t=>{
  const p=await fixture(t);
  await addTask(p,'架空タスクA'); await addTask(p,'架空タスクB');
  await addRoutine(p,'架空当番A'); await addRoutine(p,'架空当番B');
  // Finish one item in each independent card before either write acknowledges.
  await p.evaluate(()=>{
    document.querySelector('#tasks .entry input').click();
    document.querySelector('#routines .entry input').click();
  });
  await p.waitForFunction(()=>document.querySelectorAll('.completion-ghost').length===2);
  await p.locator('#waiting').click();
  assert.equal(await p.locator('#waiting').getAttribute('aria-expanded'),'true');
  const boxes=await p.evaluate(()=>{
    const ghost=[...document.querySelectorAll('.completion-ghost')].find(el=>el.textContent.includes('架空当番'))?.getBoundingClientRect();
    const top=document.querySelector('#routines .entry').getBoundingClientRect().top;
    return {bottom:ghost?.bottom??null,top};
  });
  assert.equal(await p.locator('#tasks [data-completion-gap]').count(),1,'the unrelated task card keeps its slot');
  assert(boxes.bottom===null || boxes.bottom<=boxes.top+1,'completion overlay intersects the next routine: '+JSON.stringify(boxes));
});

test('#93: completion while a quote save is awaiting acknowledgement preserves both events',async t=>{
  const p=await fixture(t);
  await addTask(p,'架空の完了');
  await p.evaluate(()=>{
    const write=PaletteStore.write;
    PaletteStore.write=async(...args)=>{
      PaletteStore.write=write;
      const result=await write(...args);
      await new Promise(r=>{window.qaReleaseQuote=r;});
      return result;
    };
  });
  await p.locator('#guide').click();
  await p.locator('#quote-settings').click();
  await p.locator('.quote-form textarea').fill('架空の一言');
  await p.locator('#quote-add').click();
  await p.waitForFunction(()=>window.qaReleaseQuote);
  await p.keyboard.press('Escape');
  assert.equal(await p.locator('dialog[open]').count(),0);
  await p.getByRole('checkbox',{name:'架空の完了を完了',exact:true}).click();
  assert.equal(await p.locator('output').innerText(),'1');
  assert.equal(await p.locator('#storage').innerText(),'保存中…');
  await p.evaluate(()=>window.qaReleaseQuote());await ready(p);
  const persisted=await p.evaluate(async()=>{
    const db=await PaletteStore.open();try{
      const d=PaletteData.parse((await PaletteStore.read(db)).json);
      return {ops:d.events.map(e=>e.op),quotes:d.quotes.map(q=>q.text),xp:PaletteGrowth.project(d).totalXP};
    }finally{db.close();}
  });
  assert.deepEqual(persisted.ops,['visit','register','quote-add','complete']);
  assert.ok(persisted.quotes.includes('架空の一言'));
  assert.equal(persisted.xp,19);
  await p.reload();await ready(p);assert.equal(await p.locator('output').innerText(),'1');
});

test('先頭追加時にタスク一覧の未描画・表示中の完了ゴーストとギャップを解除し、他カードの演出は維持する',async t=>{
  const p=await fixture(t);
  await addTask(p,'架空A'); await addTask(p,'架空B');
  await addRoutine(p,'架空当番A'); await addRoutine(p,'架空当番B');
  // 1) 保存確定前の追加（未描画スナップショット）を短いリスト・scrollTop=0で検証
  await p.evaluate(()=>{
    const write=PaletteStore.write;
    PaletteStore.write=async(...args)=>{
      PaletteStore.write=write; const result=await write(...args);
      await new Promise(r=>{window.qaReleasePending=r;}); return result;
    };
  });
  await p.getByRole('checkbox',{name:'架空Bを完了',exact:true}).click();
  await p.waitForFunction(()=>window.qaReleasePending && document.querySelector('#tasks [data-completion-gap]'));
  assert.equal(await p.locator('#tasks').evaluate(el=>el.scrollTop===0 && el.scrollHeight<=el.clientHeight),true);
  await p.getByLabel('タスク名',{exact:true}).fill('架空C');
  await p.getByLabel('タスク名',{exact:true}).press('Enter');
  assert.equal(await p.locator('#tasks .name').first().textContent(),'架空C');
  assert.equal(await p.locator('#tasks [data-completion-gap]').count(),0);
  await p.evaluate(()=>window.qaReleasePending()); await ready(p);
  assert.equal(await p.locator('.completion-ghost').count(),0,'prepending before save ack must cancel the unpainted task snapshot');

  // 2) 保存確定後の表示中ゴーストがある状態で先頭追加（短いリスト・scrollTop=0）
  await p.evaluate(()=>{
    document.querySelector('#tasks .entry input').click();
    document.querySelector('#routines .entry input').click();
  });
  await p.waitForFunction(()=>document.querySelectorAll('.completion-ghost').length===2);
  assert.equal(await p.locator('#tasks').evaluate(el=>el.scrollTop===0 && el.scrollHeight<=el.clientHeight),true);
  await p.getByLabel('タスク名',{exact:true}).fill('架空D');
  await p.getByLabel('タスク名',{exact:true}).press('Enter');
  assert.equal(await p.locator('#tasks .name').first().textContent(),'架空D');
  assert.equal(await p.locator('#tasks [data-completion-gap]').count(),0,'prepending clears task gap');
  const ghosts=await p.locator('.completion-ghost').allTextContents();
  assert.equal(ghosts.some(text=>text.includes('架空C')),false,'prepending removes the obsolete task ghost');
  assert.equal(await p.locator('#routines [data-completion-gap]').count(),1,'routine completion gap stays intact');
  assert.ok(await p.locator('.portrait').getAttribute('data-scene'),'portrait animation continues');
  await ready(p);
});
