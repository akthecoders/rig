import {esc,button} from './views.js';

// A view is discarded on navigation. Responses can only update the dialog
// that issued the request. No payload reported by a source becomes HTML.
export async function showCatalog({read,popup,current=()=>true}){
  const initial=await read({operation:'discover'});
  if(!initial||!current())return;
  popup('MCP capabilities',`
    <p>Only approved sources from Settings or the selected manifest are listed. Searches and feedback stay here. No tool runs.</p>
    <form id="sourcesForm" class="stack"><label>What are you investigating?
      <input name="query" maxlength="200" placeholder="On-call rotation, latency, build failures…" autocomplete="off"></label>
      <div class="actions"><button type="submit" class="primary">Rank capabilities</button>
      <button type="button" id="rescan">Refresh sources</button></div>
    </form><label><input type="checkbox" id="sourceWatch"> Refresh every 30 seconds while this catalog is in the foreground</label>
    <div id="sourceCount" role="status"></div><div id="sourceList" class="stack"></div>`);
  const form=document.querySelector('#sourcesForm'),status=document.querySelector('#sourceCount');
  const panel=form.closest('dialog'),list=document.querySelector('#sourceList');
  const watch=panel.querySelector('#sourceWatch'),lifetime=new AbortController();
  let busy=false,version,timer,requestController,observing=false,expiry,expiresAt;
  const open=()=>!lifetime.signal.aborted&&form.isConnected&&panel.open;
  function stop(){
    clearTimeout(timer);watch.checked=false;
    if(observing)requestController?.abort();
  }
  function leave(){
    clearTimeout(expiry);stop();requestController?.abort();observer.disconnect();lifetime.abort();
  }
  function end(message){
    form.hidden=true;watch.parentElement.hidden=true;list.replaceChildren();
    status.textContent=message;
    leave();
  }
  function expire(){
    end('Pairing expired. Reconnect the source in Settings and reopen discovery.');
  }
  function fresh(){
    if(!open())return false;
    if(!expiresAt||Date.now()<expiresAt)return true;
    expire();
    return false;
  }
  function schedule(){
    clearTimeout(timer);
    if(watch.checked&&open()&&!document.hidden)
      timer=setTimeout(()=>void update({operation:'observe',version}),30000);
  }
  const observer=new MutationObserver(()=>{if(!open())leave()});
  observer.observe(panel,{childList:true,attributes:true,attributeFilter:['open']});
  panel.addEventListener('close',leave,{once:true,signal:lifetime.signal});
  window.addEventListener('pagehide',leave,{once:true,signal:lifetime.signal});
  window.addEventListener('blur',stop,{signal:lifetime.signal});
  window.addEventListener('focus',fresh,{signal:lifetime.signal});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();else fresh()},{signal:lifetime.signal});
  watch.onchange=()=>{if(watch.checked)schedule();else stop()};
  const render=data=>{
    clearTimeout(expiry);
    expiresAt=data.expiresAt;
    if(!fresh())return;
    if(expiresAt)expiry=setTimeout(expire,Math.max(0,expiresAt-Date.now()));
    const prior=version,delta=data.drift;
    version=data.version;
    const change=delta&&(delta.added||delta.changed||delta.removed)?
      ' · '+delta.added+' added, '+delta.changed+' changed, '+delta.removed+' removed':'';
    const hidden=data.withheld?' · '+data.withheld+' withheld for possible private values':'';
    const lease=expiresAt?' · Pairing expires '+new Date(expiresAt).toLocaleTimeString():'';
    status.textContent=data.sources+(data.sources===1?' source':' sources')+' · '+data.entries.length+
      (data.entries.length===1?' capability':' capabilities')+hidden+' · Checked '+new Date().toLocaleTimeString()+change+lease;
    if(prior===version&&list.childElementCount)return;
    list.innerHTML=data.entries.map(entry=>`<section class="thread">
      <strong>${esc(entry.name)}</strong><br><small>${esc(entry.source)} · ${esc(entry.protocol)} · ${esc(entry.kind)} · ${esc(entry.match)}</small>
      ${entry.reasons?.length?`<div><small>${entry.reasons.map(esc).join(' · ')}</small></div>`:''}
      ${entry.usefulness?.useful||entry.usefulness?.lessUseful?`<small>Ratings for this topic in this task · ${esc(entry.usefulness.useful)} useful, ${esc(entry.usefulness.lessUseful)} less useful</small>`:''}
      <div class="actions">${[true,false].map(helpful=>`<button type="button" data-index="${entry.index}" data-help="${helpful}" aria-pressed="${entry.helpful===helpful}" class="${entry.helpful===helpful?'primary':''}">${helpful?'Useful':'Less useful'}</button>`).join('')}</div>
      </section>`).join('');
  };
  async function update(request){
    if(!fresh())return leave();
    if(busy)return;
    observing=request.operation==='observe';
    if(observing&&(!watch.checked||document.hidden||!document.hasFocus())){stop();return}
    clearTimeout(timer);
    busy=true;
    requestController=new AbortController();
    const {signal}=requestController;
    form.inert=true;list.inert=true;
    if(!observing){list.replaceChildren();status.textContent='Checking current access and source metadata…'}
    try{
      const data=await read(request,signal);
      if(data&&open()&&!signal.aborted)render(data);
    }catch(error){
      if(open()&&!signal.aborted){
        end(error?.connectorPause?error.connectorPause+' Close and reopen discovery.':
          'The catalog changed or access is unavailable. Close and reopen discovery.');
      }
    }finally{busy=false;observing=false;requestController=undefined;form.inert=false;list.inert=false;schedule()}
  }
  form.onsubmit=event=>{event.preventDefault();void update({operation:'rank',query:form.elements.query.value})};
  form.querySelector('#rescan').onclick=()=>void update({operation:'refresh'});
  list.onclick=event=>{
    const vote=event.target.closest('[data-index]');
    if(vote)void update({operation:'rate',version,index:Number(vote.dataset.index),helpful:vote.dataset.help==='true'});
  };
  render(initial);if(open())form.elements.query.focus();
}

export function showPlan(data,popup){
  const preview=!!data.planId,running=data.status==='running';
  const rows=data.steps.map(step=>`<section class="thread"><div class="row">
    <strong>${esc(step.source)}</strong><small>${esc(preview?'Planned':step.state)}</small></div>
    ${step.observations?.length?`<details><summary>Inspect observations</summary><pre>${esc(JSON.stringify(step.observations,null,2))}</pre></details>`:''}
  </section>`).join('');
  const actions=preview?button('start-reads','Run approved reads','primary'):
    running?button('read-progress','Check progress','primary')+button('cancel-reads','Cancel'):'';
  popup('Parallel investigation',`<p>Fictional Relay sources · ${preview?'Review the plan before reading':esc(data.status)+' · '+data.calls+' calls'}. No changes are sent.</p>
    <div class="actions">${actions}</div>${rows}`);
}
