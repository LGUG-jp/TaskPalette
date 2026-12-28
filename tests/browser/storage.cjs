'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

// Optional QA only: run from the repo root. CHROMIUM_PATH can point to
// a local Edge/Chrome/Chromium binary. OpenSSL is required for the HTTPS fixture.
assert(existsSync('js/personal.js'));
const rootDir = process.cwd();
const root = pathToFileURL(path.join(rootDir, 'index.html')).href;
const exe = process.env.CHROMIUM_PATH || undefined;
const loopback = '127.0.0.1';
const prefix = '/TaskPalette/';
const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

async function serveApp(req, res) {
  // Serve only the static app under the same subdirectory used in the old QA.
  // In particular, the development dependencies and .git are not served.
  let body;
  let filename;
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (!pathname.startsWith(prefix)) throw new Error('Not found');
    const relative = pathname.slice(prefix.length) || 'index.html';
    if (!/^(?:index\.html|(?:js|css|assets)\/[^\\]+)$/.test(relative)) {
      throw new Error('Not found');
    }
    if (relative.split('/').some(part => !part || part === '.' || part === '..')) {
      throw new Error('Not found');
    }
    filename = path.resolve(rootDir, relative);
    if (!filename.startsWith(rootDir + path.sep)) throw new Error('Not found');
    body = await fs.readFile(filename);
  } catch {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {
    'Content-Type': mimeTypes[path.extname(filename)] || 'application/octet-stream',
    'Content-Length': body.length,
  }).end(req.method === 'HEAD' ? undefined : body);
}

function start(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, loopback, () => {
      server.removeListener('error', reject);
      resolve(server.address().port);
    });
  });
}

async function stop(server) {
  if (server?.listening) {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    });
  }
}

async function stable(p) {
  await p.waitForFunction(
    "!document.querySelector('main').inert && document.querySelector('#storage').textContent==='セーブ・ロード'",
  );
}

async function load(p, obj) {
  await p.locator('#storage').click();
  await p.locator('input[type=file]').setInputFiles({
    name: 'sample.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(obj), 'utf8'),
  });
}

async function closeDialog(p) {
  await p.locator('dialog form[method=dialog] button').click();
}

async function assertOperationLocked(p) {
  const close = p.locator('dialog form[method=dialog] button');
  assert.equal(await close.isDisabled(), true, 'explicit close is disabled while writing');
  assert.equal(await p.evaluate(() => ['main', 'header'].every(name => document.querySelector(name).inert)), true,
    'background controls remain inert even if the browser closes the modal');
  await close.evaluate(button=>button.click());
  assert.equal(await p.locator('dialog[open]').count(),1,'disabled close button must do nothing');
  for (let attempt = 0; attempt < 3; attempt++) {
    await p.keyboard.press('Escape');
    await p.waitForFunction(() => document.querySelector('dialog').open);
    assert.equal(await p.evaluate(() => ['main', 'header'].every(name => document.querySelector(name).inert)), true);
  }
  // Simulate the native-dismissal fallback independently of Escape prevention.
  await p.evaluate(()=>{
    document.querySelector('dialog').close();
    if(!['main','header'].every(name=>document.querySelector(name).inert)) throw Error('background unlocked during native dismissal');
  });
  await p.waitForFunction(()=>document.querySelector('dialog').open);
  assert.equal(await close.isDisabled(),true);
}

async function download(p, label = 'セーブデータ(JSON)を保存') {
  const [file] = await Promise.all([
    p.waitForEvent('download'),
    p.getByText(label, { exact: true }).click(),
  ]);
  return fs.readFile(await file.path(), 'utf8');
}

const readBackup = async (p) => JSON.parse(await download(p));

async function restore(p) {
  await p.getByText('全件を置き換える', { exact: true }).click();
  await p.getByText('復元しました。', { exact: true }).waitFor();
  await closeDialog(p);
}

// Use the actual storage UI, with only the byte thresholds scaled down in
// an isolated HTTP response. No production test controls or real user data.
async function capacityRoundTrip(url, errors) {
  const source = await fs.readFile(path.join(rootDir,'js/data.js'),'utf8');
  const scaled = source.replace('const maxBytes = 32 * 1024 * 1024;', 'const maxBytes = 16 * 1024;')
    .replace('const maxRestoreHeadroom = 64 * 1024;', 'const maxRestoreHeadroom = 4 * 1024;');
  assert.notEqual(scaled, source);
  const browser = await chromium.launch({
    executablePath: exe, args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu'],
  });
  try {
    async function isolated(day) {
      const context = await browser.newContext({acceptDownloads:true});
      const p = await context.newPage();
      p.setDefaultTimeout(6000);
      p.on('pageerror', e=>errors.push(String(e)));
      await p.clock.setFixedTime(day+'T12:00:00');
      await p.route('**/js/data.js', route=>route.fulfill({
        status:200, contentType:'text/javascript; charset=utf-8', body:scaled,
      }));
      await p.goto(url);
      await p.waitForFunction("!document.querySelector('main').inert");
      if(await p.locator('#welcome-dialog').count()) await p.locator('#welcome-start').click();
      await stable(p);
      assert.equal(await p.evaluate(()=>PaletteData.maxSaveBytes),12*1024);
      return p;
    }
    const a = await isolated('2026-12-21');
    const initialStorageBox=await a.locator('#storage').boundingBox();
    const earlier = await a.evaluate(()=>{
      const D=PaletteData, d=D.empty();
      d.note='x'.repeat(D.capacityWarningBytes-D.byteLength(JSON.stringify(d)));
      return d;
    });
    await load(a, earlier);
    await restore(a);
    await stable(a);
    assert.equal(await a.locator('#storage').getAttribute('data-capacity-warning'),'');
    assert.deepEqual(await a.locator('#storage').boundingBox(),initialStorageBox,'capacity indicator must not move or resize header controls');
    assert.match(await a.locator('#storage').getAttribute('aria-description'),/保存容量上限/);
    const originalViewport=a.viewportSize();
    for (const [width,height] of [[1920,1080],[1280,720],[320,720],[390,844]]) {
      await a.setViewportSize({width,height});
      assert.equal(await a.getByRole('button',{name:'セーブ・ロード',exact:true}).count(),1);
      assert.equal(await a.locator('#storage').innerText(),'セーブ・ロード');
      const geometry=await a.evaluate(()=>{
        const header=document.querySelector('header'), storage=document.querySelector('#storage');
        const snap=()=>({headerWidth:header.scrollWidth,documentWidth:document.documentElement.scrollWidth,
          rects:[header,...header.children,...document.querySelectorAll('main .panel')].map(el=>{
            const r=el.getBoundingClientRect();return [r.x,r.y,r.width,r.height];
          })});
        const warning=snap();
        storage.removeAttribute('data-capacity-warning');
        try{return {warning,normal:snap()};}finally{storage.setAttribute('data-capacity-warning','');}
      });
      assert.deepEqual(geometry.warning,geometry.normal,'warning layout at '+width+'x'+height);
    }
    await a.setViewportSize(originalViewport);
    await a.locator('#storage').click();
    await a.getByText(/容量上限の80%以上/).waitFor();
    await a.getByText(/通常編集で増やせる残量/).waitFor();
    await closeDialog(a);
    const fixture = await a.evaluate(()=>{
      const D=PaletteData, prior=new Date('2026-12-20T12:00:00');
      const d=D.empty();
      D.visit(d,prior);
      D.create(d,'task','架空のタスク',prior);
      d.settings.theme='piyochiku';
      d.note='架空のメモ';
      d.note+='x'.repeat(D.maxSaveBytes-D.byteLength(JSON.stringify(d)));
      return d;
    });
    await load(a,fixture);
    await restore(a);
    await stable(a);
    const first = await a.evaluate(async()=>{
      const db=await PaletteStore.open();
      try {return (await PaletteStore.read(db)).json;} finally {db.close();}
    });
    assert.ok(Buffer.byteLength(first)>12*1024);
    await a.clock.setFixedTime('2026-12-22T12:00:00');
    await a.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await stable(a); // passive growth after a successful near-limit restore
    await a.locator('#storage').click();
    await a.getByText(/容量上限が近づいています/).waitFor();
    const backup = await readBackup(a);
    assert.equal(backup.note,fixture.note);
    assert.equal(backup.settings.theme,'piyochiku');
    assert.deepEqual(backup.items,fixture.items);
    assert.equal(backup.events.filter(e=>e.op==='visit').length,3);
    await closeDialog(a);
    await a.reload();
    await stable(a);

    const b=await isolated('2026-12-23');
    await load(b,backup);
    await restore(b);
    await stable(b);
    await b.locator('#storage').click();
    const migrated=await readBackup(b);
    assert.equal(migrated.note,fixture.note);
    assert.equal(migrated.events.filter(e=>e.op==='visit').length,4);
    assert.deepEqual(migrated.items,fixture.items);
    await closeDialog(b);

    // A daily update queued while a shrinking user write is in flight is
    // passive once that original revision commits; it can use the reserve.
    await b.evaluate(()=>{
      const write=PaletteStore.write;
      PaletteStore.write=async (...args)=>{
        PaletteStore.write=write;
        await new Promise(resolve=>{window.releaseCapacityWrite=resolve;});
        return write(...args);
      };
    });
    const shorter=fixture.note.slice(0,-128);
    await b.locator('.note textarea').fill(shorter);
    await b.waitForFunction(()=>typeof window.releaseCapacityWrite==='function');
    await b.clock.setFixedTime('2026-12-24T12:00:00');
    await b.evaluate(()=>{document.dispatchEvent(new Event('visibilitychange'));window.releaseCapacityWrite();});
    await stable(b);
    await b.locator('#storage').click();
    assert.equal((await readBackup(b)).events.filter(e=>e.op==='visit').length,5);
    await closeDialog(b);

    // A legitimately large existing backup may parse, but the next day's
    // required normalization can exceed the hard limit. Keep the old document.
    const atLimit=structuredClone(backup);
    atLimit.note+='x'.repeat(16*1024-Buffer.byteLength(JSON.stringify(atLimit)));
    await load(b,atLimit);
    await b.getByText('全件を置き換える',{exact:true}).click();
    await b.getByText('復元しませんでした。 保存データの上限を超えています。',{exact:true}).waitFor();
    await closeDialog(b);
    assert.equal(await b.locator('.note textarea').inputValue(),shorter);
    await b.reload();
    await stable(b);
    assert.equal(await b.locator('.note textarea').inputValue(),shorter);

    // Recovery-only export remains available after an oversized edit, but
    // is not labelled as a normally re-loadable backup.
    const large=fixture.note+'y'.repeat(5*1024);
    await b.locator('.note textarea').fill(large);
    await b.getByText('未保存・対処',{exact:true}).waitFor();
    await b.locator('#storage').click();
    await b.getByText(/このJSONは通常のロードの容量上限を超えます/).waitFor();
    assert.equal(JSON.parse(await download(b,'退避専用JSONを保存（通常ロード不可）')).note,large);
    await closeDialog(b);
    await b.locator('.note textarea').fill('整理済みの架空メモ');
    await b.locator('#storage').click();
    await b.getByText('保存を再試行',{exact:true}).click();
    await stable(b);
    assert.equal((await readBackup(b)).note,'整理済みの架空メモ');
    assert.equal(await b.locator('#storage').getAttribute('data-capacity-warning'),null);
  } finally {await browser.close();}
}

// Exercise real IndexedDB and two independent copies of the app. Hold only
// the first midnight write so both tabs start from the same revision.
async function storageReview(url, errors) {
  const browser = await chromium.launch({executablePath:exe, args:['--no-sandbox','--disable-dev-shm-usage']});
  try {
    const context = await browser.newContext({offline:url.startsWith('file:'),timezoneId:'Asia/Tokyo',locale:'ja-JP'});
    const open = async () => {
      const p=await context.newPage();
      p.setDefaultTimeout(6000);
      p.on('pageerror',e=>errors.push(String(e)));
      await p.clock.setFixedTime(new Date('2026-12-22T23:55:00+09:00'));
      await p.goto(url);await stable(p);
      if(await p.locator('#welcome-start').isVisible()) await p.locator('#welcome-start').click();
      return p;
    };
    const stored = p=>p.evaluate(async()=>{
      const db=await PaletteStore.open();
      try {return await PaletteStore.read(db);} finally {db.close();}
    });
    const a=await open();
    const add=async (p,name)=>{
      await p.fill('#add input',name);await p.locator('#add input').press('Enter');await stable(p);
    };
    await add(a,'旧タイトル');
    await a.fill('.note textarea','旧付箋');await stable(a);
    await a.locator('#storage').click();await readBackup(a);await closeDialog(a);await stable(a);
    const b=await open();
    // #115: even a second backup that earns no new badge must check the
    // generation at click time, including changes made with the dialog open.
    await b.locator('#storage').click();
    await a.locator('#tasks .name').click();
    await a.fill('.task-editor input[type=text]','新タイトル');
    await a.fill('.task-editor .item-note','新しい個別メモ');
    await a.locator('.task-save').click();await stable(a);
    await a.fill('.note textarea','新付箋');await stable(a);
    const current=await stored(a);
    let downloads=0;
    b.on('download',()=>downloads++);
    await b.getByText('セーブデータ(JSON)を保存',{exact:true}).click();
    await b.locator('#store-status').filter({hasText:'別タブで更新'}).waitFor();
    assert.equal(downloads,0);
    await closeDialog(b);
    await b.waitForFunction(()=>document.querySelector('.note textarea').value==='新付箋');
    await b.locator('#storage').click();
    assert.deepEqual(await readBackup(b),JSON.parse(current.json));
    await closeDialog(b);
    assert.equal(downloads,1);

    // A failed generation check must leave an explicit emergency export.
    await b.locator('#storage').click();
    await b.evaluate(()=>{
      const read=PaletteStore.read;
      PaletteStore.read=async()=>{PaletteStore.read=read;throw Error('QA read failure');};
    });
    await b.getByText('セーブデータ(JSON)を保存',{exact:true}).click();
    await b.locator('#store-status').filter({hasText:'確認できません'}).waitFor();
    assert.equal(downloads,1);
    assert.deepEqual(JSON.parse(await download(b,'画面内のデータを退避')),JSON.parse(current.json));
    await closeDialog(b);

    // #119: selection, replacement of the candidate and cancellation are read-only.
    const candidate=await a.evaluate(()=>{
      const d=PaletteData.empty();d.note='🐤';
      for(const kind of ['task','routine','countdown']){
        const t=PaletteData.create(d,kind,'非表示の架空予定');
        if(kind==='task') PaletteData.action(d,t.id,'hide');
        t.deletedAt=t.updated;
      }
      d.settings.privateMode=true;
      return d;
    });
    await load(a,candidate);
    const preview=a.locator('#contents [role=status]').filter({hasText:'現在の全データ'});
    await preview.waitFor();
    assert.match(await preview.innerText(),/タスク 0件、ルーチン 0件、予定 0件/);
    assert.match(await preview.innerText(),/付箋メモ 1文字/);
    assert.doesNotMatch(await preview.innerText(),/非表示の架空予定/);
    await a.locator('input[type=file]').setInputFiles({name:'before.json',mimeType:'application/json',buffer:Buffer.from(current.json)});
    await preview.filter({hasText:'タスク 1件'}).waitFor();
    await closeDialog(a);assert.deepEqual(await stored(a),current);

    // #116: no user write in flight. The losing tab must adopt the winner's
    // visit and return event, then accept a fresh user change of its own.
    await a.locator('#tasks .name').click();
    await b.locator('#hidden-list').click();
    await b.locator('#add input').focus();
    await a.getByRole('button',{name:'今日はしない',exact:true}).click();await stable(a);
    await b.waitForFunction(()=>document.querySelector('#hidden-list').textContent.includes('1件'));
    assert.equal(await b.locator('#hidden-tasks .hidden-task .name').textContent(),'新タイトル');
    assert.ok(await b.locator('#add input').evaluate(e=>e===document.activeElement));
    await b.evaluate(()=>{
      const write=PaletteStore.write;
      window.dayWrites=0;
      PaletteStore.write=async(...args)=>{
        window.dayWrites++;
        if(window.dayWrites===1) await new Promise(resolve=>{window.releaseMidnight=resolve;});
        return write(...args);
      };
    });
    const advance=async (p,date)=>{
      await p.clock.setFixedTime(new Date(date+'T00:01:00+09:00'));
      await p.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
    };
    await advance(b,'2026-12-23');await b.waitForFunction(()=>!!window.releaseMidnight);
    await advance(a,'2026-12-23');await stable(a);
    await b.evaluate(()=>window.releaseMidnight());
    await stable(b);
    assert.equal(await b.evaluate(()=>window.dayWrites),1);
    assert.equal(await b.locator('#hidden-list').getAttribute('aria-expanded'),'true');
    assert.equal(await b.locator('#hidden-tasks').innerText(),'非表示のタスクはありません。');
    assert.equal(await b.locator('#tasks .name').textContent(),'新タイトル');
    assert.equal(await b.evaluate(()=>readCommittedGrowth().dailyXP['2026-12-23']),5);
    await add(b,'翌日の追記');
    const d=JSON.parse((await stored(b)).json);
    assert.equal(d.events.filter(e=>e.op==='visit' && e.day==='2026-12-23').length,1);
    assert.equal(d.events.filter(e=>e.op==='return').length,1);
    assert.equal(d.items.at(-1).name,'翌日の追記');

    for (const [route,day] of [['history','2026-12-24'],['restore','2026-12-25'],['drag','2026-12-26']]) {
      // Pause the deferred read after each gesture. No new edit may use
      // yesterday's generation while the winning document is in transit.
      await a.reload();await stable(a);
      if (route==='history') await b.locator('#history').click();
      if (route==='restore') await load(b,d);
      if (route==='drag') await b.locator('#tasks .task-grip').first().evaluate(grip=>{
        grip.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:new DataTransfer()}));
      });
      await b.evaluate(()=>{window.dayWrites=0;delete window.releaseMidnight;delete window.releaseRead;});
      await advance(b,day);await b.waitForFunction(()=>!!window.releaseMidnight);
      await advance(a,day);await stable(a);
      await b.evaluate(()=>{
        const read=PaletteStore.read;
        PaletteStore.read=async db=>{
          PaletteStore.read=read;
          await new Promise(resolve=>{window.releaseRead=resolve;});
          return read(db);
        };
        window.releaseMidnight();
      });
      await b.waitForFunction(()=>document.querySelector('#storage').textContent!=='保存中…');
      if (route==='restore') {
        await b.getByText('全件を置き換える',{exact:true}).click();
        await b.getByText(/復元しませんでした。.*別タブ/).waitFor();
      }
      if (route==='drag') {
        assert.equal(await b.locator('main').evaluate(el=>el.inert),false);
        await b.evaluate(()=>document.dispatchEvent(new DragEvent('dragend')));
      } else await closeDialog(b);
      await b.waitForFunction(()=>!!window.releaseRead);
      const locked=await b.evaluate(()=>['main','header'].every(s=>document.querySelector(s).inert));
      assert.ok(locked,route);
      assert.notEqual(await b.locator('#storage').textContent(),'セーブ・ロード');
      const immediate=add(b,route+'直後の追記');
      await b.evaluate(()=>window.releaseRead());
      await immediate;
      const refreshed=JSON.parse((await stored(b)).json);
      assert.equal(refreshed.items.at(-1).name,route+'直後の追記');
      assert.equal(refreshed.events.filter(e=>e.op==='visit' && e.day===day).length,1);
    }

    // Repeat with a real input arriving while the daily write is pending.
    // It must survive in the losing tab without overwriting the winner.
    await a.reload();await stable(a);
    await b.evaluate(()=>{window.dayWrites=0;delete window.releaseMidnight;});
    await advance(b,'2026-12-27');await b.waitForFunction(()=>!!window.releaseMidnight);
    await b.fill('.note textarea','未保存の追記');
    await advance(a,'2026-12-27');await stable(a);
    await b.evaluate(()=>window.releaseMidnight());
    await b.getByText('未保存・対処',{exact:true}).waitFor();
    assert.equal(await b.locator('.note textarea').inputValue(),'未保存の追記');
    assert.equal(JSON.parse((await stored(a)).json).note,'新付箋');
    await b.locator('#storage').click();
    assert.equal((await readBackup(b)).note,'未保存の追記');
    assert.equal(await b.evaluate(()=>window.dayWrites),1);
    console.log('PASS #115 #116 #119: backup, preview and concurrent rollover',new URL(url).protocol);
  } finally {await browser.close();}
}

// Verify save/load dialog focus visibility on short viewports, narrow-width
// layout stability, and retry-in-progress status styling (#137).
async function storageDialogUx(url, errors) {
  const browser = await chromium.launch({executablePath:exe, args:['--no-sandbox','--disable-dev-shm-usage']});
  try {
    for (const cfg of [
      { name: '320x480', width: 320, height: 480, mask: false },
      { name: '640x360-mask', width: 640, height: 360, mask: true },
    ]) {
      const ctx = await browser.newContext({ viewport: { width: cfg.width, height: cfg.height }, timezoneId: 'Asia/Tokyo', locale: 'ja-JP' });
      try {
        const p = await ctx.newPage();
        p.setDefaultTimeout(6000);
        p.on('pageerror', e => errors.push(String(e)));
        await p.goto(url);
        await stable(p);
        if (await p.locator('#welcome-start').isVisible()) await p.locator('#welcome-start').click();
        if (cfg.mask) {
          await p.locator('#privacy').click();
          await stable(p);
        }
        await p.locator('#storage').click();
        const before = await p.evaluate(() => {
          const c = document.querySelector('#contents');
          return { clientWidth: c.clientWidth, scrollWidth: c.scrollWidth };
        });
        assert(before.scrollWidth <= before.clientWidth, `${cfg.name}: no horizontal scroll before selection`);
        const input = p.locator('#storage-file');
        await input.focus();
        const sample = await p.evaluate(() => {
          const d = PaletteData.empty();
          PaletteData.create(d, 'task', '架空タスク', new Date());
          d.settings.privateMode = false;
          return JSON.stringify(d);
        });
        await input.setInputFiles({
          name: 'sample.json',
          mimeType: 'application/json',
          buffer: Buffer.from(sample, 'utf8'),
        });
        await p.waitForFunction(() => !document.querySelector('.storage-load-btn').disabled);
        const after = await p.evaluate(() => {
          const c = document.querySelector('#contents');
          const inp = document.querySelector('#storage-file');
          const prev = document.querySelector('.storage-preview');
          const cr = c.getBoundingClientRect();
          const ir = inp.getBoundingClientRect();
          const pr = prev.getBoundingClientRect();
          return {
            activeId: document.activeElement?.id,
            clientWidth: c.clientWidth,
            scrollWidth: c.scrollWidth,
            boxTop: cr.top,
            boxBottom: cr.bottom,
            inputTop: ir.top,
            inputBottom: ir.bottom,
            previewTop: pr.top,
          };
        });
        assert.equal(after.activeId, 'storage-file', `${cfg.name}: focus remains on file input`);
        assert(after.inputTop >= after.boxTop && after.inputBottom <= after.boxBottom, `${cfg.name}: focused file input remains visible`);
        assert(after.previewTop < after.boxBottom, `${cfg.name}: confirmation preview begins in view`);
        assert(after.scrollWidth <= after.clientWidth, `${cfg.name}: no horizontal scroll after selection`);
        await p.keyboard.press('Tab');
        assert.equal(await p.evaluate(() => document.activeElement?.textContent), '全件を置き換える', `${cfg.name}: Tab reaches commit button`);
        await p.keyboard.press('Shift+Tab');
        assert.equal(await p.evaluate(() => document.activeElement?.id), 'storage-file', `${cfg.name}: Shift+Tab returns to file input`);

        // Moving focus away while file.text() is still pending must keep the
        // user's focused control visible and not scroll it off-screen on load.
        await p.evaluate(() => {
          window.origFileText = File.prototype.text;
          File.prototype.text = function () {
            const pText = window.origFileText.call(this);
            return new Promise(resolve => { window.releasePendingFile = () => resolve(pText); });
          };
        });
        try {
          await input.focus();
          await input.setInputFiles({
            name: 'delayed.json',
            mimeType: 'application/json',
            buffer: Buffer.from(sample, 'utf8'),
          });
          await p.waitForFunction(() => typeof window.releasePendingFile === 'function');
          await p.keyboard.press('Shift+Tab');
          assert.equal(
            await p.evaluate(() => document.activeElement?.textContent),
            'セーブデータ(JSON)を保存',
            `${cfg.name}: Shift+Tab moves to save button during pending read`,
          );
          const beforeLoad = await p.evaluate(() => {
            const c = document.querySelector('#contents');
            const active = document.activeElement;
            const cr = c.getBoundingClientRect();
            const ar = active.getBoundingClientRect();
            return { scrollTop: c.scrollTop, boxTop: cr.top, boxBottom: cr.bottom, top: ar.top, bottom: ar.bottom };
          });
          assert(beforeLoad.top >= beforeLoad.boxTop && beforeLoad.bottom <= beforeLoad.boxBottom, `${cfg.name}: save button visible before load resolves`);
          await p.evaluate(() => window.releasePendingFile());
          await p.waitForFunction(() => !document.querySelector('.storage-load-btn').disabled);
          const afterLoad = await p.evaluate(() => {
            const c = document.querySelector('#contents');
            const active = document.activeElement;
            const cr = c.getBoundingClientRect();
            const ar = active.getBoundingClientRect();
            return {
              text: active?.textContent,
              scrollTop: c.scrollTop,
              boxTop: cr.top,
              boxBottom: cr.bottom,
              top: ar.top,
              bottom: ar.bottom,
            };
          });
          assert.equal(afterLoad.text, 'セーブデータ(JSON)を保存', `${cfg.name}: focus stays on save button after load resolves`);
          assert.equal(afterLoad.scrollTop, beforeLoad.scrollTop, `${cfg.name}: scroll position unchanged when focus moved away`);
          assert(afterLoad.top >= afterLoad.boxTop && afterLoad.bottom <= afterLoad.boxBottom, `${cfg.name}: save button remains visible after load resolves`);
        } finally {
          await p.evaluate(() => {
            if (window.origFileText) File.prototype.text = window.origFileText;
            delete window.releasePendingFile;
          });
        }
      } finally { await ctx.close(); }
    }

    // Corrupt data rescue buttons must not cause horizontal overflow at 320x480.
    {
      const ctx = await browser.newContext({ viewport: { width: 320, height: 480 }, timezoneId: 'Asia/Tokyo', locale: 'ja-JP' });
      try {
        const p = await ctx.newPage();
        p.setDefaultTimeout(6000);
        p.on('pageerror', e => errors.push(String(e)));
        await p.goto(url);
        await stable(p);
        if (await p.locator('#welcome-start').isVisible()) await p.locator('#welcome-start').click();
        await p.evaluate(async () => {
          const db = await PaletteStore.open();
          try {
            const row = await PaletteStore.read(db);
            await PaletteStore.write(db, row ? row.revision : null, '{corrupt');
          } finally { db.close(); }
        });
        await p.reload();
        await p.waitForFunction("!document.querySelector('main').inert");
        await p.locator('#storage').click();
        await p.getByRole('button', { name: '元の保存内容をそのまま退避' }).waitFor();
        const overflow = await p.evaluate(() => {
          const c = document.querySelector('#contents');
          return { clientWidth: c.clientWidth, scrollWidth: c.scrollWidth };
        });
        assert(overflow.scrollWidth <= overflow.clientWidth, '320x480 corrupt: no horizontal scroll');
      } finally { await ctx.close(); }
    }

    // Retrying after a save failure must show busy state color until settled.
    {
      const ctx = await browser.newContext({ timezoneId: 'Asia/Tokyo', locale: 'ja-JP' });
      try {
        const p = await ctx.newPage();
        p.setDefaultTimeout(6000);
        p.on('pageerror', e => errors.push(String(e)));
        await p.goto(url);
        await stable(p);
        if (await p.locator('#welcome-start').isVisible()) await p.locator('#welcome-start').click();
        await p.evaluate(() => {
          window.origWrite = PaletteStore.write;
          PaletteStore.write = async () => { throw new Error('disk full'); };
        });
        await p.locator('.note textarea').fill('再試行テスト');
        await p.getByText('未保存・対処', { exact: true }).waitFor();
        await p.locator('#storage').click();
        assert.equal(await p.locator('#store-status').getAttribute('data-state'), 'error');
        assert.equal(await p.locator('.storage-status').getAttribute('data-state'), 'error');
        await p.evaluate(() => {
          PaletteStore.write = async (...args) => {
            await new Promise(resolve => { window.releaseRetry = resolve; });
            return window.origWrite(...args);
          };
        });
        await p.locator('#store-retry').click();
        await p.waitForFunction(() => typeof window.releaseRetry === 'function');
        try {
          assert.equal(await p.locator('#store-status').textContent(), '保存を再試行中…');
          assert.equal(await p.locator('#store-status').getAttribute('data-state'), 'busy');
          assert.equal(await p.locator('.storage-status').getAttribute('data-state'), 'busy');
        } finally {
          await p.evaluate(() => window.releaseRetry());
        }
        await p.waitForFunction(() => document.querySelector('#store-status')?.dataset.state === 'ok');
        assert.equal(await p.locator('.storage-status').getAttribute('data-state'), 'ok');
      } finally { await ctx.close(); }
    }
    // #139: hidden-task rename and delete (without appending events) must notify peer tabs,
    // update count and focus without another event, and never notify on a failed write.
    {
      const ctx = await browser.newContext({ timezoneId: 'Asia/Tokyo', locale: 'ja-JP' });
      try {
        const a = await ctx.newPage();
        const b = await ctx.newPage();
        for (const p of [a, b]) {
          p.setDefaultTimeout(6000);
          p.on('pageerror', e => errors.push(String(e)));
          await p.goto(url);
          await stable(p);
          if (await p.locator('#welcome-start').isVisible()) await p.locator('#welcome-start').click();
        }
        const addTask = async (p, name) => {
          await p.locator('#add input').fill(name);
          await p.locator('#add input').press('Enter');
          await stable(p);
        };
        await addTask(a, '架空変更前');
        await addTask(a, '架空削除対象');
        for (const name of ['架空変更前', '架空削除対象']) {
          await a.locator('#tasks .name').filter({ hasText: name }).click();
          await a.getByRole('button', { name: '今日はしない', exact: true }).click();
          await stable(a);
        }
        await b.waitForFunction(() => document.querySelector('#hidden-list')?.textContent.includes('2件'));
        await a.locator('#hidden-list').click();
        await b.locator('#hidden-list').click();
        await b.evaluate(() => {
          window.qaPeerChanges = 0;
          window.qaPeerChannel = new BroadcastChannel('TaskPalette-completion:' + PaletteStore.scope());
          window.qaPeerChannel.onmessage = e => { if (e.data === 'changed') window.qaPeerChanges++; };
        });
        const bDeleteBtn = b.locator('#hidden-tasks .hidden-task .name').filter({ hasText: '架空削除対象' });
        await bDeleteBtn.focus();
        // 1. Rename a hidden task in tab A (no new event).
        await a.locator('#hidden-tasks .hidden-task .name').filter({ hasText: '架空変更前' }).click();
        await a.locator('dialog[open]').getByLabel('タスク名', { exact: true }).fill('架空変更後');
        await a.getByRole('button', { name: '保存', exact: true }).click();
        await stable(a);
        await b.waitForFunction(() =>
          [...document.querySelectorAll('#hidden-tasks .hidden-task .name')].some(n => n.textContent === '架空変更後'),
        );
        assert.equal(await b.evaluate(() => window.qaPeerChanges), 1);
        assert.ok(await bDeleteBtn.evaluate(el => el === document.activeElement));
        // 2. Delete the other hidden task from the edit dialog in tab A (no new event).
        await a.locator('#hidden-tasks .hidden-task .name').filter({ hasText: '架空削除対象' }).click();
        await a.getByRole('button', { name: '削除', exact: true }).click();
        await a.getByRole('button', { name: '削除する', exact: true }).click();
        await stable(a);
        await b.waitForFunction(() =>
          document.querySelectorAll('#hidden-tasks .hidden-task').length === 1
          && document.querySelector('#hidden-list')?.textContent.includes('1件'),
        );
        assert.equal(await b.evaluate(() => window.qaPeerChanges), 2);
        assert.equal(await b.locator('#hidden-tasks .hidden-task .name').textContent(), '架空変更後');
        assert.ok(await b.locator('#hidden-tasks .hidden-task .name').evaluate(el => el === document.activeElement));
        // 3. A failed save in tab A must not notify tab B.
        await a.evaluate(() => {
          PaletteStore.write = async () => { throw new Error('disk full'); };
        });
        await a.locator('#hidden-tasks .hidden-task .name').click();
        await a.locator('dialog[open]').getByLabel('タスク名', { exact: true }).fill('保存失敗名');
        await a.getByRole('button', { name: '保存', exact: true }).click();
        await a.getByText('未保存・対処', { exact: true }).waitFor();
        await b.waitForTimeout(150);
        assert.equal(await b.evaluate(() => window.qaPeerChanges), 2);
        assert.equal(await b.locator('#hidden-tasks .hidden-task .name').textContent(), '架空変更後');
      } finally { await ctx.close(); }
    }
    console.log('PASS #137/#139: storage dialog UX and hidden-task cross-tab sync');
  } finally { await browser.close(); }
}

async function main() {
  let ctx;
  let server;
  let secure;
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'TaskPalette-storage-'));
  const errors = [];
  async function launch() {
    return chromium.launchPersistentContext(profile, {
      executablePath: exe,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
      ignoreHTTPSErrors: true,
      acceptDownloads: true,
    });
  }

  async function page(url) {
    const p = await ctx.newPage();
    p.setDefaultTimeout(6000);
    p.on('pageerror', (e) => errors.push(String(e)));
    await p.goto(url);
    await p.waitForFunction("!document.querySelector('main').inert");
    if (await p.locator('#welcome-dialog').count()) await p.locator('#welcome-start').click();
    return p;
  }

  try {
    server = http.createServer(serveApp);
    const httpPort = await start(server);
    const httpUrl = `http://${loopback}:${httpPort}${prefix}index.html`;
    ctx = await launch();
    const cdp = await ctx.newCDPSession(ctx.pages()[0]);
    const version = await cdp.send('Browser.getVersion');
    await cdp.detach();
    console.log('Browser:', version.product);

    let p = await page(root);
    await stable(p);
    await p.locator('#add input').fill('架空の行');
    await p.locator('#add input').press('Enter');
    await p.locator('.note textarea').fill('二行\nメモ');
    await stable(p);
    await p.locator('#tasks input').click();
    await stable(p);
    await p.locator('#new-routine').click();
    await p.getByRole('textbox', { name: 'ルーチン名' }).fill('朝');
    await p.getByRole('button', { name: 'このルーチンを追加', exact: true }).last().click();
    await stable(p);
    await p.locator('#guide').click();
    await p.getByRole('combobox', { name: '重さのテーマ' }).selectOption({ index: 1 });
    await closeDialog(p);
    await stable(p);
    await p.locator('#storage').click();
    const data = await readBackup(p);
    assert.equal(data.note, '二行\nメモ');
    assert.equal(data.items.length, 2);
    assert.equal(data.settings.theme, 'piyochiku');
    await p.close();
    await ctx.close();
    ctx = await launch();
    p = await page(root);
    await stable(p);
    assert.equal(await p.locator('output').innerText(), '1');
    assert.equal(await p.locator('.note textarea').inputValue(), '二行\nメモ');
    await p.locator('#history').click();
    await p.getByRole('button', { name: '取消' }).click();
    await closeDialog(p);
    await stable(p);
    assert.equal(await p.locator('output').innerText(), '0');

    const moved = await fs.mkdtemp(path.join(os.tmpdir(), 'TaskPalette-copy-'));
    try {
      for (const folder of ['js', 'css', 'assets']) {
        await fs.cp(path.join(rootDir, folder), path.join(moved, folder), { recursive: true });
      }
      await fs.copyFile(path.join(rootDir, 'index.html'), path.join(moved, 'index.html'));
      const copy = await page(pathToFileURL(path.join(moved, 'index.html')).href);
      await stable(copy);
      assert.equal(await copy.locator('.note textarea').inputValue(), '');
      await copy.close();
    } finally {
      await fs.rm(moved, { recursive: true, force: true });
    }

    const h = await page(httpUrl);
    await stable(h);
    assert.equal(await h.locator('.note textarea').inputValue(), '');

    data.items.push({
      id: 'event1',
      kind: 'countdown',
      name: '<旅行>',
      order: 0,
      date: await h.evaluate(() => PaletteData.day(new Date())),
      created: data.events[0].at,
      updated: data.events[0].at,
      iconId: 'event-onsen',
    });
    data.events.push({
      ...data.events[1],
      id: 'register1',
      target: 'event1',
      op: 'register',
      name: '<旅行>',
    });
    await load(h, data);
    await restore(h);
    assert((await h.locator('#plans').innerText()).includes('<旅行>'));
    assert.equal(await h.locator('output').innerText(), '1');
    await load(h, { ...data, version: 999 });
    await h.getByText(
      '復元しませんでした。JSONの形式・版・参照を確認してください。', { exact: true },
    ).waitFor();
    await closeDialog(h);
    assert.equal(await h.locator('.note textarea').inputValue(), '二行\nメモ');

    // HTTP -> file: round trip including order, history timestamps, memo, icon and theme.
    await h.locator('#storage').click();
    const exported = await readBackup(h);
    await closeDialog(h);
    // The manually injected countdown registration is evidence for its first badge.
    assert.equal(exported.badgeAwards['007'], data.events.at(-1).day);
    assert.deepEqual(exported, {...data,badgeAwards:{...data.badgeAwards,'007':data.events.at(-1).day}});
    await load(p, exported);
    await closeDialog(p);
    assert.equal(await p.locator('output').innerText(), '0'); // cancel
    await load(p, exported);
    await restore(p);
    assert.equal(await p.locator('output').innerText(), '1');
    await p.locator('#storage').click();
    assert.deepEqual(await readBackup(p), exported);
    await closeDialog(p);

    // A write rejected by the adapter behaves like a quota failure, without filling a real disk.
    await p.evaluate(
      "window.originalWrite=PaletteStore.write; PaletteStore.write=async()=>{await new Promise(resolve=>window.failWrite=resolve);throw new DOMException('full','QuotaExceededError')}; void 0",
    );
    await p.locator('.note textarea').fill('容量エラー後の入力');
    // A pending background write can fail *after* management opens.
    await p.locator('#storage').click();
    await p.waitForFunction(()=>typeof window.failWrite==='function');
    assert.equal(await p.getByText('保存を再試行', { exact: true }).isVisible(), false);
    await p.evaluate(()=>window.failWrite());
    await p.getByText('未保存・対処', { exact: true }).waitFor();
    await p.getByText('保存を再試行', { exact: true }).waitFor();
    assert.equal((await readBackup(p)).note, '容量エラー後の入力');
    // Retry and restore share one write boundary. Hold the retry while a
    // restore candidate is already selected: the dialog must not be dismissible
    // and its file/commit controls must not allow a competing restore.
    await p.locator('input[type=file]').setInputFiles({
      name: 'retry-candidate.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({...exported, note:'架空の置換候補'})),
    });
    const commit = p.getByText('全件を置き換える', {exact:true});
    await p.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.textContent==='全件を置き換える' && !b.disabled));
    await p.evaluate(() => {
      PaletteStore.write=async (...args)=>{
        await new Promise(resolve=>{window.releaseRetry=resolve;});
        return window.originalWrite(...args);
      };
    });
    const retry=p.getByText('保存を再試行',{exact:true});
    await retry.click();
    await p.waitForFunction(()=>typeof window.releaseRetry==='function');
    try {
      assert.equal(await retry.isDisabled(),true,'retry must be single-flight');
      assert.equal(await commit.isDisabled(),true,'restore must not race a retry');
      assert.equal(await p.locator('input[type=file]').isDisabled(),true);
      await assertOperationLocked(p);
    } finally { await p.evaluate(()=>window.releaseRetry()); }
    await stable(p);
    await closeDialog(p);
    await p.reload();
    await stable(p);
    assert.equal(await p.locator('.note textarea').inputValue(), '容量エラー後の入力');

    // A failed save spanning midnight has already refreshed the old view
    // (with yesterday's task still hidden). A successful retry must refresh
    // it again when it catches up missed daily normalization, immediately.
    await p.clock.setFixedTime('2027-01-01T12:00:00');
    const dayFixture = await p.evaluate(()=>{
      const doc=PaletteData.empty();
      PaletteData.create(doc,'task','日付変更時の非表示タスク');
      return doc;
    });
    await load(p,dayFixture);
    await restore(p);
    await stable(p);
    await p.evaluate(()=>{
      window.actualDayWrite=PaletteStore.write;
      PaletteStore.write=async()=>{throw new DOMException('full','QuotaExceededError');};
    });
    await p.locator('#tasks .name').click();
    await p.getByRole('button',{name:'今日はしない',exact:true}).click();
    await p.getByText('未保存・対処',{exact:true}).waitFor();
    assert.equal(await p.locator('#tasks .entry').count(),0);
    await p.clock.setFixedTime('2027-01-02T12:00:00');
    await p.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    assert.equal(await p.locator('#tasks .entry').count(),0);
    await p.evaluate(()=>{PaletteStore.write=window.actualDayWrite;});
    await p.locator('#storage').click();
    await p.getByText('保存を再試行',{exact:true}).click();
    await stable(p);
    const recovered = await readBackup(p);
    assert.equal(recovered.events.filter(e=>e.op==='return' && e.target===dayFixture.items[0].id).length,1);
    assert.equal(await p.locator('#tasks .entry').count(),1,'successful retry must render the resumed task without reloading or refocusing');
    await closeDialog(p);
    await p.close();

    const denied = await ctx.newPage();
    denied.on('pageerror', (e) => errors.push(String(e)));
    await denied.addInitScript(
      "Object.defineProperty(window,'indexedDB',{get(){throw new DOMException('denied','SecurityError')}})",
    );
    await denied.goto(root);
    await denied.getByText('未保存・対処', { exact: true }).waitFor();
    if (await denied.locator('#welcome-dialog').count()) await denied.locator('#welcome-start').click();
    assert.equal(await denied.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      dispatchEvent(event);
      return event.defaultPrevented;
    }), false);
    await denied.locator('.note textarea').fill('拒否後のメモ');
    await denied.locator('#storage').click();
    assert.equal((await readBackup(denied)).note, '拒否後のメモ');
    await denied.close();

    // A previously unreadable, genuinely empty origin needs a real save even
    // when the user never typed anything. The pending privacy marker must be
    // persisted and retired only after a successful durable write.
    const recovery = await ctx.newPage();
    recovery.setDefaultTimeout(6000);
    recovery.on('pageerror', (e) => errors.push(String(e)));
    await recovery.addInitScript(() => {
      const real = window.indexedDB, marker = 'TaskPalette-pending-mask:' + location.pathname.replace(/\/index\.html$/i, '/').toLowerCase();
      if (!sessionStorage.getItem('qaRecovered')) {
        localStorage.setItem(marker, 'qa-pending');
        Object.defineProperty(window, 'indexedDB', {get() {
          if (!sessionStorage.getItem('qaRecovered')) throw new DOMException('denied','SecurityError');
          return real;
        }});
      }
    });
    await recovery.goto(httpUrl.replace('127.0.0.1', 'localhost'));
    await recovery.getByText('未保存・対処', {exact:true}).waitFor();
    if (await recovery.locator('#welcome-dialog').count()) await recovery.locator('#welcome-start').click();
    await recovery.evaluate(()=>sessionStorage.setItem('qaRecovered','yes'));
    await recovery.locator('#storage').click();
    await recovery.getByText('保存を再試行', {exact:true}).click();
    await stable(recovery);
    const persisted = await recovery.evaluate(async()=>{
      const db=await PaletteStore.open();
      try {
        const row=await PaletteStore.read(db);
        return {data:row && JSON.parse(row.json), marker:localStorage.getItem('TaskPalette-pending-mask:'+PaletteStore.scope()), day:PaletteData.day(new Date())};
      } finally {db.close();}
    });
    assert(persisted.data, 'successful retry must save the empty document');
    assert.equal(persisted.data.settings.privateMode,true);
    assert.equal(persisted.marker,null);
    assert.equal(persisted.data.events.filter(e=>e.op==='visit' && e.day===persisted.day).length,1);
    await closeDialog(recovery);
    await recovery.reload();
    await stable(recovery);
    await recovery.locator('#storage').click();
    assert.equal((await readBackup(recovery)).settings.privateMode,true);
    await recovery.close();

    // Locally served HTTPS subdirectory, no contact with Pages or IIS.
    const cert = path.join(profile, 'qa.crt');
    const keyfile = path.join(profile, 'qa.key');
    const generated = spawnSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', keyfile, '-out', cert, '-days', '1', '-subj', '/CN=localhost',
    ], { stdio: 'ignore' });
    if (generated.error) throw generated.error;
    assert.equal(generated.status, 0, 'OpenSSL test certificate generation failed');
    secure = https.createServer({
      cert: await fs.readFile(cert),
      key: await fs.readFile(keyfile),
    }, serveApp);
    const securePort = await start(secure);
    const sec = await page(`https://${loopback}:${securePort}${prefix}index.html`);
    await stable(sec);
    await load(sec, exported);
    await restore(sec);
    await sec.reload();
    await stable(sec);
    assert.equal(await sec.locator('.note textarea').inputValue(), exported.note);
    await sec.close();
    await stop(secure);

    // Deliberately damaged local envelope: boot must not replace it with empty defaults.
    const raw = '{"broken":';
    await h.evaluate(async (raw) => {
      const db = await PaletteStore.open();
      try {
        const row = await PaletteStore.read(db);
        await PaletteStore.write(db, row.revision, raw);
      } finally {
        db.close();
      }
    }, raw);
    await h.reload();
    await h.getByText('未保存・対処', { exact: true }).waitFor();
    await h.locator('#storage').click();
    assert.equal(await download(h, '元の保存内容をそのまま退避'), raw);
    await closeDialog(h);
    await load(h, exported);
    await h.getByText('全件を置き換える', { exact: true }).click();
    await h.getByText('復元しました。', { exact: true }).waitFor();
    assert.equal(await h.getByText('元の保存内容をそのまま退避', { exact: true }).count(), 0);
    await closeDialog(h);
    await stable(h);

    // Failed atomic restore keeps the old view and disk copy.
    await load(h, { ...exported, note: '置換候補' });
    await h.evaluate(
      "window.originalWrite=PaletteStore.write; PaletteStore.write=async()=>{throw new DOMException('full','QuotaExceededError')}; void 0",
    );
    await h.getByText('全件を置き換える', { exact: true }).click();
    await h.getByText('復元しませんでした。 full', { exact: true }).waitFor();
    await closeDialog(h);
    assert.equal(await h.locator('.note textarea').inputValue(), exported.note);
    await h.reload();
    await stable(h);
    assert.equal(await h.locator('.note textarea').inputValue(), exported.note);

    // A stale asynchronously read file must not replace the latest selection.
    await h.locator('#storage').click();
    const input=h.locator('input[type=file]');
    const apply=h.getByText('全件を置き換える',{exact:true});
    const payload=(name,note)=>({name,mimeType:'application/json',buffer:Buffer.from(JSON.stringify({...exported,note}))});
    await h.evaluate(()=>{
      window.realFileText=File.prototype.text;
      File.prototype.text=async function(){
        const slow=this.name==='slow.json';
        if(slow) await new Promise(resolve=>{window.releaseFile=resolve;});
        const text=await window.realFileText.call(this);
        if(slow) window.staleReadDone=true;
        return text;
      };
    });
    await input.setInputFiles(payload('slow.json','古い候補'));
    await h.waitForFunction(()=>typeof window.releaseFile==='function');
    await input.setInputFiles(payload('new.json','新しい候補'));
    await h.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='全件を置き換える'&&!b.disabled));
    await h.evaluate(()=>window.releaseFile());
    await h.waitForFunction(()=>window.staleReadDone);
    assert.equal(await h.getByText(/メモ 5文字、履歴/).count(),1);
    await h.evaluate(()=>{File.prototype.text=window.realFileText;});
    // Clearing the selection invalidates the parsed candidate.
    await input.setInputFiles([]);
    assert.equal(await apply.isDisabled(),true);
    await input.setInputFiles(payload('new.json','新しい候補'));
    await h.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='全件を置き換える'&&!b.disabled));
    await h.evaluate(()=>{
      window.actualRestoreWrite=PaletteStore.write;
      PaletteStore.write=async (...args)=>{
        await new Promise(resolve=>{window.releaseRestore=resolve;});
        return window.actualRestoreWrite(...args);
      };
    });
    await apply.click();
    await h.waitForFunction(()=>typeof window.releaseRestore==='function');
    try {
      assert.equal(await h.locator('#storage').innerText(),'復元中…');
      assert.equal(await input.isDisabled(),true);
      assert.equal(await apply.isDisabled(),true);
      await assertOperationLocked(h);
    } finally {await h.evaluate(()=>{PaletteStore.write=window.actualRestoreWrite;window.releaseRestore();});}
    await h.getByText('復元しました。',{exact:true}).waitFor();
    await closeDialog(h);
    await stable(h);
    assert.equal(await h.locator('.note textarea').inputValue(),'新しい候補');
    await h.reload();
    await stable(h);
    assert.equal(await h.locator('.note textarea').inputValue(),'新しい候補');
    // Restore with a versionchange-closed connection and yesterday's hidden
    // task. Observe the actual write calls: auto-return must be part of the
    // replacement transaction, not a second write after success is reported.
    await h.addInitScript(()=>{
      const tx=IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction=function(...args){
        if(this.name==='TaskPalette-vault') window.qaConnection=this;
        return tx.apply(this,args);
      };
    });
    await h.reload();
    await stable(h);
    const previousDay = await h.evaluate(()=>{
      const now=new Date(); now.setDate(now.getDate()-1);
      const doc=PaletteData.empty();
      const task=PaletteData.create(doc,'task','昨日の非表示タスク',now);
      PaletteData.action(doc,task.id,'hide',now);
      const actualOpen=PaletteStore.open, actualWrite=PaletteStore.write;
      window.qaOpenCount=0; window.qaWrites=[];
      PaletteStore.open=async()=>{window.qaOpenCount++;return actualOpen();};
      PaletteStore.write=async(...args)=>{
        window.qaWrites.push(JSON.parse(args[2]));
        return actualWrite(...args);
      };
      window.qaConnection.onversionchange();
      return doc;
    });
    await load(h,previousDay);
    await restore(h);
    await stable(h);
    assert((await h.locator('#tasks').innerText()).includes('昨日の非表示タスク'));
    const replacement=await h.evaluate(()=>({opens:window.qaOpenCount,writes:window.qaWrites}));
    assert.equal(replacement.opens,1,'closed connection must be reopened');
    assert.equal(replacement.writes.length,1,'replacement normalizes previous-day tasks before writing');
    assert.equal(replacement.writes[0].events.filter(e=>e.op==='return' && e.target===previousDay.items[0].id).length,1);
    // Restore the expected conflict fixture before continuing the cross-tab test.
    await load(h,{...exported,note:'新しい候補'});
    await restore(h);
    await stable(h);
    const h2 = await page(httpUrl);
    await stable(h2);
    // Keep h2's original snapshot dirty during h's write. If the second tab
    // is idle it may legitimately adopt peer changes and no conflict exists.
    await h2.locator('.note textarea').dispatchEvent('compositionstart');
    await h2.locator('.note textarea').fill('後');
    await h.locator('.note textarea').fill('先');
    await stable(h);
    await h2.locator('.note textarea').dispatchEvent('compositionend');
    await h2.getByText('未保存・対処', { exact: true }).waitFor();
    assert.equal(await h2.locator('.note textarea').inputValue(), '後');
    await capacityRoundTrip(httpUrl,errors);
    for(const entry of [root,httpUrl]) await storageReview(entry,errors);
    await storageDialogUx(httpUrl,errors);
    assert.deepEqual(errors, []);
    console.log(
      'PASS file/API・プロセス再起動、HTTP/HTTPS復元、完了取消、別タブ競合、再読込・設定・履歴・メモ、全種登録/移行、未知版拒否',
    );
  } finally {
    try {
      if (ctx) await ctx.close();
    } finally {
      try {
        await Promise.all([stop(secure), stop(server)]);
      } finally {
        await fs.rm(profile, { recursive: true, force: true });
      }
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
