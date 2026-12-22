import {openDiscovery} from './discovery.js';
import {bindIntake} from './settings.intake.js';

const $=selector=>document.querySelector(selector);
const els={
  direct:$('#direct-fields'), addDirect:$('#add-direct'),
  config:$('#configuration'), content:$('#settings-content'), startup:$('#startup'), routes:$('#route-fields'),
  providers:$('#provider-fields'), connectors:$('#connector-fields'), timeout:$('#timeout'), save:$('#save'), refresh:$('#refresh'),
  savebar:$('#savebar'), saveState:$('#save-state'), consent:$('#consent'), consentSummary:$('#consent-summary'),
  notice:$('#notice'), addProvider:$('#add-provider'), addConnector:$('#add-connector'), discovered:$('#discovered'),
  diagnostics:$('#diagnostic-form'), diagnosticRole:$('#diagnostic-role'), diagnosticText:$('#diagnostic-text'),
  diagnosticTarget:$('#diagnostic-target'), diagnosticContext:$('#diagnostic-context'), diagnosticFile:$('#diagnostic-file'),
  diagnosticResult:$('#diagnostic-result'), audio:$('#diagnostic-audio'), runDiagnostic:$('#run-diagnostic'),
  assistant:$('#assist-form'), assistText:$('#assist-text'), assistTarget:$('#assist-target'), ask:$('#ask-assistant'),
  assistStatus:$('#assist-status'),
  suggestion:$('#suggestion'), suggestionText:$('#suggestion-text'), apply:$('#apply-suggestion')
};
const roles={
  chat:['Chat','Questions, attached context and selected document passages with their discussion'],
  code:['Code','Request and explicitly supplied code or context'],
  transcribe:['Transcription','Recorded microphone audio or a selected WAV'],
  speak:['Speech output','Text selected for playback'],
  image:['Image understanding','Selected image and prompt'],
  video:['Video understanding','Selected video and prompt'],
  embed:['Embedding comparison','One question and reviewed sections from a single source in Knowledge, or a single sample in Diagnostics.'],
  control:['Assistant control','Typed settings requests and available settings choices']
};
const providerTypes={ollama:'Ollama',compatible:'OpenAI-compatible',gateway:'Rig gateway'};
const capabilities={
  builtin:['chat','code','transcribe','speak','control'],
  ollama:['chat','code','image','control','embed'],
  compatible:['chat','code','transcribe','speak','image','control','embed'],
  gateway:Object.keys(roles)
};
const fixtures={relay:'Relay fixture',media:'Media fixture',work:'Work fixture'};
const protocols={current:'Current',legacy:'Legacy'};
const builtinModels={chat:'Qwen',code:'Qwen',control:'Qwen',transcribe:'Whisper',speak:'macOS'};
const chatControl='$chat';
const fallbackPolicy='Rig can send the same input once to an enabled fallback if the primary provider is inactive, refuses the connection or returns HTTP 429, 502, 503 or 504. A model refusal, failed authentication, cancellation or invalid response stops the request.';
$('#fallback-policy').textContent=fallbackPolicy;
const modelModes={'model-free':'No model routes enabled','local-only':'On-device routes only',
  'provider-only':'Configured provider routes only','mixed':'On-device and configured provider routes'};
const routeStates={ready:'Enabled',inactive:'Provider disabled for this session',unavailable:'Runtime unavailable',disabled:'Disabled'};
const idPattern=/^[a-z][a-z0-9-]{0,31}$/;
const maxProviders=8,maxConnectors=8;
const recordProviders={github_issue:'GitHub issues',github_pull:'GitHub pull requests',gitlab_issue:'GitLab issues',jira_issue:'Jira Cloud issues',
  confluence_page:'Confluence pages'};
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const options=(values,selected)=>Object.entries(values).map(([value,label])=>
  `<option value="${escape(value)}"${selected===value?' selected':''}>${escape(label)}</option>`).join('');

const incoming=/^#key=([a-f0-9]{64})$/.exec(location.hash);
if(incoming){
  sessionStorage.setItem('rig',incoming[1]);
  history.replaceState(null,'',location.pathname+location.search);
}
const key=sessionStorage.getItem('rig');
const nativeSettings=!!window.webkit?.messageHandlers?.rigNavigate;
const sampleFileRoles=['image','video','transcribe'];
if(!window.opener){
  $('.exit').hidden=true;
  $('.brand').removeAttribute('href');
}
let saved,draft,original,pending=false,refreshing=false,saveUnknown=false,suggestion,noticeTimer,audioURL;
let draftGeneration=0;
// IDs are editable and can temporarily collide with an unrelated provider.
// Keep row identity out of the wire format, including during a rename.
const routeOwners=new WeakMap(),modelChoices=new WeakMap(),probes=new WeakMap();
const sourceOrigins=new WeakMap();
let diagnosticRequest,assistRequest;
const cancelDiagnostic=document.createElement('button');
cancelDiagnostic.type='button';
cancelDiagnostic.className='button secondary';
cancelDiagnostic.textContent='Cancel sample';
cancelDiagnostic.hidden=true;
cancelDiagnostic.onclick=()=>diagnosticRequest?.abort();
els.runDiagnostic.after(cancelDiagnostic);

async function api(action,body={},format='json',revision,signal){
  const headers={'content-type':format==='wav'?'audio/wav':'application/json','x-rig-session':key};
  if(revision)headers['x-rig-revision']=revision;
  const response=await fetch('/api/'+action,{method:'POST',headers,signal,body:format==='wav'?body:JSON.stringify(body)});
  if(response.ok&&action==='speak')return response.blob();
  const data=await response.json();
  if(!response.ok)throw Object.assign(Error(data.error||'The request failed.'),{status:response.status});
  return data;
}

$('#tool-catalog').addEventListener('click',async event=>{
  const control=event.currentTarget;
  control.disabled=true;
  try{
    const account=await api('workspace',{op:'project.list'});
    if(!account.capabilities?.includes('toolCatalog.v1'))throw Error('Tool discovery is available in a private device profile.');
    const stop=new AbortController();
    const current=()=>!stop.signal.aborted&&sessionStorage.getItem('rig')===key;
    const call=(op,fields={})=>api('workspace',{op,input:{...fields,contextId:account.contextId}},'json',undefined,stop.signal);
    openDiscovery({current,call,onClose:()=>stop.abort(),onSettings:()=>{stop.abort();els.addConnector.focus();notice('Review the connection and save Settings before scanning again.')}});
  }catch(e){error(e)}finally{control.disabled=false}
});

function notice(message){
  clearTimeout(noticeTimer);
  els.notice.textContent=message;
  els.notice.hidden=false;
  noticeTimer=setTimeout(()=>els.notice.hidden=true,9000);
}

function error(reason){
  notice(reason instanceof Error?reason.message:'The request failed.');
}

function draftRoute(route,providers=draft.providers){
  if(!route)return null;
  const next={...route};
  if(route.provider!=='builtin'){
    const rows=providers.filter(p=>p.id===route.provider);
    if(rows.length!==1)throw Error('Choose a provider with a unique ID.');
    routeOwners.set(next,rows[0]);
  }
  return next;
}

function distinctProviderIDs(){
  return draft.providers.every(p=>idPattern.test(p.id)&&!['builtin','constructor','prototype'].includes(p.id))&&
    new Set(draft.providers.map(p=>p.id)).size===draft.providers.length;
}

function editorState(settings){
  const {config}=settings;
  for(const [role,fallback] of Object.entries(config.fallbacks??{})){
    if(!fallback)continue;
    const assigned=route=>route?.provider&&route.provider!=='builtin'&&route.model&&
      config.providers.some(p=>p.id===route.provider&&capabilities[p.kind]?.includes(role));
    if(!assigned(config.routes[role])||!assigned(fallback))
      throw Error('The saved fallback has an incomplete provider assignment. Refresh Settings before editing.');
  }
  const providers=config.providers.map(p=>({...p,enabled:settings.active.includes(p.id),token:'',forget:false}));
  return {
    providers,
    routes:Object.fromEntries(Object.keys(roles).map(role=>[role,draftRoute(config.routes[role],providers)])),
    fallbacks:Object.fromEntries(Object.keys(roles).map(role=>[role,draftRoute(config.fallbacks?.[role],providers)])),
    controlFallback:config.controlFallback===true,
    connectors:config.connectors.map(c=>({...c})),
    directSources:(config.directSources??[]).map(c=>({...c,port:String(c.port)})),
    timeout:String(config.timeout)
  };
}

function isDirty(){return !!draft&&JSON.stringify(draft)!==original;}

// An alias is editable. Keep a renamed row paired with its original even
// when a neighbouring row was removed or the record type changed.
function sourceChanges(config){
  const changes=[];
  for(const key of ['connectors','directSources']){
    const prior=new Set(saved.config[key]??[]);
    const rows=(config[key]??[]).map((after,index)=>{
      const before=sourceOrigins.get(draft[key][index]);
      prior.delete(before);
      return {before,after};
    });
    for(const row of rows){
      const after=row.after;
      const before=row.before??[...prior].find(item=>item.id===after.id);
      if(before){
        prior.delete(before);
        if(before.id===after.id&&(key==='connectors'?
          before.protocol===after.protocol&&before.fixture===after.fixture&&before.url===after.url?.trim():
          before.provider===after.provider&&before.project===after.project&&before.tenant===after.tenant&&
            String(before.port)===String(after.port)))continue;
      }
      changes.push({key,before,after,action:before?'Changed':'Added'});
    }
    for(const before of prior)changes.push({key,before,action:'Removed'});
  }
  return changes;
}

function setSaveState(){
  draftGeneration++;
  // Suggestions belong to the settings draft that was visible at request
  // time. A newer manual edit must never inherit an older Apply button.
  clearSuggestion();
  const dirty=isDirty();
  els.saveState.dataset.closeState=pending?'pending':saveUnknown?'unknown':dirty?'dirty':'clean';
  const message=saveUnknown?'Refresh to inspect the save outcome':pending?'Saving…':refreshing?'Refreshing…':dirty?'Unsaved changes':'Saved';
  if(els.saveState.textContent!==message)els.saveState.textContent=message;
  els.saveState.classList.toggle('dirty',dirty||saveUnknown);
  const counts=$('#source-counts'),changes=dirty&&!saveUnknown?sourceChanges(draft):[];
  const summary=changes.length?'Sources · '+['Added','Changed','Removed'].flatMap(action=>{
    const n=changes.filter(change=>change.action===action).length;
    return n?[n+' '+action.toLowerCase()]:[];
  }).join(', '):'';
  if(counts.textContent!==summary)counts.textContent=summary;
  els.save.disabled=pending||refreshing||saveUnknown||!dirty;
  els.refresh.disabled=pending||refreshing;
  els.config.inert=pending||refreshing;
  for(const button of $('#route-alternates').querySelectorAll('[data-alternate]')){
    button.disabled=!canStageAlternate(button.dataset.alternate);
  }
}

function accept(settings){
  const first=!saved;
  const next=editorState(settings);
  diagnosticRequest?.abort();
  saved=settings;
  draft=next;
  for(const key of ['connectors','directSources']){
    draft[key].forEach((source,index)=>sourceOrigins.set(source,saved.config[key][index]));
  }
  original=JSON.stringify(draft);
  saveUnknown=false;
  els.startup.hidden=true;
  els.content.hidden=false;
  els.savebar.hidden=false;
  els.discovered.hidden=true;
  resetSample();
  clearSuggestion();
  renderHistory();
  render();
  if(first){
    const hint=nativeSettings?document.documentElement.dataset.rigSettingsSection:location.hash.slice(1);
    delete document.documentElement.dataset.rigSettingsSection;
    const chosen=sections.find(({panel})=>panel.id===hint);
    if(chosen&&!window.scrollY)showSection(chosen);
  }
  scheduleSection();
}

async function refresh(){
  if(pending||refreshing||els.consent.open||isDirty()&&!confirm('Discard unsaved settings and load the saved configuration?'))return;
  refreshing=true;
  setSaveState();
  const initial=draftGeneration;
  try{
    const settings=await api('settings');
    if(initial!==draftGeneration||pending||els.consent.open){
      notice('The draft changed while refreshing. Your edits were kept.');
      return;
    }
    accept(settings);
  }
  catch(reason){error(reason);}
  finally{refreshing=false;setSaveState();}
}

function availableProvider(role,id){
  if(id==='builtin')return saved.localRoles?.includes(role)??(saved.builtin&&capabilities.builtin.includes(role));
  return draft.providers.some(p=>p.id===id&&capabilities[p.kind]?.includes(role));
}

function providersFor(role,alternate=false){
  const names={'':alternate?'No fallback':'Disabled'};
  if(!alternate){
    if(role==='control')names[chatControl]='Use chat route';
    if(availableProvider(role,'builtin'))names.builtin='On-device model';
    else if(draft.routes[role]?.provider==='builtin')names.builtin='On-device · unavailable';
  }
  for(const p of draft.providers){
    if(idPattern.test(p.id)&&p.id!=='builtin'&&capabilities[p.kind]?.includes(role))names[p.id]=p.label||p.id;
  }
  return names;
}

function pinFields(role,route,backup=false){
  const input=(field,label,length)=>`<label>${label}
    <input autocomplete="off" spellcheck="false" data-pin-role="${role}" data-assignment="${backup?'fallbacks':'routes'}"
      data-pin-field="${field}" maxlength="${length}" value="${escape(route.pin?.[field])}" placeholder="Optional"></label>`;
  return `<details class="identityPin" ${route.pin?'open':''}>
    <summary>${backup?'Fallback':'Primary'} model identity</summary>
    <small>Require the provider to report the values you enter. A missing or different value stops the request.
      Provider reports alone cannot prove which model ran.</small>
    <div>${input('reportedModel','Reported model',160)}${input('deploymentRevision','Deployment revision',128)}</div></details>`;
}

function fallbackFields(role){
  if(role==='embed')return '<small>Each comparison stays on one model so all scores use the same scale.</small>';
  const primary=draft.routes[role],route=draft.fallbacks[role];
  if(!primary||primary.provider==='builtin')return '';
  const choices=modelChoices.get(routeOwners.get(route))??[];
  return `<label>Fallback provider<select data-fallback="${role}" data-field="provider" aria-describedby="fallback-policy">
      ${options(providersFor(role,true),route?.provider??'')}</select></label>
    ${route?`<label>Fallback model<input maxlength="160" data-fallback="${role}" data-field="model" required
        value="${escape(route.model)}" placeholder="Model ID" ${choices.length?`list="fallback-models-${role}"`:''}>
        ${choices.length?`<datalist id="fallback-models-${role}">${choices.map(model=>`<option value="${escape(model)}"></option>`).join('')}</datalist>`:''}
      </label>
      ${role==='speak'?`<label class="wide">Fallback voice <small>Optional</small>
        <input maxlength="160" data-fallback="speak" data-field="voice" value="${escape(route.voice)}"></label>`:''}${pinFields(role,route,true)}`:''}`;
}

function clearFallback(role){
  if(!draft.fallbacks[role])return;
  draft.fallbacks[role]=null;
  notice(roles[role][0]+' fallback cleared in the draft. Review the new assignment before choosing another fallback.');
}

function voiceReadiness(){
  const role=name=>saved.routing?.roles?.find(row=>row.role===name);
  const ready=name=>role(name)?.state==='ready'||role(name)?.fallback?.state==='ready';
  const device=name=>role(name)?.state==='ready'&&role(name).transport==='on-device';
  const audio=['transcribe','speak'].every(ready);
  const local=['transcribe','speak'].every(device);
  const talk=audio&&ready('chat')?'Ready for questions and spoken replies.':audio?
    'Choose an active Chat model for spoken answers.':ready('transcribe')?'Dictation is available. Enable speech output for spoken replies.':
    ready('speak')?'Read aloud is available. Enable transcription to dictate.':'Enable transcription and speech output for conversation.';
  const work=local?'Private commands are ready.'+(ready('chat')?' Questions use the selected Chat route.':' Questions are off.')+
    (ready('code')?' Code drafts require a separate review.':' Code drafting is off.'):
    'Requires on-device transcription and speech output. Connected audio can still be used for ordinary conversation.';
  return '<div class="subtle" data-voice-readiness><p><strong>Talk to Rig</strong> · '+talk+
    '</p><p><strong>Mac Work by voice</strong> · '+work+'</p></div>';
}
function renderRoutes(){
  if(!distinctProviderIDs()){
    els.routes.innerHTML='<p class="subtle" role="status">Give each provider a valid, unique ID to continue editing routes.</p>';
    return;
  }
  const activeMode=modelModes[saved.routing?.activeMode];
  const configuredMode=modelModes[saved.routing?.configuredMode];
  const overview=activeMode?'<p class="subtle" role="status">Saved session · '+escape(activeMode)+
    (configuredMode&&configuredMode!==activeMode?' · Configured · '+escape(configuredMode):'')+
    (saved.audioOnly?' · Local audio only. Choose a connected Chat model for answers.':'')+'</p>':'';
  els.routes.innerHTML=overview+voiceReadiness()+Object.entries(roles).map(([role,[label,details]])=>{
    const route=draft.routes[role],fallback=role==='control'&&draft.controlFallback&&!route;
    const selected=route?.provider??(fallback?chatControl:'');
    const choices=modelChoices.get(routeOwners.get(route))??[];
    const assigned=saved.config.fallbacks?.[role];
    const enabled=id=>saved.active.includes(id)?'enabled':'inactive';
    const state=assigned?'Primary '+enabled(saved.config.routes[role].provider)+' · Fallback '+enabled(assigned.provider):
      routeStates[saved.routing?.roles.find(item=>item.role===role)?.state];
    return `<div class="route" role="group" aria-labelledby="route-${role}">
      <div><h3 id="route-${role}">${label}</h3><small>${details}</small>${state?'<small>Saved · '+escape(state)+'</small>':''}${fallback?'<small>Uses only the primary Chat route.</small>':''}</div>
      <label>Provider<select data-role="${role}" data-field="provider">${options(providersFor(role),selected)}</select></label>
      ${role==='speak'&&selected==='builtin'?`<label>Voice<select data-role="speak" data-field="localVoice">
        ${options({...((saved.natural||route.model==='Kokoro')?{af_heart:'Kokoro · Heart',am_michael:'Kokoro · Michael'}:{}),macOS:'macOS · Samantha'},route.model==='Kokoro'?route.voice??'af_heart':'macOS')}</select>
        <small>${saved.natural?'Local playback · Test after saving':route.model==='Kokoro'?'Kokoro unavailable · choose another voice':'Optional neural voices · make voice-natural on a supported Mac'}</small></label>`:`<label>Model<input maxlength="160" data-role="${role}" data-field="model" ${choices.length?`list="models-${role}"`:''}
        value="${escape(route?.model)}" ${selected==='builtin'?'readonly':''} placeholder="${fallback?'Saved chat model':selected?'Model ID':'Select a provider'}" ${route?'required':'disabled'}>
        ${choices.length?`<datalist id="models-${role}">${choices.map(model=>`<option value="${escape(model)}"></option>`).join('')}</datalist>`:''}
      </label>`}
      ${route&&role==='speak'&&selected!=='builtin'?'<label class="wide">Voice <small>Optional</small><input maxlength="160" data-role="speak" data-field="voice" value="'+escape(route.voice)+'"></label>':''}
      ${route&&selected!=='builtin'?`${pinFields(role,route)}<div class="fallback" data-fallback-fields="${role}">${fallbackFields(role)}</div>`:''}
    </div>`;
  }).join('');
}

function providerSaved(provider){return saved.config.providers.find(p=>p.id===provider.id&&p.kind===provider.kind&&p.url===provider.url);}

const sameAssignment=(a,b)=>a?.provider===b?.provider&&a?.model===b?.model&&a?.voice===b?.voice&&
  a?.pin?.reportedModel===b?.pin?.reportedModel&&a?.pin?.deploymentRevision===b?.pin?.deploymentRevision;
const observedRoute=a=>a.provider==='builtin'?'On-device · '+a.model:
  (saved.config.providers.find(p=>p.id===a.provider)?.label??a.provider)+' · '+a.model;
const outcomes={succeeded:'Completed',failed:'Failed',timed_out:'Timed out'};
const recommendation=role=>saved?.routeHistory?.recommendations.find(r=>r.role===role);

function canStageAlternate(role){
  const r=recommendation(role);
  if(!r||pending||refreshing||saveUnknown||!distinctProviderIDs()||!sameAssignment(draft.routes[role],saved.config.routes[role])||
    !sameAssignment(draft.fallbacks[role],saved.config.fallbacks?.[role])||
    role==='control'&&(draft.controlFallback!==(saved.config.controlFallback===true)||
      !draft.routes.control&&!sameAssignment(draft.routes.chat,saved.config.routes.chat)))return false;
  return [r.assignment.provider,savedRoute(role)?.provider].every(id=>{
    if(id==='builtin')return true;
    const p=draft.providers.find(x=>x.id===id);
    return !!p&&!!providerSaved(p)&&p.enabled===saved.active.includes(id)&&!p.token&&!p.forget&&
      Number(draft.timeout)===saved.config.timeout;
  });
}

function renderHistory(){
  const data=saved?.routeHistory;
  $('#route-history').hidden=!data;
  const alternatives=$('#route-alternates'),observations=$('#route-observations');
  alternatives.replaceChildren();observations.replaceChildren();
  const choices=data?.recommendations??[];
  $('#diagnostic-alternate').hidden=!choices.some(r=>r.role===els.diagnosticRole.value);
  $('#assist-alternate').hidden=!choices.some(r=>r.role==='control');
  for(const r of choices){
    const label=roles[r.role]?.[0];
    if(!label)continue;
    const p=document.createElement('p'),button=document.createElement('button');
    const reason=r.reason==='unavailable'?'The saved route is unavailable.':r.reason==='timed_out'?
      'The last request timed out.':'The last request failed.';
    p.textContent=label+' · '+reason+' '+observedRoute(r.assignment)+' validated '+r.validated+' of '+r.count+
      ' requests for this capability. Last checked '+new Date(r.lastAt).toLocaleString()+'. ';
    button.type='button';button.className='button secondary';button.dataset.alternate=r.role;
    button.textContent='Stage alternate for '+label.toLowerCase();button.disabled=!canStageAlternate(r.role);
    p.append(button);alternatives.append(p);
  }
  if(!data?.observations?.length){observations.textContent='No completed attempts in this session window.';return}
  const list=document.createElement('ul');
  for(const o of [...data.observations].sort((a,b)=>b.lastAt-a.lastAt)){
    const item=document.createElement('li');
    const median=o.medianSuccessMs===null?'':' · Median completed '+o.medianSuccessMs+' ms';
    const checked=o.validated?' · Validated p50 '+o.p50ValidatedMs+' ms, p95 '+o.p95ValidatedMs+' ms':'';
    const identity=o.assignment.provider==='builtin'?'':' · Provider report · '+(o.identity?.reportedModel??'model unknown')+
      ' · '+(o.identity?.deploymentRevision??'revision unknown')+' · '+o.identityChanges+' changes · '+o.pinFailures+' pin failures';
    item.textContent=(roles[o.role]?.[0]??o.role)+(o.via!==o.role?' via '+o.via:'')+' · '+observedRoute(o.assignment)+
      (o.assignment.voice?' · '+o.assignment.voice:'')+' · '+o.count+' attempts · '+o.succeeded+' completed · '+o.failed+
      ' failed ('+o.timedOut+' timed out)'+median+' · '+o.validated+' validated · '+o.rejected+' rejected · '+
      o.fallbackAttempts+' fallback attempts'+checked+identity+' · Last · '+outcomes[o.lastOutcome]+' in '+o.lastElapsedMs+' ms at '+
      new Date(o.lastAt).toLocaleString();
    const timings=[
      ['Response headers',o.lastHeaderWaitMs,o.p95HeaderWaitMs],
      ['Response body',o.lastBodyMs,o.p95BodyMs],
      ['Validation',o.lastValidationMs,o.p95ValidationMs]
    ];
    if(timings.some(([,latest,p95])=>Number.isFinite(latest)||Number.isFinite(p95))){
      const detail=document.createElement('details'),summary=document.createElement('summary');
      summary.textContent='Where time was spent';
      const format=ms=>Number.isFinite(ms)?ms+' ms':'unavailable';
      detail.append(summary);
      for(const [phase,last,p95] of timings){
        const line=document.createElement('div');
        line.textContent=phase+' · Last '+format(last)+' · Validated p95 '+format(p95);
        detail.append(line);
      }
      const note=document.createElement('small');
      note.textContent='Per attempt. The overall time can include an earlier route. Phase percentiles are independent.';
      detail.append(note);
      item.append(detail);
    }
    list.append(item);
  }
  observations.append(list);
}

let historyRequest=0;
async function refreshHistory(){
  const revision=saved.revision,sequence=++historyRequest;
  const next=await api('settings');
  if(revision!==saved.revision||sequence!==historyRequest)return false;
  if(next.revision!==revision){
    delete saved.routeHistory;renderHistory();
    throw Error('The saved routing settings changed. Refresh Settings before selecting an alternate.');
  }
  saved.routeHistory=next.routeHistory;renderHistory();return true;
}
$('#refresh-observations').onclick=()=>void refreshHistory().catch(error);
$('#route-alternates').onclick=async event=>{
  const role=event.target.closest('[data-alternate]')?.dataset.alternate;
  if(!role||!canStageAlternate(role))return;
  const reviewed=recommendation(role).assignment;
  try{
    if(!await refreshHistory())return;
    if(!canStageAlternate(role)||!sameAssignment(reviewed,recommendation(role)?.assignment))
      throw Error('The available alternate changed. Review the latest observations.');
    draft.routes[role]=draftRoute(reviewed);
    clearFallback(role);
    if(role==='control')draft.controlFallback=false;
    render();notice('Alternate staged. Review and save the routing change.');els.save.focus();
  }catch(reason){error(reason)}
};
function probeAvailable(provider){return !!providerSaved(provider)&&saved.active.includes(provider.id);}

function rowTitle(item,kind,index){
  return item.label?.trim()||item.id?.trim()||'New '+kind+' '+(index+1);
}

function syncRowTitle(input,item,kind,index){
  const row=input.closest('.row'),title=rowTitle(item,kind,index);
  row.querySelector('h3').textContent=title;
  row.querySelector('button.danger').setAttribute('aria-label','Remove '+kind+' '+title);
}

function renderProviders(){
  els.addProvider.disabled=draft.providers.length>=maxProviders;
  els.providers.innerHTML=draft.providers.length?draft.providers.map((p,i)=>{
    const persisted=providerSaved(p);
    const authenticated=persisted&&saved.authenticated.includes(p.id);
    const active=persisted&&saved.active.includes(p.id);
    const data=field=>`data-provider="${i}" data-field="${field}"`;
    const title=escape(rowTitle(p,'provider',i));
    return `<div class="row" data-provider-row="${i}">
      <div class="row-head"><h3>${title}</h3>
        <div class="actions"><small class="status${active?' active':''}">${active?'Enabled for this session':'Disabled in saved settings'}</small>
          <button type="button" class="button ghost danger" data-remove-provider="${i}" aria-label="Remove provider ${title}">Remove</button>
        </div>
      </div>
      <div class="grid">
        <label>Provider ID<input ${data('id')} value="${escape(p.id)}" pattern="[a-z][a-z0-9\\-]{0,31}" maxlength="32" required></label>
        <label>Display name<input ${data('label')} value="${escape(p.label)}" maxlength="80" required></label>
        <label>Protocol<select ${data('kind')}>${options(providerTypes,p.kind)}</select></label>
        <label class="full">Endpoint URL<input type="url" ${data('url')} value="${escape(p.url)}" maxlength="300" required
          placeholder="${p.kind==='ollama'?'http://127.0.0.1:11434':p.kind==='compatible'?'http://127.0.0.1:8080/v1':'https://127.0.0.1:8443/rig'}"></label>
      </div>
      <div class="auth-row">
        <label>Access token <small>${authenticated?'Saved token available':'Optional'}</small>
          <input type="password" autocomplete="new-password" ${data('token')} maxlength="4096" placeholder="${authenticated?'Enter to replace':'Enter token'}" ${p.forget?'disabled':''}>
        </label>
        <label class="checkbox"><input type="checkbox" ${data('forget')} ${p.forget?'checked':''} ${authenticated||p.forget?'':'disabled'}>Forget token</label>
      </div>
      <div class="row-head">
        <label class="checkbox"><input type="checkbox" ${data('enabled')} ${p.enabled?'checked':''}>Enable for this session</label>
        <button type="button" class="button secondary" data-probe="${i}" ${probeAvailable(p)?'':'disabled'}>List models</button>
      </div>
      <p class="subtle" data-probe-result="${i}" role="status" hidden></p>
    </div>`;
  }).join(''):'<p class="empty">No additional providers configured.</p>';
  draft.providers.forEach((provider,i)=>{
    const input=els.providers.querySelector(`[data-provider="${i}"][data-field="token"]`);
    if(input)input.value=provider.token;
  });
}

function renderRecords(){
  els.addDirect.disabled=draft.directSources.length>=maxConnectors;
  els.direct.innerHTML=draft.directSources.length?draft.directSources.map((source,i)=>{
    const data=field=>`data-direct="${i}" data-field="${field}"`;
    const jira=source.provider==='jira_issue',gitlab=source.provider==='gitlab_issue',page=source.provider==='confluence_page';
    const title=escape(rowTitle(source,'record source',i));
    return `<div class="row">
      <div class="row-head"><h3>${title}</h3>
        <button type="button" class="button ghost danger" data-remove-direct="${i}" aria-label="Remove record source ${title}">Remove</button>
      </div>
      <div class="grid">
        <label>Alias<input ${data('id')} maxlength="32" value="${escape(source.id)}" placeholder="tickets" spellcheck="false" autocapitalize="none" required></label>
        <label>Record type<select ${data('provider')}>${options(recordProviders,source.provider)}</select></label>
        <label>Relay port on 127.0.0.1<input ${data('port')} maxlength="5" inputmode="numeric" value="${escape(source.port)}" placeholder="1024–65535" required></label>
        <label>${page?'Numeric space ID':jira?'Project key':gitlab?'Numeric project ID':'Repository'}<input ${data('project')} value="${escape(source.project)}"
          ${page?'inputmode="numeric" pattern="[1-9][0-9]*" maxlength="16"':'maxlength="140"'} placeholder="${jira?'OPS':gitlab||page?'42':'owner/repository'}" autocapitalize="none" spellcheck="false" required></label>
        ${jira||page?`<label>Tenant before .atlassian.net<input ${data('tenant')} value="${escape(source.tenant)}" maxlength="63"
          placeholder="example" autocapitalize="none" spellcheck="false" required></label>`:''}
      </div>
      ${page?'<p class="subtle">Use a local test relay you control. Choose a page ID in Research to review one request for its title, plain text and reported version.</p>':''}
    </div>`;
  }).join(''):'<p class="empty">No record sources selected. You can still review a single record in Research.</p>';
}

function renderConnectors(){
  els.addConnector.disabled=draft.connectors.length>=maxConnectors;
  els.connectors.innerHTML=draft.connectors.length?draft.connectors.map((c,i)=>{
    const data=field=>`data-connector="${i}" data-field="${field}"`;
    const title=escape(rowTitle(c,'MCP source',i));
    return `<div class="row">
      <div class="row-head"><h3>${title}</h3>
        <button type="button" class="button ghost danger" data-remove-connector="${i}" aria-label="Remove MCP source ${title}">Remove</button>
      </div>
      <div class="grid">
        <label>Source ID<input ${data('id')} value="${escape(c.id)}" pattern="[a-z][a-z0-9\\-]{0,31}" maxlength="32" required></label>
        <label>Protocol<select ${data('protocol')}>${options(protocols,c.protocol)}</select></label>
        <label>Source<select ${data('fixture')}>${options({...fixtures,endpoint:'Loopback MCP endpoint'},c.fixture??'endpoint')}</select></label>
        ${c.fixture?'':`<label class="full">Endpoint URL<input type="url" ${data('url')} maxlength="100" value="${escape(c.url)}"
          placeholder="http://127.0.0.1:8765/mcp" required></label>`}
      </div>
    </div>`;
  }).join(''):'<p class="empty">No MCP sources configured.</p>';
}

function primaryRoute(config,role){
  return config.routes[role]??(role==='control'&&config.controlFallback===true?config.routes.chat:null);
}

function savedRoute(role){return primaryRoute(saved.config,role);}

function describePin(pin){
  return [pin.reportedModel&&'reported model '+pin.reportedModel,
    pin.deploymentRevision&&'deployment '+pin.deploymentRevision].filter(Boolean).join(' · ');
}

function describeAssignment(settings,route){
  if(!route)return 'Disabled';
  if(route.provider==='builtin')return 'On-device model · '+route.model+(route.model==='Kokoro'?' · '+(route.voice==='am_michael'?'Michael':'Heart'):'');
  const provider=settings.config.providers.find(p=>p.id===route.provider);
  if(!provider)return 'Unavailable provider';
  return provider.label+' ('+provider.id+') · '+route.model+(route.voice?' · '+route.voice:'')+' · '+provider.url+
    (settings.active.includes(provider.id)?' · Enabled':' · Disabled for this session')+
    (route.pin?' · Pinned '+describePin(route.pin):'');
}

function describeTarget(role){
  const route=savedRoute(role);
  if(!route)return 'No saved '+roles[role][0].toLowerCase()+' route is available.';
  const fallback=saved.config.fallbacks?.[role];
  return fallback?'Primary · '+describeAssignment(saved,route)+' / Fallback · '+describeAssignment(saved,fallback):describeAssignment(saved,route);
}

function routeActive(role){
  const route=savedRoute(role);
  return !!route&&(route.provider==='builtin'?availableProvider(role,'builtin')&&(route.model!=='Kokoro'||saved.natural):
    saved.active.includes(route.provider)||saved.active.includes(saved.config.fallbacks?.[role]?.provider));
}

function renderDiagnostics(){
  const role=els.diagnosticRole.value;
  $('#diagnostic-alternate').hidden=!recommendation(role);
  const usesFile=sampleFileRoles.includes(role);
  const sampleUnavailable=nativeSettings&&usesFile;
  const supported={image:['image/png,image/jpeg','Choose a PNG or JPEG up to 8 MiB.'],video:['video/mp4','Choose an MP4 up to 8 MiB.'],
    transcribe:['audio/wav,.wav','Choose a standard PCM WAV under 960,044 bytes.']};
  els.diagnosticTarget.textContent=describeTarget(role)+(sampleUnavailable?' Open Settings in the browser to choose a local sample file.':'');
  els.diagnosticText.required=role!=='transcribe';
  els.diagnosticText.maxLength=role==='speak'?1600:role==='control'?550:role==='embed'?800:1000;
  const hint=$('#diagnostic-hint');
  hint.textContent=role==='control'?'Try a navigation request such as “Open files”. Rig displays the suggested target and stays on this page.':
    role==='embed'?'Send one text sample to check vector dimensions. Rig discards the vector and leaves your knowledge library unchanged.':'';
  hint.hidden=!hint.textContent;
  $('#diagnostic-prompt').hidden=role==='transcribe';
  $('#diagnostic-context-field').hidden=role!=='code';
  els.diagnosticFile.required=usesFile&&!sampleUnavailable;
  $('#diagnostic-file-field').hidden=!usesFile||sampleUnavailable;
  if(usesFile){
    els.diagnosticFile.accept=supported[role][0];
    $('#diagnostic-file-help').textContent=supported[role][1];
  }
  els.runDiagnostic.disabled=!!diagnosticRequest||!routeActive(role)||sampleUnavailable;
  updateAssistantButton();
  els.assistTarget.textContent=describeTarget('control');
}

function render(){
  renderRoutes();
  renderProviders();
  renderConnectors();
  renderRecords();
  renderDiagnostics();
  els.timeout.value=draft.timeout;
  setSaveState();
}

function forgetChangedEndpoint(provider,index){
  modelChoices.delete(provider);
  probes.delete(provider);
  provider.enabled=false;
  provider.token='';
  provider.forget=false;
  const row=els.providers.querySelector(`[data-provider-row="${index}"]`);
  row.querySelector('[data-field="enabled"]').checked=false;
  row.querySelector('[data-probe]').disabled=true;
  row.querySelector('[data-probe-result]').hidden=true;
  const token=row.querySelector('[data-field="token"]');
  token.value='';
  token.disabled=false;
  const forget=row.querySelector('[data-field="forget"]');
  forget.checked=false;
  forget.disabled=!providerSaved(provider)||!saved.authenticated.includes(provider.id);
  const status=row.querySelector('.status');
  status.classList.remove('active');
  status.textContent='Edited destination · enable again';
}

function changeAssignment(route,field,value){
  if(route[field]!==value&&route.pin){
    delete route.pin;
    for(const field of els.routes.querySelectorAll('[data-pin-role]')){
      if(draft[field.dataset.assignment][field.dataset.pinRole]===route)field.value='';
    }
    notice('Changing the assignment cleared its model pin. Check the new destination before saving.');
  }
  route[field]=value;
}

els.config.addEventListener('input',event=>{
  const target=event.target;
  if(target===els.timeout)draft.timeout=target.value;
  else if(target.dataset.pinRole){
    const {pinRole,assignment,pinField}=target.dataset;
    const route=draft[assignment][pinRole],pin={...route.pin};
    const value=target.value.trim();
    if(value)pin[pinField]=value;
    else delete pin[pinField];
    if(Object.keys(pin).length)route.pin=pin;
    else delete route.pin;
  }else if(target.dataset.fallback){
    const {fallback:role,field}=target.dataset;
    if(field==='provider'){
      draft.fallbacks[role]=draftRoute(target.value?{provider:target.value,model:''}:null);
      const group=target.closest('[data-fallback-fields]');
      group.innerHTML=fallbackFields(role);
      group.querySelector(draft.fallbacks[role]?'input':'select').focus({preventScroll:true});
    }else changeAssignment(draft.fallbacks[role],field,target.value);
  }else if(target.dataset.role){
    const {role,field}=target.dataset;
    if(draft.fallbacks[role]&&draft.routes[role]?.[field]!==target.value){
      clearFallback(role);
      els.routes.querySelector(`[data-fallback-fields="${role}"]`).innerHTML=fallbackFields(role);
    }
    if(field==='localVoice'){
      draft.routes.speak=target.value==='macOS'?{provider:'builtin',model:'macOS'}:{provider:'builtin',model:'Kokoro',voice:target.value};
    }else if(field==='provider'){
      const selected=target.value;
      if(role==='control')draft.controlFallback=selected===chatControl;
      draft.routes[role]=draftRoute(selected&&selected!==chatControl?
        {provider:selected,model:selected==='builtin'?(role==='speak'&&saved.natural?'Kokoro':builtinModels[role]):''}:null);
      renderRoutes();
      const next=els.routes.querySelector(`[data-role="${role}"][data-field="${selected==='builtin'&&role==='speak'?'localVoice':draft.routes[role]?'model':'provider'}"]`);
      next?.focus({preventScroll:true});
      if(selected==='builtin')next?.select?.();
    }else changeAssignment(draft.routes[role],field,target.value);
  }else if(target.dataset.provider!==undefined){
    const index=Number(target.dataset.provider),p=draft.providers[index],field=target.dataset.field;
    const previous=p[field];
    p[field]=target.type==='checkbox'?target.checked:target.value;
    if(field==='label'||field==='id')syncRowTitle(target,p,'provider',index);
    if(['id','url','kind'].includes(field)&&p[field]!==previous){
      forgetChangedEndpoint(p,index);
      for(const role of Object.keys(roles)){
        const route=draft.routes[role],owned=routeOwners.get(route)===p;
        if(owned||routeOwners.get(draft.fallbacks[role])===p)clearFallback(role);
        if(!owned)continue;
        if(field==='id')route.provider=p.id;
        else if(field==='kind'&&!capabilities[p.kind]?.includes(role))draft.routes[role]=null;
        else delete route.pin;
      }
      if(field==='kind'){
        renderProviders();
        els.providers.querySelector(`[data-provider="${index}"][data-field="kind"]`)?.focus();
      }
      renderRoutes();
    }
    if(field==='forget'){
      p.token='';
      const input=els.providers.querySelector(`[data-provider="${index}"][data-field="token"]`);
      input.disabled=p.forget;
      input.value='';
    }
    if(field==='label')renderRoutes();
  }else if(target.dataset.direct!==undefined){
    const index=Number(target.dataset.direct),source=draft.directSources[index],field=target.dataset.field;
    if(field==='provider'){
      if(source.provider===target.value)return;
      const github=source.provider.startsWith('github_')&&target.value.startsWith('github_');
      draft.directSources[index]={id:source.id,port:source.port,provider:target.value,project:github?source.project:'',
        ...(['jira_issue','confluence_page'].includes(target.value)&&{tenant:''})};
      if(sourceOrigins.has(source))sourceOrigins.set(draft.directSources[index],sourceOrigins.get(source));
      renderRecords();
      els.direct.querySelector(`[data-direct="${index}"][data-field="provider"]`)?.focus();
    }else{
      source[field]=target.value;
      if(field==='id')syncRowTitle(target,source,'record source',index);
    }
  }else if(target.dataset.connector!==undefined){
    const index=Number(target.dataset.connector),c=draft.connectors[index],field=target.dataset.field;
    if(field==='fixture'){
      if(target.value==='endpoint'){delete c.fixture;c.url='';}
      else {c.fixture=target.value;delete c.url;}
      renderConnectors();
      els.connectors.querySelector(`[data-connector="${index}"][data-field="fixture"]`)?.focus();
    }else{
      c[field]=target.value;
      if(field==='id')syncRowTitle(target,c,'MCP source',index);
    }
  }
  setSaveState();
});

function nextId(prefix,rows){
  let n=1;
  while(rows.some(row=>row.id===prefix+'-'+n))n++;
  return prefix+'-'+n;
}

els.addProvider.onclick=()=>{
  if(draft.providers.length>=maxProviders)return;
  const i=draft.providers.length;
  draft.providers.push({id:nextId('provider',draft.providers),label:'',kind:'ollama',url:'',enabled:false,token:'',forget:false});
  renderProviders();
  renderRoutes();
  els.providers.querySelector(`[data-provider="${i}"][data-field="id"]`)?.focus();
  setSaveState();
};

els.addDirect.onclick=()=>{
  if(draft.directSources.length>=maxConnectors)return;
  const i=draft.directSources.length;
  draft.directSources.push({id:nextId('records',[...draft.connectors,...draft.directSources]),provider:'github_issue',port:'',project:''});
  renderRecords();
  els.direct.querySelector(`[data-direct="${i}"][data-field="id"]`)?.focus();
  setSaveState();
};

els.direct.onclick=event=>{
  const button=event.target.closest('[data-remove-direct]');
  if(!button)return;
  draft.directSources.splice(Number(button.dataset.removeDirect),1);
  renderRecords();
  els.addDirect.focus();
  setSaveState();
};

els.addConnector.onclick=()=>{
  if(draft.connectors.length>=maxConnectors)return;
  const i=draft.connectors.length;
  draft.connectors.push({id:nextId('source',[...draft.connectors,...draft.directSources]),protocol:'current',fixture:'relay'});
  renderConnectors();
  els.connectors.querySelector(`[data-connector="${i}"][data-field="id"]`)?.focus();
  setSaveState();
};

els.providers.onclick=async event=>{
  const button=event.target.closest('button');
  if(button?.dataset.removeProvider!==undefined){
    const [removed]=draft.providers.splice(Number(button.dataset.removeProvider),1);
    for(const role of Object.keys(roles)){
      if(routeOwners.get(draft.routes[role])===removed)draft.routes[role]=null;
      if(!draft.routes[role]||routeOwners.get(draft.fallbacks[role])===removed)clearFallback(role);
    }
    renderProviders();
    renderRoutes();
    els.addProvider.focus();
    setSaveState();
  }else if(button?.dataset.probe!==undefined){
    const i=Number(button.dataset.probe),provider=draft.providers[i];
    if(!probeAvailable(provider))return;
    const revision=saved.revision;
    const result=els.providers.querySelector(`[data-probe-result="${i}"]`);
    const ticket=Symbol();
    probes.set(provider,ticket);
    const current=()=>probes.get(provider)===ticket&&saved.revision===revision&&result.isConnected;
    result.hidden=false;
    result.textContent='Fetching available models…';
    button.disabled=true;
    try{
      const data=await api('probe',{revision,provider:provider.id});
      if(!current())return;
      const models=Array.isArray(data.models)?data.models.filter(model=>typeof model==='string').slice(0,150):[];
      modelChoices.set(provider,models);
      renderRoutes();
      result.textContent=data.message||`${models.length} models available. You can also enter a model ID manually.`;
    }catch(reason){if(current()){result.textContent=reason.message;error(reason);}}
    finally{if(current())button.disabled=!probeAvailable(provider);}
  }
};

els.connectors.onclick=event=>{
  const button=event.target.closest('[data-remove-connector]');
  if(!button)return;
  draft.connectors.splice(Number(button.dataset.removeConnector),1);
  renderConnectors();
  els.addConnector.focus();
  setSaveState();
};

function providerURL(provider){
  const value=provider.url.trim();
  if(!/^https?:\/\/[^\\?#@\s]+$/.test(value))throw Error('Use HTTPS or loopback HTTP for '+provider.id+'.');
  const url=new URL(value);
  if(url.protocol==='http:'&&!['localhost','127.0.0.1','[::1]'].includes(url.hostname))
    throw Error('HTTP provider endpoints must use localhost, 127.0.0.1, or [::1].');
  if(provider.kind==='compatible'&&!url.pathname.replace(/\/+$/,'').endsWith('/v1'))
    throw Error('The OpenAI-compatible base URL must end in /v1.');
  // Show the same endpoint the daemon stores and compares for routing.
  if(url.protocol==='http:'&&url.hostname==='localhost')url.hostname='127.0.0.1';
  return provider.kind==='gateway'?url.href:url.href.replace(/\/+$/,'');
}

function checkedId(id,label){
  if(!idPattern.test(id)||['builtin','constructor','prototype'].includes(id))throw Error('Choose a valid '+label+' ID.');
  return id;
}

function configuration(){
  const providers=draft.providers.map(p=>({
    id:checkedId(p.id,'provider'),label:p.label.trim(),kind:p.kind,url:providerURL(p)
  }));
  if(new Set(providers.map(p=>p.id)).size!==providers.length)throw Error('Provider IDs must be unique.');
  const active=draft.providers.filter(p=>p.enabled).map(p=>p.id);
  const tokens=Object.fromEntries(draft.providers.flatMap(p=>{
    if(p.forget)return [[p.id,'']];
    if(!p.token)return [];
    if(!p.enabled)throw Error('Enable '+p.id+' for this session to use its new token.');
    if(!/^[!-~]+$/.test(p.token))throw Error('Provider tokens cannot contain spaces or control characters.');
    return [[p.id,p.token]];
  }));
  function assignment(role,route){
    if(!route)return null;
    if(route.provider!=='builtin'&&routeOwners.get(route)!==draft.providers.find(p=>p.id===route.provider))
      throw Error('Review the provider for '+roles[role][0]+'.');
    if(route.provider==='builtin'&&!availableProvider(role,'builtin')&&
       JSON.stringify(route)===JSON.stringify(saved.config.routes[role]))return route;
    if(!availableProvider(role,route.provider))throw Error('Choose a provider that supports '+roles[role][0].toLowerCase()+'.');
    const model=route.model.trim(),voice=route.voice?.trim();
    if(!model)throw Error('Enter a model for '+roles[role][0].toLowerCase()+'.');
    return {provider:route.provider,model,...(role==='speak'&&voice?{voice}:{}),...(route.pin&&{pin:route.pin})};
  }
  const routes={},fallbacks={};
  const endpoint=assignment=>providers.find(p=>p.id===assignment.provider)?.url;
  for(const role of Object.keys(roles)){
    const primary=routes[role]=assignment(role,draft.routes[role]);
    const fallback=assignment(role,draft.fallbacks[role]);
    if(fallback){
      if(!primary||primary.provider==='builtin'||fallback.provider==='builtin')
        throw Error('Both '+roles[role][0]+' assignments need a configured provider.');
      if(primary.model===fallback.model&&primary.voice===fallback.voice&&endpoint(primary)===endpoint(fallback))
        throw Error('Choose a different endpoint, model or voice for the '+roles[role][0]+' fallback.');
    }
    if(fallback||Object.hasOwn(saved.config.fallbacks??{},role))fallbacks[role]=fallback;
  }
  const connectors=draft.connectors.map(c=>{
    const id=checkedId(c.id,'MCP source');
    if(c.fixture)return {id,protocol:c.protocol,fixture:c.fixture};
    const url=c.url.trim(),match=/^http:\/\/127\.0\.0\.1:(\d{4,5})\/mcp$/.exec(url);
    if(!match||Number(match[1])<1024||Number(match[1])>65535)
      throw Error('Use http://127.0.0.1:PORT/mcp with a port from 1024 to 65535.');
    return {id,protocol:c.protocol,url};
  });
  if(new Set(connectors.map(c=>c.id)).size!==connectors.length)throw Error('MCP source IDs must be unique.');
  const timeout=Number(draft.timeout);
  if(!Number.isInteger(timeout)||timeout<5||timeout>55)throw Error('Choose an integer request timeout from 5 to 55 seconds.');
  const directSources=draft.directSources.map((source,index)=>{
    const label='record source '+(index+1),id=checkedId(source.id,label),port=Number(source.port);
    if(!/^[1-9]\d{3,4}$/.test(source.port)||port<1024||port>65535)throw Error('Enter a local port between 1024 and 65535 for '+label+'.');
    // Only structured identifiers can appear in the local source review.
    const page=source.provider==='confluence_page',jira=source.provider==='jira_issue';
    if((page||jira)&&(!source.tenant||source.tenant.startsWith('xn--')||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(source.tenant)))
      throw Error('Enter only the lowercase tenant name before .atlassian.net for '+label+'.');
    if(page||source.provider==='gitlab_issue'){
      if(!/^[1-9]\d{0,15}$/.test(source.project)||!Number.isSafeInteger(Number(source.project)))
        throw Error('Enter a positive numeric '+(page?'space':'project')+' ID for '+label+'.');
    }else if(jira){
      if(!/^[A-Z][A-Z0-9]{1,31}$/.test(source.project))throw Error('Enter an uppercase Jira project key for '+label+'.');
    }else if(!/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[a-z0-9_][a-z0-9_.-]{0,99}$/i.test(source.project)||
        source.project.includes('..')||source.project.endsWith('.')){
      throw Error('Enter only owner/repository for '+label+'.');
    }
    return {...source,id,port};
  });
  const sources=[...connectors,...directSources];
  if(new Set(sources.map(c=>c.id)).size!==sources.length)throw Error('Give each MCP source and record source a different alias.');
  const config={providers,routes,connectors,timeout,controlFallback:draft.controlFallback};
  if(directSources.length||saved.config.directSources)config.directSources=directSources;
  if(saved.config.fallbacks||Object.keys(fallbacks).length)config.fallbacks=fallbacks;
  return {revision:saved.revision,config,active,tokens};
}

function sourceDescription(key,source){
  // Keep the projection narrow. Never serialize a configuration or splice
  // an arbitrary URL into the review.
  const identifier=value=>/(?:\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|glpat-|akia|asia)[\w-]{8,}|[a-z0-9_-]{32}|(?:password|access[_-]?token|secret|api[_-]?key)[_-])/i.test(value)?
    '[identifier withheld]':value;
  const parts=[identifier(source.id)];
  if(key==='connectors'){
    const port=/^http:\/\/127\.0\.0\.1:(\d{4,5})\/mcp$/.exec(source.url)?.[1];
    parts.push(protocols[source.protocol],source.fixture?fixtures[source.fixture]:port?'127.0.0.1:'+port+'/mcp':'Endpoint unavailable');
  }else{
    parts.push(recordProviders[source.provider]);
    if(source.tenant)parts.push('Tenant '+identifier(source.tenant));
    parts.push(source.project.split('/').map(identifier).join('/'),'127.0.0.1:'+source.port);
  }
  return parts.join(' · ');
}

function appendSourceReview(config){
  const changes=sourceChanges(config);
  for(const [key,title] of [['connectors','MCP sources'],['directSources','Private Research sources']]){
    const rows=changes.filter(change=>change.key===key);
    if(!rows.length)continue;
    const section=document.createElement('section'),heading=document.createElement('h3'),list=document.createElement('ul');
    heading.textContent=title;
    list.className='source-changes';
    for(const {before,after,action} of rows){
      const row=document.createElement('li'),verb=document.createElement('strong');
      verb.textContent=action;
      row.append(verb);
      for(const source of [before,after].filter(Boolean)){
        const detail=document.createElement('span');
        const prefix=before&&after?(source===before?'From · ':'To · '):'';
        detail.textContent=prefix+sourceDescription(key,source);
        row.append(detail);
      }
      list.append(row);
    }
    section.append(heading,list);
    if(key==='directSources'&&config.directSources.length){
      const note=document.createElement('p');
      note.textContent='Each read still requires review.';
      section.append(note);
    }
    els.consentSummary.append(section);
  }
}

function consentText(next){
  const {providers,fallbacks}=next.config;
  els.consentSummary.replaceChildren();
  const paragraph=document.createElement('p');
  paragraph.textContent=next.active.length?
    'Enabled providers can receive the following input when you use their assigned capabilities. Connections and tokens expire when this Rig session ends.':
    'Save the changed settings with all additional providers disabled for this session.';
  els.consentSummary.append(paragraph);
  appendSourceReview(next.config);
  if(Object.values(fallbacks??{}).some(Boolean)){
    const policy=document.createElement('p');
    policy.textContent=fallbackPolicy;
    els.consentSummary.append(policy);
  }
  for(const [role,[label,inputs]] of Object.entries(roles)){
    const before=primaryRoute(saved.config,role),after=primaryRoute(next.config,role);
    const fallback=fallbacks?.[role],removed=saved.config.fallbacks?.[role]&&!fallback;
    const aliasChanged=role==='control'&&next.config.controlFallback!==(saved.config.controlFallback===true);
    if(!aliasChanged&&!fallback&&!removed&&sameAssignment(before,after)&&(!after||after.provider==='builtin'))continue;
    const section=document.createElement('section'),heading=document.createElement('h3');
    heading.textContent=label+(role==='control'&&!next.config.routes.control&&next.config.controlFallback?' via Chat':'');
    section.append(heading);
    const line=text=>{
      const row=document.createElement('p');
      row.textContent=text;
      section.append(row);
    };
    if(after)line(inputs);
    line('Primary · '+describeAssignment(next,after));
    if(before?.pin&&!after?.pin)line('Primary pin removed · '+describePin(before.pin));
    if(fallback)line('Fallback · '+describeAssignment(next,fallback));
    if(removed)line('Fallback removed');
    const priorPin=saved.config.fallbacks?.[role]?.pin;
    if(priorPin&&!fallback?.pin)line('Fallback pin removed · '+describePin(priorPin));
    els.consentSummary.append(section);
  }
  if(next.active.length){
    const list=document.createElement('ul');
    for(const id of next.active){
      const provider=providers.find(p=>p.id===id);
      const item=document.createElement('li');
      item.textContent='Enable '+provider.label+' ('+provider.id+') · '+providerTypes[provider.kind]+' · '+provider.url+
        (Object.hasOwn(next.tokens,id)&&(next.tokens[id]?' · Replace session token':' · Forget session token')||'');
      list.append(item);
    }
    els.consentSummary.append(list);
  }
  const revoked=saved.active.filter(id=>!next.active.includes(id));
  if(revoked.length){
    const paragraph=document.createElement('p');
    paragraph.textContent='Revoke session access for '+revoked.join(', ')+'.';
    els.consentSummary.append(paragraph);
  }
}

els.config.onsubmit=event=>{
  event.preventDefault();
  if(!isDirty()||pending||refreshing||saveUnknown||els.consent.open)return;
  try{
    const next=configuration();
    const reviewed=draftGeneration;
    consentText(next);
    els.consent.returnValue='';
    els.consent.showModal();
    els.consent.onclose=async()=>{
      if(els.consent.returnValue!=='save')return;
      if(reviewed!==draftGeneration||refreshing||pending||saveUnknown){
        notice('The draft changed. Review the current settings before saving.');
        return;
      }
      pending=true;
      setSaveState();
      try{
        accept(await api('configure',next));
        window.opener?.postMessage({type:'rig-settings'},location.origin);
      }catch(reason){
        saveUnknown=!reason.status||reason.status===409||reason.status>=500||/refresh settings/i.test(reason.message);
        error(reason);
      }finally{
        pending=false;
        setSaveState();
      }
    };
  }catch(reason){error(reason);}
};

els.refresh.onclick=refresh;

$('#discover').onclick=async event=>{
  const button=event.currentTarget;
  const revision=saved.revision;
  const destination=els.discovered;
  destination.hidden=false;
  destination.textContent='Discovering capabilities…';
  button.disabled=true;
  try{
    const data=await api('discover',{revision});
    if(revision!==saved.revision)return;
    destination.replaceChildren();
    const caption=document.createElement('p');
    const entries=Array.isArray(data.entries)?data.entries:[];
    caption.textContent=`${entries.length} capabilities across ${data.sources??0} saved sources.`;
    destination.append(caption);
    if(entries.length){
      const list=document.createElement('ul');
      for(const item of entries.slice(0,80)){
        const row=document.createElement('li'),name=document.createElement('strong');
        name.textContent=item.name;
        row.append(name,document.createTextNode([item.kind,item.source,item.protocol].filter(Boolean).join(' · ')));
        list.append(row);
      }
      destination.append(list);
    }
  }catch(reason){if(revision===saved.revision)destination.textContent=reason.message;error(reason);}
  finally{button.disabled=false;}
};

function clearAudio(){
  els.audio.pause();
  els.audio.hidden=true;
  els.audio.removeAttribute('src');
  if(audioURL)URL.revokeObjectURL(audioURL);
  audioURL=undefined;
}

function clearSampleResult(){
  diagnosticRequest?.abort();
  clearAudio();
  els.diagnosticResult.textContent='';
  els.diagnosticResult.hidden=true;
}

for(const field of [els.diagnosticText,els.diagnosticContext,els.diagnosticFile])
  field.addEventListener('input',clearSampleResult);

function resetSample(){
  clearSampleResult();
  els.diagnosticText.value='';
  els.diagnosticContext.value='';
  els.diagnosticFile.value='';
}

els.diagnosticRole.onchange=()=>{
  resetSample();
  renderDiagnostics();
};

function fileData(file){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.addEventListener('load',()=>resolve(String(reader.result).split(',')[1]??''),{once:true});
    reader.addEventListener('error',()=>reject(Error('The selected file could not be read.')),{once:true});
    reader.readAsDataURL(file);
  });
}

async function diagnostic(role,revision,signal){
  const text=els.diagnosticText.value.trim();
  if(role!=='transcribe'&&(!text||text.length>els.diagnosticText.maxLength))throw Error('Enter a sample within the input length limit.');
  if(role==='chat')return api('ask',{text,history:[],context:''},'json',revision,signal);
  if(role==='code')return api('code',{revision,text,context:els.diagnosticContext.value},'json',revision,signal);
  if(role==='control'||role==='embed'){
    const result=await api('probe',{version:1,revision,role,text},'json',revision,signal);
    if(result.version!==1||result.role!==role)throw Error('Unexpected sample response.');
    const output=role==='control'&&Object.hasOwn(navigationLabels,result.target)?
      'Suggested destination · '+navigationLabels[result.target]+'\nNo navigation performed.':
      role==='embed'&&Number.isSafeInteger(result.dimensions)&&result.dimensions>=2&&result.dimensions<=3072?
      'Embedding received · '+result.dimensions+' dimensions':null;
    if(!output)throw Error('Unexpected sample response.');
    const id=result.identity,reported=[id?.reportedModel,id?.deploymentRevision].filter(Boolean);
    return {text:output+(reported.length?'\nProvider report · '+reported.join(' · '):''),
      usedFallback:result.usedFallback,model:result.model};
  }
  if(role==='speak')return api('speak',{text},'json',revision,signal);
  const file=els.diagnosticFile.files[0];
  if(!file||file.size===0)throw Error('Choose a nonempty sample file.');
  if(role==='transcribe'){
    if(file.size>960044||!(/\.wav$/i.test(file.name)||['audio/wav','audio/x-wav'].includes(file.type)))
      throw Error('Choose a standard PCM WAV under 960,044 bytes.');
    return api('transcribe',await file.arrayBuffer(),'wav',revision,signal);
  }
  const types=role==='image'?['image/png','image/jpeg']:['video/mp4'];
  if(!types.includes(file.type)||file.size>8*1024*1024)
    throw Error('Choose a supported '+role+' file up to 8 MiB.');
  const data=await fileData(file);
  return api('media',{revision,role,mime:file.type,data,text},'json',revision,signal);
}

els.diagnostics.onsubmit=async event=>{
  event.preventDefault();
  const role=els.diagnosticRole.value;
  if(diagnosticRequest||!routeActive(role)||nativeSettings&&sampleFileRoles.includes(role))return;
  if(!sampleFileRoles.includes(role)&&!els.diagnosticText.value.trim()){
    els.diagnosticText.focus();
    return;
  }
  const revision=saved.revision;
  const controller=new AbortController();
  diagnosticRequest=controller;
  clearAudio();
  els.diagnosticResult.hidden=false;
  els.diagnosticResult.textContent='Running sample…';
  els.runDiagnostic.disabled=true;
  els.diagnosticRole.disabled=true;
  cancelDiagnostic.hidden=false;
  try{
    const data=await diagnostic(role,revision,controller.signal);
    if(controller.signal.aborted||revision!==saved.revision)return;
    if(data instanceof Blob){
      audioURL=URL.createObjectURL(data);
      els.audio.src=audioURL;
      els.audio.hidden=false;
      els.diagnosticResult.textContent='Speech sample ready to play.';
    }else els.diagnosticResult.textContent=(data.usedFallback?'Fallback · '+data.model+'\n':'')+(data.text||'The provider returned no text.');
  }catch(reason){
    if(!els.diagnosticResult.hidden&&revision===saved.revision)
      els.diagnosticResult.textContent=controller.signal.aborted?'Sample cancelled.':reason.message;
    if(!controller.signal.aborted)error(reason);
  }finally{
    diagnosticRequest=undefined;
    cancelDiagnostic.hidden=true;
    els.diagnosticRole.disabled=false;
    renderDiagnostics();
    if(revision===saved.revision&&!controller.signal.aborted)void refreshHistory().catch(error);
  }
};

const navigationLabels={
  checkpoint:'Checkpoint',documents:'Documents',files:'Files',signals:'Incident signals',
  investigate:'Investigation',sources:'Sources',activity:'Activity','attached.overview':'Attached tab overview','attached.history':'Attached tab history','attached.logs':'Attached fixture logs'
};

function updateAssistantButton(){
  els.ask.disabled=pending||refreshing||saveUnknown||!saved||!routeActive('control');
  els.ask.textContent=assistRequest?'Cancel request':'Ask assistant';
}
function clearSuggestion(){
  assistRequest?.abort();
  assistRequest=undefined;
  els.assistStatus.textContent='';
  updateAssistantButton();
  suggestion=undefined;
  els.suggestion.hidden=true;
  els.suggestionText.textContent='';
}

els.assistText.addEventListener('input',clearSuggestion);

function showSuggestion(action){
  let summary,label='Apply to draft';
  if(action.action==='navigate'&&Object.hasOwn(navigationLabels,action.target)){
    summary='Open '+navigationLabels[action.target]+' in the current workspace.';
    label='Review navigation';
  }else if(action.action==='route'&&Object.hasOwn(roles,action.role)){
    summary='Set '+roles[action.role][0].toLowerCase()+' to '+action.provider+' · '+action.model+'.';
  }else if(action.action==='disable'&&Object.hasOwn(roles,action.role)){
    summary='Disable the '+roles[action.role][0].toLowerCase()+' route.';
  }else if(action.action==='connect'&&Object.hasOwn(fixtures,action.fixture)&&Object.hasOwn(protocols,action.protocol)){
    summary='Add '+fixtures[action.fixture]+' as '+action.id+' using the '+protocols[action.protocol].toLowerCase()+' protocol.';
  }else if(action.action==='disconnect'){
    summary='Remove MCP source '+action.id+'.';
  }
  suggestion=summary?action:undefined;
  els.suggestionText.textContent=summary??(action.action==='answer'&&typeof action.text==='string'&&action.text.trim()?
    action.text:'No supported settings suggestion.');
  els.apply.hidden=!suggestion;
  els.apply.textContent=label;
  els.suggestion.hidden=false;
  if(els.assistant.contains(document.activeElement))
    els.suggestion.scrollIntoView({block:'nearest',behavior:'instant'});
}

els.assistant.onsubmit=async event=>{
  event.preventDefault();
  if(assistRequest){
    clearSuggestion();
    els.assistStatus.textContent='Request cancelled.';
    return;
  }
  const text=els.assistText.value.trim(),revision=saved.revision;
  if(!text||pending||refreshing||saveUnknown||!routeActive('control'))return;
  clearSuggestion();
  const request=new AbortController();
  assistRequest=request;
  els.assistStatus.textContent='Waiting for a suggestion…';
  updateAssistantButton();
  try{
    const action=await api('assist',{revision,text},'json',revision,request.signal);
    if(request===assistRequest&&revision===saved.revision&&els.assistText.value.trim()===text)showSuggestion(action);
  }catch(reason){if(!request.signal.aborted)error(reason);}
  finally{
    if(request===assistRequest){
      assistRequest=undefined;
      els.assistStatus.textContent='';
      updateAssistantButton();
      if(revision===saved.revision)void refreshHistory().catch(error);
    }
  }
};

$('#dismiss-suggestion').onclick=clearSuggestion;
els.apply.onclick=()=>{
  if(!suggestion||pending||refreshing||saveUnknown)return;
  const action=suggestion;
  try{
    if(action.action==='navigate'){
      const target=action.target;
      const handler=window.webkit?.messageHandlers?.rigNavigate;
      if(handler)handler.postMessage(target);
      else if(window.opener)window.opener.postMessage({type:'rig-navigate',target},location.origin);
      else{
        els.suggestionText.textContent='In Studio, enter /go '+target+' to review this navigation.';
        els.apply.hidden=true;
        suggestion=undefined;
        return;
      }
    }else if(action.action==='route'){
      if(!distinctProviderIDs()||!availableProvider(action.role,action.provider)||typeof action.model!=='string'||!action.model.trim())
        throw Error('The suggested provider and model cannot be applied to this draft.');
      const prior=draft.routes[action.role];
      const route=draftRoute(prior?.provider===action.provider&&prior.model===action.model?
        prior:{provider:action.provider,model:action.model});
      if(!sameAssignment(route,draft.routes[action.role]))clearFallback(action.role);
      draft.routes[action.role]=route;
      if(action.role==='control')draft.controlFallback=false;
    }else if(action.action==='disable'){
      draft.routes[action.role]=null;
      clearFallback(action.role);
      if(action.role==='control')draft.controlFallback=false;
    }else if(action.action==='connect'){
      if(!idPattern.test(action.id)||[...draft.connectors,...draft.directSources].some(c=>c.id===action.id)||draft.connectors.length>=maxConnectors)
        throw Error('The suggested source ID is unavailable or the source limit was reached.');
      draft.connectors.push({id:action.id,protocol:action.protocol,fixture:action.fixture});
    }else if(action.action==='disconnect'){
      if(!draft.connectors.some(c=>c.id===action.id))throw Error('The suggested source is absent from this draft.');
      draft.connectors=draft.connectors.filter(c=>c.id!==action.id);
    }
    clearSuggestion();
    render();
    if(action.action!=='navigate')els.saveState.textContent='Suggestion applied to draft';
  }catch(reason){error(reason);}
};

window.addEventListener('beforeunload',event=>{
  if(!isDirty()&&!pending&&!saveUnknown)return;
  event.preventDefault();
  event.returnValue='';
});
window.addEventListener('pagehide',()=>{clearSuggestion();resetSample()});
document.addEventListener('keydown',event=>{
  if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='s'&&draft&&!pending&&!els.consent.open){
    event.preventDefault();
    els.config.requestSubmit();
  }
});
// The rail follows the section in view, including when a source is added
// below the fold. Never change the address, history or focus while scrolling.
const sections=[...document.querySelectorAll('.rail nav a')].map(link=>({link,panel:document.getElementById(link.hash.slice(1))}));
function showSection(section){
  const title=section.panel.querySelector('h2');
  if(title){
    title.tabIndex=-1;
    title.focus({preventScroll:true});
  }
  section.panel.scrollIntoView();
  markSection(section);
}
// The native window rejects every further navigation, even fragment links.
if(nativeSettings)for(const section of sections)section.link.addEventListener('click',event=>{
  event.preventDefault();
  if(!els.content.hidden)showSection(section);
});
let sectionFrame;
function markSection(active){
  if(!active||active.link.hasAttribute('aria-current'))return;
  document.querySelector('.rail nav [aria-current]')?.removeAttribute('aria-current');
  active.link.setAttribute('aria-current','location');
}
function scheduleSection(){
  if(sectionFrame||els.content.hidden)return;
  sectionFrame=requestAnimationFrame(()=>{
    sectionFrame=undefined;
    const bottom=els.savebar.getBoundingClientRect().top;
    const threshold=Math.max(24,Math.min(150,bottom*.28));
    const page=document.documentElement;
    const end=window.scrollY>0&&window.scrollY+page.clientHeight>=page.scrollHeight-1;
    const focused=sections.find(({panel})=>panel.contains(document.activeElement));
    if(focused){
      const box=document.activeElement.getBoundingClientRect();
      if(box.height>0&&box.top>=0&&box.bottom<=bottom)return markSection(focused);
    }
    const active=end?sections.at(-1):sections.filter(({panel})=>panel.getBoundingClientRect().top<=threshold).at(-1);
    markSection(active??sections[0]);
  });
}
window.addEventListener('scroll',scheduleSection,{passive:true});
window.addEventListener('resize',scheduleSection);
window.addEventListener('pageshow',scheduleSection);
window.addEventListener('hashchange',scheduleSection);
els.content.addEventListener('focusin',event=>markSection(sections.find(({panel})=>panel.contains(event.target))));
if(typeof ResizeObserver==='function'){
  const layout=new ResizeObserver(scheduleSection);
  for(const {panel} of sections)layout.observe(panel);
  layout.observe(els.savebar);
}

if(key){
  bindIntake(api);
  try{accept(await api('settings'));}
  catch(reason){els.startup.textContent=reason.message;}
}else els.startup.textContent='Open Settings from the current Rig workspace or terminal.';
