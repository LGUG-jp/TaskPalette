const test = require('node:test'), assert = require('node:assert/strict');
const D = require('../js/data.js'), C = require('../js/routine-calendar.js'),
  R = require('../js/routine-model.js'), Notice = require('../js/routine-notice.js');
const at = s => new Date(s);

test('registration receipt selects only live newly registered routines from the acknowledged batch', () => {
  const doc = D.empty(), now = at('2026-12-27T10:00:00');
  const old = R.add(doc, '架空の既存', C.defaults(), now);
  const start = doc.events.length;
  D.create(doc, 'task', '架空タスク', now);
  const live = R.add(doc, '同名', {...C.defaults(), frequency:'weekly', weekdays:[1]}, now);
  const removed = R.add(doc, '同名', C.defaults(), now);
  R.remove(doc, removed, now);
  const batch = doc.events.slice(start);
  const receipt = Notice.capture(doc.items, batch);
  assert.deepEqual(receipt.map(t=>t.id), [live.id]);
  assert.deepEqual(Notice.capture(doc.items, []), []);
  assert.deepEqual(Notice.capture(doc.items, [{op:'return', target:old.id}]), []);
  // The write acknowledgement may arrive after another local edit.
  live.weekdays[0] = 2;
  assert.deepEqual(receipt[0].weekdays, [1]);
  assert.equal(Notice.message(receipt, now), 'ルーチンを登録しました（待機中・次回 2026/12/28 00:00）');
  assert.equal(Notice.message(receipt, at('2026-12-28T00:00:00')), 'ルーチンを登録しました');
});

test('message uses local schedule, adjusted dates, uncertainty and all skipped weekdays', () => {
  const now = at('2026-12-27T10:00:00'), d = D.empty();
  const add = opts => R.add(d, '架空', {...C.defaults(), ...opts}, now);
  const active = add({time:'09:00'});
  const later = add({time:'13:30'});
  const holiday = add({frequency:'annual', month:1, monthDay:1, holidayMode:'after'});
  const skipped = add({frequency:'weekly', weekdays:[0], holidayMode:'skip', weekend:true, holidays:false});
  const future = R.add(d, '収録外', {...C.defaults(), frequency:'annual', month:1, monthDay:1, holidayMode:'after'}, at('2027-12-31T10:00:00'));
  assert.equal(Notice.message([active], now), 'ルーチンを登録しました');
  assert.equal(Notice.message([later], now), 'ルーチンを登録しました（待機中・次回 2026/12/27 13:30）');
  assert.match(Notice.message([holiday], now), /待機中・次回 2027\/01\/04 00:00/);
  assert.match(Notice.message([skipped], now), /待機中・次回未定.*対象曜日はすべてスキップ/);
  assert.match(Notice.message([future], at('2027-12-31T10:00:00')), /2028\/01\/01 00:00.*祝日調整未確定/);
  assert.equal(Notice.message([], now), '');
});

test('batched registrations use one concise notification with active/waiting counts and earliest occurrence', () => {
  const now = at('2026-12-27T10:00:00'), d = D.empty();
  const a = R.add(d, '架空A', C.defaults(), now);
  const b = R.add(d, '架空B', {...C.defaults(), time:'23:00'}, now);
  const c = R.add(d, '架空C', {...C.defaults(), time:'13:00'}, now);
  assert.equal(Notice.message([a,b,c], now), 'ルーチンを3件登録しました（やること1件・待機中2件・最短次回 2026/12/27 13:00）');
});
