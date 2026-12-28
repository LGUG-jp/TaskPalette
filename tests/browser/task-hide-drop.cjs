// #132: real native drag/drop through the existing task grip; only the hidden-list is the alternate destination.
'use strict';
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright');
const ROOT=pathToFileURL(path.resolve(__dirname,'../../index.html')).href;
let browser;
before(async()=>{browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']});});
after(async()=>{await browser?.close();});
const count=p=>p.locator('#tasks .entry').count();
const ready=p=>p.waitForFunction(()=>!document.querySelector('main').inert&&document.querySelector('#storage').textContent==='セーブ・ロード');
const stored=p=>p.evaluate(async()=>{const db=await PaletteStore.open();try{return JSON.parse((await PaletteStore.read(db)).json);}finally{db.close();}});
const task=(p,name)=>p.locator('#tasks .entry').filter({has:p.getByRole('button',{name,exact:true})});
const target=p=>p.locator('#hidden-list');
const clean=p=>p.waitForFunction(()=>!document.querySelector('.drop-before,.drop-after,#hidden-list.drop-target-ready,#hidden-list.drop-target-over'));
const close=p=>p.locator('dialog[open] form[method=dialog] button').click();
async function fixture(t,options={}){
  const ctx=await browser.newContext({viewport:{width:1536,height:900},timezoneId:'Asia/Tokyo',locale:'ja-JP',offline:true,...options});
  t.after(()=>ctx.close());const p=await ctx.newPage(),errors=[];
  p.on('pageerror',e=>errors.push(String(e)));p.setDefaultTimeout(8000);
  await p.clock.setFixedTime(new Date('2026-12-28T10:00:00+09:00'));await p.goto(ROOT);await ready(p);
  if(await p.locator('#welcome-start').isVisible())await p.locator('#welcome-start').click();
  async function add(name){const input=p.getByLabel('タスク名',{exact:true});await input.fill(name);await input.press('Enter');await ready(p);}
  return {p,ctx,errors,add};
}
async function start(p,row){
  const grip=row.locator('.task-grip');await grip.scrollIntoViewIfNeeded();
  const r=await grip.boundingBox(),x=r.x+r.width/2,y=r.y+r.height/2;
  await p.mouse.move(x,y);await p.mouse.down();await p.mouse.move(x+15,y+5,{steps:5});
}
async function over(p,locator){
  const r=await locator.boundingBox(),x=r.x+r.width/2,y=r.y+r.height/2;
  await p.mouse.move(x,y,{steps:10});await p.mouse.move(x+1,y+1);
}
async function waitReady(p){await p.waitForFunction(()=>document.querySelector('#hidden-list').classList.contains('drop-target-ready'));}
async function waitOver(p){await p.waitForFunction(()=>document.querySelector('#hidden-list').classList.contains('drop-target-over'));}
async function hide(p,row){await start(p,row);await waitReady(p);await over(p,target(p));await waitOver(p);await p.mouse.up();await clean(p);}
test('#132 drag to hidden-list preserves task identity, properties, XP and tomorrow return',async t=>{
  const {p,add,errors}=await fixture(t);
  for(const name of ['架空A','架空B','架空C'])await add(name);
  const row=task(p,'架空B'),id=await row.getAttribute('data-item-id');
  await row.locator('.name').click();
  await p.getByLabel('締め切り（任意）').fill('2027-01-04');
  await p.getByLabel('メモ（任意）').fill('架空メモ');
  await p.getByRole('button',{name:'回答待ち',exact:true}).click();
  await p.getByRole('button',{name:'ヘビー',exact:true}).click();
  await p.getByRole('button',{name:'保存',exact:true}).click();await ready(p);
  const before=await stored(p),xp=await p.evaluate(()=>readCommittedGrowth().totalXP);
  const geometry=()=>p.locator('main .panel,#hidden-list').evaluateAll(es=>es.map(e=>[e.offsetLeft,e.offsetTop,e.offsetWidth,e.offsetHeight]));
  const dims=await geometry();
  await hide(p,row);await ready(p);
  assert.equal(await count(p),2);assert.match(await target(p).textContent(),/1件/);
  assert.equal(await p.locator('output').textContent(),'0');
  assert.equal(await p.evaluate(()=>readCommittedGrowth().totalXP),xp);
  assert.equal(await p.evaluate(()=>document.activeElement===document.querySelector('#add input')),true);
  assert.deepEqual(await geometry(),dims);
  const current=await stored(p),original=before.items.find(i=>i.id===id),afterHide=current.items.find(i=>i.id===id);
  assert.deepEqual({...afterHide,updated:original.updated},original);
  assert.equal(current.events.filter(e=>e.op==='hide'&&e.target===id).length,1);
  assert.ok(current.badgeFacts.some(f=>f.kind==='defer'));
  assert.equal(await target(p).getAttribute('aria-expanded'),'false');
  await target(p).click();assert.match(await p.locator('#hidden-tasks').textContent(),/架空B/);
  await p.clock.setFixedTime(new Date('2026-12-29T00:00:00+09:00'));
  await p.evaluate(()=>window.dispatchEvent(new Event('pageshow')));await ready(p);
  await p.waitForFunction(()=>document.querySelectorAll('#tasks .entry').length===3);
  assert.deepEqual(await p.locator('#tasks .name').allTextContents(),['架空C','架空B','架空A']);
  const returned=await stored(p);assert.equal(returned.events.filter(e=>e.op==='return'&&e.target===id).length,1);
  assert.deepEqual({...returned.items.find(i=>i.id===id),updated:original.updated},original);
  await p.reload();await ready(p);
  assert.equal(await task(p,'架空B').getAttribute('data-item-id'),id);
  assert.deepEqual(errors,[]);
});

test('#132 Escape, no-op, external/other-card drops do not hide or write; ordinary reordering remains available',async t=>{
  const {p,add,errors}=await fixture(t);
  for(const n of ['架空A','架空B','架空C'])await add(n);
  const before=await stored(p),id=await task(p,'架空B').getAttribute('data-item-id');
  await start(p,task(p,'架空B'));await waitReady(p);await over(p,target(p));await waitOver(p);
  await p.keyboard.press('Escape');await p.mouse.up();await clean(p);await ready(p);
  assert.deepEqual(await stored(p),before);
  // A task grip dragged outside the permitted destinations must not paste its ID into a textarea.
  const memo=p.getByLabel('メモ',{exact:true});await memo.fill('架空の元メモ');await p.locator('#add input').focus();await ready(p);
  const memoBefore=await stored(p);
  await start(p,task(p,'架空B'));await waitReady(p);await over(p,memo);await p.mouse.up();await clean(p);
  assert.equal(await memo.inputValue(),'架空の元メモ');assert.deepEqual(await stored(p),memoBefore);
  // Spoofed transferred data without a live local source is not a task drag.
  await p.evaluate(id=>{
    const d=new DataTransfer();d.setData('application/x-taskpalette-row',id);
    const dest=document.querySelector('#hidden-list');
    for(const type of ['dragenter','dragover','drop'])dest.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:d}));
  },id);
  await clean(p);assert.deepEqual(await stored(p),memoBefore);
  // Return from the alternate destination to a real insertion point.
  await start(p,task(p,'架空B'));await waitReady(p);await over(p,target(p));await waitOver(p);
  const first=task(p,'架空C'),r=await first.boundingBox();
  await p.mouse.move(r.x+r.width/2,r.y+3,{steps:10});
  await p.mouse.move(r.x+r.width/2+1,r.y+4);
  await p.waitForFunction(()=>document.querySelector('#tasks .drop-before') && !document.querySelector('#hidden-list.drop-target-over'));
  await p.mouse.up();await ready(p);await clean(p);
  assert.deepEqual(await p.locator('#tasks .name').allTextContents(),['架空B','架空C','架空A']);
  const afterMove=await stored(p);assert.equal(afterMove.events.filter(e=>e.op==='hide').length,0);
  assert.ok(afterMove.badgeFacts.some(f=>f.kind==='move'));
  // Dropping the first row before the second row is a no-op.
  await start(p,task(p,'架空B'));await waitReady(p);
  const second=await task(p,'架空C').boundingBox();
  await p.mouse.move(second.x+60,second.y+4,{steps:8});await p.mouse.move(second.x+61,second.y+5);
  await p.waitForFunction(()=>document.querySelector('#tasks .drop-before'));
  await p.mouse.up();await clean(p);await ready(p);
  assert.deepEqual(await stored(p),afterMove);
  // Routines cannot use the alternate task target.
  await p.locator('#new-routine').click();await p.getByLabel('ルーチン名').fill('架空ルーチン');
  await p.getByLabel('出現時刻').fill('00:00');await p.getByRole('button',{name:'このルーチンを追加',exact:true}).click();await ready(p);
  const routineBefore=await stored(p);
  await start(p,p.locator('#routines .entry').first());
  await over(p,target(p));
  assert.equal(await target(p).evaluate(e=>e.classList.contains('drop-target-ready')),false);
  await p.mouse.up();await clean(p);await ready(p);
  assert.deepEqual(await stored(p),routineBefore);assert.equal(await p.locator('#routines .entry').count(),1);
  assert.deepEqual(errors,[]);
});

test('#132 long list edge scrolling pauses over the alternate destination; forced colors and reduced motion',async t=>{
  const {p,errors}=await fixture(t,{viewport:{width:1536,height:720},forcedColors:'active',reducedMotion:'reduce'});
  await p.locator('#add').evaluate(form=>{for(let i=0;i<75;i++){form.querySelector('input').value='架空タスク '+i;form.requestSubmit();}});
  await ready(p);
  const first=p.locator('#tasks .entry').first(),id=await first.getAttribute('data-item-id');
  await start(p,first);await waitReady(p);
  const hint=target(p).locator('.task-defer-drop-hint');
  assert.deepEqual(await hint.evaluate(e=>{const s=getComputedStyle(e);return [s.borderTopStyle,s.animationName,s.pointerEvents,e.getAttribute('aria-hidden')];}),['dashed','none','none','true']);
  const area=await p.locator('#tasks').boundingBox();
  await p.mouse.move(area.x+area.width/2,area.y+area.height-3,{steps:12});
  await p.waitForFunction(()=>document.querySelector('#tasks').scrollTop>30);
  await over(p,target(p));await waitOver(p);
  assert.equal(await hint.evaluate(e=>getComputedStyle(e).borderTopStyle),'solid');
  assert.equal(await p.locator('#tasks .drop-before,#tasks .drop-after').count(),0);
  const y=await p.locator('#tasks').evaluate(e=>e.scrollTop);
  await p.waitForTimeout(280);
  assert.equal(await p.locator('#tasks').evaluate(e=>e.scrollTop),y);
  await p.mouse.up();await clean(p);await ready(p);
  assert.equal(await count(p),74);assert.equal((await stored(p)).events.filter(e=>e.op==='hide'&&e.target===id).length,1);
  assert.deepEqual(errors,[]);
});

test('#132 save failure retains local hide for retry without claiming persisted state or XP',async t=>{
  const {p,add,errors}=await fixture(t);
  await add('架空の保存失敗');const id=await task(p,'架空の保存失敗').getAttribute('data-item-id'),before=await stored(p),xp=await p.evaluate(()=>readCommittedGrowth().totalXP);
  await p.evaluate(()=>{
    const write=PaletteStore.write;
    PaletteStore.write=async(...args)=>{PaletteStore.write=write;throw new DOMException('quota','QuotaExceededError');};
  });
  await hide(p,task(p,'架空の保存失敗'));
  await p.getByText('未保存・対処',{exact:true}).waitFor();
  assert.equal(await count(p),0);assert.match(await target(p).textContent(),/1件/);
  assert.deepEqual(await stored(p),before);assert.equal(await p.evaluate(()=>readCommittedGrowth().totalXP),xp);
  await p.locator('#storage').click();await p.locator('#store-retry').click();
  await p.waitForFunction(()=>document.querySelector('#store-retry')?.hidden);await close(p);await ready(p);
  const saved=await stored(p);assert.equal(saved.events.filter(e=>e.op==='hide'&&e.target===id).length,1);
  assert.equal(await p.evaluate(()=>readCommittedGrowth().totalXP),xp);
  assert.deepEqual(errors,[]);
});

test('#132 mask and passive day redraw invalidate stale drag gestures; peer CAS protects committed generation',async t=>{
  const {p,ctx,add,errors}=await fixture(t);
  await add('架空A');await add('架空B');
  const row=task(p,'架空A');
  async function syntheticDrag(){
    const transfer=await p.evaluateHandle(()=>new DataTransfer());
    await row.locator('.task-grip').dispatchEvent('dragstart',{dataTransfer:transfer});
    await target(p).dispatchEvent('dragover',{dataTransfer:transfer});
    await waitOver(p);return transfer;
  }
  let transfer=await syntheticDrag();
  await p.locator('#hide-screen').evaluate(e=>e.click());await clean(p);
  await target(p).dispatchEvent('drop',{dataTransfer:transfer});
  await p.getByRole('button',{name:'目隠しを解除',exact:true}).click();await transfer.dispose();
  assert.equal(await count(p),2);
  transfer=await syntheticDrag();
  const held=await row.elementHandle();
  await p.clock.setFixedTime(new Date('2026-12-29T00:00:00+09:00'));await p.evaluate(()=>window.dispatchEvent(new Event('pageshow')));await ready(p);await clean(p);
  assert.equal(await held.evaluate(e=>e.isConnected),true,'keep the old native source until the invalidated gesture ends');
  await target(p).dispatchEvent('drop',{dataTransfer:transfer});await transfer.dispose();await ready(p);assert.equal(await count(p),2);
  const peer=await ctx.newPage();peer.on('pageerror',e=>errors.push(String(e)));await peer.clock.setFixedTime(new Date('2026-12-29T00:00:00+09:00'));await peer.goto(ROOT);await ready(peer);
  if(await peer.locator('#welcome-start').isVisible())await peer.locator('#welcome-start').click();
  await p.bringToFront();
  await start(p,row);await waitReady(p);await over(p,target(p));await waitOver(p);
  await peer.getByRole('checkbox',{name:'架空Bを完了',exact:true}).evaluate(e=>e.click());await ready(peer);
  assert.equal(await count(p),2,'peer refresh stays deferred during the held drag');
  await p.mouse.up();await clean(p);
  await p.getByText('未保存・対処',{exact:true}).waitFor();
  const committed=await stored(peer);
  assert.equal(committed.events.filter(e=>e.op==='complete').length,1);
  assert.equal(committed.events.filter(e=>e.op==='hide').length,0,'stale drop must not overwrite peer commit');
  assert.deepEqual(errors,[]);
});

test('#132 touch/keyboard edit-dialog alternative remains available in a narrow viewport',async t=>{
  const {p,add,errors}=await fixture(t,{viewport:{width:375,height:812},hasTouch:true,reducedMotion:'reduce'});
  await add('架空の代替操作');
  await task(p,'架空の代替操作').locator('.name').tap();
  await p.getByRole('button',{name:'今日はしない',exact:true}).tap();await ready(p);
  assert.equal(await count(p),0);assert.match(await target(p).textContent(),/1件/);
  await target(p).focus();await p.keyboard.press('Enter');
  const restore=p.getByRole('button',{name:'今日に戻す',exact:true});
  await restore.focus();await p.keyboard.press('Enter');await ready(p);
  assert.equal(await task(p,'架空の代替操作').count(),1);
  assert.deepEqual(errors,[]);
});

test('#132 duplicate names hide exactly the dragged ID and restore manually without changing order',async t=>{
  const {p,add,errors}=await fixture(t);
  await add('同名');await add('同名');
  const ids=await p.locator('#tasks .entry').evaluateAll(es=>es.map(e=>e.dataset.itemId));
  assert.notEqual(ids[0],ids[1]);
  await target(p).click();
  assert.equal(await target(p).getAttribute('aria-expanded'),'true');
  await hide(p,p.locator('#tasks [data-item-id="'+ids[1]+'"]'));await ready(p);
  assert.deepEqual(await p.locator('#tasks .entry').evaluateAll(es=>es.map(e=>e.dataset.itemId)),[ids[0]]);
  const s=await stored(p);assert.deepEqual(s.events.filter(e=>e.op==='hide').map(e=>e.target),[ids[1]]);
  assert.equal(await target(p).getAttribute('aria-expanded'),'true');
  assert.equal(await p.locator('#hidden-tasks .hidden-task').getAttribute('data-item-id'),ids[1]);
  await p.getByRole('button',{name:'今日に戻す',exact:true}).click();await ready(p);
  assert.deepEqual(await p.locator('#tasks .entry').evaluateAll(es=>es.map(e=>e.dataset.itemId)),ids);
  assert.deepEqual((await stored(p)).events.filter(e=>e.op==='return').map(e=>e.target),[ids[1]]);
  assert.deepEqual(errors,[]);
});

test('#132 an invalidated date-crossing drag releases the paused level-up notice when the gesture ends',async t=>{
  const {p,add,errors}=await fixture(t);
  for(let i=0;i<8;i++)await add('架空の成長 '+i);
  const notice=p.locator('.level-notice');
  await notice.waitFor({state:'visible'});
  const transfer=await p.evaluateHandle(()=>new DataTransfer());
  const source=p.locator('#tasks .entry').first().locator('.task-grip');
  const held=await source.elementHandle();
  await source.dispatchEvent('dragstart',{dataTransfer:transfer});
  await waitReady(p);
  await p.waitForFunction(()=>document.querySelector('.level-notice')?.hidden);
  await p.clock.setFixedTime(new Date('2026-12-29T00:00:00+09:00'));
  await p.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
  await ready(p);await clean(p);
  assert.equal(await held.evaluate(e=>e.isConnected),true);
  assert.equal(await notice.isHidden(),true);
  await target(p).dispatchEvent('drop',{dataTransfer:transfer});await transfer.dispose();
  await notice.waitFor({state:'visible'});
  assert.deepEqual(errors,[]);
});

test('#132 failed generation read after an invalidated drag redraws the protected local day',async t=>{
  const {p,ctx,add,errors}=await fixture(t);
  await add('架空の翌日復帰');await add('架空のドラッグ元');
  await task(p,'架空の翌日復帰').locator('.name').click();
  await p.getByRole('button',{name:'今日はしない',exact:true}).click();await ready(p);
  assert.equal(await count(p),1);
  const peer=await ctx.newPage();peer.on('pageerror',e=>errors.push(String(e)));
  await peer.clock.setFixedTime(new Date('2026-12-28T10:00:00+09:00'));await peer.goto(ROOT);await ready(peer);
  if(await peer.locator('#welcome-start').isVisible())await peer.locator('#welcome-start').click();
  await p.bringToFront();
  const transfer=await p.evaluateHandle(()=>new DataTransfer());
  await task(p,'架空のドラッグ元').locator('.task-grip').dispatchEvent('dragstart',{dataTransfer:transfer});
  await waitReady(p);
  await p.evaluate(()=>{
    const write=PaletteStore.write;
    PaletteStore.write=async(...args)=>{
      PaletteStore.write=write;
      await new Promise(resolve=>{window.releaseDayWrite=resolve;});
      return write(...args);
    };
  });
  const tomorrow=new Date('2026-12-29T00:00:10+09:00');
  await p.clock.setFixedTime(tomorrow);await p.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
  await p.waitForFunction(()=>window.releaseDayWrite);await clean(p);
  assert.equal(await count(p),1,'redraw must be postponed while the invalidated drag remains connected');
  await peer.clock.setFixedTime(tomorrow);await peer.evaluate(()=>window.dispatchEvent(new Event('pageshow')));await ready(peer);
  await p.evaluate(()=>{
    const read=PaletteStore.read;
    PaletteStore.read=async(...args)=>{PaletteStore.read=read;throw Error('架空の再読込失敗');};
    window.releaseDayWrite();
  });
  await p.getByText('更新確認中…',{exact:true}).waitFor();
  await p.evaluate(()=>document.dispatchEvent(new DragEvent('dragend')));await transfer.dispose();
  await p.getByText('未保存・対処',{exact:true}).waitFor();
  assert.equal(await p.locator('main').evaluate(e=>e.inert),false);
  assert.equal(await count(p),2,'failed read must still redraw the protected local next-day state');
  assert.match(await target(p).textContent(),/0件/);
  const winner=await stored(peer);assert.equal(winner.events.filter(e=>e.op==='return').length,1);
  assert.deepEqual(errors,[]);
});

test('#132 drop focuses the visible hidden-list button without scrolling when the add input is off-screen',async t=>{
  const {p,add,errors}=await fixture(t,{viewport:{width:600,height:360},reducedMotion:'reduce'});
  for(let i=0;i<6;i++) await add('架空の縦積み '+i);
  await target(p).scrollIntoViewIfNeeded();
  const scrollBefore=await p.evaluate(()=>window.scrollY);
  const inputOffscreen=await p.locator('#add input').evaluate(el=>{
    const r=el.getBoundingClientRect();
    return r.top<0 || r.bottom>window.innerHeight;
  });
  assert.equal(inputOffscreen,true,'add input is scrolled out of the short viewport');
  const row=p.locator('#tasks .entry').last();
  const transfer=await p.evaluateHandle(()=>new DataTransfer());
  await row.locator('.task-grip').dispatchEvent('dragstart',{dataTransfer:transfer});
  await waitReady(p);
  await target(p).dispatchEvent('dragover',{dataTransfer:transfer});
  await waitOver(p);
  await target(p).dispatchEvent('drop',{dataTransfer:transfer});
  await p.evaluate(()=>document.dispatchEvent(new DragEvent('dragend')));
  await transfer.dispose();
  await clean(p);await ready(p);
  assert.equal(await count(p),5);
  assert.match(await target(p).textContent(),/1件/);
  assert.equal(await p.evaluate(()=>document.activeElement===document.querySelector('#hidden-list')),true,'visible drop destination receives focus');
  assert.equal(await p.evaluate(()=>window.scrollY),scrollBefore,'page scroll position stays put');
  assert.deepEqual(errors,[]);
});
