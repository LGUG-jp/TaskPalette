const test=require('node:test'), assert=require('node:assert/strict');
globalThis.crypto ??= require('node:crypto').webcrypto;
const D=require('../js/data.js'), T=require('../js/task-model.js');
const time=(day)=>new Date(day+'T12:00:00');
test('deadlines compare civil dates across leap day and year boundary',()=>{
  assert.equal(T.deadline(null,'2028-02-29'),null);
  for(const [due,today,label,tone] of [
    ['2028-02-29','2028-02-28','明日まで','near'],['2028-03-01','2028-02-28','あと2日','near'],
    ['2026-12-31','2027-01-02','2日超過','today'],['2027-01-01','2027-01-01','本日まで','today'],
    ['2027-01-08','2027-01-01','あと7日','soon'],['2027-01-09','2027-01-01','あと8日','later']])
    assert.deepEqual(T.deadline(due,today),['deadline '+tone,label]);
});
test('reorder by ID across hidden peers and JSON round trip',()=>{
  const d=D.empty(), rows=Array.from({length:105},()=>D.create(d,'task','同名 <メモ>'));
  D.action(d,rows[4].id,'hide');
  assert.equal(T.move(d,rows[0].id,103),true);
  assert.equal(T.active(D.parse(JSON.stringify(d))).at(-1).id,rows[0].id);
  assert.equal(T.move(d,rows[0].id,103),false);
  assert.equal(T.move(d,rows[4].id,0),false);
});
test('hidden tasks return once on next local day; deleted tasks never return',()=>{
  const d=D.empty(), a=D.create(d,'task','架空の予定'), b=D.create(d,'task','架空の予定');
  Object.assign(a,{priority:2,weight:3,progress:2,due:'2028-02-29'});
  D.action(d,a.id,'hide',time('2028-02-28')); T.remove(d,b,time('2028-02-28'));
  const inconsistent=structuredClone(d); inconsistent.items[0].deletedAt='bad';
  assert.throws(()=>D.parse(JSON.stringify(inconsistent)));
  assert.equal(T.resume(d,time('2028-02-28')),false);
  assert.equal(T.resume(d,time('2028-02-29')),true);
  assert.equal(T.resume(d,time('2028-03-01')),false);
  D.action(d,a.id,'complete');assert.equal(D.completed(d).length,1);D.action(d,a.id,'undo');
  assert.deepEqual(T.active(D.parse(JSON.stringify(d))),[a]);assert.equal(D.completed(d).length,0);
});

test('hidden tasks keep their place and distinct orders on manual or automatic return',()=>{
  for(const automatic of [false,true]){
    let d=D.empty();
    const [a,b,c,d4,e]=Array.from('ABCDE',name=>D.create(d,'task',name,time('2027-01-01')));
    D.action(d,c.id,'hide',time('2027-01-01'));
    assert.equal(T.move(d,e.id,0,time('2027-01-01')),true);
    assert.deepEqual(T.active(d).map(t=>t.name),['E','A','B','D']);
    assert.equal(new Set(d.items.map(t=>t.order)).size,5);
    d=D.parse(JSON.stringify(d));
    if(automatic) assert.equal(T.resume(d,time('2027-01-02')),true);
    else assert.equal(T.returnTask(d,c.id,time('2027-01-01')),true);
    assert.deepEqual(T.active(d).map(t=>t.id),[e.id,a.id,b.id,c.id,d4.id]);
  }
});
test('legacy duplicate ranks normalize deterministically on return without touching tombstones',()=>{
  for(const automatic of [false,true]){
    let d=D.empty();
    const [a,b,c,e]=Array.from('ABCD',name=>D.create(d,'task',name,time('2027-01-01')));
    D.action(d,b.id,'hide',time('2027-01-01'));
    T.remove(d,c,time('2027-01-01'));
    b.order=a.order;
    d=D.parse(JSON.stringify(d));
    const expected=[a,b,e].sort((x,y)=>x.order-y.order||x.id.localeCompare(y.id)).map(t=>t.id);
    assert.equal(automatic?T.resume(d,time('2027-01-02')):T.returnTask(d,b.id,time('2027-01-02')),true);
    assert.deepEqual(T.active(d).map(t=>t.id),expected);
    assert.deepEqual(T.active(d).map(t=>t.order),[0,1,2]);
    assert.equal(d.items.find(t=>t.id===c.id).updated,c.updated);
  }
});
test('due date validation matches schema boundaries and rejects out-of-range or invalid dates',()=>{
  const d=D.empty(), t=D.create(d,'task','期限テスト',time('2027-01-01'));
  for(const ok of [null,T.DUE_MIN,'2028-02-29',T.DUE_MAX]){
    assert.equal(T.validDue(ok),true,String(ok));
    t.due=ok;
    assert.equal(D.parse(JSON.stringify(d)).items[0].due,ok);
    if(ok) assert.ok(Array.isArray(T.deadline(ok,'2027-01-01')));
    else assert.equal(T.deadline(ok,'2027-01-01'),null);
  }
  for(const bad of ['','bad','999-12-31','0000-12-31','2027-02-29','2026-13-01','10000-01-01']){
    assert.equal(T.validDue(bad),false,String(bad));
    if(bad!=='0000-12-31'){
      t.due=bad;
      assert.throws(()=>D.parse(JSON.stringify(d)),String(bad));
    }
  }
});
test('tombstoned tasks reject further actions without mutating history',()=>{
  const d=D.empty(), t=D.create(d,'task','削除テスト',time('2027-01-01'));
  T.remove(d,t,time('2027-01-01'));
  const before=d.events.length;
  assert.throws(()=>D.action(d,t.id,'return',time('2027-01-02')));
  assert.equal(d.events.length,before);
  assert.deepEqual(D.parse(JSON.stringify(d)),d);
});


test('task note survives hide, return, complete, and undo, and is cleared on remove (#82)',()=>{
  const d=D.empty(), t=D.create(d,'task','メモ付きタスク',time('2027-01-01'));
  t.note='確認手順1\n確認手順2';
  D.action(d,t.id,'hide',time('2027-01-01'));
  assert.equal(t.note,'確認手順1\n確認手順2');
  assert.equal(T.returnTask(d,t.id,time('2027-01-01')),true);
  assert.equal(t.note,'確認手順1\n確認手順2');
  D.action(d,t.id,'complete',time('2027-01-01'));
  assert.equal(t.note,'確認手順1\n確認手順2');
  assert.equal('note' in d.events.at(-1),false);
  D.action(d,t.id,'undo',time('2027-01-01'));
  assert.equal(t.note,'確認手順1\n確認手順2');
  T.remove(d,t,time('2027-01-01'));
  assert.equal('note' in t,false);
  assert.deepEqual(D.parse(JSON.stringify(d)),d);
});

test('#118 a group of overnight returns validates once and keeps order and exclusions',()=>{
  const d=D.empty(), yesterday=time('2026-12-21'), now=time('2026-12-22');
  const rows=Array.from({length:23},(_,i)=>D.create(d,'task','架空'+i,yesterday));
  for(const t of rows.slice(0,21)) D.action(d,t.id,'hide',yesterday);
  T.returnTask(d,rows[20].id,yesterday);
  T.remove(d,rows[21],yesterday);
  D.action(d,rows[22].id,'hide',now);
  let scans=0;
  const before=d.events.length;
  d.events=new Proxy(d.events,{get(target,key,receiver){
    if(key===Symbol.iterator) scans++;
    return Reflect.get(target,key,receiver);
  }});
  assert.ok(T.resume(d,now));
  assert.equal(scans,2,'one selection and one validation, irrespective of the number of tasks');
  const appended=d.events.slice(before);
  assert.deepEqual(appended.map(e=>e.target),rows.slice(0,20).map(t=>t.id));
  assert.ok(appended.every(e=>e.op==='return' && e.day==='2026-12-22'));
  assert.equal(T.resume(d,now),false);
  assert.deepEqual(T.active(D.parse(D.exportJSON(d))),rows.slice(0,21));
});

test('#118 invalid return batch leaves history and timestamps untouched',()=>{
  const d=D.empty(), yesterday=time('2026-12-21');
  const a=D.create(d,'task','1',yesterday), b=D.create(d,'task','2',yesterday);
  D.action(d,a.id,'hide',yesterday);
  const original=structuredClone(d);
  assert.throws(()=>D.returnTasks(d,[a,b],time('2026-12-22')),/履歴/);
  assert.deepEqual(d,original);
});

test('add prepends new tasks to the top while preserving relative order and tombstones',()=>{
  const d=D.empty(), t1=time('2026-12-22'), t2=time('2026-12-23');
  const first=T.add(d,'最初のタスク',t1);
  const second=T.add(d,'2番目のタスク',t1);
  const hidden=T.add(d,'非表示タスク',t1);
  const removed=T.add(d,'削除タスク',t1);
  D.action(d,hidden.id,'hide',t1);
  T.remove(d,removed,t1);
  const removedUpdated=removed.updated;
  const newest=T.add(d,'最新タスク',t2);
  assert.deepEqual(T.active(d).map(t=>t.id),[newest.id,second.id,first.id]);
  const live=d.items.filter(t=>t.kind==='task' && !t.deletedAt).sort((a,b)=>a.order-b.order);
  assert.deepEqual(live.map(t=>t.id),[newest.id,hidden.id,second.id,first.id]);
  assert.deepEqual(live.map(t=>t.order),[0,1,2,3]);
  assert.equal(removed.updated,removedUpdated);
  assert.deepEqual(T.active(D.parse(JSON.stringify(d))).map(t=>t.id),[newest.id,second.id,first.id]);
});

test('#139 removing a hidden task tombstones it without a duplicate hide event and never resumes',()=>{
  const d=D.empty(), t1=time('2026-12-22'), t2=time('2026-12-23');
  const task=T.add(d,'非表示から削除する架空タスク',t1);
  task.note='削除で消えるメモ';
  D.action(d,task.id,'hide',t1);
  const eventsBefore=d.events.length;
  assert.equal(T.remove(d,task,t1),true);
  assert.equal(d.events.length,eventsBefore,'already hidden task must not append a second hide event');
  assert.ok(task.deletedAt);
  assert.equal('note' in task,false);
  assert.equal(T.remove(d,task,t1),false,'removing an already deleted task is a no-op');
  const parsed=D.parse(D.exportJSON(d));
  assert.equal(T.resume(parsed,t2),false);
  assert.deepEqual(T.active(parsed),[]);
});

