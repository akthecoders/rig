import {esc} from './views.js';

const labels=['service','environment','job','instance','region','namespace','cluster'];
const phrase=value=>String(value).replaceAll('_',' ');
const stamp=time=>new Date(time).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'UTC',hour12:false});
const field=(name,label,required=true,attrs='maxlength="96"')=>
  `<label>${label}<input name="${name}" ${required?'required':''} ${attrs} spellcheck="false" autocorrect="off" autocapitalize="none" autocomplete="off"></label>`;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const nonce=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);

function exactWindow(query,target){
  if(query?.version!==1||!Number.isSafeInteger(query?.to)||query.to%1000||query.to>Date.now()||
    query.from!==query.to-target.rangeSeconds*1000||!same(query.target,target))return false;
  const values={__name__:target.metric,...target.labels};
  const expression='{'+Object.entries(values).map(([k,v])=>k+'="'+v+'"').join(',')+'}['+target.rangeSeconds+'s]';
  return query.expression===expression&&query.endpoint==='http://127.0.0.1:'+target.port+
    '/api/v1/query?query='+encodeURIComponent(expression)+'&time='+query.to/1000;
}

function exactPull(reply,port,{fields,repository,citations}){
  const {target}=reply;
  return target?.provider==='github_pull'&&target.port===port&&target.project===repository&&
    Number.isSafeInteger(target.number)&&target.number>0&&
    reply.endpoint==='http://127.0.0.1:'+port+'/repos/'+repository+'/pulls/'+target.number&&
    reply.deliveryId===fields.deliveryId&&reply.revision===fields.expectedRevision&&reply.proofId===fields.proofId&&
    ['branchPolicyFileId','pipelineFileId'].every(key=>fields[key]===reply[key])&&
    ['policy','pipeline'].every(key=>citations?.[key]?.fileId&&same(citations[key],reply.citations?.[key]));
}

function points({status,reason,observedAt,points,omitted,gaps}){
  if(!['unknown','limited','reported'].includes(status)||points.length>24||status==='unknown'&&points.length)throw Error();
  return `<strong>Samples · ${esc(status)}</strong><p>${esc(reason)}</p>
    ${gaps.map(note=>`<p>${esc(note)}</p>`).join('')}
    ${points.length?`<p>Read at ${esc(stamp(observedAt))} UTC${omitted?' · '+esc(omitted)+' earlier samples omitted':''}</p>
      <dl class="relaySamples">${points.map(row=>`<div><dt>${esc(stamp(row.at))}</dt><dd>${esc(row.value)}</dd></div>`).join('')}</dl>`:''}`;
}

function comparisons(observation){
  const r=observation;
  if(r?.origin!=='supplied_relay'||r.effects?.length!==0||['applicationAllowed','submissionAllowed','executionAllowed',
    'retryAllowed'].some(flag=>r[flag]!==false)||r.rollback!=='not_observed')throw Error();
  const labels=[['Branches',r.refsMatch],['Base',r.baseMoved===false],['Head',r.headMoved===false],
    ['Protection',r.protectionMatches],['Title',r.titleMatches],['Description',r.bodyMatches]];
  if(r.status==='reported_match'&&(r.ciStatus!=='reported_pass'||labels.some(([,match])=>match!==true)))throw Error();
  return `<strong>Pull request · ${esc(phrase(r.status))}</strong><p>${esc(r.reason)}</p>
    <p>Supplied CI · ${esc(phrase(r.ciStatus))}. No publication, merge or retry.</p>
    ${r.status==='unknown'?'':`<p>Observed at ${esc(stamp(r.observedAt))} UTC</p>
      <dl class="relaySamples">${labels.map(([label,match])=>`<div><dt>${label}</dt><dd>${match===true?'Matches':'Review'}</dd></div>`).join('')}</dl>`}`;
}

// A disclosure owns its request and ticket. No observation becomes part of
// the thread, assistant context, task status, saved CI or incident history.
export function mountObservation(host,{basis,pull,call,current,lost}){
  if(!host)return;
  const metric=!pull;
  host.innerHTML=`<details class="relayReview" data-relay="${metric?'metric':'pull'}">
    <summary>${metric?'Inspect a Prometheus window':'Compare a GitHub pull request'}</summary>
    <p>${metric?'Select one metric and its exact labels. Rig displays raw sample times and gaps.':
      'Use the reviewed repository and the PR number in the selected branch policy. The relay must include branch refs and protection.'}
      Only the reviewed GET goes to your local relay. No credentials or work text are sent.</p>
    <form class="relayForm" autocomplete="off">
      <div class="relayFields">${field('port','Local relay port',true,'inputmode="numeric" pattern="[1-9][0-9]{3,4}" maxlength="5"')}
        ${metric?field('metric','Metric')+field('service','Service')+field('environment','Environment')+
          '<label>Window<select name="range"><option value="300">5 minutes</option><option value="900">15 minutes</option><option value="1800">30 minutes</option><option value="3600">1 hour</option></select></label>':''}
      </div>
      ${metric?`<details><summary>Additional labels</summary><div class="relayFields">
        ${labels.slice(2).map(key=>field(key,key[0].toUpperCase()+key.slice(1),false)).join('')}</div></details>`:''}
      <button class="ub" type="submit" data-action="relay-review">Review request</button>
    </form>
    <div role="status" data-relay-status></div>
    <div data-relay-comparison></div>
    <div class="actions"><button class="ub mainact" type="button" data-action="relay-read" hidden>Read once</button>
      <button class="ub" type="button" data-action="relay-clear" hidden>Clear review</button></div></details>`;
  const root=host.firstElementChild,form=root.querySelector('form'),status=root.querySelector('[data-relay-status]');
  const result=root.querySelector('[data-relay-comparison]'),read=root.querySelector('[data-action=relay-read]');
  const clear=root.querySelector('[data-action=relay-clear]'),submit=form.querySelector('button');
  let review,controller,expires,cleanup,last=0;
  const active=()=>root.isConnected&&root.open&&current()&&!document.hidden&&document.hasFocus();
  const valid=({reply,started,deadline})=>active()&&Date.now()>=started&&Date.now()<reply.expiresAt&&performance.now()<deadline;
  function reset(message=''){
    ++last;controller?.abort();controller=undefined;clearTimeout(expires);
    cleanup?.();cleanup=review=undefined;
    status.textContent=message;result.replaceChildren();read.hidden=clear.hidden=true;submit.disabled=false;
  }
  function watch(){
    const controller=new AbortController(),signal=controller.signal;
    const cancel=()=>reset();
    const observer=new MutationObserver(()=>{if(!active())cancel()});
    observer.observe(document.body,{childList:true,subtree:true});
    window.addEventListener('blur',cancel,{signal});
    window.addEventListener('pagehide',cancel,{signal});
    document.addEventListener('visibilitychange',cancel,{signal});
    cleanup=()=>{controller.abort();observer.disconnect()};
  }
  const expired=()=>reset('The observation expired. Review a new request.');
  function fail(error,generation){
    if(last!==generation)return;
    reset('Unable to verify this request. Recheck the selection and review again.');
    if(error?.accessLost)lost(error);
  }
  root.addEventListener('toggle',()=>{if(!root.open)reset()});
  clear.onclick=()=>{reset();submit.focus()};
  form.oninput=()=>reset();
  form.onchange=()=>reset();
  form.onsubmit=async event=>{
    event.preventDefault();event.stopPropagation();
    if(!active()||controller)return;
    reset();
    const generation=last,started=Date.now(),tick=performance.now(),data=Object.fromEntries(new FormData(form));
    const port=Number(data.port);
    if(!Number.isInteger(port)||String(port)!==data.port||port<1024||port>65535)return reset('Choose port 1024–65535.');
    const target=metric?{port,metric:data.metric,rangeSeconds:Number(data.range),
      labels:Object.fromEntries(labels.filter(key=>data[key]).sort().map(key=>[key,data[key]]))}:undefined;
    watch();controller=new AbortController();submit.disabled=true;clear.hidden=false;status.textContent='Checking the selection…';
    try{
      const reply=await (metric?call('incident.metricReview',{basis,target},controller.signal):
        call('delivery.pullReview',{...pull.fields,port},controller.signal));
      if(generation!==last)return;
      const deadline=tick+(reply.expiresAt-started),ticket={reply,started,deadline,target,port};
      if(!valid(ticket)||reply.version!==1||!Number.isSafeInteger(reply.expiresAt)||reply.expiresAt>Date.now()+60000||
         (metric?reply.basis!==basis||!nonce(reply.metricToken)||!exactWindow(reply,target)||reply.expiresAt>reply.to+60000:
           !nonce(reply.pullToken)||!exactPull(reply,port,pull)))throw Error();
      review=ticket;controller=undefined;
      status.textContent='One read available until '+stamp(reply.expiresAt)+' UTC';
      result.innerHTML=`<code>GET ${esc(reply.endpoint)}</code>${metric?`<p>${esc(reply.expression)}</p>`:''}`;
      read.hidden=false;read.focus({preventScroll:true});
      expires=setTimeout(expired,Math.max(0,Math.min(deadline-performance.now(),reply.expiresAt-Date.now())));
    }catch(e){fail(e,generation)}
  };
  read.onclick=async()=>{
    const r=review;
    if(!r||controller)return;
    if(!valid(r))return expired();
    const generation=last,{reply}=r;
    review=undefined;controller=new AbortController();read.hidden=true;clear.focus({preventScroll:true});
    status.textContent='Reading the selected relay…';
    try{
      const response=await (metric?call('incident.metricRead',{basis,metricToken:reply.metricToken},controller.signal):
        call('delivery.pullRead',{...pull.fields,pullToken:reply.pullToken},controller.signal));
      if(generation!==last)return;
      if(!valid(r)||response.version!==1||response.expiresAt!==reply.expiresAt||
        (metric?response.basis!==basis||!exactWindow(response.query,r.target)||response.query.endpoint!==reply.endpoint:
          !exactPull(response,r.port,pull)||response.endpoint!==reply.endpoint))throw Error();
      const html=metric?points(response.reading):comparisons(response.observation);
      result.innerHTML=`<code>GET ${esc(reply.endpoint)}</code>${html}`;
      status.textContent='Local relay report · clears at '+stamp(reply.expiresAt)+' UTC';
    }catch(e){fail(e,generation)}
  };
}
