import {esc,button} from './views.js';

// A view is discarded on navigation. Responses can only update the dialog
// that issued the request. No payload reported by a source becomes HTML.
export async function showCatalog({read,popup,current=()=>true}){
  const initial=await read({operation:'discover'});
  if(!initial||!current())return;
  popup('MCP capabilities',`
    <p>Only the launcher’s approved local sources are listed. Searches and feedback stay here. No tool runs.</p>
    <form id="sourcesForm" class="stack"><label>What are you investigating?
      <input name="query" maxlength="200" placeholder="On-call rotation, latency, build failures…" autocomplete="off"></label>
      <div class="actions"><button type="submit" class="primary">Rank capabilities</button>
      <button type="button" id="rescan">Refresh sources</button></div>
    </form><div id="sourceCount" role="status"></div><div id="sourceList" class="stack"></div>`);
  const form=document.querySelector('#sourcesForm'),status=document.querySelector('#sourceCount');
  const panel=form.closest('dialog'),list=document.querySelector('#sourceList');
  let busy=false,version;
  const render=data=>{
    version=data.version;
    status.textContent=data.sources+' sources · '+data.entries.length+' capabilities';
    list.innerHTML=data.entries.map(entry=>`<section class="thread">
      <strong>${esc(entry.name)}</strong><br><small>${esc(entry.source)} · ${esc(entry.protocol)} · ${esc(entry.kind)} · ${esc(entry.match)}</small>
      <div class="actions">${[true,false].map(helpful=>`<button type="button" data-index="${entry.index}" data-help="${helpful}" aria-pressed="${entry.helpful===helpful}" class="${entry.helpful===helpful?'primary':''}">${helpful?'Useful':'Less useful'}</button>`).join('')}</div>
      </section>`).join('');
  };
  async function update(request){
    if(busy||!panel.open)return;
    busy=true;
    form.inert=true;list.replaceChildren();
    status.textContent='Checking current access and source metadata…';
    try{
      const data=await read(request);
      if(form.isConnected&&panel.open)render(data);
    }catch{
      if(form.isConnected){
        status.textContent='The catalog changed or access is unavailable. Close and reopen discovery.';
        form.hidden=true;
      }
    }finally{busy=false;form.inert=false}
  }
  form.onsubmit=event=>{event.preventDefault();void update({operation:'rank',query:form.elements.query.value})};
  form.querySelector('#rescan').onclick=()=>void update({operation:'refresh'});
  list.onclick=event=>{
    const vote=event.target.closest('[data-index]');
    if(vote)void update({operation:'rate',version,index:Number(vote.dataset.index),helpful:vote.dataset.help==='true'});
  };
  render(initial);form.elements.query.focus();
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
