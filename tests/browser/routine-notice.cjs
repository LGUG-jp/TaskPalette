// Registration feedback is exercised through the real routine editor and store.
'use strict';
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const path=require('node:path');
const {chromium}=require('playwright');
const ROOT=pathToFileURL(path.resolve(__dirname,'../../index.html')).href;
let browser;
before(async()=>{browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,
  args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']});});
after(async()=>{await browser?.close();});
async function fixture(t,{reducedMotion='no-preference',width=1920,height=900}={}){
  const ctx=await browser.newContext({viewport:{width,height},locale:'ja-JP',timezoneId:'Asia/Tokyo',offline:true,reducedMotion});
  t.after(()=>ctx.close());
  const p=await ctx.newPage(),errors=[];
  p.on('pageerror',e=>errors.push(String(e)));
  p.setDefaultTimeout(8000);
  await p.clock.setFixedTime(new Date('2026-12-27T10:00:00+09:00')); // Sunday
  await p.goto(ROOT);
  const ready=()=>p.waitForFunction(()=>!document.querySelector('main').inert&&document.querySelector('#storage').textContent==='セーブ・ロード');
  await ready();
  if(await p.locator('#welcome-start').isVisible())await p.locator('#welcome-start').click();
  const open=()=>p.locator('#new-routine').click();
  const modal=p.locator('dialog[open]').first();
  const field=name=>modal.getByLabel(name,{exact:true});
  const button=name=>modal.getByRole('button',{name,exact:true});
  const toast=p.locator('.routine-registration-toast');
  const text=()=>toast.textContent();
  const registered=()=>p.waitForFunction(()=>document.querySelector('.routine-registration-toast')?.textContent.startsWith('ルーチンを'));
  const empty=()=>p.waitForFunction(()=>document.querySelector('.routine-registration-toast')?.textContent==='');
  const add=async(name,{cycle='daily',when='09:00',weekday='月'}={})=>{
    await open();await field('ルーチン名').fill(name);await field('周期').selectOption(cycle);
    if(cycle==='daily')await field('出現時刻').fill(when);
    else if(cycle==='weekly')await field(weekday).check();
    await button('このルーチンを追加').click();
  };
  return {p,ctx,open,modal,field,button,toast,text,registered,empty,add,ready,errors};
}
test('#131 saved weekly registration: waiting date, position, accessibility, focus, auto dismissal',async t=>{
  const {p,toast,text,registered,empty,add,ready,errors}=await fixture(t,{reducedMotion:'reduce'});
  const panels=()=>p.locator('main .panel').evaluateAll(es=>es.map(e=>[e.offsetLeft,e.offsetTop,e.offsetWidth,e.offsetHeight]));
  const before=await panels();
  assert.equal(await p.locator('#waiting').getAttribute('aria-expanded'),'false');
  await add('架空の月曜',{cycle:'weekly'});await ready();await registered();
  assert.equal(await text(),'ルーチンを登録しました（待機中・次回 2026/12/28 00:00）');
  assert.deepEqual(await panels(),before);
  assert.equal(await p.locator('#routines .entry').count(),0);
  assert.match(await p.locator('#waiting').textContent(),/待機中 1件/);
  assert.equal(await p.locator('#waiting').getAttribute('aria-expanded'),'false');
  assert.equal(await p.evaluate(()=>document.activeElement.id),'new-routine');
  assert.deepEqual(await toast.evaluate(e=>{
    const s=getComputedStyle(e),r=e.getBoundingClientRect();
    return [e.getAttribute('role'),e.getAttribute('aria-live'),e.getAttribute('aria-atomic'),
      s.position,s.pointerEvents,s.animationName,Math.abs((r.left+r.right)/2-innerWidth/2)<2,r.top<50];
  }),['status','polite','true','fixed','none','none',true,true]);
  await empty();assert.deepEqual(errors,[]);
});
test('#131 expanded waiting list stays expanded; edit/close/reload never replay registration',async t=>{
  const {p,toast,text,registered,empty,add,ready,button,field,errors}=await fixture(t);
  await p.locator('#waiting').click();
  await add('架空の午後',{when:'13:30'});await ready();await registered();
  assert.match(await text(),/待機中・次回 2026\/12\/27 13:30/);
  assert.equal(await p.locator('#waiting').getAttribute('aria-expanded'),'true');
  await add('架空の即時');await ready();await registered();
  assert.equal(await text(),'ルーチンを登録しました');
  assert.equal(await toast.count(),1);
  assert.equal(await p.locator('#waiting').getAttribute('aria-expanded'),'true');
  assert.equal(await p.locator('#routines .name').textContent(),'架空の即時');
  // Opening an editor clears the previous confirmation immediately.
  await p.getByRole('button',{name:'架空の即時',exact:true}).click();await empty();
  await field('ルーチン名').fill('架空の編集済み');await button('保存').click();await ready();
  assert.equal(await text(),'');
  await p.reload();await ready();assert.equal(await text(),'');
  assert.equal(await p.locator('#routines .name').textContent(),'架空の編集済み');
  assert.deepEqual(errors,[]);
});
test('#131 save acknowledgement is required; failure and retry never show premature success',async t=>{
  const {p,text,add,ready,errors}=await fixture(t);
  const xp=await p.evaluate(()=>readCommittedGrowth().totalXP);
  await p.evaluate(()=>{
    const write=PaletteStore.write;
    PaletteStore.write=async(...args)=>{PaletteStore.write=write;throw new DOMException('quota','QuotaExceededError');};
  });
  await add('架空の保存失敗',{cycle:'weekly'});
  await p.getByText('未保存・対処',{exact:true}).waitFor();
  assert.equal(await text(),'');
  assert.equal(await p.evaluate(()=>readCommittedGrowth().totalXP),xp);
  // The existing storage dialogue owns the retry result.
  await p.locator('#storage').click();await p.locator('#store-retry').click();
  await p.waitForFunction(()=>document.querySelector('#store-retry')?.hidden);
  assert.equal(await text(),'');
  await p.locator('dialog[open] form[method=dialog] button').click();await ready();
  assert.equal(await text(),'');assert.match(await p.locator('#waiting').textContent(),/待機中 1件/);
  assert.deepEqual(errors,[]);
});
test('#131 no notice during delayed save under screen mask or another dialogue; no replay on reveal',async t=>{
  const {p,text,add,ready,registered,empty,errors}=await fixture(t,{width:375,height:812});
  await p.evaluate(()=>{
    const write=PaletteStore.write;
    PaletteStore.write=async(...args)=>{
      PaletteStore.write=write;const result=await write(...args);
      await new Promise(resolve=>{window.releaseRegistration=resolve;});return result;
    };
  });
  await add('架空の待機',{cycle:'weekly'});
  await p.waitForFunction(()=>window.releaseRegistration);
  assert.equal(await text(),'');
  await p.locator('#hide-screen').click();
  await p.evaluate(()=>window.releaseRegistration());await ready();
  assert.equal(await text(),'');
  await p.getByRole('button',{name:'目隠しを解除',exact:true}).click();
  assert.equal(await text(),'');
  // Existing notice is cleared on masking before it reaches its timer.
  await add('架空の即時');await ready();await registered();
  await p.locator('#hide-screen').click();await empty();
  await p.getByRole('button',{name:'目隠しを解除',exact:true}).click();assert.equal(await text(),'');
  await p.evaluate(()=>{
    const write=PaletteStore.write;
    PaletteStore.write=async(...args)=>{
      PaletteStore.write=write;const result=await write(...args);
      await new Promise(resolve=>{window.releaseDialogRegistration=resolve;});return result;
    };
  });
  await add('架空の別ダイアログ');
  await p.waitForFunction(()=>window.releaseDialogRegistration);
  await p.locator('#guide').click();
  await p.evaluate(()=>window.releaseDialogRegistration());await ready();
  assert.equal(await text(),'');
  await p.locator('dialog[open] form[method=dialog] button').click();
  assert.equal(await text(),'');assert.deepEqual(errors,[]);
});

test('#131 queued registrations coalesce; peer and JSON restoration do not replay receipts',async t=>{
  const {p,ctx,text,toast,add,ready,errors}=await fixture(t);
  const peer=await ctx.newPage();peer.on('pageerror',e=>errors.push(String(e)));
  await peer.clock.setFixedTime(new Date('2026-12-27T10:00:00+09:00'));
  await peer.goto(ROOT);await peer.waitForFunction(()=>!document.querySelector('main').inert&&document.querySelector('#storage').textContent==='セーブ・ロード');
  if(await peer.locator('#welcome-start').isVisible())await peer.locator('#welcome-start').click();
  await p.bringToFront();
  await p.evaluate(()=>{
    const write=PaletteStore.write;
    PaletteStore.write=async(...args)=>{
      PaletteStore.write=write;const result=await write(...args);
      await new Promise(resolve=>{window.releaseBatchRegistration=resolve;});return result;
    };
  });
  await add('架空A');
  await p.waitForFunction(()=>window.releaseBatchRegistration);
  await add('架空B',{when:'13:30'});
  await add('架空C');
  assert.equal(await text(),'');
  await p.evaluate(()=>window.releaseBatchRegistration());await ready();
  await p.waitForFunction(()=>document.querySelector('.routine-registration-toast').textContent.includes('2件登録しました'));
  assert.equal(await text(),'ルーチンを2件登録しました（やること1件・待機中1件・最短次回 2026/12/27 13:30）');
  assert.equal(await toast.count(),1);
  assert.equal(await p.evaluate(()=>readCommittedGrowth().totalXP),20); // initial visit and three routine registrations
  await peer.waitForFunction(()=>document.querySelectorAll('#routines .entry').length===2 && document.querySelector('#waiting').textContent.includes('1件'));
  assert.equal(await peer.locator('.routine-registration-toast').textContent(),'');
  const json=await p.evaluate(async()=>{
    const db=await PaletteStore.open();try{return (await PaletteStore.read(db)).json;}finally{db.close();}
  });
  await p.locator('#storage').click();
  await p.getByLabel('ロードするデータ(JSON)を選択').setInputFiles({name:'fixture.json',mimeType:'application/json',buffer:Buffer.from(json)});
  await p.getByRole('button',{name:'全件を置き換える',exact:true}).click();
  await p.getByText('復元しました。',{exact:true}).waitFor();
  await p.locator('dialog[open] form[method=dialog] button').click();await ready();
  assert.equal(await text(),'');assert.equal(await p.evaluate(()=>readCommittedGrowth().totalXP),20);
  assert.deepEqual(errors,[]);
});

test('#131 next date is evaluated at acknowledgement across a local midnight',async t=>{
  const {p,text,add,ready,registered,errors}=await fixture(t);
  await p.evaluate(()=>{
    const write=PaletteStore.write;
    PaletteStore.write=async(...args)=>{
      PaletteStore.write=write;const result=await write(...args);
      await new Promise(resolve=>{window.releaseMidnightRegistration=resolve;});return result;
    };
  });
  await add('架空の月曜',{cycle:'weekly'});
  await p.waitForFunction(()=>window.releaseMidnightRegistration);
  assert.equal(await text(),'');
  await p.clock.setFixedTime(new Date('2026-12-28T00:00:00+09:00'));
  await p.evaluate(()=>{window.dispatchEvent(new Event('pageshow'));window.releaseMidnightRegistration();});
  await ready();await registered();
  assert.equal(await text(),'ルーチンを登録しました');
  assert.equal(await p.locator('#routines .name').textContent(),'架空の月曜');
  assert.deepEqual(errors,[]);
});
