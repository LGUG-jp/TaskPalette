// #125. Separate real pages share only the application's own browser profile.
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {launchClockedProfile,closeForRestart}=require('./helpers/clocked-profile.cjs');
const file=pathToFileURL(path.resolve('index.html')).href;
const button=(p,name)=>p.getByRole('button',{name,exact:true});
const hide=p=>button(p,'全体を隠す').click();
const release=p=>button(p,'目隠しを解除').click();
const ready=p=>p.waitForFunction(()=>document.querySelector('#storage').textContent==='セーブ・ロード');
const record=p=>p.evaluate(async()=>{
  const db=await PaletteStore.open();
  try {return await PaletteStore.read(db);} finally {db.close();}
});

async function profile(t,restrictions) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'palette-screen-'));
  let context;
  const errors=[];
  t.after(async()=>{
    await context?.close();
    await fs.rm(dir,{recursive:true,force:true});
    assert.deepEqual(errors,[]);
  });
  async function launch(){
    if(context) await closeForRestart(context);
    context=await launchClockedProfile(dir,{
      executablePath:process.env.CHROMIUM_PATH||undefined,args:['--no-sandbox','--disable-dev-shm-usage'],
      viewport:{width:1440,height:900},locale:'ja-JP',timezoneId:'Asia/Tokyo'
    });
    if(restrictions) await context.addInitScript(restrictions);
  }
  await launch();
  async function open(url=file,masked=false){
    const p=await context.newPage();
    p.setDefaultTimeout(6000);
    p.on('pageerror',e=>errors.push(e.message));
    await p.clock.setFixedTime(new Date('2026-12-28T10:00:00+09:00'));
    if(masked) await p.addInitScript(()=>{
      // Catch even a single unmasked frame preceding IndexedDB or the final dialog.
      window.exposed=false;
      const check=()=>{
        if([...document.querySelectorAll('body > header,main,dialog[open]:not(#screen-mask)')]
          .some(el=>el.checkVisibility({visibilityProperty:true}))) window.exposed=true;
        requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    });
    await p.goto(url);await ready(p);
    if(!masked && await p.locator('#welcome-start').isVisible()) await p.locator('#welcome-start').click();
    return p;
  }
  return {open,launch};
}

async function assertMasked(p){
  await button(p,'目隠しを解除').waitFor();
  assert.equal(await p.locator('main').isVisible(),false);
  assert.equal(await p.locator('body > header').isVisible(),false);
  assert.equal(await p.locator('dialog[open]:not(#screen-mask):visible,.level-notice:visible,.badge-toast:visible').count(),0);
  assert.ok(await p.evaluate(()=>{
    const mask=document.querySelector('#screen-mask');
    return mask.matches(':modal') && mask.contains(document.activeElement) &&
      [[0,0],[innerWidth-1,innerHeight-1],[innerWidth/2,innerHeight/2]].every(([x,y])=>
        mask.contains(document.elementFromPoint(x,y)));
  }));
  assert.doesNotMatch(await p.locator('body').ariaSnapshot(),/架空|タスク名|ルーチン|今日の一言/);
}

test('同じ保存先の編集中タブも隠し、解除はタブごと。入力・選択範囲と予定だけの目隠しを保持',async t=>{
  const {open}=await profile(t);
  const a=await open();
  const entry=a.locator('#add input');
  await entry.fill('架空の会議資料');await entry.press('Enter');
  await a.locator('.note textarea').fill('架空の付箋');
  await a.locator('#privacy').click();await ready(a);
  await entry.fill('架空の書きかけ');
  const b=await open();
  await b.locator('#tasks .name').click();
  const field=b.locator('.task-editor textarea');
  await field.fill('架空の未保存メモ');
  await field.evaluate(el=>el.setSelectionRange(2,5));
  const previous=await record(a);
  const check=await a.locator('#tasks .entry input').boundingBox();
  assert.equal(await button(a,'全体を隠す').count(),1);
  await hide(a);
  await assertMasked(a);await assertMasked(b);
  await a.mouse.click(check.x+check.width/2,check.y+check.height/2);
  assert.equal(await a.locator('output').textContent(),'0');
  // A key destined for an editor must not immediately reveal the other tab.
  for(const key of ['Escape','Escape','Enter','Space','ArrowDown','a']) await b.keyboard.press(key);
  await b.mouse.click(8,8);
  await assertMasked(b);
  await release(b);
  assert.equal(await field.inputValue(),'架空の未保存メモ');
  assert.deepEqual(await field.evaluate(el=>[el===document.activeElement,el.selectionStart,el.selectionEnd]),[true,2,5]);
  await assertMasked(a);
  await release(a);
  assert.equal(await entry.inputValue(),'架空の書きかけ');
  assert.equal(await a.locator('.note textarea').inputValue(),'架空の付箋');
  assert.equal(await a.locator('#privacy span').innerText(),'表示する');
  assert.deepEqual(await record(a),previous,'display toggle must not write the saved document');
  await hide(b); // The editor itself must offer the command while the header is inert.
  await assertMasked(a);await assertMasked(b);
  await release(a);
  await assertMasked(b);
  await b.keyboard.press('Tab');
  assert.ok(await button(b,'目隠しを解除').evaluate(el=>el===document.activeElement));
  await b.keyboard.press('Enter');
  assert.equal(await field.inputValue(),'架空の未保存メモ');
  assert.deepEqual(await field.evaluate(el=>[el.selectionStart,el.selectionEnd]),[2,5]);
  await b.locator('.task-save').click();await ready(b);
  assert.equal(JSON.parse((await record(b)).json).items[0].note,'架空の未保存メモ');
});

test('再読込とブラウザー再起動の最初の描画から隠す。別タブの解除後も再読込で露出しない',async t=>{
  const {open,launch}=await profile(t);
  let p=await open();
  await p.locator('.note textarea').fill('架空の再起動テスト');await ready(p);
  await hide(p);
  await launch();
  p=await open(file,true);
  await assertMasked(p);
  assert.equal(await p.evaluate(()=>window.exposed),false);
  const other=await open(file,true);
  await release(other);
  await p.reload();await ready(p);await assertMasked(p);
  assert.equal(await p.evaluate(()=>window.exposed),false);
  await release(p);
  assert.equal(await p.locator('.note textarea').inputValue(),'架空の再起動テスト');
  await p.reload();await ready(p);
  assert.ok(await p.locator('main').isVisible());
});

test('保存を拒否されても通知できれば別タブも隠し、維持できない条件を伝える',async t=>{
  const {open}=await profile(t,()=>{
    for(const name of ['localStorage','sessionStorage']) Object.defineProperty(window,name,{
      get(){throw new DOMException('blocked','SecurityError');}
    });
  });
  const a=await open(),b=await open();
  await hide(a);await assertMasked(a);await assertMasked(b);
  assert.match(await a.locator('#screen-mask').innerText(),/再読み込み|再起動/);
  await release(a);await assertMasked(b);
});

test('保存とタブ通知がともに使えなくても操作タブを隠し、別タブの確認を案内',async t=>{
  const {open}=await profile(t,()=>{
    Storage.prototype.setItem=()=>{throw new DOMException('full','QuotaExceededError');};
    window.BroadcastChannel=undefined;
  });
  const p=await open();
  await hide(p);await assertMasked(p);
  assert.match(await p.locator('#screen-mask').innerText(),/別タブ|ほかのタブ/);
  await release(p);
  assert.ok(await p.locator('main').isVisible());
});

test('ブラウザーを終了するまで共有中のタブが残っていた場合は再起動後も隠す',async t=>{
  const {open,launch}=await profile(t);
  const a=await open(), b=await open();
  await hide(a);await assertMasked(b);
  await release(b);
  await assertMasked(a);
  assert.ok(await b.locator('main').isVisible());
  await launch();
  await assertMasked(await open(file,true));
});

async function serveApp(t){
  const allowed=new Set(require('../../scripts/package-inputs.json'));
  const server=require('node:http').createServer(async(req,res)=>{
    const file=req.url.replace(/^\/(?:TP|tp|other)\//,'')||'index.html';
    if(!allowed.has(file)) return res.writeHead(404).end();
    const types={'.js':'text/javascript','.html':'text/html','.css':'text/css','.png':'image/png','.webp':'image/webp'};
    res.writeHead(200,{'Content-Type':types[path.extname(file)]||'image/x-icon'});
    res.end(await fs.readFile(file));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  return 'http://127.0.0.1:'+server.address().port;
}

for(const hideAgain of [false,true]){
  test('再読込中に別タブで解除してもブラウザー再起動後に目隠しが続く'+(hideAgain?'（新しい目隠しを優先）':''),async t=>{
    const {open,launch}=await profile(t);
    const url=(await serveApp(t))+'/TP/';
    const peer=await open(url);
    await peer.locator('.note textarea').fill('架空の共有メモ');await ready(peer);
    await hide(peer);
    const shared=await open(url,true);
    await assertMasked(shared);
    const token=p=>p.evaluate(()=>sessionStorage.getItem('TaskPalette-screen-mask:'+PaletteStore.scope()));
    const original=await token(shared);
    assert.ok(original);

    // Hold the new document before it can listen for the peer's storage event.
    const gate=Promise.withResolvers();
    await shared.route('**/js/screen-mask.js',async route=>{
      await gate.promise;await route.continue();
    },{times:1});
    let expected=original;
    try{
      await shared.reload({waitUntil:'commit'});
      await shared.waitForFunction(()=>document.body?.hidden && typeof PaletteStore!=='undefined');
      await release(peer);
      if(hideAgain){
        await hide(peer);
        expected=await token(peer);
        assert.ok(expected && expected!==original);
      }
    }finally{gate.resolve();}
    await shared.waitForLoadState();await ready(shared);
    await assertMasked(shared);
    assert.equal(await shared.locator('#mask-warning').textContent(),'');
    assert.equal(await shared.evaluate(()=>window.exposed),false);
    assert.equal(await token(shared),expected);
    assert.equal(await peer.locator('main').isVisible(),!hideAgain);

    await launch();
    const restarted=await open(url,true);
    assert.equal(await token(restarted),expected,'restart must recover the same request without sessionStorage');
    await assertMasked(restarted);
    assert.equal(await restarted.evaluate(()=>window.exposed),false);
    await release(restarted);
    assert.equal(await restarted.locator('.note textarea').inputValue(),'架空の共有メモ');
    await launch();
    const visible=await open(url);
    assert.ok(await visible.locator('main').isVisible());
  });
}

test('通知用チャンネルが使えなくても同じ配布先だけに伝え、後から届く完了演出を覆う',async t=>{
  const {open}=await profile(t,()=>{ window.BroadcastChannel=undefined; });
  const url=await serveApp(t);
  const a=await open(url+'/TP/');
  await a.locator('#add input').fill('架空の通知');
  await a.locator('#add input').press('Enter');await ready(a);
  const b=await open(url+'/tp/index.html'), other=await open(url+'/other/');
  await b.locator('#growth-open').click();
  await a.evaluate(()=>{
    // Delay only the acknowledgement. When it arrives the real completion
    // callback can run while the dashboard is already covered.
    const write=PaletteStore.write;
    PaletteStore.write=async(...args)=>{
      PaletteStore.write=write;
      const result=await write(...args);
      await new Promise(resolve=>window.finishSave=resolve);
      return result;
    };
    Math.random=()=>.005;
  });
  await a.locator('#tasks input').click();await a.waitForFunction(()=>!!window.finishSave);
  await hide(a);await assertMasked(b);
  assert.match(await a.locator('#screen-mask').innerText(),/通知/);
  await a.evaluate(()=>window.finishSave());await ready(a);
  await assertMasked(a);
  assert.ok(await other.locator('main').isVisible());
  assert.equal(await a.locator('.completion-ghost:visible').count(),0);
  await release(b);
  assert.ok(await b.locator('.growth-journal').isVisible());
  await release(a);
  await a.locator('.level-notice').waitFor();
  assert.equal(await a.locator('output').innerText(),'1');
});
