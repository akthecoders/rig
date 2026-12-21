import {esc} from './views.js';

const status={recent:'Recent report',historical:'Historical report',conflict:'Reports disagree',unknown:'Unverified event time'};
const digest=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const id=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
const count=(v,max,min=0)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const time=value=>count(value,253402300799999);
function validRow(row,asOf){
  const note=entry=>typeof entry.summary==='string'&&entry.summary.length>0&&entry.summary.length<=640&&
    !/[\p{Cc}\p{Cf}]/u.test(entry.summary)&&Array.isArray(entry.fileIds)&&count(entry.fileIds.length,row.total,1)&&
    entry.fileIds.every(id)&&new Set(entry.fileIds).size===entry.fileIds.length;
  return [row.workItemId,row.taskId,row.sessionId].every(id)&&digest(row.basis)&&Object.hasOwn(status,row.status)&&
    time(row.receivedAt)&&(row.validUntil===undefined||time(row.validUntil)&&row.validUntil>asOf)&&
    count(row.total,128,1)&&count(row.unread,row.total,1)&&count(row.omittedChanges,row.unread)&&
    Array.isArray(row.changes)&&count(row.changes.length,Math.min(4,row.unread-row.omittedChanges),1)&&
    row.changes.every(note)&&Array.isArray(row.nextChecks)&&row.nextChecks.length<=2&&row.nextChecks.every(note)&&
    new Set([...row.changes,...row.nextChecks].flatMap(n=>n.fileIds)).size<=row.total;
}
function lifetime(reply,project,started){
  const {updates,asOf,validUntil,validForMs,omitted,unavailable}=reply,now=Date.now();
  if(reply.version!==1||reply.projectId!==project||!digest(reply.basis)||!count(validForMs,5000,1)||
    !time(asOf)||asOf>now||!count(omitted,Number.MAX_SAFE_INTEGER)||!count(unavailable,8)||
    !Array.isArray(updates)||updates.length+unavailable>8||!updates.every(row=>validRow(row,asOf))||
    new Set(updates.map(row=>row.taskId)).size!==updates.length)throw Error();
  const limit=Math.min(...updates.map(row=>row.validUntil??Infinity));
  if((validUntil??Infinity)!==limit)throw Error();
  const ms=Math.min(limit-asOf,validForMs);
  return Math.min(started+ms-performance.now(),asOf+ms-now);
}
function notes(heading,list){
  return list.length?`<h4>${heading}</h4><ul>${list.map(n=>`<li>${esc(n.summary)}
    <details><summary data-action="incident-citations">Sources · ${n.fileIds.length}</summary>
      ${n.fileIds.map(file=>`<code>${esc(file)}</code>`).join('')}</details></li>`).join('')}</ul>`:'';
}
function detail(rows,title){
  return rows.map(row=>`<article>
      <h3>${esc(title(row) || 'Task '+row.taskId.slice(0,8))} · ${status[row.status]}</h3>
      <p>${row.unread} of ${row.total} snapshots unread · Received ${esc(new Date(row.receivedAt).toLocaleString())}</p>
      ${notes('What changed',row.changes)}
      ${row.omittedChanges?`<p>${row.omittedChanges} more changes in the intake session.</p>`:''}
      ${notes('Suggested next checks',row.nextChecks)}</article>`).join('');
}

// One reader per visible desktop. Do not rebuild the editor, mutate inbox
// state, speak a notification or reuse the view after a focus/identity change.
export function showIncidentUpdates(host,{project,current,visible,request,title}){
  if(!host)return;
  const scope=new AbortController(),signal=scope.signal;
  let expiry,timer,controller,basis,expiresAt=0,next=0,suspended=false;
  function clear(message=''){
    clearTimeout(expiry);
    basis=undefined;expiresAt=0;
    host.textContent=message;
    host.hidden=!message;
  }
  function stop(){
    if(signal.aborted)return;
    scope.abort();observer.disconnect();pause();
  }
  function pause(){
    controller?.abort();controller=undefined;
    clearTimeout(timer);timer=undefined;next=0;
    if(!host.hidden||basis)clear();
  }
  const available=()=>!suspended&&!signal.aborted&&host.isConnected&&current()&&visible()&&!document.hidden&&document.hasFocus();
  function render(report,remaining){
    const {unavailable,omitted,updates}=report;
    const fresh=basis===report.basis&&performance.now()<expiresAt;
    clearTimeout(expiry);
    expiresAt=performance.now()+remaining;
    expiry=setTimeout(()=>clear(),Math.ceil(remaining));
    // Preserve expansion and keyboard focus for an unchanged inventory.
    if(fresh)return;
    basis=report.basis;
    const counts=[];
    if(updates.length)counts.push(updates.length+' unread incident'+(updates.length===1?'':'s'));
    if(unavailable)counts.push(unavailable+' unavailable');
    if(omitted)counts.push(omitted+' more intakes');
    if(!counts.length){host.replaceChildren();host.hidden=true;return}
    host.hidden=false;
    const label=counts.join(' · ')+(updates.some(row=>row.status==='conflict')?' · Reports disagree':'');
    host.innerHTML=updates.length?
      `<details><summary data-action="incident-details">${esc(label)}</summary><div data-update-details></div></details>`:
      `<span>Incident updates · ${esc(label)}</span>`;
    const panel=host.querySelector('details');
    panel?.addEventListener('toggle',()=>{
      if(!available()||performance.now()>=expiresAt||basis!==report.basis){pause();return}
      panel.querySelector('[data-update-details]').innerHTML=panel.open?
        `<p>From the selected project. Reading this summary keeps the original incidents unread.</p>${detail(updates,title)}`:'';
    });
  }
  async function tick(){
    if(signal.aborted||!host.isConnected||!current())return stop();
    if(!available())return pause();
    if(controller||timer)return;
    if(performance.now()<next){
      timer=setTimeout(()=>{timer=undefined;void tick()},Math.ceil(next-performance.now()));
      return;
    }
    const attempt=controller=new AbortController(),started=performance.now();
    next=started+3800;
    try{
      const reply=await request(attempt.signal);
      if(controller!==attempt||!available())return;
      const remaining=lifetime(reply,project,started);
      if(remaining<=0){clear();next=performance.now()+500;return}
      render(reply,remaining);
      next=Math.min(next,performance.now()+Math.max(500,remaining*.8));
    }catch{
      if(controller===attempt&&available())clear('Incident updates unavailable');
    }finally{
      if(controller===attempt){
        controller=undefined;
        next=Math.max(next,performance.now()+250);
        void tick();
      }
    }
  }
  const observer=new MutationObserver(()=>void tick());
  observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['open','inert']});
  for(const event of ['pagehide','blur'])window.addEventListener(event,()=>{suspended=true;pause()},{signal});
  for(const event of ['pageshow','focus'])window.addEventListener(event,()=>{suspended=false;void tick()},{signal});
  document.addEventListener('visibilitychange',tick,{signal});
  void tick();
  return stop;
}
