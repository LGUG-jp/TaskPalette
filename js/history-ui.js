'use strict';
// The card follows today; the dialog follows today until a past date is selected.
function historyControls({getDoc,commit,button}) {
  const H=PaletteHistory, D=PaletteData, lower='0001-01-01';
  let panel, date, prev, next, todayButton, summary, rows, chosen=null, lastPress;
  const showing=()=>dialog.open && panel?.isConnected;
  // Only a completion from this tab can start a shortcut. Ordinary renders
  // recheck eligibility without restarting its lifetime.
  let quick=null;
  function clearQuick() {
    if(!quick) return;
    clearTimeout(quick.timer);
    quick.slot.remove();
    quick=null;
  }
  function offerUndo(eventId) {
    clearQuick();
    quick={eventId,doc:getDoc(),slot:element('span','','undo-slot')};
  }
  function syncQuick(entries) {
    if(!quick) return;
    const pending=quick;
    const entry=entries.find(r=>r.id===pending.eventId);
    if(pending.doc!==getDoc() || !entry?.canUndo) return clearQuick();
    const {slot}=pending;
    if(slot.isConnected) return;
    const routine=entry.kind==='routine';
    const fallback=$(routine?'#new-routine':'#add input');
    const btn=button('',()=>{
      if(quick!==pending || !btn.isConnected) return;
      clearQuick();
      if(pending.doc===getDoc() && H.undo(getDoc(),entry.id)) commit();
      fallback.focus({preventScroll:true});
    });
    btn.className='quick-undo';
    btn.title=entry.name+' の完了を元に戻す';
    btn.setAttribute('aria-label',btn.title);
    btn.append(element('span',entry.name,'undo-name'),element('span','↶ 元に戻す','undo-label'));
    slot.append(btn);
    $(routine?'#routine-count':'#task-count').after(slot);

    let remaining=10000, started;
    function resume() {
      if(quick!==pending || pending.timer || btn.matches(':hover,:focus')) return;
      started=performance.now();
      pending.timer=setTimeout(()=>{if(quick===pending) clearQuick();},remaining);
    }
    function pause() {
      if(!pending.timer) return;
      clearTimeout(pending.timer);
      pending.timer=null;
      remaining=Math.max(0,remaining-(performance.now()-started));
    }
    btn.onmouseenter=btn.onfocus=pause;
    btn.onmouseleave=btn.onblur=resume;
    resume();
  }
  function select(value) {
    const today=D.day(new Date());
    if(!D.date(value) || value<lower || value>today) { date.value=chosen || today; return; }
    chosen=value===today?null:value;
    lastPress=null;
    refresh();
  }
  function open() {
    show('完了履歴',[]);
    chosen=null;
    lastPress=null;
    panel=element('section','','history-panel');
    const nav=element('div','','history-nav');
    date=document.createElement('input');
    date.type='date';date.min=lower;date.setAttribute('aria-label','履歴の日付');
    const anchor=()=>D.date(date.value)?date.value:chosen||D.day(new Date());
    prev=button('前日',()=>select(PaletteCalendar.plus(anchor(),-1)));
    next=button('翌日',()=>select(PaletteCalendar.plus(anchor(),1)));
    todayButton=button('今日',()=>select(D.day(new Date())));
    nav.append(prev,date,next,todayButton);
    date.onchange=()=>select(date.value);
    summary=element('p','','history-summary');summary.setAttribute('role','status');
    rows=element('ul','','history-list');
    panel.append(nav,summary,rows);
    $('#contents').replaceChildren(panel);
    refresh();
  }
  function refresh(replay,todayRows,now=new Date()) {
    if(todayRows) syncQuick(todayRows);
    if(!showing()) return;
    const today=D.day(now);
    if(chosen && chosen>=today) chosen=null;
    const day=chosen || today;
    date.max=today;date.value=day;prev.disabled=day<=lower;next.disabled=day>=today;
    const entries=(!chosen && todayRows) || H.project(getDoc(),day,now,replay);
    summary.textContent=(chosen?'過去の完了':'今日の完了')+'　'+entries.length+'件'+(chosen?'（閲覧のみ）':'');
    const focusedId=rows.contains(document.activeElement) && document.activeElement.dataset.completionId;
    const scroll=dialog.scrollTop;
    let refocus;
    const fragment=document.createDocumentFragment();
    for(const r of entries) {
      const li=element('li','','history-row');
      const dot=element('span','●','done-dot');dot.setAttribute('aria-hidden','true');
      const time=element('time',r.localTime ?? new Date(r.at).toTimeString().slice(0,5));
      time.dateTime=r.at;
      if(!r.localTime) time.title='旧形式の記録：この端末の時刻で表示';
      const kind=element('span',r.kind==='routine'?'ルーチン':'通常','history-kind');
      li.append(dot,time,kind,element('span',r.name,'history-name'));
      if(r.canUndo) {
        const undo=button('取消',e=>{
          // A removed/stale button never operates on a different completion.
          if(!showing() || !undo.isConnected) return;
          // After layout shifts, a second physical click at the same point can
          // hit the next row rather than the original (now removed) button.
          if(e.detail && lastPress && performance.now()-lastPress.t<550 &&
             Math.hypot(e.clientX-lastPress.x,e.clientY-lastPress.y)<8) return;
          if(e.detail) lastPress={t:performance.now(),x:e.clientX,y:e.clientY};
          if(H.undo(getDoc(),r.id)) commit();
          else refresh();
          // Do not move keyboard focus straight onto another destructive button.
          date.focus({preventScroll:true});
        });
        undo.title=r.name+' の完了を取り消す';
        undo.dataset.completionId=r.id;
        if(r.id===focusedId) refocus=undo;
        li.append(undo);
      }
      fragment.append(li);
    }
    if(!entries.length) fragment.append(element('li','この日の完了はありません。','history-empty'));
    rows.replaceChildren(fragment);
    if(focusedId) {
      dialog.scrollTop=scroll;
      (refocus || date).focus({preventScroll:true});
    }
  }
  return {open,refresh,offerUndo,clearQuick};
}
