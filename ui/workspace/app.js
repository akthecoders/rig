import {ic,rmark,mountOrb} from './art.js';
import {esc,home,workFrame,reportFrame,taskLabel,taskTitle,icon,button,item,chart,bindChart,bindIncidentTrend,retryPlot,reviewFrame,workItem,assistantInput,assistantLayouts,assistantPanels,canReadReply} from './views.js';
import {showIncidentUpdates} from './incident-updates.js';
import {mountObservation} from './observations.js';
import {renderReport} from './reports.js';
import {createSpeech,isEndRequest} from './speech.js';
import {FileWorkspace} from './files.js';
import {planFields,previewPlan,progressView,cardView} from './engineering.js';
import {openOnboarding} from './onboarding.js';
import {openDiscovery} from './discovery.js';
import {openJourney,leaveJourney} from './journey.js';
import {requestedPanel,verifiedPanel,settingsSection,panelLabel,panelDenial} from './private-panels.js';
import {TeamBoard} from './board.js';
import {AdaptiveWorkspace} from './adaptive.js';
import {preferencePanel,preferenceFields,preferenceNotice,evidenceControls,taskEvidenceNotice,taskNextStepNotice} from './preferences.js';

const $=selector=>document.querySelector(selector);
const view=$('#view'), sheet=$('#sheet');
const files=new FileWorkspace(),board=new TeamBoard(),adaptive=new AdaptiveWorkspace();

const incoming=/^#key=([a-f0-9]{64})$/.exec(location.hash);
if(incoming){
  sessionStorage.setItem('rig',incoming[1]);
  history.replaceState(null,'',location.pathname+location.search);
}
const key=sessionStorage.getItem('rig');
let timer,editing=false,working=false;
let tempSelection;
const discard=()=>!editing||confirm('Discard the unsaved text in this editor?');
function leaveSnapshotForm(){
  if(!files.formDirty)return true;
  if(!confirm('Discard the unfinished snapshot form?'))return false;
  files.discardForm();
  return true;
}
function note(message){
  clearTimeout(timer);
  const box=$('#alert');
  box.textContent=message;
  box.hidden=false;
  timer=setTimeout(()=>box.hidden=true,7000);
}
const error=e=>note(e.message||'The action failed. Refresh to inspect the saved state.');
// Relay headers and server diagnostics are never a source of display text.
function connectorPause(message){
  const safe=/^A local connector is rate limited\. (?:Review the source again when ready|Wait at least (?:1 hour|1 second|(?:[2-9]|[1-9][0-9]{1,2}|[12][0-9]{3}|3[0-5][0-9]{2}) seconds) before reviewing the source again)\.$/;
  return typeof message==='string'&&safe.test(message)?message:
    'A local connector is rate limited. Wait before starting a fresh review.';
}
async function api(path,body={},reviewedRevision,signal){
  const audio=path==='transcribe';
  const afterChange=path==='workspace'?watchTaskChange(body):undefined;
  const revision=reviewedRevision||mode.revision;
  const r=await fetch('/api/'+path,{method:'POST',headers:{'content-type':audio?'audio/wav':'application/json','x-rig-session':key,...(revision?{'x-rig-revision':revision}:{})},
    body:audio?body:JSON.stringify(body),signal});
  if(r.ok&&path==='speak')return r.blob();
  const result=await r.json();
  if(r.status===409&&revision===mode.revision&&['transcribe','ask','speak'].includes(path)){
    // Another client changed Settings. Drop this request, even if a later
    // settings read succeeds. A fresh send always needs a new user action.
    void settingsChanged().catch(error);
    note('Settings changed. Review the current providers before sending again.');
  }
  if((path==='workspace'||path==='mcp')&&r.status===429&&result?.code==='CONNECTOR_RATE_LIMIT'){
    const pause=connectorPause(result.error);
    throw Object.assign(Error(pause),{connectorPause:pause});
  }
  if(path==='workspace'&&r.status===409&&result?.code==='ONBOARDING_FORMAT'&&['team.propose','team.promote'].includes(body.op))
    throw Object.assign(Error('Check the onboarding text.'),{onboardingFormat:true});
  if(!r.ok)throw Object.assign(Error(result.error),{accessLost:result.code==='ACCESS_LOST'});
  afterChange?.(result);
  return result;
}
let conversation,audioReview,audioEpoch=0,interruptions=false,audioRequests=new AbortController();
let dictation,dictationSend;
const foreground=()=>!document.hidden&&document.hasFocus();
function pauseAudio(){
  audioEpoch++;
  audioReview?.close();
  clearTimeout(dictationSend);
  audioRequests.abort();
  audioRequests=new AbortController();
  endConversation();
  speech.cancel();
}
const speech=createSpeech((path,body,signal)=>api(path,body,mode.revision,signal?
  AbortSignal.any([signal,audioRequests.signal]):audioRequests.signal),
  e=>{if(conversation)endConversation();error(e)},()=>mode.speakLocal===true);

// Keep long provider labels visible, including pins and configured fallbacks.
// Losing focus, changing the active work or changing Settings voids the review.
async function reviewAudio(title,description,roles,action){
  if(!foreground()||audioReview||sheet.open||!mode.revision)return false;
  const before=[mode.revision,audioEpoch,run,screen,task,sessionId,tab,query,attach,checkpoint,spoken,talk];
  const items=roles.map(([index,label])=>[label,mode.talkDestinations?.[index]]);
  if(items.some(([,to])=>typeof to!=='string'||!to.trim()||to==='Disabled')){
    note('Choose a voice destination in Settings before continuing.');return false;
  }
  const dialog=audioReview=document.createElement('dialog');
  dialog.className=screen==='assistant'||night?'night':'';
  dialog.setAttribute('aria-labelledby','voice-review-title');
  dialog.innerHTML='<form method="dialog" class="stack"><h2 id="voice-review-title">'+esc(title)+'</h2><p>'+esc(description)+'</p>'+
    items.map(([label,to])=>'<div class="voiceDestination"><strong>'+esc(label)+'</strong><p>'+esc(to)+'</p></div>').join('')+
    '<div class="actions"><button value="cancel" autofocus>Cancel</button><button class="primary" value="send">'+esc(action)+'</button></div></form>';
  const closed=new Promise(resolve=>dialog.addEventListener('close',resolve,{once:true}));
  document.body.append(dialog);
  try{
    dialog.showModal();
    await closed;
    const now=[mode.revision,audioEpoch,run,screen,task,sessionId,tab,query,attach,checkpoint,spoken,talk];
    return dialog.returnValue==='send'&&foreground()&&!sheet.open&&before.every((value,i)=>now[i]===value);
  }finally{dialog.remove();audioReview=undefined}
}
async function playOnce(message,revision){
  if(!mode.speakLocal&&!await reviewAudio('Read this reply aloud?','The selected reply will be sent once to the configured speech service.',
    [[2,'Reply text']],'Read aloud'))return;
  if(foreground()&&mode.revision===revision)void speech.play(message);
}
function endConversation(redraw=true){
  if(!conversation)return;
  conversation=undefined;
  cancelQuestion();
  speech.cancel();
  if(redraw&&assistantActive())assistant();
}
async function converse(){
  if(conversation)return endConversation();
  if(query.trim())return note('Send or clear your typed message before starting hands-free.');
  if(!mode.talkLocal&&!await reviewAudio('Start a hands-free conversation?',
    'Pause to send. Rig speaks and listens again for up to five turns. Press Escape to stop.',
    [[0,'Microphone audio'],...(mode.chat?[[1,'Message, recent replies and any attached checkpoint']]:[]),[2,'Reply text']],'Start conversation'))return;
  if(!foreground())return;
  const turn=conversation={left:5,local:mode.talkLocal,interruptions:mode.talkLocal&&interruptions};
  if(turn.local||mode.speakLocal||mode.chatLocal)void api('warm',{},mode.revision,audioRequests.signal).catch(()=>{});
  assistant();
  await record(turn);
}
function nextRecording(turn){
  if(conversation!==turn)return;
  if(--turn.left<=0||document.hidden||!assistantActive()||!document.hasFocus()){
    endConversation();note('Conversation ended.');return;
  }
  setTimeout(()=>{
    if(conversation===turn&&!document.hidden&&document.hasFocus()&&!sheet.open)void record(turn);
    else if(conversation===turn)endConversation();
  },350);
}
let mode={},account={},project,rows=[],task,sessionId,checkpoint,checkpointDraft,documents=[],paper,documentDraft,threads=[],tab='checkpoint',report;
let chat=[],query='',spoken=false,talk=false,attach=false,thinking=false,run=0;
let questionRequest;
function cancelQuestion(){
  run++;
  questionRequest?.abort();
  questionRequest=undefined;
  if(thinking&&chat.at(-1)?.role==='user')chat.pop();
  if(!query)dictation=undefined;
  thinking=false;
}
const rpc=(op,data={},projectId,signal)=>api('workspace',{op,input:op==='project.list'?{}:{contextId:account.contextId,...data},projectId},undefined,signal);
const scoped=(op,data={})=>rpc(op,{taskId:task.taskId,workItemId:task.workItemId,sessionId,...data},project.id);
async function pages(op,field,args={},scope=false,projectId=project?.id){
  const all=[];
  let cursor;
  do{
    const result=await (scope?scoped(op,{...args,cursor}):rpc(op,{...args,cursor},projectId));
    all.push(...result[field]);
    cursor=result.nextCursor;
  }while(cursor);
  return all;
}
const btn=(id,text,cls='',i='')=>`<button type="button" class="${cls}" data-act="${id}" data-i="${i}">${esc(text)}</button>`;
// Never let an old editor send its contents to a newly selected target.
function rememberView(){
  const bound={personal,screen,account,project,rows,task,sessionId,checkpoint,checkpointDraft,documents,paper,documentDraft,threads,tab,scope,inbox,lab,flow,check,bodyMode,filter,policy,series,incidentSelection,focus,askPanel,filesAvailable,fileId,fileLine,fileBasis};
  return ()=>{({personal,screen,account,project,rows,task,sessionId,checkpoint,checkpointDraft,documents,paper,documentDraft,threads,tab,scope,inbox,lab,flow,check,bodyMode,filter,policy,series,incidentSelection,focus,askPanel,filesAvailable,fileId,fileLine,fileBasis}=bound)};
}
sheet.addEventListener('cancel',e=>{
  if(working){e.preventDefault();return}
  if(commandProposal){e.preventDefault();keepProposal();return}
  if(sheet.querySelector('#private-command'))dismissCommands();
});
function modal(title,fields,submit,save){
  colorSheet();
  sheet.innerHTML=`<form class="stack"><h2 id="sheet-title">${esc(title)}</h2>${fields}<div class="actions"><button type="submit" class="primary">${esc(submit)}</button>${btn('cancel','Cancel')}</div></form>`;
  sheet.querySelector('[data-act=cancel]').onclick=()=>sheet.close();
  sheet.querySelector('form').onsubmit=async event=>{
    event.preventDefault();
    if(working||!leaveSnapshotForm())return;
    const restore=rememberView();
    working=sheet.inert=true;
    const button=sheet.querySelector('button[type=submit]');
    button.disabled=true;
    try{await save(Object.fromEntries(new FormData(event.currentTarget)));if(sheet.contains(event.target))sheet.close()}
    catch(e){
      if(e.accessLost){lockWorkspace(e);return}
      restore();button.disabled=false;let warning=sheet.querySelector('[role=alert]');
      if(!warning){warning=document.createElement('div');warning.setAttribute('role','alert');sheet.append(warning)}
      warning.textContent=e.message}
    finally{working=sheet.inert=false}
  };
  sheet.showModal();
}

const visual={paused:matchMedia('(prefers-reduced-motion: reduce)').matches,voice:false};
let scope,inbox=[],result,requests=[],night=true,focus=false,screen='assistant',flow,lab,policy,check,series,windowSize=30;
let incidentSelection={};
let bodyMode='edit',filter='open',searchItems=[],recent=[],blockKind='paragraph';
let investigation,hits=[];
let layout='adaptive',pins=[],editorTarget,sessionChoice,previewTask,previewSession,askPanel=false;
let filesAvailable=false,fileId,fileLine,fileBasis;
const engineeringJobs=new Map();
let personal;
const supportsPreferences=p=>p?.authority==='local'&&p.available&&!p.lab&&account.capabilities?.includes('preference.v1');
const canPlan=()=>filesAvailable&&account.capabilities?.includes('adaptiveAssistant.v1');
const supportsAdaptive=capability=>account.capabilities?.includes(capability)===true;
const adaptiveProject=p=>p?.authority==='local'&&p.available===true&&!p.lab&&!p.detached;
const canMap=p=>adaptiveProject(p)&&supportsAdaptive('projectContext.v1');
const canUseAdaptiveWork=()=>adaptiveProject(project)&&filesAvailable&&!!task&&supportsAdaptive('adaptiveGoals.v1');
const jobKey=()=>task?JSON.stringify([account.profileId,project.id,task.workItemId,task.taskId,sessionId,project.checkoutGeneration]):undefined;
const layouts=Object.keys(assistantLayouts),panelIds=Object.keys(assistantPanels);
const assistantActive=()=>screen==='assistant'||(screen==='workspace'&&askPanel);
const path=(...parts)=>'#workspace'+parts.filter(Boolean).map(value=>'/'+encodeURIComponent(value)).join('');
function currentRoute(fragment=location.hash){
  const [hash,queryString]=fragment.slice(1).split('?');
  const locationView=new URLSearchParams(queryString);
  const [page,...encoded]=hash.split('/');
  const parts=encoded.map(part=>decodeURIComponent(part));
  if(page==='workspace'&&![0,1,4].includes(parts.length))throw Error('Open a valid project or task link.');
  return {page:['assistant','checks','harbor','workspace'].includes(page)?page:'assistant',parts,locationView};
}
function workPath(){
  return task?path(project.id,task.workItemId,task.taskId,sessionId):path(project?.id);
}
function workspacePath(){
  if(!task)return workPath();
  const view=new URLSearchParams({tab});
  if(paper&&['docs','review'].includes(tab))view.set('document',paper.documentId);
  if(fileId&&tab==='files'){
    view.set('file',fileId);
    if(fileLine&&fileBasis){
      view.set('line',String(fileLine));
      view.set('base',fileBasis.baseDigest);
      view.set('draft',fileBasis.draftRevision);
    }
  }
  return workPath()+'?'+view;
}
async function saveHome(patch,target=account.home?.projectId||displayProject()?.id||project?.id){
  const home=account.home??{revision:'0'};
  const next={preferred:!!home.projectId,mode:layout,panels:pins,...patch};
  if(!target){layout=next.mode;pins=next.panels;return}
  const saved=await rpc('home.save',{expectedRevision:home.revision,...next},target);
  account.home=saved.mode?saved:(await rpc('project.list')).home;
  layout=account.home.mode;pins=account.home.panels.filter(key=>panelIds.includes(key));
}
function panelPicker(){
  popup('Personal panels',`<p>Choose what stays beside your Assistant.</p><div class="dialoglist">
    ${Object.entries(assistantPanels).map(([key,[label,glyph]])=>item('pin-panel',glyph,label,pins.includes(key)?'Pinned · Remove':'Pin panel',key)).join('')}
  </div>`);
}

const canSearch=p=>p?.authority==='local'&&p.available===true&&p.detached===false&&
  (p.lab===false||p.lab===true&&p.enabled===true);
let recording=false,starting=false,transcribing=false;
const scopedTasks=()=>inbox.filter(t=>!scope||t.projectId===scope);
const displayProject=()=>account.projects.find(p=>p.id===scope);
const validIds=(a,b)=>a&&b&&a.projectId===b.projectId&&a.taskId===b.taskId&&a.workItemId===b.workItemId;
function colorSheet(){
  sheet.className=screen==='assistant'||(screen==='workspace'&&night)?'night':'';
}
function popup(title,body){
  colorSheet();
  sheet.innerHTML=`<div class="stack"><div class="row"><h2 id="sheet-title">${esc(title)}</h2>${icon('close','close','Close')}</div>${body}</div>`;
  if(!sheet.open)sheet.showModal();
}
let stopIncidentUpdates;
function incidentIndicator(){
  const host=view.querySelector('[data-incident-updates]');
  const chosen=()=>screen==='workspace'?project:displayProject();
  const source=chosen(),profile=account.profileId,contextId=account.contextId,where=screen;
  if(!host||mode.central||!supportsAdaptive('incidentUpdates.v1')||!adaptiveProject(source))return;
  const projectId=source.id;
  stopIncidentUpdates=showIncidentUpdates(host,{
    project:projectId,
    current:()=>where===screen&&profile===account.profileId&&contextId===account.contextId&&
      chosen()?.id===projectId&&chosen().localRevision===source.localRevision&&
      chosen().checkoutGeneration===source.checkoutGeneration&&adaptiveProject(chosen()),
    visible:()=>!view.inert&&!commandActive&&!conversation&&!recording&&!transcribing&&!document.querySelector('dialog[open]'),
    request:signal=>api('workspace',{op:'incident.updates',projectId,input:{contextId}},undefined,signal),
    title:entry=>(task&&entry.taskId===task.taskId&&entry.sessionId===sessionId?'This session':
      [...rows,...inbox].find(item=>item.taskId===entry.taskId&&item.projectId===projectId)?.reference)
  });
}

let onboardingPanel;
function closeOnboarding(){
  const panel=onboardingPanel;
  onboardingPanel=undefined;
  panel?.stop.abort();
  panel?.close?.();
}
function onboarding(tools=false,chooseFirst=false){
  if(!supportsAdaptive(tools?'toolCatalog.v1':'onboarding.v1'))throw Error('Refresh Rig to check available settings.');
  closeOnboarding();pauseAudio();
  const panel=onboardingPanel={stop:new AbortController()};
  const selected=screen==='workspace'?project:displayProject();
  const chosen=adaptiveProject(selected)?selected:undefined;
  const projectId=tools?undefined:chosen?.id;
  const {contextId,profileId,principalId,deviceId,generation}=account,at=screen,job=jobKey();
  const linked=chosen&&at==='workspace'&&job&&task?.projectId===chosen.id;
  const title=linked?taskTitle(task).slice(0,400):'';
  const current=()=>onboardingPanel===panel&&screen===at&&job===jobKey()&&
    account.profileId===profileId&&account.principalId===principalId&&account.generation===generation&&
    account.deviceId===deviceId&&account.contextId===contextId&&(screen==='workspace'?project:displayProject())?.id===selected?.id&&
    (!chosen||account.projects.some(p=>p.id===chosen.id&&adaptiveProject(p)&&
      ['checkoutGeneration','localRevision','grantRevision'].every(key=>p[key]===chosen[key])));
  const check=()=>{if(!current())throw Error('The workspace changed. Reopen your library.')};
  const call=async(op,input={})=>{
    check();
    const result=await api('workspace',{op,projectId,input:{...input,contextId}},undefined,panel.stop.signal);
    check();return result;
  };
  const target=linked&&canUseAdaptiveWork()&&supportsAdaptive('playbooks.v1')?
    {...taskIds(task),sessionId,expectedTaskRevision:task.taskRevision}:undefined;
  panel.close=tools?openDiscovery({call,current,query:title,chooseFirst,onClose:()=>panel.stop.abort(),onSettings:openSettings,onKnowledge:()=>onboarding()}):
    openOnboarding({call,current,query:title,projectName:chosen?.name,onClose:()=>panel.stop.abort(),
      onTools:supportsAdaptive('toolCatalog.v1')?()=>onboarding(true):undefined,
      savePlaybook:target?fields=>call('onboarding.playbook',{...fields,...target}):undefined});
}
window.addEventListener('pagehide',closeOnboarding);
function setScreen(page){
  stopIncidentUpdates?.();stopIncidentUpdates=undefined;
  const previous=screen;
  if(previous!==page){adaptive.close(false);closeOnboarding()}
  screen=page;
  document.title='Rig · '+({workspace:'Workspace',assistant:'Assistant',harbor:'Harbor rehearsal',checks:'System checks'}[page]);
  const hash=page==='workspace'?workspacePath():'#'+page;
  if(location.hash!==hash)history.pushState(null,'',hash);
  if(previous!==page){pauseAudio();cancelQuestion();window.scrollTo(0,0)}

}
function resetChat(){
  clearTimeout(dictationSend);dictation=undefined;
  endConversation(false);cancelQuestion();chat=[];result=undefined;query='';attach=false;speech.cancel();visual.voice=false;
}
function lockWorkspace(reason){
  // Shortcuts and delayed responses must not be able to revive the prior
  // screen or a pending private approval after access has been withdrawn.
  mode.ready=false;
  stopTeamCheck();
  void resetCommands()?.catch(()=>{});
  leaveJourney(true);
  sheet.close();sheet.replaceChildren();board.close();adaptive.close(false);clearTask();files.clear();engineeringJobs.clear();
  scope=project=personal=undefined;rows=[];account={};inbox=[];recent=[];requests=[];searchItems=[];
  editing=false;tempSelection=undefined;selected=-1;
  view.innerHTML='<div class="stopped"><h1>Access changed</h1><p>Reload this tab to verify your current permissions.</p></div>';
  error(reason);
}
function clearTask(){
  closeOnboarding();
  leaveJourney();cancelStepRead();
  incidentSelection={};
  adaptive.close(false);
  resetChat();hits=[];investigation=undefined;task=sessionId=paper=checkpoint=checkpointDraft=documentDraft=flow=policy=check=lab=series=undefined;
  askPanel=false;editorTarget=undefined;filesAvailable=false;fileId=fileLine=fileBasis=undefined;files.hide();
  tab='checkpoint';documents=[];threads=[];blockKind='paragraph';filter='open';bodyMode='edit';windowSize=30;
}
async function directory(){
  closeOnboarding();
  account=await rpc('project.list');
  if(account.home?.revision!=='0'&&account.home){
    layout=layouts.includes(account.home.mode)?account.home.mode:'adaptive';
    pins=account.home.panels.filter(key=>panelIds.includes(key));
  }
  if(scope&&!displayProject()){scope=undefined;clearTask()}
  const entries=[];let cursor;
  do{
    const page=await rpc('inbox.list',{cursor,limit:100});
    entries.push(...page.items);cursor=page.nextCursor;
  }while(cursor);
  const labs=new Set(account.projects.filter(p=>p.lab).map(p=>p.id));
  inbox=entries.map(t=>labs.has(t.projectId)?{...t,projectName:t.projectName+' (lab)'}:t);
}
async function load(id=project?.id,commandCheck){
  await directory();
  commandCheck?.();
  const selected=account.projects.find(p=>p.id===id)??account.projects.find(p=>!p.lab)??account.projects[0];
  if(commandCheck&&selected?.id!==id)throw Error('The requested project is no longer available.');
  if(selected?.id!==project?.id||selected?.grantRevision!==project?.grantRevision)clearTask();
  project=selected;
  personal=undefined;
  if(supportsPreferences(project))await readPreferences(project).catch(e=>{if(e.accessLost)throw e});
  rows=project?await pages('work.list','items'):[];
  if(task){
    const current=rows.find(r=>validIds(r,task));
    if(!current)clearTask();
    else{task=current;await refresh()}
  }
}
function setCheckpointDraft(next){
  const own=next.drafts.filter(d=>d.sessionId===sessionId);
  checkpointDraft=own.find(d=>d.draftId===checkpointDraft?.draftId)||(own.length===1?own[0]:undefined);
}
async function refresh(resumed){
  const stepRead=cancelStepRead();
  const snapshot=resumed??await scoped('session.resume');
  const {checkpoint:next,listing,flows}=snapshot;
  filesAvailable=!!snapshot.files;
  documents=[...listing.documents];
  let cursor=listing.nextCursor;
  while(cursor){
    const page=await scoped('document.list',{cursor});
    documents.push(...page.documents);
    cursor=page.nextCursor;
  }
  if(paper)await readPaper(paper.documentId);
  setCheckpointDraft(next);
  if(stepRead!==stepEpoch)next.nextStepSuggestion=checkpoint?.nextStepSuggestion;
  retainIncidentSelection(next.incoming?.providerHistory);
  checkpoint=next;task={...task,taskRevision:snapshot.taskRevision,checkpointRevision:snapshot.checkpointRevision};
  const latest=flows.drafts.find(f=>f.sessionId===sessionId&&!f.stale);
  if(flow?.draftId!==latest?.draftId||flow?.revision!==latest?.revision){
    check=undefined;
    if(lab?.feature)policy={mode:'exponential',delay:2,...latest?.payload};
  }
  flow=latest;
}
const taskIds=t=>({taskId:t.taskId,workItemId:t.workItemId});
async function openTask(t,chosenSession,after,intakeCheck,commandCheck){
  if(!t?.taskId)throw Error('This task is no longer available.');
  const same=validIds(task,t);
  const ids=taskIds(t);
  const state=await rpc('work.get',ids,t.projectId);
  commandCheck?.();
  let resumed;
  if(intakeCheck){
    // Keep the original command context until the exact intake, its
    // task and project have all been checked. Never enter session.open.
    intakeCheck();
    const destination=account.projects.find(p=>p.id===t.projectId);
    if(!adaptiveProject(destination)||typeof chosenSession!=='string'||!chosenSession||
       state.incoming?.sessionId!==chosenSession||!state.sessions.some(s=>s.sessionId===chosenSession))
      throw Error('The original intake session changed. List assignments again.');
    const nextRows=await pages('work.list','items',{},false,t.projectId);
    intakeCheck();
    resumed=await rpc('session.resume',{...ids,sessionId:chosenSession},t.projectId);
    const fresh=await rpc('project.get',{},t.projectId);
    intakeCheck();
    if(!adaptiveProject(fresh)||['id','localRevision','checkoutGeneration'].some(key=>fresh[key]!==destination[key])||
       !nextRows.some(row=>validIds(row,t))||resumed.sessionId!==chosenSession||
       resumed.checkpoint?.incoming?.sessionId!==chosenSession||resumed.checkpoint.taskId!==t.taskId||
       resumed.checkpoint.workItemId!==t.workItemId||resumed.taskRevision!==state.taskRevision||
       resumed.checkpointRevision!==state.checkpointRevision)
      throw Error('The assignment changed. List assignments again.');
    if(project?.id!==destination.id)personal=undefined;
    project=destination;rows=nextRows;
  }
  if(chosenSession&&!state.sessions.some(entry=>entry.sessionId===chosenSession))
    throw Error('This session is no longer available.');
  if(!chosenSession&&!same&&state.sessions.length>1){
    chooseSession(t,state.sessions,after);return false;
  }
  if(t.projectId!==project?.id)await load(t.projectId,commandCheck);
  // Directory reads may rotate context. Validate the originating window and
  // destination again immediately before a possible session creation.
  commandCheck?.();
  const canonical=rows.find(row=>validIds(row,t));
  if(!canonical)throw Error('This task is no longer available.');
  const selectedSession=chosenSession||(same&&sessionId)||state.sessions[0]?.sessionId||
    (await rpc('session.open',ids,t.projectId)).sessionId;
  commandCheck?.();
  const changed=!same||selectedSession!==sessionId;
  if(changed)clearTask();
  task=canonical;sessionId=selectedSession;
  await refresh(resumed);
  if(intakeCheck&&supportsPreferences(project))await readPreferences(project).catch(e=>{if(e.accessLost)throw e});
  if(changed){
    tab=task.kind==='design'?'docs':task.kind==='incident'?'signals':'checkpoint';
    if(account.projects.find(p=>p.id===t.projectId)?.lab&&project.enabled&&!mode.central&&['DEV-284','INC-42'].includes(task.reference)){
      lab=await scoped('lab.read',{dataset:'relay',case:task.kind==='incident'?'incident':'feature'});
      if(lab.feature){policy={mode:'exponential',delay:2,...flow?.payload};tab='behavior'}
      if(lab.incident?.series)series=lab.incident;
    }
    if(flow?.kind==='incident')tab='update';
    if(checkpointDraft)tab='checkpoint';
  }
  return true;
}
function chooseSession(t,sessions,after){
  sessionChoice={task:t,sessions,after};
  popup('Choose a session',`<p>${esc(taskTitle(t))} · ${esc(taskLabel(t))}</p><div class="dialoglist">${sessions.map((session,i)=>
    item('session-select','clock',session.sessionId===sessionId&&validIds(t,task)?'Current session':'Session '+session.sessionId.slice(0,8),
      new Date(session.opened).toLocaleString()+(session.hasDraft?' · Saved draft':''),i)).join('')}
    ${item('session-new','plus','Start a new session','Create an independent working session')}</div>`);
}
async function enter(t,intent='open',chosenSession,intakeCheck,commandCheck){
  const pendingQuery=query,pendingDictation=dictation,reviewed=providerCheck;
  const target=account.projects.find(p=>p.id===t?.projectId);
  if(!target)throw Error('Refresh the project list and try again.');
  if(!await openTask(t,chosenSession,id=>enter(t,intent,id),intakeCheck,commandCheck))return;
  commandCheck?.();
  if(scope&&scope!==project.id)scope=project.id;
  if(intent==='attach'){
    if(reviewed===providerCheck){
      query=pendingQuery;dictation=pendingDictation;attach=true;
    }else query=pendingDictation?.typed??pendingQuery;
    assistant();return;
  }
  workspace();
}
async function taskCard(t){
  if(!t)throw Error('This task is no longer available.');
  const state=await rpc('work.get',taskIds(t),t.projectId);
  previewTask=t;
  previewSession=(validIds(task,t)&&state.sessions.some(entry=>entry.sessionId===sessionId)?sessionId:undefined)||
    (state.sessions.length===1?state.sessions[0].sessionId:undefined);
  const details=()=>{
    const detail=state.drafts.find(d=>d.sessionId===previewSession)?.body??state.checkpoint;
    return `${state.incoming&&state.incoming.sessionId===previewSession?'<div class="facts"><small>Prepared for review</small><p>'+esc(state.incoming.summary)+'</p></div>':''}${detail.objective?`<p>${esc(detail.objective)}</p>`:''}
      ${detail.nextStep?`<div class="facts"><small>Next step</small><p>${esc(detail.nextStep)}</p></div>`:''}`;
  };
  const choices=state.sessions.length>1?`<label>Session<select id="preview-session"><option value="">Choose a session</option>
    ${state.sessions.map(session=>`<option value="${esc(session.sessionId)}" ${previewSession===session.sessionId?'selected':''}>Session ${esc(session.sessionId.slice(0,8))}${session.hasDraft?' · Saved draft':''}</option>`).join('')}</select></label>`:'';
  popup(taskTitle(t),`<p class="hint">${esc(taskLabel(t))} · Checkpoint ${esc(state.checkpointRevision)}</p>
    <div id="preview-detail" class="stack">${details()}</div>${choices}
    <div class="actions">${btn('preview-open','Open in Workspace','primary')}${btn('preview-attach','Ask about this task')}</div>`);
  if($('#preview-session'))$('#preview-session').onchange=e=>{
    previewSession=e.target.value||undefined;
    $('#preview-detail').innerHTML=details();
  };
}
function newProject(){
  modal('Create a project',`<label>Project name<input name="name" maxlength="120" required autofocus></label>
  <label>Folder on this computer · optional<input name="root" placeholder="Absolute directory path" autocomplete="off"></label>
  <p class="hint">Leave the folder blank for a private workspace. Registering a folder does not edit its files.</p>`,'Create project',async input=>{
    const p=await rpc('project.add',input);
    scope=p.id;await load(p.id);workspace();
  });
}
function newTask(kind='feature',title=''){
  const target=displayProject()||project;
  const fresh=account.projects.every(p=>p.lab);
  modal('New work',`<label>Project<select name="projectId">${account.projects.map(p=>`<option value="${esc(p.id)}" ${p.id===target?.id&&!fresh?'selected':''}>${esc(p.name)}${p.lab?' · Fictional lab':''}</option>`).join('')}
  <option value="" ${fresh?'selected':''}>+ Create a private project</option></select></label>
  <label id="newSpace">Project name<input name="name" maxlength="120"></label>
  <label>Task title<input name="title" required maxlength="160" autofocus value="${esc(title.slice(0,160))}"></label>
  <label>Work type<select name="kind">${['feature','incident','design','local'].map(x=>`<option value="${x}" ${x===kind?'selected':''}>${x==='local'?'Other':x[0].toUpperCase()+x.slice(1)}</option>`).join('')}</select></label>`,
  'Create task',async input=>{
    const id=input.projectId||(await rpc('project.add',{name:input.name})).id;
    await load(id);
    if(project?.id!==id)throw Error('The selected project is unavailable.');
    const w=await rpc('work.create',{title:input.title,kind:input.kind},id);
    scope=id;await addTask({workItemId:w.workItemId,title:input.title,workRevision:w.revision});
  });
  const pick=sheet.querySelector('select');
  pick.onchange=()=>{$('#newSpace').hidden=!!pick.value;$('#newSpace input').required=!pick.value};
  pick.onchange();
}
const canAddRelated=()=>screen==='workspace'&&adaptiveProject(project)&&task?.projectId===project.id&&!!sessionId&&!!task.workRevision;
function newRelatedTask(){
  if(!canAddRelated())throw Error('Open a private task first.');
  const {workItemId,taskId,workRevision}=task;
  const {id:projectId,checkoutGeneration}=project;
  const context=account.contextId,relatedTo={taskId,sessionId,checkoutGeneration};
  let submitted=false;
  modal('Add related task',`<p>Under <strong>${esc(taskTitle(task))}</strong> in ${esc(project.name)}. The new task starts with its own session and drafts.</p>
    <label>Task objective<input name="objective" required maxlength="160" autofocus></label>`,'Create related task',async({objective})=>{
    if(!objective.trim())throw Error('Give the task an objective.');
    if(submitted)throw Error('Refresh the workspace and check the task list before making another request.');
    if(!canAddRelated()||account.contextId!==context||project.id!==projectId||project.checkoutGeneration!==checkoutGeneration||
       task.taskId!==taskId||task.workItemId!==workItemId||task.workRevision!==workRevision||sessionId!==relatedTo.sessionId)
      throw Error('The original task changed. Refresh and reopen it before continuing.');
    submitted=true;
    const result=await rpc('task.create',{workItemId,expectedRevision:workRevision,objective,target:'checkout',relatedTo},projectId);
    await load(projectId);
    const created=rows.find(t=>t.projectId===projectId&&t.workItemId===workItemId&&t.taskId===result.taskId);
    if(!created||created.taskId===taskId||!adaptiveProject(project)||project.checkoutGeneration!==checkoutGeneration)
      throw Error('Refresh the workspace and check the new task before continuing.');
    await enter(created);
  });
}
async function addTask(item){
  const result=await rpc('task.create',{workItemId:item.workItemId,objective:item.title,expectedRevision:item.workRevision,
    target:project.lab?'fixture':'checkout'},project.id);
  await load();await enter(rows.find(t=>t.taskId===result.taskId));
}
const checkpointFields={objective:'Objective',nextStep:'Next step',blocker:'Blockers',unresolved:'Open questions',failedApproaches:'What you tried'};
const checkpointBody=()=>checkpointDraft?.body??checkpoint.checkpoint;
function modelButton(action,index=''){
  if(action==='discuss')return mode.chat?btn('discuss','Discuss with AI'):'<template data-model-button="discuss"></template>';
  if(action!=='rewrite'||!/^\d+$/.test(index))return '';
  return mode.rewrite?btn('rewrite','Draft with AI','primary',index):`<template data-model-button="rewrite" data-i="${index}"></template>`;
}
function checkpointView(){
  const own=checkpoint.drafts.filter(d=>d.sessionId===sessionId);
  const multiple=own.length>1;
  const draftStatus=checkpointDraft
    ?`<p class="hint">Saved draft v${esc(checkpointDraft.revision)} · Based on checkpoint ${esc(checkpointDraft.baseRevision)}</p>
      ${checkpointDraft.conflict?`<p class="facts">The checkpoint changed. Rebase before saving a checkpoint.</p>${btn('rebase-checkpoint','Review conflict')}`:''}`
    :checkpoint.drafts.length?'<p class="hint">Saved drafts are available in Sessions.</p>':'';
  return `<div class="stack editor"><div class="row"><span class="hint">Checkpoint ${checkpoint.checkpointRevision} · Private</span>
   ${modelButton('discuss')}</div>${draftStatus}
   ${multiple?btn('checkpoint-drafts','Choose checkpoint draft'):''}
   ${Object.entries(checkpointFields).map(([key,label])=>`<label>${label}<textarea name="${key}" maxlength="2000" ${multiple&&!checkpointDraft?'readonly':''}>${esc(checkpointBody()[key])}</textarea></label>`).join('')}
   <div class="actions">${btn('save','Save checkpoint','primary')}${btn('keep-checkpoint','Keep draft')}${btn('discard','Discard edits')}
     ${checkpointDraft?btn('discard-checkpoint','Discard saved draft'):''}${checkpoint.unreviewed?btn('seen','Mark seen'):''}</div></div>`;
}
async function keepCheckpoint(){
  if(!checkpointDraft&&checkpoint.drafts.filter(d=>d.sessionId===sessionId).length>1)throw Error('Choose a checkpoint draft.');
  const patch=Object.fromEntries([...view.querySelectorAll('.editor textarea[name]')].filter(n=>n.value!==n.defaultValue).map(n=>[n.name,n.value]));
  if($('#unote')&&$('#unote').value!==$('#unote').defaultValue)patch.nextStep=$('#unote').value;
  if(!Object.keys(patch).length)return checkpointDraft;
  const before=checkpointDraft;
  const baseRevision=before?.baseRevision??checkpoint.checkpointRevision;
  const draft=await scoped('work.saveDraft',{draftId:before?.draftId,expectedRevision:before?.revision??'0',baseRevision,patch});
  checkpointDraft={...before,...draft,sessionId,body:{...checkpointBody(),...patch},conflict:baseRevision!==checkpoint.checkpointRevision};
  return checkpointDraft;
}
async function save(){
  const draft=await keepCheckpoint();
  if(!draft){editing=false;editorTarget=undefined;note('No checkpoint changes.');return}
  if(draft.conflict){
    await refresh();workspace();note('The checkpoint changed. Review the draft conflict before saving.');return;
  }
  await scoped('work.save',{draftId:draft.draftId,draftRevision:draft.revision,expectedRevision:checkpoint.checkpointRevision});
  checkpointDraft=undefined;
  await load();workspace();note('Saved checkpoint '+checkpoint.checkpointRevision+'.');
}
async function readPaper(documentId,chosenDraft){
  const nextPaper=await scoped('document.get',{documentId});
  const own=nextPaper.drafts.filter(d=>d.sessionId===sessionId);
  const requested=chosenDraft||(documentDraft?.documentId===documentId?documentDraft.draftId:undefined);
  const resume=own.find(d=>d.draftId===requested)||(own.length===1?own[0]:undefined);
  const nextDraft=resume?await scoped('document.getDraft',{documentId,draftId:resume.draftId}):undefined;
  const list=await pages('thread.list','threads',{documentId},true);
  const nextThreads=[];
  for(const t of list)nextThreads.push({...t,messages:await pages('thread.get','messages',{documentId,threadId:t.threadId},true)});
  paper=nextPaper;threads=nextThreads;documentDraft=nextDraft;
}
const editorBlocks=()=>bodyMode==='edit'&&documentDraft?documentDraft.blocks:paper.blocks;

function figure(block,i){
  const {delay,mode,budget}=block;
  const total=delay*(mode==='fixed'?2:3);
  const leg=(s,label)=>`<div><b>${s}</b><br><small>${label}</small></div>`;
  return `<figure data-figure="${i}" data-mode="${mode}" data-delay="${delay}">
    <figcaption class="retryTitle">${ic('page',17)} Retry simulator
      <output data-ok="${total<=budget}">${total}s / ${budget}s</output></figcaption>
    <div class="flowStack">${leg('503 error','Initial · 0s')}${ic('right')}${leg('503 error','Retry 1 · '+delay+'s')}${ic('right')}${leg('200 OK','Retry 2 · '+total+'s')}</div>
    <div class="uparams"><label class="uf">Delay <input class="range" type="range" min="1" max="5" value="${delay}">${delay}s</label>
    <div class="uswitch uf">${['exponential','fixed'].map(m=>`<button type="button" data-trial="${m}" class="useg ${m===mode?'ison':''}">${m==='fixed'?'Fixed':'Exponential'}</button>`).join('')}</div></div>
    <small>${bodyMode==='edit'?'Save to keep the figure settings. Earlier check results and document text stay unchanged.':'Private simulation · Saved settings stay unchanged.'}</small>
  </figure>`;
}
function figureInput(el){
  const fig=el.closest('[data-figure]');
  if(!fig)return;
  const i=Number(fig.dataset.figure);
  const updated=figure({...editorBlocks()[i],delay:Number(fig.querySelector('input').value),mode:el.dataset.trial||fig.dataset.mode},i);
  const parent=fig.parentElement;
  const container=document.createElement('template');
  container.innerHTML=updated;
  const next=container.content.firstElementChild;
  // Keep the pointer capture and keyboard focus of the real slider.
  const slider=fig.querySelector('input');
  if(el===slider){
    const target=next.querySelector('input');
    fig.querySelector('output').replaceWith(next.querySelector('output'));
    fig.querySelector('.flowStack').replaceWith(next.querySelector('.flowStack'));
    slider.nextSibling.textContent=target.nextSibling.textContent;
    fig.dataset.delay=next.dataset.delay;
  }else{
    fig.replaceWith(next);
    parent.querySelector('[data-trial="'+el.dataset.trial+'"]').focus({preventScroll:true});
  }
  if(bodyMode==='edit'){editing=true;editorTarget='document'}
}
function documentView(){
  function summary(b,i){
    if(b.type==='retry')return figure(b,i);
    if(b.type==='flow')return `<div class="flowStack">${b.entries.map(e=>`<div><strong>${esc(e.label)}</strong><br><small>${esc(e.detail)}</small></div>`).join(ic('right'))}</div>`;
    if(b.type==='timeline')return `<div class="facts">${b.entries.map(e=>`<div><b>${esc(e.label)}</b> · ${esc(e.detail)}</div>`).join('')}</div>`;
    return `<pre>${esc(b.text??paper.summaries[i]??b.type)}</pre>`;
  }
  const blocks=editorBlocks().map((b,i)=>{
    const link=threads.findIndex(t=>t.anchor?.blockId===b.id&&t.attachment==='attached'&&t.status==='open');
    const text=typeof b.text==='string';
    let value;
    if(text&&bodyMode==='edit'){
      value=`<label class="editor">${esc(b.type)} ${i+1}<textarea data-block="${i}" rows="${b.type==='heading'?1:3}" maxlength="8192"></textarea></label>`;
    }else if(text){
      const tag=b.type==='heading'?'h2':b.type==='code'?'pre':'p';
      const anchor=threads[link]?.anchor;
      const chars=Array.from(b.text);
      const body=!anchor?.quote?esc(b.text):esc(chars.slice(0,anchor.from).join(''))+
        '<mark>'+esc(anchor.quote)+'</mark>'+esc(chars.slice(anchor.to).join(''));
      value=`<${tag} data-passage="${i}">${body}</${tag}>`;
    }else value=summary(b,i);
    const canComment=text&&(bodyMode==='read'||paper.blocks[i]?.id===b.id&&paper.blocks[i]?.text===b.text);
    return `<div class="block" id="block-${i}" tabindex="-1">${value}
      ${canComment?button('comment',ic('comment',15),'ui addComment',i,'Comment on saved text'):''}</div>`;
  }).join('');
  const own=paper.drafts.filter(d=>d.sessionId===sessionId);
  const draftNotice=documentDraft?`<p class="facts">Draft v${esc(documentDraft.revision)} · Based on revision ${esc(documentDraft.baseRevision)}${documentDraft.baseRevision!==paper.revision?' · The saved document has changed':''}</p>`:'';
  const draftButtons=`${own.length>1?btn('document-drafts','Choose document draft'):''}${documentDraft?btn('discard-document','Discard saved draft'):''}`;
  const controls=bodyMode==='edit'?`<div class="editor stack">${draftNotice}
    <label>Add block<select id="blockKind">${['paragraph','heading','code','list','retry','timeline','flow'].map(k=>`<option ${k===blockKind?'selected':''}>${k}</option>`).join('')}</select></label>
    <small id="format"></small><textarea id="paragraph" rows="4" aria-label="New block" placeholder="Write here…" maxlength="8192"></textarea>
    <div class="actions">${btn('save-doc','Save revision','primary')}${btn('keep-document','Keep draft')}${btn('discard','Discard edits')}${draftButtons}${modelButton('discuss')}</div></div>`:`<div class="actions">${draftButtons}</div>`;
  const comments=threads.map((t,i)=>t.status===filter?`<article class="thread" tabindex="-1" data-discussion="${i}">
    <div class="row"><small>${esc(t.attachment)} · v${esc(t.threadRevision)}</small>
    ${t.status==='resolved'?btn('reopen','Reopen','',i):button('resolve',ic('tick',16),'ui',i,'Resolve')}</div>
    <blockquote>${esc(t.anchor.quote||'Document')}</blockquote>
    ${t.messages.map(m=>`<p>${esc(m.message)}</p>`).join('')}
    <div class="actions">${t.anchor.blockId&&t.attachment==='attached'?btn('jump','Locate','',i):''}${t.status==='open'?btn('reply','Reply','',i):''}${proposalButtons(t,i)}</div>
    </article>`:'').join('');
  return reviewFrame({paper,project,task,night,focus,bodyMode,blocks,threads,comments,filter,controls,documentDraft});
}
function selection(index){
  if(tempSelection?.index===index&&tempSelection.documentId===paper.documentId&&tempSelection.revision===paper.revision){
    const {anchor}=tempSelection;tempSelection=undefined;return anchor;
  }
  const b=paper.blocks[index];
  if(!b?.text)throw Error('Select a saved text passage first.');
  const field=view.querySelector('[data-block="'+index+'"]');
  let start=0,end=b.text.length;
  if(field){
    if(field.value!==b.text)throw Error('Save this paragraph before commenting.');
    if(field.selectionStart!==field.selectionEnd){start=field.selectionStart;end=field.selectionEnd}
  }else{
    const sel=getSelection(),el=view.querySelector('[data-passage="'+index+'"]');
    if(sel?.rangeCount&&!sel.isCollapsed&&el?.contains(sel.anchorNode)&&el.contains(sel.focusNode)){
      const range=sel.getRangeAt(0),prefix=range.cloneRange();
      prefix.selectNodeContents(el);prefix.setEnd(range.startContainer,range.startOffset);
      start=prefix.toString().length;end=start+range.toString().length;
    }
  }
  return {blockId:b.id,from:Array.from(b.text.slice(0,start)).length,to:Array.from(b.text.slice(0,end)).length,quote:b.text.slice(start,end)};
}
function selectedBlock(){
  const el=document.activeElement?.closest('[data-block]')||getSelection()?.anchorNode?.parentElement?.closest('[data-passage]');
  return el?Number(el.dataset.block??el.dataset.passage):-1;
}
function documentEdits(){
  const blocks=structuredClone(editorBlocks());
  for(const n of view.querySelectorAll('[data-block]'))if(n.value!==n.defaultValue)blocks[n.dataset.block].text=n.value;
  for(const f of view.querySelectorAll('[data-figure]')){
    const b=blocks[Number(f.dataset.figure)];
    b.mode=f.dataset.mode;b.delay=Number(f.dataset.delay);
  }
  const newText=$('#paragraph').value.trim();
  if(blockKind==='retry'&&newText){
    const budget=Number(newText);
    if(!Number.isInteger(budget)||budget<1||budget>86400)throw Error('Use a budget in seconds between 1 and 86400.');
    blocks.push({type:'retry',mode:'exponential',delay:2,budget});
  }else if(['timeline','flow'].includes(blockKind)&&newText){
    const entries=newText.split('\n').map(row=>{
      const ix=row.indexOf('|');
      const label=row.slice(0,ix).trim(),detail=row.slice(ix+1).trim();
      if(ix<1||!label||!detail)throw Error('Each line needs a label, a | character and a description.');
      return {label,detail};
    });
    blocks.push({type:blockKind,entries});
  }else if($('#paragraph').value)blocks.push({type:blockKind,text:$('#paragraph').value,...(blockKind==='heading'?{level:2}:{})});
  return blocks;
}
async function keepDocument(){
  if(!documentDraft&&paper.drafts.filter(d=>d.sessionId===sessionId).length>1)throw Error('Choose a document draft.');
  const blocks=documentEdits();
  if(JSON.stringify(blocks)===JSON.stringify(editorBlocks()))return documentDraft;
  const {documentId,revision,title}=paper;
  const baseRevision=documentDraft?.baseRevision??revision;
  const saved=await scoped('document.saveDraft',{documentId,draftId:documentDraft?.draftId,
    expectedRevision:documentDraft?.revision??'0',baseRevision,title,blocks});
  documentDraft={...saved,baseRevision,title};
  return documentDraft;
}
async function savePaper(){
  const previous=documentDraft;
  const saved=await keepDocument();
  if(!saved){editing=false;editorTarget=undefined;note('No document changes.');return}
  if(saved.baseRevision!==paper.revision){
    workspace();note('The saved revision changed. Your draft remains available.');return;
  }
  // Show the saved draft so a failed revision commit cannot stage the new block twice.
  if(saved!==previous)workspace();
  const {documentId,revision}=paper;
  await scoped('document.save',{documentId,draftId:saved.draftId,draftRevision:saved.revision,expectedRevision:revision});
  documentDraft=undefined;
  await refresh();workspace();note('Saved revision '+paper.revision+'.');
}
function proposalButtons(t,i){
  if(t.status!=='open'||t.attachment!=='attached'||!t.anchor.quote)return '';
  if(t.pendingSuggestionId)return btn('inspect','Review suggestion','',i);
  if(paper?.sourcesCurrent===false)return '<small>Reopen the original session and check the document sources before suggesting changes.</small>';
  return btn('propose','Suggest wording','',i)+modelButton('rewrite',i);
}
async function propose(t,generate){
  const {documentId,revision:expectedRevision}=paper;
  const {threadId,threadRevision:expectedThreadRevision,anchor}=t;
  let wording=anchor.quote,credit='';
  if(generate){
    if(!mode.rewrite||!mode.revision)throw Error('Choose an active Chat model in Settings.');
    const review=t.messages.map(m=>m.message).join('\n');
    if(anchor.quote.length>3000||review.length>1000)throw Error('This discussion is too long for AI drafting. Suggest wording manually.');
    if(mode.chatDestination&&!confirm('Send this saved passage and discussion to '+mode.chatDestination+' for a wording draft?\n\n'+anchor.quote+'\n\n'+review))return;
    note('Drafting from the selected passage and discussion with the configured model…');
    const routeRevision=mode.revision,reviewed=providerCheck,request={passage:anchor.quote,review};
    const selection={kind:'thread',documentId,threadId,expectedRevision,expectedThreadRevision};
    const current=()=>paper?.documentId===documentId&&paper.revision===expectedRevision&&reviewed===providerCheck&&mode.revision===routeRevision&&foreground();
    const sourceReview=await scoped('assistant.reviewSource',{route:'rewrite',routeRevision,selection,request});
    if(!current())return;
    const result=await api('rewrite',{...request,sourceReview},routeRevision);
    if(!current())return;
    if(result.usedFallback)credit='<p>Fallback model · '+esc(result.model)+'</p>';
    wording=result.text;
    if(result.unchanged){note('The model repeated the selection. No proposal was saved.');return}
  }
  modal(generate?'Edit AI draft':'Suggest wording',`${credit}<small>Current passage</small><p>${esc(anchor.quote)}</p>
    <label>Proposed replacement<textarea name="replacement" maxlength="1500" rows="5" required>${esc(wording)}</textarea></label>
    <small>Submitting records your proposal for separate review. The document stays unchanged.</small>`,'Submit proposal',async({replacement})=>{
      if(replacement===anchor.quote||/[\r\n]/.test(replacement))throw Error('Use one line of new wording.');
      await scoped('suggestion.prepare',{documentId,threadId,expectedRevision,expectedThreadRevision,replacement});
      await readPaper(documentId);workspace();note('Proposal ready for review.');
    });
}
async function inspect(t,expected){
  const {threadId,pendingSuggestionId:suggestionId}=t;
  const {documentId}=paper;
  const s=await scoped('suggestion.get',{documentId,threadId,suggestionId});
  if(!s.inspectionToken||s.revision!==paper?.revision||s.threadRevision!==t.threadRevision||
     expected&&s.suggestionRevision!==expected.suggestionRevision)
    throw Error('The discussion changed. Refresh and inspect it again.');
  const comparison={documentId,threadId,suggestionId,revision:s.revision,threadRevision:s.threadRevision,
    suggestionRevision:s.suggestionRevision,before:s.before,after:s.after,sessionId,contextId:account.contextId};
  const canReview=foreground()&&s.audience==='private'&&s.state==='pending'&&!(documentDraft&&bodyMode==='edit');
  modal('Review suggestion',`${beforeAfter(comparison)}
    ${canReview?btn('private-compare','Review with private commands'):''}
    <label>Decision<select name="decision" required><option value="">Choose…</option><option value="accept">Accept and save a revision</option>
    <option value="reject">Reject and keep current text</option></select></label>`,'Confirm decision',async({decision})=>{
      await scoped('suggestion.decide',{documentId,threadId,suggestionId,decision,expectedRevision:s.revision,
        expectedThreadRevision:s.threadRevision,expectedSuggestionRevision:s.suggestionRevision,
        proposalDigest:s.proposalDigest,inspectionToken:s.inspectionToken});
      await refresh();workspace();note(decision==='accept'?'Saved revision '+paper.revision+'.':'Proposal rejected.');
    });
  if(canReview)comparisons.set(sheet.querySelector('[data-act=private-compare]'),comparison);
}
function beforeAfter(c){
  return `<div data-original><small>Before</small><p>${esc(c.before)}</p></div>
    <div data-replacement><small>After</small><p>${esc(c.after)}</p></div>`;
}
function discussion(op,i){
  const {documentId,revision:expectedRevision}=paper;
  const base={documentId,expectedRevision};
  if(op==='comment'){
    base.anchor=i<0?{}:selection(i);
    base.expectedThreadRevision='0';op='create';
  }else{
    base.threadId=threads[i].threadId;
    base.expectedThreadRevision=threads[i].threadRevision;
  }
  async function send(extra){
    await scoped('thread.'+op,{...base,...extra});filter=op==='resolve'?'resolved':'open';await readPaper(documentId);workspace();
  }
  if(['resolve','reopen'].includes(op))return send({});
  modal(op==='reply'?'Reply':'Add a comment',`<p>${esc(base.anchor?.quote)}</p><label>Message<textarea name="message" maxlength="2000" required></textarea></label>`,'Save',send);
}


const tabButton=(tab,label,cls='ub')=>button('tab',esc(label),cls,tab);
function availableTabs(){
  const tabs=[];
  if(lab?.feature)tabs.push(['behavior','Behavior','sliders'],['code','Code change','code'],['checks','Checks','test']);
  if(task?.kind==='incident')tabs.push(['signals','Signals','page'],['investigate','Investigate','list'],['update','Update','pen']);
  if(task)tabs.push(['checkpoint','Checkpoint','pin'],['docs','Documents ('+documents.length+')','doc'],['activity','Activity','activity'],['sources','Sources','ref']);
  if(filesAvailable)tabs.push(['files','Files','folder']);
  if(canPlan())tabs.push(['plan','Work plan','list']);
  if(tab==='review')tabs.push(['review','Review','review']);
  return tabs;
}
let evidenceExpiry,stepTimer,stepEpoch=0;
function cancelStepRead(){
  clearTimeout(stepTimer);
  return ++stepEpoch;
}
function personalWorkspace(){
  return screen==='workspace'&&supportsPreferences(project)&&!project.detached&&task?.projectId===project.id&&
    personal?.projectId===project.id&&!!sessionId&&!!checkpoint;
}
function activeNextStep(){
  if(!personalWorkspace()||!personal.state.nextStepLearning)return '';
  return taskNextStepNotice(personal.state,checkpoint?.nextStepSuggestion,task.taskRevision,sessionId);
}
const evidenceMutations=new Set(['journey.start','journey.submit','journey.review','file.import','folder.import',
  'file.replace','file.remove','file.saveDraft','file.discardDraft','delivery.changeSave','delivery.repairSave',
  'delivery.reversalApply','delivery.tapSave','delivery.runnerSave','delivery.prepare','delivery.update','delivery.review',
  'assistant.commandConfirm']);
function watchTaskChange({op,projectId,input}){
  if(!personalWorkspace()||projectId!==project.id||input?.contextId!==account.contextId)return;
  const evidence=evidenceMutations.has(op)&&(personal.state.learning||personal.state.patternLearning);
  const command=op==='assistant.commandConfirm',ids=command?input.focus:input;
  const selected=ids?.sessionId===sessionId&&ids.taskId===task.taskId&&ids.workItemId===task.workItemId;
  if(!evidence&&!(selected&&personal.state.nextStepLearning))return;
  const key=jobKey(),context=account.contextId,revision=task.taskRevision,preference=personal.state.revision;
  const current=()=>personalWorkspace()&&context===account.contextId&&key===jobKey()&&
    revision===task.taskRevision&&preference===personal.state.revision;
  return result=>{
    if(!current()||!(evidence||result.privateHintsChanged===true||result.recovered||command&&result.action?.phase==='committed'))return;
    const epoch=cancelStepRead();
    delete checkpoint.nextStepSuggestion;
    if(evidence)delete checkpoint.evidenceSuggestion;
    displayTaskEvidence();
    // Re-read just the projections. Never replace open editor contents,
    // interpret a recovered receipt as a fresh snapshot, or repeat a write.
    stepTimer=setTimeout(async()=>{
      if(epoch!==stepEpoch||!current())return;
      try{
        const fresh=await scoped('work.get');
        if(epoch!==stepEpoch||!current()||fresh.taskId!==task.taskId||fresh.workItemId!==task.workItemId||
          fresh.taskRevision!==revision)return;
        if(taskNextStepNotice(personal.state,fresh.nextStepSuggestion,revision,sessionId))
          checkpoint.nextStepSuggestion=fresh.nextStepSuggestion;
        if(taskEvidenceNotice(personal.state,fresh.evidenceSuggestion,revision))
          checkpoint.evidenceSuggestion=fresh.evidenceSuggestion;
        displayTaskEvidence();
      }catch(e){
        if(e.accessLost&&epoch===stepEpoch&&current())lockWorkspace(e);
      }
    },100);
  };
}
function displayTaskEvidence(){
  clearTimeout(evidenceExpiry);
  view.querySelector('[data-task-evidence]')?.remove();
  view.querySelector('[data-task-next-step]')?.remove();
  const head=view.querySelector('.uhead'),hint=checkpoint?.evidenceSuggestion;
  if(!head)return;
  const prefs=personal?.projectId===project?.id?personal?.state:undefined;
  const message=taskEvidenceNotice(prefs,hint,task?.taskRevision);
  const next=activeNextStep(),step=checkpoint?.nextStepSuggestion;
  if(!message&&!next)return;
  if(message){
    const detail=document.createElement('p');
    detail.className='hint';detail.dataset.taskEvidence='';detail.textContent=message;head.append(detail);
  }
  if(next){
    head.insertAdjacentHTML('beforeend',`<p class="hint" data-task-next-step><strong>Suggested next step</strong> · ${esc(next)}
      ${button('preference-dismiss-next-step','Dismiss this pattern','ubare','step:'+step.nextStepId)}</p>`);
  }
  const expires=Math.min(message?hint.expiresAt:Infinity,next?step.expiresAt:Infinity);
  evidenceExpiry=setTimeout(displayTaskEvidence,Math.min(2147483647,Math.max(1,expires-Date.now())));
}
function workspace(){
  setScreen('workspace');editing=false;editorTarget=undefined;tempSelection=undefined;selected=-1;
  const showPaper=paper&&['docs','review'].includes(tab);
  const notice=[account.pending?.length?'There are unresolved edits. Inspect receipts in Rig Studio before saving.':'',
    preferenceNotice(personal?.projectId===project?.id?personal?.state:undefined)].filter(Boolean).join(' · ');
  if(showPaper)view.innerHTML=documentView();
  else{
    const tabs=availableTabs();
    const caption=lab?.feature?'Retry temporary server failures with bounded delays.':
      lab?.incident?lab.incident.severity+' · '+lab.incident.sampleTime+' UTC · Fictional Relay incident':
      task?(checkpoint.checkpoint.objective===task.title?'Private '+task.kind+' task · '+project.name:checkpoint.checkpoint.objective):
      project?'Choose a task or start a new piece of work.':'Create a local project to start working.';
    view.innerHTML=workFrame({project,task,tab,tabs,night,focus,caption,notice,main:content(),side:sidebar()});
    displayTaskEvidence();
    incidentIndicator();
    bindMetricWindow();
    bindChart(series,windowSize);
    bindIncidentTrend(view.querySelector('[data-incident-trend]'),checkpoint?.incoming?.providerHistory?.assessment?.telemetry,incidentSelection);
  }
  for(const field of view.querySelectorAll('textarea[name],textarea[data-block],#unote')){
    const saved=field.id==='unote'?checkpointBody().nextStep:field.name?checkpointBody()[field.name]:editorBlocks()[field.dataset.block].text;
    field.defaultValue=saved.replace(/\r\n?/g,'\n');field.value=field.defaultValue;
  }
  if($('#blockKind')){
    const change=()=>{
      blockKind=$('#blockKind').value;
      $('#format').textContent=blockKind==='retry'?'Enter the wait budget in seconds. Adjust the preview after saving.':
        ['timeline','flow'].includes(blockKind)?'One step per line. Separate the label and detail with |.':'';
    };
    $('#blockKind').onchange=change;change();
  }
  if($('#update')){
    $('#update').defaultValue=flow?.payload.text??'';
    $('#update').value=$('#update').defaultValue;
  }
  if($('#unote'))fit($('#unote'));
  mountOrb(visual);
  if(askPanel&&task)mountAssistantPanel();
  if(tab==='files'&&filesAvailable)mountFiles();
  else files.hide();
}
const codingAvailable=()=>mode.code===true&&adaptiveProject(project);
function mountFiles(){
  const ids={...taskIds(task),sessionId},projectId=project.id,contextId=account.contextId;
  const scope=JSON.stringify([account.profileId,projectId,ids.workItemId,ids.taskId,ids.sessionId,project.checkoutGeneration]);
  const current=()=>screen==='workspace'&&tab==='files'&&project?.id===projectId&&task?.taskId===ids.taskId&&sessionId===ids.sessionId;
  files.mount($('#files'),{scope,current,providerCall:api,providerStatus:()=>api('provider-status'),codeEnabled:codingAvailable(),folderAvailable:supportsPreferences(project)&&!project.detached&&account.capabilities?.includes('folder.v1'),fileId,fileLine,fileBasis,taskRevision:task.taskRevision,
    selected:(id,keepCitation)=>{
      if(fileId!==id||!keepCitation)fileLine=fileBasis=undefined;
      fileId=id;history.replaceState(null,'',workspacePath());
    },
    call:(op,input)=>api('workspace',{op,projectId,input:{contextId,...ids,...input}}),
    error:e=>e.accessLost?lockWorkspace(e):error(e)});
}
function sidebar(section){
  const chips=rows.filter(t=>t.taskId).slice(0,5);
  const incident=lab?.incident;
  const entries=[];
  if(incident){
    if(incident.p95Ms!=null)entries.push(['page','p95 reached '+incident.p95Ms+' ms',incident.sampleTime+' · Metrics']);
    entries.push(['alert',incident.severity+' page triggered',incident.pageTime+' · Pager']);
    if(incident.release)entries.push(['branch','v'+incident.release+' deployed',incident.releaseTime+' · Release']);
  }else if(task){
    if(check)entries.push(['test',check.passed+' of 3 checks passed',check.total+' seconds waiting']);
    entries.push(['pin','Checkpoint '+checkpoint.checkpointRevision,checkpoint.unreviewed?'Needs review':'Local task']);
    if(checkpoint.checkpoint.blocker)entries.push(['alert','Blocker',checkpoint.checkpoint.blocker]);
    for(const d of documents.slice(0,3))entries.push(['doc',d.title,'Revision '+d.revision]);
  }
  const activity=`${incident?.responder?`<div class="uresponder"><h3 class="ukicker">On call</h3><b>${esc(incident.responder)}</b></div>`:''}
    ${entries.length?`<section class="uevents"><h3 class="ukicker">Activity</h3>${entries.map(([glyph,title,detail])=>`<div class="uevent"><div>${ic(glyph,15)}</div><span><b>${esc(title)}</b><small>${esc(detail)}</small></span></div>`).join('')}</section>`:''}`;
  const sources=`${lab?`<h3 class="ukicker">Fictional sources</h3>${(lab.observations||[]).slice(0,5).map((o,i)=>item('source','ref',o.id,o.source,i)).join('')}`:''}
    ${canMap(project)?item('adaptive-context','stack','Project knowledge','Sources, relationships and impact'):''}
    ${canSearch(project)?item('knowledge','book','Search saved work','Checkpoints and documents'):''}
    ${task&&mode.mcp?item('mcp','stack','MCP capabilities','Discover and rank tools'):''}
    ${lab?item('plan-reads','list','Parallel investigation','Review read-only steps'):''}
    ${canPlan()?item('engineering','list','Work plan','Choose snapshot evidence'):''}`;
  if(section==='activity')return activity||'<p>No activity recorded.</p>';
  if(section==='sources')return sources||'<p>No linked sources in this task.</p>';
  return `${activity}${sources}
    <h3 class="ukicker">Workspace</h3>
    ${canAddRelated()?item('related-task','plus','Add related task','Same work item, separate session'):''}
    ${chips.map(t=>item('select',t.kind==='incident'?'page':t.kind==='feature'?'build':'doc',taskTitle(t),t.reference||t.kind,rows.indexOf(t))).join('')}
    ${item('all','stack','All work')}${item('assistant','wave','Assistant')}${mode.central?item('directory','web','Shared projects'):''}`;
}
function retainIncidentSelection(history){
  if(history&&checkpoint?.incoming?.sessionId===sessionId&&
     JSON.stringify(history)===JSON.stringify(checkpoint.incoming.providerHistory))return true;
  incidentSelection={};
  return false;
}

function incidentReview(view){
  if(!view)return '';
  const stamp=ms=>esc(new Date(ms).toLocaleString());
  const notes=(name,rows)=>rows.length?`<h4>${name}</h4><ul>${rows.map(row=>`<li>${esc(row.summary)}</li>`).join('')}</ul>`:'';
  const timeline=view.timeline.map(row=>`<li>
    <div class="providerHead"><strong>${esc(row.kind)} · ${esc(row.state)}${row.late?' · late arrival':''}</strong>
      <span class="hint">${esc(row.freshness)}${row.conflict?' · conflicting reports':''}</span></div>
    <p>${esc(row.summary)}</p>
    <p class="hint">${row.reportedAt?'Reported '+esc(row.reportedAt):'Event time unknown'} · Received ${stamp(row.receivedAt)}</p>
    <small>Original files · ${row.fileIds.map(id=>`<code>${esc(id)}</code>`).join(', ')}</small>
  </li>`).join('');
  return `<article class="incident-review" data-incident-review>
    <div class="providerHead"><h4>What changed</h4><span class="hint">${stamp(view.asOf)}</span></div>
    <p>${esc(view.summary)}</p>
    ${view.validUntil?`<p class="hint">Freshness at review time. Refresh after ${stamp(view.validUntil)} to reassess.</p>`:''}
    ${notes('Changes in saved reports',view.changes)}
    ${notes('Suggested next checks',view.nextChecks)}
    ${timeline?`<details><summary>Evidence timeline · ${esc(view.total)} inputs</summary>
      <p class="hint">Latest reported events first. Each series has a separate latest reading. Refresh to reassess saved reports.</p>
      <ol>${timeline}</ol></details>`:''}</article>`;
}

function providerReadings(history,investigation){
  const review=incidentReview(investigation);
  const update=history?.assessment;
  if(review&&(!update||investigation.status==='unavailable'))return review;
  if(!update)return '<p class="hint">No current provider assessment. Refresh or reopen the intake session.</p>';
  return `${review}<p>${esc(update.summary)}</p>
    ${update.telemetry?.trends?.length?'<section data-incident-trend aria-label="Linked metric windows"></section>':''}
    <p><strong>Handoff</strong> · ${esc(update.handoff)}</p>
    <ul>${update.gaps.map(gap=>`<li>${esc(gap)}</li>`).join('')}</ul>
    ${update.telemetry?.timeline?.length?`<details><summary>Telemetry timeline · ${esc(update.telemetry.status)}</summary>
      <ol>${update.telemetry.timeline.map(item=>`<li>${esc(item.at)} · ${esc(item.kind)} · ${esc(item.freshness)}<br>${esc(item.summary)}</li>`).join('')}</ol>
    </details>`:''}
    ${history.observations?.length?`<section aria-label="Provider observations">
      <h3>Provider reports · ${esc(history.total)}</h3>
      <p class="hint">Latest ${history.observations.length} received, newest receipt first. Times are from the provider. A late report may describe an earlier state.</p>
      <ol>${history.observations.map(row=>`<li>${esc(row.transition)} · ${esc(row.reportedAt)}</li>`).join('')}</ol></section>`:''}`;
}

function bindMetricWindow(){
  const host=view.querySelector('[data-metric-window]'),source=project,selected=task,session=sessionId,contextId=account.contextId;
  if(!host)return;
  host.replaceChildren();
  const inbound=checkpoint?.incoming,review=inbound?.investigation;
  if(mode.central||!supportsAdaptive('incidentMetrics.v1')||!adaptiveProject(source)||!canPlan()||
    !session||session!==inbound?.sessionId||!review||review.status==='unavailable')return;
  const current=()=>screen==='workspace'&&account.contextId===contextId&&project===source&&task===selected&&sessionId===session&&
    checkpoint?.incoming?.investigation===review&&!commandActive&&!sheet.open&&!conversation&&!recording&&!transcribing&&
    !host.closest('[aria-busy=true]')&&!document.querySelector('dialog[open]');
  mountObservation(host,{basis:review.basis,logs:supportsAdaptive('incidentLogs.v1'),current,lost:lockWorkspace,
    pager:supportsAdaptive('incidentPager.v1')&&/^PD-[a-f0-9]{20}$/.test(selected.reference)&&
      review.timeline?.some(r=>r.kind==='pager'&&r.state==='latest'&&!r.conflict),
    call:(op,fields,signal)=>api('workspace',{op,input:{contextId,workItemId:selected.workItemId,
      taskId:selected.taskId,sessionId:session,...fields},projectId:source.id},undefined,signal)});
}

async function refreshIncident(button){
  const section=button.closest('[data-provider-section]'),inbound=checkpoint?.incoming;
  if(!section||section.hasAttribute('aria-busy')||!inbound||inbound.sessionId!==sessionId||inbound.kind!=='incident'||!canPlan())return;
  const panel=section.querySelector('[data-provider-readings]'),status=section.querySelector('[data-provider-status]');
  const target=task,context=account.contextId,source=project;
  const current=()=>section.isConnected&&screen==='workspace'&&context===account.contextId&&source===project&&
    target===task&&inbound===checkpoint?.incoming&&inbound.sessionId===sessionId;
  // The user can tab away while the read is pending. Keep focus on the
  // corresponding control only when it is inside the replaced section.
  const replace=history=>{
    const inside=panel.contains(document.activeElement);
    const control=inside&&['series','earlier','later','plot'].find(key=>document.activeElement.matches('[data-trend-'+key+']'));
    panel.innerHTML=providerReadings(history,inbound.investigation);
    bindIncidentTrend(panel.querySelector('[data-incident-trend]'),history?.assessment?.telemetry,incidentSelection);
    if(inside){
      const next=control&&panel.querySelector('[data-trend-'+control+']');
      (next||button).focus({preventScroll:true});
    }
  };
  section.querySelector('[data-metric-window]')?.replaceChildren();
  section.setAttribute('aria-busy','true');button.setAttribute('aria-disabled','true');status.textContent='Reading saved reports…';
  try{
    const result=await scoped('work.get');
    if(!current())return;
    const history=result.incoming?.providerHistory,review=result.incoming?.investigation;
    if(result.taskId!==task.taskId||result.workItemId!==task.workItemId||result.taskRevision!==task.taskRevision||
       result.checkpointRevision!==checkpoint.checkpointRevision||result.incoming?.sessionId!==sessionId||
       result.incoming.kind!=='incident'||!canPlan()||!history?.assessment&&!review)throw Error();
    // Preserve the current chart and any open disclosure when only the
    // assessment time changed. Never replace a checkpoint draft here.
    const same=retainIncidentSelection(history)&&inbound.investigation?.basis===review?.basis;
    const expanded=panel.querySelector('[data-incident-review] details')?.open;
    inbound.investigation=review;
    inbound.providerHistory=history;
    inbound.summary=result.incoming.summary;
    const initial=section.closest('.stack')?.querySelector('[data-initial-summary]');
    if(initial)initial.textContent=inbound.summary;
    if(same){
      const article=panel.querySelector('[data-incident-review]');
      if(article&&review)article.outerHTML=incidentReview(review);
    }else replace(history);
    const details=panel.querySelector('[data-incident-review] details');
    if(details&&expanded)details.open=true;
    status.textContent=review?.status==='unavailable'?'The saved evidence could not be verified.':'Saved reports refreshed.';
  }catch(e){
    if(!current())return;
    if(e.accessLost){lockWorkspace(e);return}
    const initial=section.closest('.stack')?.querySelector('[data-initial-summary]');
    inbound.summary='Review the saved evidence again before relying on this assessment.';
    if(initial)initial.textContent=inbound.summary;
    delete inbound.providerHistory;
    delete inbound.investigation;
    incidentSelection={unavailable:true};
    replace();
    status.textContent='Could not verify the saved reports.';
  }finally{
    section.removeAttribute('aria-busy');button.removeAttribute('aria-disabled');
    if(current())bindMetricWindow();
  }
}

function measuredSeries(){
  return `${chart(series,windowSize)}<p class="uinfo">${lab?'Fictional measurements. Cause and customer impact are unconfirmed.':'Entered locally. These readings do not indicate cause.'}</p>
    <div class="ufoot uf ubetween">${!lab?btn('metrics','Replace series'):esc(series.sampleTime)+' UTC · Relay lab'}${tabButton('investigate','Investigate →','ub mainact')}</div>`;
}

function content(){
  if(!task){
    const knowledge=`<div class="actions">${supportsAdaptive('onboarding.v1')&&(!project||adaptiveProject(project))?btn('onboard','Add knowledge'):''}
      ${canMap(project)?btn('adaptive-context','Map sources'):''}${supportsAdaptive('toolCatalog.v1')&&!project?.lab?btn('discover-tools','Review tools'):''}</div>`;
    if(rows.length)return `<div class="stack">${knowledge}${rows.map((t,i)=>item('select',t.kind==='incident'?'page':'stack',taskTitle(t),t.taskId?t.kind:'Finish creating task',i)).join('')}</div>`;
    return `<div class="empty"><span class="placeholderMark">${ic('stack',27)}</span>
      <h2>${project?'Start your first task':'Keep engineering work in one place'}</h2>
      <p>Save a checkpoint, investigate an incident or write and review a design.</p><div class="actions">
      ${project?btn('task','New task','primary'):btn('project','Create project','primary')}
      ${!mode.central?btn('relay','Explore fictional Relay'):btn('directory','Shared projects')}</div>${knowledge}</div>`;
  }
  const inbound=checkpoint?.incoming;
  const linked=inbound?.kind==='incident'&&inbound.sessionId===sessionId&&(inbound.providerHistory||inbound.investigation||incidentSelection.unavailable);
  if(inbound&&canPlan()&&['signals','checkpoint','investigate'].includes(tab)&&(!series||linked&&!lab)){
    const received=inbound.sessionId===sessionId;
    const researched=checkpoint.sessions?.find(s=>s.sessionId===inbound.sessionId)?.hasResearch;
    const intakeHeading=researched?(inbound.kind==='incident'?'Initial diagnosis':'Initial research'):'Assignment intake';
    const currentAssessment=linked?
      `<section aria-label="Latest provider assessment" data-provider-section>
        <div class="providerHead"><h3>Latest provider assessment</h3>
          ${button('incident-refresh',ic('sync',14)+' Refresh reports','ub')}</div>
        <div class="hint" role="status" data-provider-status></div>
        <div data-provider-readings>${providerReadings(inbound.providerHistory,inbound.investigation)}</div><div data-metric-window></div></section>`:'';
    const summary='<div class="stack"><h2>'+intakeHeading+'</h2><p data-initial-summary>'+esc(inbound.summary)+'</p>'+currentAssessment+
      '<p class="hint">Prepared from incoming records · Review required · '+inbound.gaps.length+' evidence gaps</p><div class="actions">'+
      (received?btn('inbound-review','Review evidence','primary'):btn('inbound-open','Resume intake session'))+
      (received&&inbound.requirementGoalId?btn('inbound-plan','Review requirement checks'):'')+
      (tab==='signals'&&!series?btn('metrics','Chart additional measurements'):'')+'</div></div>';
    if(tab==='signals')return series?`<details class="providerManual" open><summary>Entered measurements</summary>${measuredSeries()}</details>`+summary:summary;
    if(tab==='checkpoint')return summary+checkpointView();
    return summary+'<div class="actions">'+tabButton('checkpoint','Record findings')+tabButton('update','Draft update')+'</div>';
  }
  if(tab==='checkpoint')return checkpointView();
  if(tab==='files'&&filesAvailable)return '<section id="files" aria-label="Private source files"></section>';
  if(tab==='plan'&&canPlan()){
    const job=engineeringJobs.get(jobKey()),progress=job?.result?.status;
    return `<div class="stack"><h2>Work plan</h2>
      ${canUseAdaptiveWork()?`<div class="ad-work-links">
        ${supportsAdaptive('playbooks.v1')?item('adaptive-playbooks','list','Playbooks','Choose your steps, evidence and review order'):''}
        ${item('adaptive-goals','list','Goals','Plan bounded reads and review evidence')}
        ${supportsAdaptive('skills.v1')?item('adaptive-skills','spark','Private skills','Teach and review a reusable procedure'):''}
        ${supportsAdaptive('delivery.v1')?item('adaptive-delivery','review','Delivery review','Prepare a patch, evidence and pull request draft'):''}
      </div>`:''}
      <div class="actions">${btn('journey','Engineering journey',canUseAdaptiveWork()?'':'primary')}</div><p>Review source choices before reading snapshots. Turn the findings into an editable document within this task.</p>
      <div class="actions">${btn('engineering',progress?'Open investigation':'Prepare read plan','primary')}
      ${progress&&progress!=='running'?btn('engineering-new','New plan'):''}${tabButton('files','Open Files')}</div></div>`;
  }
  if(['activity','sources'].includes(tab))return `<div class="stack">${sidebar(tab)}</div>`;
  if(tab==='docs'||tab==='review')return `<div class="stack"><div class="row"><h2>${tab==='review'?'Review documents':'Documents'}</h2>${btn('create-doc','New document','primary')}</div>
    ${documents.map((d,i)=>item('doc','doc',d.title,'Revision '+d.revision,i)).join('')||'<p>Create a private document to begin a review.</p>'}
    ${lab?.feature?btn('rfc','Prepare Relay design'):''}</div>`;
  if(tab==='signals')return series?measuredSeries():
    `<div class="empty"><span class="placeholderMark">${ic('activity',24)}</span><h2>No measurements attached</h2>
      <p>Paste minute-by-minute p95 data to inspect the change. Readings stay in this tab until you switch tasks.</p>
      <div class="actions">${btn('metrics','Add measurements','primary')}${tabButton('investigate','Investigate')}</div></div>`;
  if(tab==='investigate')return `<div class="stack"><p>${esc(lab?.summary||checkpoint.checkpoint.objective)}</p>
    ${lab?lab.observations.map((o,i)=>item('source','ref',o.id,o.source,i)).join(''):`<div class="facts">${esc(checkpoint.checkpoint.blocker||'No blocker recorded.')}</div>`}
    <div class="actions">${tabButton('checkpoint','Record findings')}${tabButton('update','Draft update','ub mainact')}</div></div>`;
  if(tab==='update')return `<div class="stack"><label>Private incident update<textarea id="update" maxlength="4000" rows="7" placeholder="Summarize impact, observations and next steps…">${esc(flow?.payload?.text||'')}</textarea></label>
    <p>${flow?'Saved draft v'+esc(flow.revision)+' · ':''}Unsent. Only this workspace can read it.</p>
    <div class="actions">${btn('update-save','Save unsent draft','primary')}${btn('discard','Discard edits')}${lab&&!flow?btn('prepare','Preview from evidence'):''}</div></div>`;
  if(tab==='behavior'&&lab?.feature)return `${retryPlot({...policy,budget:lab.feature.budgetSeconds})}
    <div class="ufoot uf ubetween"><span>${esc(check?.summary||'Run the three Relay simulation cases.')}</span>${button('simulate','Run checks','ub mainact')}</div>`;
  if(tab==='code'||tab==='checks'){
    if(!check)return `<div class="empty"><p>Run the current policy to calculate the wait times and check the three cases.</p>${button('simulate','Run checks','ub mainact')}</div>`;
    return `<div class="stack">${tab==='code'?`<pre>${esc(check.proposal)}</pre><p>Local proposal only. No source file changed.</p>`:
      `<p>${esc(check.summary)}</p>${[['Server error recovery',check.recovered,check.total<=check.budget],['Stop on client error',check.stop,check.stop.length===1],['Attempt limit',check.cap,check.cap.length===3]].map(([name,codes,pass])=>`<div class="ucheck ${pass?'':'uerr'}">${ic(pass?'tick':'alert')}${name}<span>${codes.join(' → ')}</span></div>`).join('')}`}
      <div class="actions">${btn('rfc','Prepare design','primary')}${tabButton('behavior','Adjust policy')}</div></div>`;
  }
  return checkpointView();
}

function fit(el){el.style.height='auto';el.style.height=Math.min(156,el.scrollHeight)+'px'}
function assistantState(){
  return {projectName:displayProject()?.name,tasks:scopedTasks(),chat,result,mode,task,attach,paper,query,spoken,talk,thinking,
    savedContext:task&&attach&&checkpoint?{revision:checkpoint.checkpointRevision,
      fields:{Title:task.title,...Object.fromEntries(Object.entries(checkpointFields).map(([key,label])=>[label,checkpoint.checkpoint[key]]))}}:undefined,
    researchAvailable:supportsAdaptive('research.v1'),onboardingAvailable:supportsAdaptive('onboarding.v1')&&(!displayProject()||adaptiveProject(displayProject())),
    paused:visual.paused,interruptions,handsFree:conversation?.left??0,layout,pins,preferenceHint:personal?.projectId===scope?preferenceNotice(personal?.state):''};
}
function mountAssistantPanel(){
  let panel=$('.aContext');
  if(!panel){
    panel=document.createElement('aside');panel.className='aContext';panel.setAttribute('aria-label','Ask Rig');
    const parent=$('.ufield')??$('.readerGrid');
    parent.append(panel);
  }
  panel.innerHTML=`<header><h2>Ask Rig</h2>${icon('ask-side','close','Close Ask Rig')}</header>${assistantInput({...assistantState(),compact:true})}`;
  $('#studio').classList.add('withAsk');
  bindAssistant();
}
function assistant(){
  if(screen==='workspace'&&askPanel){mountAssistantPanel();return}
  setScreen('assistant');editing=false;editorTarget=undefined;
  view.innerHTML=home(assistantState());
  incidentIndicator();
  mountOrb(visual);
  bindAssistant();
}
function bindAssistant(){
  if($('#attach'))$('#attach').onchange=e=>{
    attach=e.target.checked;
    if(chat.length){chat=[];result=undefined;speech.silence()}
    assistant();$('#attach')?.focus();
  };
  if($('#talk'))$('#talk').onchange=e=>{
    talk=e.target.checked;
    if(talk&&$('#spoken')){spoken=true;$('#spoken').checked=true}
    $('#speech-status').textContent=talk?'Stopping the microphone sends the full message to the configured model.':'Review dictation before sending.';
  };
  if($('#interruptions'))$('#interruptions').onchange=e=>{interruptions=e.target.checked};
  if($('#spoken'))$('#spoken').onchange=e=>{spoken=e.target.checked;if(!spoken)speech.silence()};
  const q=$('#query');
  if(innerWidth<720)q.placeholder='Ask Rig…';
  let replacesTranscript=false;
  q.onbeforeinput=e=>{
    replacesTranscript=!!dictation&&e.inputType?.startsWith('insert')&&q.selectionStart===0&&q.selectionEnd===q.value.length;
  };
  q.oninput=()=>{
    clearTimeout(dictationSend);
    query=q.value;
    if(!query||query===dictation?.typed||replacesTranscript)dictation=undefined;
    replacesTranscript=false;
    fit(q);
  };
  q.onkeydown=e=>{
    if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('[data-act=send]').click()}
    if(e.key==='Escape')speech.cancel();
  };
  fit(q);q.disabled=thinking||!!conversation;
  if(conversation){
    const controls=askPanel?$('.aContext'):view;
    for(const el of controls.querySelectorAll('button:not([data-act=conversation]),input'))el.disabled=true;
    $('#speech-status').textContent=recording?'Listening · Pause to send':thinking?'Thinking · Microphone off':'Getting ready…';
    $('[data-act=conversation]').focus({preventScroll:true});
  }
  if($('#attach'))$('#attach').disabled=thinking||!!conversation;
  for(const b of view.querySelectorAll('[data-act=send],[data-act=record]'))b.disabled=thinking||!!conversation;
  const messages=$('.aRecap');
  if(messages)messages.scrollTop=messages.scrollHeight;
}
function lockCaptureOptions(locked){
  for(const el of view.querySelectorAll('#attach,#talk,#interruptions'))el.disabled=locked||thinking||!!conversation;
}
function speechState(state){
  starting=false;recording=state==='Recording';transcribing=state==='Transcribing';visual.voice=recording;
  if(!$('#query'))return;
  lockCaptureOptions(state!=='Idle');
  const record=$('[data-act=record]');
  if(!record)return;
  const label=recording?'Stop recording':transcribing?'Transcribing…':'Dictate';
  record.innerHTML=ic(recording?'wave':'mic')+'<span>'+label+'</span>';
  record.setAttribute('aria-label',label);
  record.classList.toggle('active',recording);
  record.disabled=transcribing||!!conversation;
  $('[data-act=send]').disabled=state!=='Idle'||!!conversation;
  if(conversation){
    $('#speech-status').textContent=state==='Monitoring'?'Starting microphone for interruptions…':recording?'Listening · Pause to send':transcribing?'Transcribing…':'Microphone off';
    return;
  }
  $('#speech-status').textContent=recording?'Microphone on · Stops after 29 seconds':transcribing?'Transcribing…':talk?'Ready for another turn.':'Review dictation before sending.';
}
async function ask(explicit){
  if(thinking||recording||starting||transcribing)return;
  clearTimeout(dictationSend);
  const transcript=explicit?undefined:dictation,speechRevision=mode.revision;
  if(transcript&&transcript.revision!==speechRevision){
    query=transcript.typed;dictation=undefined;assistant();
    return note('Settings changed. Dictate again with the current settings.');
  }
  const text=(explicit||query).trim();
  if(!text){$('#query').focus();return}
  speech.silence();
  const revision=checkpoint?.checkpointRevision;
  const context=!!(attach&&task&&sessionId);
  const focusBasis=()=>task&&project&&sessionId&&JSON.stringify([account.contextId,scope,jobKey(),
    checkpoint?.taskRevision,checkpoint?.checkpointRevision,project.localRevision,project.grantRevision,
    askPanel?tab:null,speechRevision]);
  const initial=focusBasis();
  const current=run,turn=conversation,audio=audioEpoch;
  async function narrate(message,privateAnswer){
    if(audio!==audioEpoch||speechRevision!==mode.revision||!foreground())return;
    if(!canReadReply({role:'assistant',speechRevision,privateAnswer},mode)){
      if(turn)endConversation();
      return note('Read this private answer in Rig. Playback requires on-device speech.');
    }
    if(!turn)return playOnce(message,speechRevision);
    assistant();
    $('#speech-status').textContent='Preparing voice · Microphone off';
    const monitor=turn.interruptions&&turn.left>1?{onState:speechState,onText:receiveTranscript(turn,audio)}:null;
    const outcome=await speech.play(message,true,listening=>{
      if(turn===conversation)$('#speech-status').textContent=listening?'Speaking · Microphone on · Interrupt by speaking':'Speaking · Microphone off';
    },monitor);
    if(turn!==conversation)return;
    if(outcome==='interrupted')turn.left--;
    else if(outcome)nextRecording(turn);
    else endConversation();
  }
  requests=[{text,transcript},...requests.filter(row=>row.text!==text)].slice(0,12);
  const filter=askPanel?project.id:scope;
  const request={text,surface:'web'};
  if(result?.choices?.length&&result.turnId)request.previousTurnId=result.turnId;
  if(task&&sessionId&&(!filter||filter===project?.id))
    request.focus={projectId:project.id,workItemId:task.workItemId,taskId:task.taskId,sessionId};
  if(request.focus&&askPanel&&['checkpoint','docs','files','signals','investigate','update','behavior','code','checks','activity','sources'].includes(tab))
    request.panel=tab==='docs'?'documents':tab;
  thinking=true;if(!explicit)query='';result=undefined;assistant();
  try{
    const route=await rpc('assistant.route',request,filter);
    if(current!==run)return;
    if(speechRevision!==mode.revision)throw Error('Settings changed. Review the selected providers before sending again.');
    if(route.intent==='switch'||route.intent==='navigation'){
      if(turn)endConversation();
      else{thinking=false;assistant()}
      return reviewDestination(route);
    }
    const local=explicit||!mode.chat||!['question','general'].includes(route.chat)||
      (!context&&route.status!=='unavailable');
    if(local){
      result={...route,request:explicit?undefined:text};
      if(route.intent==='brief'&&!route.choices.length)result.summary='No open tasks in this scope.';
      if(route.intent==='triage'&&!route.choices.length){
        result.summary='No incident tasks in this scope.';result.cta={id:'incident',label:'Create incident'};
      }else if(route.intent==='create'||route.intent==='design'){
        result.cta={id:route.intent==='design'?'design':'task',label:route.intent==='design'?'Draft a design':'Create task'};
      }else if(!mode.chat&&route.status==='unavailable'){
        result.summary='No matching work. Search by title or ID, or enable a chat model in Settings for general questions.';
      }
      if(mode.speak&&(spoken||turn)){
        const titles=result.choices.slice(0,3).map(t=>t.title).filter(title=>!result.summary.includes(title)).join('. ');
        await narrate((result.summary+' '+titles).trim(),route.contextual||result.choices.length>0);
      }
    }else{
      const workspace=mode.talkLocal&&request.focus&&!context?route.workspace:undefined;
      const attachmentBasis=initial&&(context||workspace)?JSON.stringify([context?'checkpoint':'workspace',initial]):undefined;
      const previous=chat.slice(-6),privateHistory=previous.some(turn=>turn.privateAnswer);
      // Never carry an unbound private answer into a later question, even on
      // device. Preserve the user and assistant turns together or omit both.
      const includeHistory=previous.every(row=>row.role!=='assistant'||row.speechRevision===speechRevision&&
        (!row.privateAnswer||attachmentBasis&&row.attachmentBasis===attachmentBasis));
      const history=includeHistory?previous.map(({role,content})=>({role,content})):[];
      chat.push({role:'user',content:text});assistant();
      async function checkRevision(){
        if(!context&&!workspace)return;
        const changed=()=>!initial||initial!==focusBasis()||speechRevision!==mode.revision;
        if(changed()||!route.turnId||!request.focus)throw Error('The workspace changed. Ask again.');
        const snapshot=await scoped('assistant.focus',{turnId:route.turnId});
        if(current!==run)return;
        const now=snapshot.project;
        if(changed()||snapshot.version!==1||!now||now.id!==project.id||!now.available||now.detached||
          now.authority!=='local'||now.authority!==project.authority||now.localRevision!==project.localRevision||
          now.checkoutGeneration!==project.checkoutGeneration||now.lab!==project.lab||
          now.lab&&(!now.enabled||now.grantRevision!==project.grantRevision))
          throw Object.assign(Error('Project access changed.'),{accessLost:true});
        if(snapshot.workItemId!==task.workItemId||snapshot.taskId!==task.taskId||snapshot.sessionId!==sessionId||
          snapshot.taskRevision!==checkpoint.taskRevision||snapshot.checkpointRevision!==revision)
          throw Error('The checkpoint changed. Reopen the task and ask again.');
      }
      await checkRevision();
      if(current!==run)return;
      const controller=new AbortController();
      questionRequest=controller;
      let r;
      try{
        const checkpoint=context?{contextId:account.contextId,turnId:route.turnId,checkpointRevision:revision}:undefined;
        r=await api('ask',{text,history,context:'',workspace,checkpoint},speechRevision,controller.signal);
      }finally{
        if(questionRequest===controller)questionRequest=undefined;
      }
      if(current!==run)return;
      await checkRevision();
      if(current!==run)return;
      const privateAnswer=!!(context||workspace||includeHistory&&privateHistory||route.contextual||route.choices?.length);
      chat.push({role:'assistant',content:r.text,privateAnswer,attachmentBasis,speechRevision,...(r.usedFallback===true&&{fallbackModel:r.model})});
      if(mode.speak&&(spoken||turn))await narrate(r.text,privateAnswer);
    }
  }catch(e){
    if(current!==run)return;
    if(chat.at(-1)?.role==='user')chat.pop();
    if(!explicit)query=text;
    if(turn)endConversation();
    throw e;
  }finally{
    if(current===run){
      thinking=false;
      if(!explicit&&!query&&dictation===transcript)dictation=undefined;
    }
    if(assistantActive()&&current===run){assistant();$('#query')?.focus({preventScroll:true})}
  }
}
async function record(turn){
  if(turn&&(turn!==conversation||document.hidden||!document.hasFocus()))return endConversation();
  if(recording)return speech.stop();
  speech.silence();
  if(!turn&&(!mode.transcribeLocal||talk&&mode.chat&&!mode.chatLocal)){
    const automatic=talk&&mode.chat;
    if(!await reviewAudio(automatic?'Record and send this message?':'Dictate a message?',
      automatic?'Stopping sends the full message, including any typed text and attached checkpoint.':'Review the transcript before sending.',
      [[0,'Microphone audio'],...(automatic?[[1,'Message and recent replies']]:[])],'Start recording'))return;
  }
  if(!foreground()||!$('#query')||starting||recording||transcribing||thinking&&!turn)return;
  starting=true;
  lockCaptureOptions(true);
  const audio=audioEpoch;
  $('[data-act=send]').disabled=true;
  $('#speech-status').textContent='Starting microphone…';
  return speech.start(receiveTranscript(turn,audio),speechState,!!turn,null,!!turn?.local);
}
function receiveTranscript(turn,audio,revision=mode.revision){
  return text=>{
    if(audio!==audioEpoch||revision!==mode.revision||!foreground()||!$('#query')||turn&&turn!==conversation)return;
    if(turn&&isEndRequest(text)){
      endConversation();
      note('Conversation ended.');
      return;
    }
    dictation??={revision,typed:query};
    const next=(query+' '+text).trim();
    query=next.slice(0,1000);$('#query').value=query;fit($('#query'));$('#query').focus();
    if(next.length>1000){endConversation();note('Dictation truncated to 1,000 characters. Review before sending.');return}
    const epoch=run;
    clearTimeout(dictationSend);
    if(talk||turn)dictationSend=setTimeout(()=>{
      if(epoch===run&&audio===audioEpoch&&revision===mode.revision&&(turn?turn===conversation:talk)&&
        foreground()&&$('#query')&&query===next)ask().catch(e=>e.accessLost?lockWorkspace(e):error(e));
    },0);
  };
}

// Route through ordinary button handlers so unsaved drafts, scope changes
// and closed or unavailable controls get the same treatment as pointer input.
function reviewDestination(route){
  if(route.switchTo==='project'){
    const current=scope||task?.projectId;
    const options=account.projects.map((p,i)=>p.available&&!p.detached&&(!p.lab||p.enabled)&&
      (route.projectId?p.id===route.projectId:p.id!==current)?
      item('project-open','folder',p.name,'Open project workspace',i):'').join('');
    return popup('Choose a project','<div class="dialoglist">'+(options||'<p>No other available project. Check your project list.</p>')+
      item('scope','stack','All projects','Review project access')+'</div>');
  }
  if(!task)return findWork();
  const tabs=availableTabs();
  const at=tabs.findIndex(([id])=>id===tab);
  const requested=route.target==='documents'?'docs':route.target;
  const step=route.switchTo==='nextTab'?1:route.switchTo==='previousTab'?-1:0;
  const target=requested||(step&&at>=0?tabs[(at+tabs.length+step)%tabs.length]?.[0]:undefined);
  const choices=tabs.filter(([id])=>target?id===target:id!==tab);
  return popup(target?'Open workspace tab':'Choose a workspace tab','<div class="dialoglist">'+
    (choices.map(([id,name,glyph])=>item('tab',glyph,name,task.title,id)).join('')||
      '<p>That tab is unavailable for the current work.</p>')+'</div>');
}

const comparisons=new WeakMap();
let commandStream=crypto.randomUUID(),commandActive=false,commandProposal=false,commandReview;
const commandExpired='Private review expired or changed. Request a fresh review.';
function clearCommandReview(){
  clearTimeout(commandReview?.timer);
  commandReview=undefined;
}
function commandRemaining(ticket){
  return Math.min(ticket.deadline-performance.now(),ticket.expires-Date.now());
}
function commandTicket(action,phase,started){
  const {version,proposalId,remainingMs,automaticRetry}=action??{};
  if(!started||version!==1||action.phase!==phase||automaticRetry!==false||
     typeof proposalId!=='string'||!proposalId||!Number.isSafeInteger(remainingMs)||remainingMs<=0||
     remainingMs>(phase==='permitted'?5000:300000))return;
  const ticket={proposalId,deadline:started.tick+remainingMs,expires:started.wall+remainingMs};
  if(commandRemaining(ticket)>0)return ticket;
}
function resetCommands(){
  clearCommandReview();
  const previous=commandStream,active=commandActive;
  commandStream=crypto.randomUUID();commandActive=false;commandProposal=false;
  if(active)return rpc('assistant.endDrive',{stream:previous});
}
function keepProposal(){
  const summary='Save or discard the proposed draft before leaving. Type “what is awaiting review” to see the options.';
  if(!sheet.open&&foreground())privatePrompt({summary});
  else{note(summary);$('#private-command')?.focus()}
}
function dismissCommands(){
  if(!sheet.querySelector('#private-command'))return;
  sheet.replaceChildren();
  void resetCommands()?.catch(()=>{});
}
let commandDiscussion;
view.addEventListener('focusin',event=>{
  const article=event.target.closest('[data-discussion]');
  if(article)commandDiscussion=new WeakRef(article);
  else if(event.target.closest('[data-block],#paragraph,#blockKind,[data-act="body-mode"]'))commandDiscussion=undefined;
});
function commandScreen(panel,comparison){
  const panels=availableTabs().map(([name])=>name==='docs'?'documents':name);
  const controls=panels.filter(name=>['checkpoint','documents','files','signals','investigate','activity','sources'].includes(name));
  let detail={version:1,surface:'task',focus:'workspace',controls};
  if(panel==='files'){
    const file=files.observation();
    if(file)detail={...file,controls:[...new Set([...controls,...file.controls])]};
  }
  if(panel==='signals'&&series&&series===lab?.incident){
    const {sampleTime,p95Ms,baselineMs}=series;
    detail.chart={sampleTime,p95Ms,baselineMs};
    controls.push('incidentChart');
  }else if(panel==='signals'&&checkpoint?.incoming?.sessionId===sessionId){
    const {series:index,point}=incidentSelection;
    const reading=checkpoint.incoming.providerHistory?.assessment?.telemetry?.trends?.[index]?.points?.[point];
    const pane=view.querySelector('[data-trend-reading]');
    if(reading?.readingId&&pane?.checkVisibility()&&pane.getBoundingClientRect().top<innerHeight&&pane.getBoundingClientRect().bottom>0){
      detail.chart={kind:'reported',readingId:reading.readingId};
      controls.push('incidentChart');
    }
  }
  if(paper&&['documents','review'].includes(panel)){
    const node=commandDiscussion?.deref();
    const selected=comparison?threads.find(t=>t.threadId===comparison.threadId):
      node?.isConnected?threads[Number(node.dataset.discussion)]:undefined;
    if(comparison&&(!selected||selected.status!==filter||selected.threadRevision!==comparison.threadRevision||
       selected.pendingSuggestionId!==comparison.suggestionId||comparison.documentId!==paper.documentId||
       comparison.revision!==paper.revision||comparison.sessionId!==sessionId||comparison.contextId!==account.contextId||
       documentDraft&&bodyMode==='edit'||!view.querySelector('[data-discussion="'+threads.indexOf(selected)+'"]')||
       sheet.querySelector('[data-original] p')?.textContent!==comparison.before||
       sheet.querySelector('[data-replacement] p')?.textContent!==comparison.after))
      throw Error('Open the current suggestion again.');
    detail={version:1,surface:'document',focus:selected?'thread':'editor',
      controls:[...controls,'documentEditor','threads',...(selected?['threadDetail']:[])],
      document:{id:paper.documentId,revision:paper.revision,
        ...(documentDraft&&bodyMode==='edit'?{draftId:documentDraft.draftId,draftRevision:documentDraft.revision}:{})},
      ...(selected?{thread:{id:selected.threadId,revision:selected.threadRevision}}:{})};
    if(comparison){
      detail.focus='comparison';
      detail.controls.push('suggestionDiff');
      detail.suggestion={id:comparison.suggestionId,revision:comparison.suggestionRevision};
    }
  }else if(comparison)throw Error('Reopen the saved document.');
  return {...detail,client:'web',panels,focused:focus};
}
function privatePrompt(reply,comparison,started){
  if(!foreground())throw Error('Return to this Rig window first.');
  clearCommandReview();
  const review=reply?.review&&commandTicket(reply.action,'proposed',started);
  if(reply?.review&&!review)reply={summary:commandExpired};
  commandActive=true;
  const current=screen==='workspace'?task?.title||project?.name:displayProject()?.name;
  popup('Private commands',`<div class="stack">
    <small>${esc(current||'All private projects')} · On this device · No model required</small>
    ${commandProposal?'<small data-command-proposal>Unsaved proposal · Save or discard it here. Ending this session or leaving the window clears it.</small>':''}
    ${comparison?beforeAfter(comparison)+'<small>Type “review accepting this suggestion” or “review rejecting this suggestion”. A separate confirmation is required.</small>':''}
    ${review?'<div class="stack" data-command-review>':''}
    ${reply?`<p role="status">${esc(reply.summary)}</p>${reply.detail?`<pre class="code">${esc(reply.detail)}</pre>`:''}`:
      '<p>Try “list projects”, “open onboarding”, “open tools”, “open provider settings” or “which panels can I open”. In a task, try “open repository map” or “open engineering journey”. Opening a panel ends this session.</p>'}
    ${review?`<strong>${esc(reply.review)} · or type dismiss review</strong></div>`:''}
    <label>Command<input id="private-command" autocomplete="off" maxlength="1000" autofocus></label>
    <div class="actions">${btn('private-run','Continue','primary')}${btn('private-end',commandProposal?'End and discard':'End session')}</div>
  </div>`);
  const field=$('#private-command');
  if(review){
    const block=sheet.querySelector('[data-command-review]');
    commandReview=review;
    review.field=field;
    review.timer=setTimeout(()=>{
      if(commandReview!==review)return;
      clearCommandReview();
      if(!field.isConnected||!block.isConnected)return;
      block.setAttribute('role','status');
      block.textContent=commandExpired;
    },Math.max(0,commandRemaining(review)));
  }
  if(comparison)comparisons.set(field,comparison);
  field.focus();
  field.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();sheet.querySelector('[data-act=private-run]').click()}};
}
async function privateRun(){
  const input=$('#private-command');
  if(!foreground()||!input||!commandActive)throw Error('Reopen private commands in this window.');
  const text=input.value.trim(),comparison=comparisons.get(input);
  if(!text)return;
  const p=screen==='workspace'?project?.id:scope;
  const target=screen==='workspace'&&task&&sessionId;
  const panel=tab==='docs'?'documents':tab;
  const binding={stream:commandStream,workspace:screen==='workspace',panel:target?panel:'overview'};
  if(target){
    binding.focus={...taskIds(task),sessionId};
    binding.screen=commandScreen(panel,comparison);
  }
  const token=account.contextId,location=screen,section=tab,epoch=run,original=paper;
  const ensureCurrent=()=>{
    if(!foreground()||binding.stream!==commandStream||!input.isConnected||!commandActive)
      throw Error('Window changed. Check the saved state before repeating a command.');
    if(token!==account.contextId||screen!==location||epoch!==run||section!==tab||original!==paper||
       (target&&(sessionId!==target||task?.taskId!==binding.focus.taskId||project?.id!==p))||
       (target&&JSON.stringify(commandScreen(panel,comparison))!==JSON.stringify(binding.screen)))
      throw Error('Workspace changed. Start a new command.');
  };
  const profile=account.profileId;
  const checkDestination=id=>{
    let prior=account.projects.find(row=>row.id===id);
    return ()=>{
      if(!foreground()||binding.stream!==commandStream||!commandActive||profile!==account.profileId||!input.isConnected)
        throw Error('The window changed. Reopen commands and check the destination.');
      const fresh=account.projects.find(row=>row.id===id);
      if(!canSearch(fresh)||prior&&['authority','localRevision','grantRevision','checkoutGeneration','lab'].some(key=>prior[key]!==fresh[key]))
        throw Error('Project access changed. Refresh the workspace.');
      prior??=fresh;
    };
  };
  const at=jobKey(),sameView=()=>token===account.contextId&&profile===account.profileId&&location===screen&&section===tab&&
    at===jobKey()&&p===(screen==='workspace'?project?.id:scope);
  const prior=commandReview,started={tick:performance.now(),wall:Date.now()};
  let result=await rpc('assistant.command',{...binding,text},p);
  ensureCurrent();
  if(requestedPanel(text)&&!panelDenial(result)&&!verifiedPanel(result,text)){
    clearCommandReview();
    throw Error('This panel request was not recognized. Check the current workspace and ask again.');
  }
  if(!result.recovered)commandProposal=result.unsavedProposal===true;
  const current=prior&&commandReview===prior&&prior.field===input&&commandRemaining(prior)>0;
  clearCommandReview();
  if(result.permit){
    const permit=commandTicket(result.action,'permitted',started);
    if(!current||!permit||permit.proposalId!==prior.proposalId)return privatePrompt({summary:commandExpired},comparison);
    result=await rpc('assistant.commandConfirm',{...binding,permit:result.permit},p);
    // A settings receipt invalidates consent even if the window changed
    // while we were waiting for confirmation or recovering a lost reply.
    if(result.settingsChanged||result.recovered)await settingsChanged();
    ensureCurrent();
    if(!result.recovered)commandProposal=result.unsavedProposal===true;
  }
  if(commandProposal&&(result.selectTask||result.selectProject||result.home||result.display?.kind==='adaptive'))return keepProposal();
  if(result.recovered)return privatePrompt({summary:'Previous action recorded. Refresh before continuing.'});
  if(result.display?.kind==='adaptive'){
    const page=verifiedPanel(result,text);
    if(!page||prior||commandProposal)throw Error('Finish the current review and request the panel again.');
    const knowledge=page==='knowledge'||page==='discovery';
    const settings=settingsSection(page),browser=page==='teaching'||page==='siteJourney';
    // A document can remain cached after moving to a different tab.
    const viewingDocument=location==='workspace'&&original&&['docs','review'].includes(section);
    if(knowledge&&!supportsAdaptive(page==='knowledge'?'onboarding.v1':'toolCatalog.v1')||
       page==='journey'&&!canPlan()||
       viewingDocument||comparison||editing||files.dirty||files.formDirty||adaptive.active||board.active||
       !['assistant','workspace'].includes(location)||!knowledge&&settings===undefined&&
       (page!=='research'&&!p||!['research','context'].includes(page)&&!target))
      throw Error('Finish the current review and return to private work before opening this panel.');
    if(!sameView())throw Error('The workspace changed. Request the panel again.');
    if(p){
      const previous=account.projects.find(row=>row.id===p);
      const fresh=await rpc('project.get',{},p);
      ensureCurrent();
      if(!adaptiveProject(previous)||!adaptiveProject(fresh)||
        ['id','localRevision','grantRevision','checkoutGeneration'].some(key=>previous[key]!==fresh[key]))
        throw Error('Project changed. Refresh before opening the panel.');
    }
    if(target){
      const work=await scoped('work.get');
      ensureCurrent();
      if(work.taskRevision!==task.taskRevision||work.taskId!==task.taskId||work.workItemId!==task.workItemId||
         !work.sessions?.some(row=>row.sessionId===target))throw Error('Task changed. Reopen it before continuing.');
    }
    await rpc('assistant.endDrive',{stream:commandStream});
    ensureCurrent();
    if(!sameView())throw Error('The workspace changed. Request the panel again.');
    commandActive=false;commandStream=crypto.randomUUID();
    sheet.replaceChildren();
    if(settings!==undefined){
      // A round trip can outlast browser popup activation. Use a fresh click
      // bound to this exact view, without placing a settings URL in the DOM.
      popup('Rig Settings','<p>Review the saved configuration in a separate window. Nothing will be tested or changed.</p>'+
        '<button type="button" class="primary" data-open-settings autofocus>'+esc('Open '+panelLabel(page))+'</button>');
      const button=sheet.querySelector('[data-open-settings]');
      button.onclick=()=>{
        if(!sheet.open||!button.isConnected||working)return;
        sheet.close();
        if(!foreground()||!sameView())return note('The workspace changed. Request Settings again.');
        openSettings(settings);
      };
      return;
    }
    if(browser)return action('guide-help');
    if(page==='journey'){tab='plan';workspace();return journeyPanel()}
    if(knowledge)return onboarding(page==='discovery',true);
    return adaptivePanel(page);
  }
  if(result.selectProject){
    const stillHere=checkDestination(result.selectProject);
    await load(result.selectProject,stillHere);
    const fresh=await rpc('project.get',{},result.selectProject);
    stillHere();
    if(project?.id!==result.selectProject||!canSearch(fresh)||
       ['id','grantRevision','localRevision','checkoutGeneration'].some(key=>fresh[key]!==project[key]))
      throw Error('The selected project changed. Refresh the workspace.');
    scope=project.id;clearTask();
    void resetCommands()?.catch(()=>{});
    return workspace();
  }
  if(result.selectTask){
    if(result.selectTask.sessionId!==undefined){
      await enter(result.selectTask,'open',result.selectTask.sessionId,ensureCurrent);
      void resetCommands()?.catch(()=>{});
      return;
    }
    const stillHere=checkDestination(result.selectTask.projectId);
    await directory();
    stillHere();
    const row=inbox.find(t=>validIds(t,result.selectTask)&&t.projectId===result.selectTask.projectId);
    if(!row)throw Error('Task no longer available.');
    await enter(row,'open',undefined,undefined,stillHere);
    void resetCommands()?.catch(()=>{});
    return;
  }
  if(typeof result.focusMode==='boolean'&&target){
    if(result.focusMode!==focus)await action('focus');
    return commandProposal?privatePrompt(result,comparison,started):note(result.summary);
  }
  if(result.home)return navigate('assistant');
  if(result.refresh&&target)await refresh();
  const display=result.display;
  if(target&&(result.tab||display||result.refresh)){
    if(display?.fileId){
      const next=await scoped('file.open',{fileId:display.fileId});
      if(next.revision!==display.revision||next.draftRevision!==display.draftRevision||sessionId!==target)
        throw Error('File changed. Reopen the current snapshot.');
      fileId=next.fileId;fileLine=undefined;
      fileBasis={revision:next.revision,baseDigest:next.baseDigest,draftRevision:next.draftRevision,kind:display.kind};
    }
    if(display?.documentId){
      await readPaper(display.documentId,display.draftId);
      if(paper.revision!==display.revision||display.draftId&&
          (documentDraft?.draftId!==display.draftId||documentDraft?.revision!==display.draftRevision))
        throw Error('Document changed. Open the current revision before continuing.');
      bodyMode=display.draftId?'edit':'read';
    }
    else if(result.tab==='documents'&&result.workspace||display?.kind==='closeDocument')paper=undefined;
    const destination=({overview:lab?.feature?'behavior':task.kind==='incident'?'signals':'checkpoint',documents:'docs'})[result.tab]||result.tab;
    if(destination){
      if(!availableTabs().some(([id])=>id===destination))throw Error('That tab is unavailable on this screen.');
      tab=destination;
    }
    const selected=display?.threadId?threads.find(t=>t.threadId===display.threadId):undefined;
    if(display?.threadId){
      if(!selected||selected.threadRevision!==display.threadRevision||
         display.suggestionId&&selected.pendingSuggestionId!==display.suggestionId)
        throw Error('Discussion changed. Reopen the document.');
      filter=selected.status;
    }
    workspace();
    if(selected){
      const article=document.querySelector('[data-discussion="'+threads.indexOf(selected)+'"]');
      if(!article)throw Error('Discussion is unavailable in this view.');
      article.focus();
      // Keep the existing proposal modal in charge of the pending edit.
      // A read-only suggestion can still be shown in its comparison text.
      if(display.suggestionId&&!commandProposal)return inspect(selected,display);
    }
    if(result.workspace||display){
      if(commandProposal)return privatePrompt(result,undefined,started);
      note(result.summary);return;
    }
  }else if(result.workspace)return navigate('workspace');
  return privatePrompt(result,comparison,started);
}
function menu(){
  popup('Rig',`<div class="dialoglist">
  ${item('private-command','pen','Private commands','Navigate work and review changes without a model')}
  ${item('providers','sliders','Settings','Models, audio, media and MCP')}
  ${supportsAdaptive('onboarding.v1')?item('onboard','book','Add knowledge','Library, onboarding and first-task brief'):''}
  ${supportsAdaptive('toolCatalog.v1')?item('discover-tools','search','Review tools','Private discovery and saved catalog'):''}
  ${item('assistant','wave','Assistant',mode.description||'Local search')}
  ${item('workspace','stack','Workspace')}
  ${item('guide-help','web','Guide & offline browser','Where to find these in Rig for Mac')}
  ${project?item('launch-project','pin','Preferred project at launch',account.home?.projectId===project.id?'Remove '+project.name:'Open '+project.name+' at launch'):''}
  ${item('panels','sliders','Personal panels')}${item('companion','web','Companion')}
  ${supportsPreferences(displayProject()||project)?item('preferences','pin','Personal preferences','Private project settings'):''}
  ${item('project','plus','New project')}
  ${canAddRelated()?item('related-task','plus','Add related task',taskTitle(task)):''}
  ${item('all','search','Find work','⌘K or Ctrl+K')}
  ${supportsAdaptive('research.v1')?item('adaptive-research','search','Research across projects','Search private work and mapped snapshots'):''}
  ${canMap(displayProject()||project)?item('adaptive-context','stack','Project knowledge','Review sources and change impact'):''}
  ${account.projects?.some(canSearch)?item('knowledge','book','Search saved work','Private checkpoints and documents'):''}
  ${task&&mode.mcp?item('mcp','stack','MCP capabilities','Inspect approved sources'):''}
  ${lab?item('plan-reads','list','Parallel investigation','Fictional Relay observations'):''}
  ${mode.central?item('directory','web','Shared projects'):item('relay','build','Open Relay','Fictional project and test services')}
  ${mode.central&&supportsAdaptive('serviceRecovery.v1')?item('sync-status','web','Team connection','Check recent authenticated requests'):''}
  ${item('harbor','page','Harbor rehearsal','Recorded test results')}
  ${item('checks','test','System checks')}
  ${item('stop','close','Stop Rig','Closes the local server for every open tab')}
  </div>`);
}
function findWork(action='jump-task',kind){
  searchItems=(screen==='assistant'?scopedTasks():kind?inbox.filter(t=>t.projectId===project?.id):inbox).filter(t=>!kind||t.kind===kind);
  popup(action==='attach-task'?'Attach a task':'Find work',`<input id="search" aria-label="Search tasks" placeholder="Task, project or reference…" autofocus>
    <div class="dialoglist" id="choices"></div>
    <div class="actions">${btn(kind||'task','New '+(kind||'task'),'primary')}${btn('project','New project')}</div>`);
  const search=$('#search');
  search.oninput=()=>{
    const needle=search.value.trim().toLowerCase();
    $('#choices').innerHTML=searchItems.map((t,i)=>[taskTitle(t),taskLabel(t),t.taskId].join(' ').toLowerCase().includes(needle)?
      item(action,t.kind==='incident'?'page':t.kind==='feature'?'build':'doc',taskTitle(t),taskLabel(t),i):'').join('')||'<p>No matching work.</p>';
  };
  search.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){const choices=$('#choices').querySelectorAll('button');if(choices.length===1)choices[0].click()}};
  search.oninput();
}
async function saveFlow(kind,payload,preview){
  const previous=preview?undefined:flow;
  const draftId=previous?.draftId??crypto.randomUUID();
  const saved=await scoped('flow.saveDraft',{kind,draftId,payload,expectedTaskRevision:task.taskRevision,
    expectedRevision:previous?.revision??'0',...preview});
  flow={draftId,revision:saved.revision,kind,payload,sessionId};
}
async function keepUpdate(){
  const text=$('#update').value;
  if(!flow)await saveFlow('incident',{text:''});
  await saveFlow('incident',{text});
}
async function keepEditor(render=true){
  if(editorTarget==='checkpoint')await keepCheckpoint();
  if(editorTarget==='document')await keepDocument();
  if(editorTarget==='update')await keepUpdate();
  if(render)workspace();
  else{editing=false;editorTarget=undefined}
}
async function previewFlow(purpose){
  if(purpose==='design'&&(!check||!flow||flow.payload.mode!==policy.mode||flow.payload.delay!==policy.delay)){
    tab='behavior';workspace();note('Run checks with the current settings before preparing a design.');return;
  }
  const basis=purpose==='design'&&flow?{draftId:flow.draftId,draftRevision:flow.revision}:{};
  const p=await scoped('assistant.preview',{purpose,expectedTaskRevision:task.taskRevision,...basis});
  const proof={previewId:p.previewId,previewDigest:p.previewDigest};
  modal(p.title,`<p>${esc(p.summary)}</p><small>Fictional Relay evidence · Local only</small>`,
    purpose==='design'?'Create design':'Prepare unsent draft',async()=>{
      if(purpose==='design'){
        const d=await scoped('document.create',{...proof,expectedRevision:'0'});
        await refresh();await readPaper(d.documentId);tab='docs';bodyMode='read';
      }else{
        await saveFlow('incident',{text:p.text},proof);tab='update';
      }
      workspace();
    });
}
async function go({page,parts,locationView}=currentRoute()){
  if(page==='checks'||page==='harbor'){
    setScreen(page);
    report??=await fetch('/report').then(r=>{if(!r.ok)throw Error('Recorded test data unavailable.');return r.json()});
    view.innerHTML=reportFrame(page,!!mode.ready);
    renderReport($('.reportArea'),page,report);return;
  }
  if(!key||!mode.ready){
    view.innerHTML=`<div id="studio" class="aMode unight"><div class="aWorld"><div class="aStage">
    <div class="aOrbWrap"><canvas id="aOrb"></canvas></div><div class="aIntro"><h1>Open your private workspace</h1></div>
    <p>Use the private link printed by the Rig installer on this computer.</p>
    <div class="aSuggestions">${button('harbor','Harbor rehearsal','aChip')}${button('checks','System checks','aChip')}</div></div></div></div>`;
    mountOrb(visual);return;
  }
  await load(parts[0]||scope||project?.id);
  if(!location.hash&&account.home?.projectId){
    const preferred=account.projects.find(item=>item.id===account.home.projectId);
    if(preferred){scope=preferred.id;await load(scope);workspace();return}
  }
  if(page==='assistant'){askPanel=false;assistant();return}
  if(parts.length&&project?.id!==parts[0])throw Error('The project is no longer available.');
  if(parts.length===1)clearTask();
  if(parts.length===4){
    const [projectId,workItemId,taskId,chosenSession]=parts;
    const match=rows.find(row=>validIds(row,{projectId,workItemId,taskId}));
    await openTask(match,chosenSession);
    const requested=locationView.get('tab');
    if(requested==='review')tab='review';
    const documentId=locationView.get('document');
    fileId=locationView.get('file')??undefined;
    const line=Number(locationView.get('line'));
    const baseDigest=locationView.get('base')??'',draftRevision=locationView.get('draft')??'';
    fileBasis=fileId&&/^[a-f0-9]{64}$/.test(baseDigest)&&/^(0|[1-9]\d{0,18})$/.test(draftRevision)?
      {baseDigest,draftRevision}:undefined;
    fileLine=fileBasis&&Number.isSafeInteger(line)&&line>0?line:undefined;
    if(requested&&availableTabs().some(([id])=>id===requested))tab=requested;
    if(documentId&&['docs','review'].includes(tab)&&documents.some(d=>d.documentId===documentId)){
      await readPaper(documentId);bodyMode=tab==='review'?'read':'edit';
    }
    else paper=undefined;
  }
  workspace();
}
async function navigate(page){
  if(page==='assistant'){
    askPanel=false;
    endConversation(false);speech.cancel();cancelQuestion();
    await load(scope||project?.id);assistant();return;
  }
  if(page==='workspace'){
    await load(scope||project?.id);workspace();return;
  }
  if(location.hash!=='#'+page)history.pushState(null,'','#'+page);
  await go();
}
async function readPreferences(target){
  if(!supportsPreferences(target))return undefined;
  const state=await rpc('preference.list',{},target.id);
  personal={projectId:target.id,state};displayTaskEvidence();return state;
}
function preferences(target,state){
  popup('Personal preferences',preferencePanel(target,state,task?.projectId===target.id&&!!sessionId));
}
async function preferenceAction(id,value){
  const dismissStep=id==='preference-dismiss-next-step';
  const target=dismissStep?project:displayProject()||project;
  const hint=dismissStep?checkpoint?.nextStepSuggestion:undefined;
  const original=dismissStep?jobKey():undefined;
  const state=await readPreferences(target);
  if(!state)throw Error('Open a local project to manage personal preferences.');
  const update=async(op,payload)=>{
    const next=await rpc(op,{expectedRevision:state.revision,...payload},target.id);
    personal={projectId:target.id,state:next.revision&&!next.recovered?next:await readPreferences(target)};
    displayTaskEvidence();return personal.state;
  };
  if(id==='preference-configure'){
    modal('Learning and briefings',preferenceFields(state),'Save preferences',async input=>{
      const learning=input.learning==='on';
      const schedule=input.scheduled==='on'?{hour:Number(input.hour),quietStart:Number(input.quietStart),quietEnd:Number(input.quietEnd),onCall:input.onCall==='on'}:null;
      const next=await update('preference.configure',{learning,schedule,patternLearning:input.patternLearning==='on',
        nextStepLearning:input.nextStepLearning==='on'});
      sheet.close();preferences(target,next);
    });
    sheet.querySelector('[name=scheduled]').onchange=e=>{$('#preference-schedule').disabled=!e.target.checked};
    return;
  }
  if(id==='preference-forget'){
    if(!['history','setting','all'].includes(value))return;
    if(!confirm(value==='all'?'Reset the private preferences for this project?':value==='history'?'Forget private evidence choices, reviewed patterns and next-step history?':'Forget the saved project evidence style and clear its choice history?'))return preferences(target,state);
    return preferences(target,await update('preference.forget',{what:value}));
  }
  if(dismissStep){
    if(!activeNextStep()||original!==jobKey()||hint!==checkpoint.nextStepSuggestion||value!=='step:'+hint.nextStepId)
      return note('This suggestion changed. Reopen the task.');
    const preserveEvidence=taskEvidenceNotice(state,checkpoint.evidenceSuggestion,task.taskRevision);
    await update('preference.dismiss',{nextStepId:hint.nextStepId});
    // The preference revision advanced. Fetch the independent evidence hint
    // at that revision without replacing the checkpoint or any live editor.
    if(preserveEvidence&&original===jobKey()){
      try{
        const current=await scoped('work.get');
        if(original===jobKey()){
          checkpoint={...checkpoint,evidenceSuggestion:current.evidenceSuggestion};
          displayTaskEvidence();
        }
      }catch(e){
        if(e.accessLost)throw e;
        return note('Pattern dismissed. Reopen the task to refresh evidence suggestions.');
      }
    }
    return note('Next-step pattern dismissed.');
  }
  if(id==='preference-dismiss')return preferences(target,await update('preference.dismiss',{}));
  if(id==='preference-apply'){
    if(!['compact','expanded'].includes(value)||!task||task.projectId!==target.id)throw Error('Open a task in this project before saving an evidence style.');
    const next=await scoped('assistant.keep',{expectedTaskRevision:task.taskRevision,expectedRevision:state.revision,style:value});
    personal={projectId:target.id,state:next.revision&&!next.recovered?next:await readPreferences(target)};
    displayTaskEvidence();
    return preferences(target,personal.state);
  }
  return preferences(target,state);
}
async function refreshEngineeringCard(job){
  try{job.card=await job.call('assistant.card',{investigationId:job.result?.investigationId})}
  catch(e){job.card=undefined;throw e}
}
function showEngineeringCard(job){
  const state=personal?.projectId===project?.id?personal?.state:undefined;
  const style=job.evidenceStyle||state?.style||'default';
  popup(job.card.title,cardView(job.card,job.saveRequested,{style,controls:evidenceControls(project,state,job.evidenceStyle)}));
}
async function prepareEngineering(purpose){
  const key=jobKey();
  const projectId=project.id;
  const ids={...taskIds(task),sessionId,contextId:account.contextId};
  const call=(op,data={})=>api('workspace',{op,projectId,input:{...ids,...data}});
  const subject=task;
  const localFindings=!project.lab&&account.capabilities?.includes('findingReuse.v1');
  const [{files:entries},{findings}]=await Promise.all([
    call('file.list'),
    localFindings?call('finding.list'):Promise.resolve({findings:[]})
  ]);
  if(key!==jobKey())return;
  modal('Prepare a read plan',planFields(purpose?{...subject,kind:purpose}:subject,entries,project.lab&&project.enabled&&!mode.central,findings),'Preview plan',async input=>{
    const fileIds=entries.filter((_,i)=>input['source-'+i]).map(file=>file.fileId);
    if(fileIds.length>10)throw Error('Select up to ten snapshots per plan.');
    const plan=await call('assistant.prepare',{purpose:input.purpose,expectedTaskRevision:subject.taskRevision,
      ...(fileIds.length?{fileIds}:{}),...(input.transport?{transport:input.transport}:{}),
      ...(input.serviceSet?{serviceSet:input.serviceSet}:{}),
      ...(input.findingId?{findingId:input.findingId}:{})});
    if(key!==jobKey())return;
    const job={plan,call,expires:Date.now()+plan.expiresInMs};
    engineeringJobs.set(key,job);
    if(engineeringJobs.size>20)engineeringJobs.delete(engineeringJobs.keys().next().value);
    sheet.close();
    popup('Review read plan',previewPlan(plan));
  });
}
async function engineeringAction(id,index){
  const key=jobKey(),job=engineeringJobs.get(key);
  if(id==='engineering-new'||!job)return prepareEngineering();
  if(id==='engineering'&&!job.result){
    if(job.expires<Date.now()||job.startRequested)return prepareEngineering();
    return popup('Review read plan',previewPlan(job.plan));
  }
  if(['evidence-style','evidence-keep','evidence-forget'].includes(id)){
    if(!job.card)throw Error('Open a proposal before setting its evidence detail.');
    const state=await readPreferences(project);
    if(!state)throw Error('Personal preferences are unavailable for this project.');
    const revision={expectedRevision:state.revision,expectedTaskRevision:task.taskRevision};
    if(id==='evidence-forget'){
      if(!confirm('Forget the saved project evidence style and clear its choice history?')){
        await refreshEngineeringCard(job);
        if(key===jobKey())showEngineeringCard(job);
        return;
      }
      await rpc('preference.forget',{expectedRevision:state.revision,what:'setting'},project.id);
      job.evidenceStyle=undefined;
    }else{
      if(!['compact','expanded'].includes(index))return;
      job.evidenceStyle=index;
      if(id==='evidence-keep'){
        await scoped('assistant.keep',{...revision,style:index});
        job.evidenceStyle=undefined;
      }else if(state.learning)await scoped('preference.observe',{...revision,style:index});
    }
    await readPreferences(project);
    await refreshEngineeringCard(job);
    if(key===jobKey())showEngineeringCard(job);
    return;
  }
  if(id==='engineering-citation'){
    const citation=job.card?.citations[index], reviewed=job.card?.reviewed.find(file=>file.fileId===citation?.fileId);
    if(!reviewed){
      const current=await job.call('assistant.card',{investigationId:job.plan.planId});
      if(current.previewDigest!==job.card.previewDigest)throw Error('Evidence changed. Prepare a new read plan.');
      const record=current.serviceRecords?.find(r=>r.fileId===citation?.fileId);
      if(!record)throw Error('Review the proposal again to open its cited snapshot.');
      return popup(record.name,'<p>Fictional service · '+esc(record.revision)+'</p><pre class="planText">'+esc(record.text)+'</pre>'+btn('engineering-card','Back to proposal'));
    }
    const file=await scoped('file.open',{fileId:reviewed.fileId});
    if(file.baseDigest!==reviewed.baseDigest||file.draftRevision!==reviewed.draftRevision)
      throw Error('The cited snapshot changed. Prepare a new read plan.');
    tab='files';fileId=file.fileId;fileLine=citation.line;
    fileBasis={baseDigest:reviewed.baseDigest,draftRevision:reviewed.draftRevision};
    workspace();return;
  }
  if(id==='engineering-save'){
    if(!job.card||job.saveRequested)throw Error('Review a current proposal before creating a document.');
    const {previewId,previewDigest}=job.card;
    job.saveRequested=true;
    const result=await job.call('document.create',{expectedRevision:'0',previewId,previewDigest});
    if(key!==jobKey())return;
    await refresh();await readPaper(result.documentId);
    tab='docs';bodyMode='edit';filter='open';workspace();note('Created an editable document.');
    return;
  }
  if(id==='engineering-card'){
    if(supportsPreferences(project))await readPreferences(project);
    await refreshEngineeringCard(job);
    if(key===jobKey())showEngineeringCard(job);
    return;
  }
  if(id==='engineering-start'){
    if(job.startRequested)throw Error('Review the current reads before starting another plan.');
    job.startRequested=true;
    const {planId,planDigest}=job.plan;
    job.result=await job.call('investigation.start',{planId,planDigest});
  }else{
    const {investigationId}=job.result;
    job.result=await job.call(id==='engineering-cancel'?'investigation.cancel':'investigation.get',{investigationId});
  }
  if(key===jobKey())popup('Investigation progress',progressView(job.result));
}
async function action(id,i){
  switch(id){
    case 'close':case 'cancel':dismissCommands();sheet.close();return;
    case 'private-command':return privatePrompt();
    case 'private-compare':{
      const comparison=comparisons.get(sheet.querySelector('[data-act=private-compare]'));
      if(!comparison)throw Error('Reopen the comparison.');
      commandScreen('documents',comparison);
      return privatePrompt(undefined,comparison);
    }
    case 'private-run':return privateRun();
    case 'private-end':sheet.replaceChildren();await resetCommands();return note('Private command session ended.');
    case 'settings':return menu();
    case 'onboard':return onboarding();
    case 'discover-tools':return onboarding(true);
    case 'providers':sheet.close();return openSettings();
    case 'inbound-open':return enter(task,'open',checkpoint.incoming.sessionId);
    case 'inbound-plan':
      if(checkpoint?.incoming?.sessionId!==sessionId||!checkpoint?.incoming?.requirementGoalId)return;
      return adaptivePanel('goals',checkpoint.incoming.requirementGoalId);
    case 'inbound-review':{
      tab='plan';workspace();
      return checkpoint.incoming.goalId?adaptivePanel('goals',checkpoint.incoming.goalId):journeyPanel();
    }
    case 'journey':return journeyPanel();
    case 'adaptive-context':case 'adaptive-research':case 'adaptive-goals':case 'adaptive-playbooks':case 'adaptive-skills':case 'adaptive-delivery':
      return adaptivePanel(id.slice('adaptive-'.length));
    case 'stop':
      if(!confirm('Stop Rig on this computer? Unsaved edits in all tabs will be lost.'))return;
      speech.cancel();await api('stop');editing=false;sessionStorage.removeItem('rig');
      document.body.innerHTML='<main class="stopped"><h1>Rig stopped</h1><p>Run ./install to reopen your work.</p></main>';return;
    case 'assistant':case 'workspace':case 'harbor':case 'checks':return navigate(id);
    case 'project':return newProject();
    case 'related-task':return newRelatedTask();
    case 'task':case 'incident':case 'design':case 'feature':return newTask(id==='task'?'feature':id);
    case 'relay':return modal('Open the Relay lab',
      '<p>Load a separate fictional project with a retry-policy exercise and an incident. Read local test services through the Rig broker. No company systems are contacted.</p>',
      'Open fictional lab',async()=>{
        const r=await rpc('lab.seed');
        scope=r.projectId;await load(scope);
        await enter(rows.find(t=>t.reference==='INC-42'));
      });
    case 'sync-status':{
      if(!mode.central||!supportsAdaptive('serviceRecovery.v1'))return;
      const {contextId,profileId}=account,locationId=location.hash;
      const foreground=()=>account.contextId===contextId&&account.profileId===profileId&&location.hash===locationId&&
        mode.central&&supportsAdaptive('serviceRecovery.v1')&&!document.hidden&&document.hasFocus()&&sheet.open;
      modal('Team connection',`<div data-team-report>
        <p>Check once with the team service. The report closes 30 seconds after the check starts or when you leave this window.</p>
        <label>Comparison limit in milliseconds (optional)
          <input name="limit" inputmode="numeric" pattern="[1-9][0-9]{0,5}" maxlength="6" autocomplete="off" placeholder="1 to 300000">
        </label>
        <small>Compare with the interval until two successful requests. This does not change the service.</small>
      </div>`,'Check connection',async({limit})=>{
        const target=sheet.querySelector('[data-team-report]');
        if(!target||!foreground())return;
        if(limit&&(!/^[1-9]\d{0,5}$/.test(limit)||Number(limit)>300000))
          throw Error('Choose a comparison interval from 1 to 300000 ms.');
        // The deadline includes the request and any failure notice. A retry
        // replaces only this form's previous check. Abort and release the
        // modal even if the transport never resolves.
        stopTeamCheck();
        const until=performance.now()+30000;
        const controller=new AbortController(),{signal}=controller;
        const stopped=new Promise(resolve=>signal.addEventListener('abort',()=>resolve(null),{once:true}));
        const check={target,controller,timer:setTimeout(()=>{
          if(teamCheck!==check)return;
          if(check.target.isConnected)clearTeamReport();
          else stopTeamCheck();
        },30000)};
        teamCheck=check;
        const current=()=>teamCheck===check&&target.isConnected&&foreground()&&performance.now()<until;
        let report;
        try{
          report=await Promise.race([
            rpc('sync.status',{report:'recovery',...(limit&&{limitMs:Number(limit)})},undefined,signal),stopped
          ]);
        }
        catch(e){
          if(e.accessLost)throw e;
          if(!current())return;
          throw Error('Connection report unavailable. Verify access and try again.');
        }
        if(!current())return;
        popup('Team connection',`<div data-team-report><h3>${esc(report.heading)}</h3>
          ${report.lines.map(line=>`<p>${esc(line)}</p>`).join('')}</div>
          <div class="actions">${btn('sync-status','New check')}${btn('settings','Back to menu')}</div>`);
        check.target=sheet.querySelector('[data-team-report]');
      });
      return;
    }
    case 'directory':return sharedDirectory();
    case 'scope':return popup('Project scope',`<div class="dialoglist">
      ${item('scope-set','stack','All projects','',-1)}
      ${account.projects.map((p,i)=>item('scope-set','folder',p.name,p.lab?'Fictional lab':'Filter Assistant',i)).join('')}
      <h3>Open project workspace</h3>
      ${account.projects.map((p,i)=>item('project-open','go',p.name,account.home?.projectId===p.id?'Preferred at launch':'Open workspace',i)).join('')}
      ${item('project','plus','Create a project')}${mode.central?item('directory','web','Shared projects'):''}</div>`);
    case 'scope-set':
      scope=account.projects[i]?.id;clearTask();requests=[];recent=[];await load(scope);
      if(screen==='assistant')assistant();
      else{workspace();if(!scope)findWork()}
      return;
    case 'project-open':{
      const target=account.projects[i];
      if(!target)throw Error('The project is no longer available.');
      scope=target.id;clearTask();await load(scope);workspace();return;
    }
    case 'launch-project':{
      await saveHome({preferred:account.home?.projectId!==project.id},project.id);
      note(account.home.projectId?'Preferred project saved.':'Rig will open Assistant.');
      return menu();
    }
    case 'layout':
      if(!layouts.includes(i))return;
      await saveHome({mode:i});assistant();return;
    case 'panels':return panelPicker();
    case 'pin-panel':
      if(!panelIds.includes(i))return;
      await saveHome({panels:pins.includes(i)?pins.filter(key=>key!==i):[...pins,i]});
      if(screen==='assistant')assistant();
      return panelPicker();
    case 'inbox':{
      await directory();
      const preferred=displayProject();
      if(supportsPreferences(preferred))await readPreferences(preferred);
      return popup('Inbox',`${personal?.projectId===scope&&preferenceNotice(personal?.state)?`<div class="facts">${esc(preferenceNotice(personal.state))}
        <div class="actions">${btn('preferences','Personal preferences')}</div></div>`:''}<div class="dialoglist">${scopedTasks().map((t,n)=>
        t.unreviewed||t.reason&&t.reason!=='Available'?workItem(t,n,'preview','menuItem'):'').join('')||'<p>Your inbox is clear.</p>'}</div>`);
    }
    case 'companion':
      await directory();
      popup('Companion',`<div class="row"><span class="aCompanionOrb" aria-hidden="true"></span>
        <span class="hint">${esc(displayProject()?.name||'All projects')}</span>${btn('workspace','Workspace')}</div>
        <div class="dialoglist">${scopedTasks().slice(0,4).map((t,n)=>workItem(t,n,'preview','menuItem')).join('')||'<p>No open tasks.</p>'}</div>
        <div class="actions">${btn('brief','Catch me up')}${btn('all','Find work')}</div>`);
      sheet.classList.add('aCompanion');return;
    case 'preview':return taskCard(scopedTasks()[i]);
    case 'preview-open':case 'preview-attach':
      return enter(previewTask,id==='preview-attach'?'attach':'open',previewSession);
    case 'sessions':{
      const state=await scoped('work.get');
      return chooseSession(task,state.sessions,chosen=>enter(task,'open',chosen));
    }
    case 'session-select':case 'session-new':{
      const choice=sessionChoice;sessionChoice=undefined;
      if(!choice)throw Error('Choose a task again.');
      const selected=id==='session-new'?(await rpc('session.open',taskIds(choice.task),choice.task.projectId)).sessionId:choice.sessions[i]?.sessionId;
      if(!selected)throw Error('This session is no longer available.');
      return choice.after(selected);
    }
    case 'motion':visual.paused=!visual.paused;assistant();$('[data-act=motion]')?.focus();return;

    case 'history':
      recent=requests.slice();return popup('Recent requests',`<small>Only in this tab</small><div class="dialoglist">${recent.map(({text},i)=>item('recall','hist',text,'',i)).join('')||'<p>No requests yet.</p>'}</div>`);
    case 'recall':
      if(!recent[i])return;
      query=recent[i].text;dictation=recent[i].transcript;assistant();$('#query').focus();return;
    case 'all':await directory();return findWork();
    case 'attach':await directory();return findWork('attach-task');
    case 'open':return enter(scopedTasks()[i]);
    case 'jump-task':case 'attach-task':return enter(searchItems[i],id==='attach-task'?'attach':'open');
    case 'choose':{
      const t=result.choices[i];
      const selected=await rpc('assistant.select',{turnId:result.turnId,taskId:t.taskId,workItemId:t.workItemId},t.projectId);
      return enter(selected);
    }
    case 'brief':case 'triage':return ask(id==='brief'?'Catch me up':'Triage my page');
    case 'voice-help':return popup('Enable voice','<p>Choose speech recognition and playback in Settings. You can also launch with <code>./rig start --voice</code> for the verified Mac runtimes. The microphone stays off until you start it.</p>'+btn('providers','Open Settings'));
    case 'discuss':attach=true;chat=[];result=undefined;return navigate('assistant');
    case 'ask-side':{
      askPanel=!askPanel;pauseAudio();cancelQuestion();
      if(askPanel){attach=false;chat=[];result=undefined;mountAssistantPanel();$('#query')?.focus()}
      else{$('.aContext')?.remove();$('#studio').classList.remove('withAsk');view.querySelector('[data-act=ask-side]')?.focus()}
      return;
    }
    case 'theme':night=!night;workspace();return;
    case 'focus':
      focus=!focus;$('#studio').classList.toggle('ufocus',focus);
      for(const control of view.querySelectorAll('[data-act=focus]')){
        const title=focus?'Leave focus mode':'Focus mode';
        control.innerHTML=ic(focus?'collapse':'focus');
        control.title=title;control.setAttribute('aria-label',title);
      }
      return;
    case 'area':{
      if(i==='review'||i==='design'){
        if(!task)return newTask('design');
        if(i==='design'&&task.kind!=='design'&&!documents.length){
          const match=rows.find(t=>t.taskId&&t.kind==='design');
          if(match&&!await openTask(match,undefined,async chosen=>{await enter(match,'open',chosen);tab='docs';workspace()}))return;
        }
        tab=i==='review'?'review':'docs';paper=undefined;workspace();return;
      }
      const options=rows.filter(t=>t.kind===i&&t.taskId);
      if(options.length===0)return newTask(i);
      if(options.length>1)return findWork('jump-task',i);
      return enter(options[0]);
    }
    case 'tab':tab=i;if(tab==='docs')paper=undefined;workspace();return;
    case 'metrics':return modal('Inspect p95 latency',`<p>One-minute p95 readings in milliseconds. Use only local, non-sensitive data. The chart clears on task switch or reload.</p>
      <label>Last sample time (UTC)<input type="time" name="end" required></label><label>Baseline in ms<input type="number" min="0" max="86400000" step="any" required name="baseline"></label>
      <label>Readings, oldest first<textarea name="values" required maxlength="1500" placeholder="Comma or space separated"></textarea></label>`,'Plot readings',async d=>{
        if(/^\s*,|,\s*,|,\s*$/.test(d.values))throw Error('Remove empty readings before plotting.');
        const values=d.values.trim().split(/[\s,]+/).map(Number);
        if(values.length<2||values.length>61||!values.every(v=>Number.isFinite(v)&&v>=0&&v<=86400000))throw Error('Enter 2 to 61 valid readings.');
        series={series:values,baselineMs:Number(d.baseline),sampleTime:d.end};workspace();
      });
    case 'range':windowSize=Number(i);workspace();return;
    case 'knowledge':{
      const options=account.projects.filter(canSearch).map(p=>`<option value="${esc(p.id)}" ${p.id===(scope||project?.id)?'selected':''}>${esc(p.name)} · ${esc(p.id.slice(0,8))}</option>`);
      return modal('Search saved work',`<label>Private project<select name="projectId">${options.join('')}</select></label>
        <label>Find a passage<input name="query" maxlength="120" required autofocus></label>
        <small>One to eight words. Searches current saved checkpoints and documents. Excludes drafts, code, messages and sensitive-looking passages.</small>`,
        'Search',async({projectId,query})=>{
          const data=await rpc('knowledge.local',{query},projectId);
          hits=data.results.map(hit=>({...hit,projectId}));
          sheet.close();
          popup('Search results',`<p>${hits.length} matches${data.truncated?' · Refine the search for more results':''}</p><div class="dialoglist">
            ${hits.map((h,i)=>item('open-hit',h.kind==='checkpoint'?'pin':'doc',h.title,h.kind+' · r'+h.revision+' · '+h.excerpt,i)).join('')}
            </div>${btn('knowledge','New search')}`);
        });
    }
    case 'open-hit':{
      const h=hits[i];
      if(!h)throw Error('Search again for a current result.');
      await load(h.projectId);
      const found=rows.find(t=>validIds(h,t));
      if(!found||!canSearch(project))throw Error('This task is no longer available.');
      const openHit=async chosen=>{
        if(!await openTask(found,chosen,openHit))return;
        if(h.kind==='document'){
          await readPaper(h.documentId);
          if(paper.revision!==h.revision)throw Error('This document changed. Search again.');
          tab='docs';bodyMode='read';
        }else{
          if(checkpoint.checkpointRevision!==h.revision)throw Error('This checkpoint changed. Search again.');
          tab='checkpoint';paper=undefined;
        }
        if(scope)scope=project.id;
        hits=[];workspace();
      };
      return openHit();
    }
    case 'preferences':case 'preference-configure':case 'preference-forget':case 'preference-dismiss':case 'preference-dismiss-next-step':case 'preference-apply':
      return preferenceAction(id,i);
    case 'evidence-style':case 'evidence-keep':case 'evidence-forget':
    case 'engineering':case 'engineering-new':case 'engineering-start':case 'engineering-progress':case 'engineering-cancel':
    case 'engineering-card':case 'engineering-citation':case 'engineering-save':
      return engineeringAction(id,i);
    case 'mcp':{
      const target={projectId:project.id,contextId:account.contextId,workItemId:task.workItemId,taskId:task.taskId,sessionId};
      const origin=screen,epoch=run,section=tab,dialog=sheet.firstElementChild;
      const current=()=>epoch===run&&screen===origin&&tab===section&&sessionId===target.sessionId&&
        target.contextId===account?.contextId&&target.projectId===project?.id&&
        target.taskId===task?.taskId&&target.workItemId===task?.workItemId;
      const {showCatalog}=await import('./sources.js');
      if(!current())return;
      return showCatalog({popup,current:()=>current()&&dialog===sheet.firstElementChild,read:async(request,signal)=>{
        if(!current())return;
        try{
          const result=await api('mcp',{...target,...request},undefined,signal);
          if(current())return result;
        }catch(e){if(!current())return;if(e.accessLost)lockWorkspace(e);throw e}
      }});
    }
    case 'plan-reads':case 'start-reads':case 'read-progress':case 'cancel-reads':{
      const {showPlan}=await import('./sources.js');
      if(id==='plan-reads'&&investigation?.status!=='running')investigation=await scoped('assistant.plan');
      else if(id==='start-reads'){
        const {planId,planDigest}=investigation;
        investigation=await scoped('investigation.start',{planId,planDigest});
      }else{
        const {investigationId}=investigation;
        try{investigation=await scoped(id==='cancel-reads'?'investigation.cancel':'investigation.get',{investigationId})}
        catch(e){investigation=undefined;throw e}
      }
      return showPlan(investigation,popup);
    }
    case 'source':{
      const o=lab.observations[i];
      popup(o.id,`<small>${esc(o.source)} · ${esc(o.route)} · Fictional source</small><pre>${esc(JSON.stringify(o.value,null,2))}</pre>`);return;
    }
    case 'replay':$('.uretry').classList.remove('replaying');void $('.uretry').offsetWidth;$('.uretry').classList.add('replaying');return;
    case 'less':case 'more':case 'policy':
      policy={...policy,delay:Math.max(1,Math.min(5,policy.delay+(id==='more'?1:id==='less'?-1:0))),mode:id==='policy'?i:policy.mode};
      check=undefined;workspace();return;
    case 'simulate':
      await saveFlow('retry',policy);
      check=await scoped('flow.simulate',{draftId:flow.draftId,draftRevision:flow.revision});
      tab='checks';workspace();return;
    case 'rfc':return previewFlow('design');
    case 'prepare':return previewFlow('incident');
    case 'update-save':
      await keepUpdate();workspace();note('Saved unsent draft.');return;
    case 'keep-checkpoint':case 'keep-document':{
      const previous=documentDraft;
      const saved=await (id==='keep-checkpoint'?keepCheckpoint():keepDocument());
      if(id==='keep-document'&&documentDraft!==previous)workspace();
      if(saved)await refresh();
      workspace();note(saved?'Saved private draft.':'No draft changes.');return;
    }
    case 'checkpoint-drafts':case 'document-drafts':{
      const drafts=(id==='checkpoint-drafts'?checkpoint.drafts:paper.drafts).filter(d=>d.sessionId===sessionId);
      const choose=id==='checkpoint-drafts'?'checkpoint-draft':'document-draft';
      return popup('Choose a draft',`<div class="dialoglist">${drafts.map(d=>item(choose,'hist','Draft '+d.draftId.slice(0,8),
        'Revision '+d.revision+' · Based on '+d.baseRevision,d.draftId)).join('')}</div>`);
    }
    case 'checkpoint-draft':
      checkpointDraft=checkpoint.drafts.find(d=>d.sessionId===sessionId&&d.draftId===i);
      if(!checkpointDraft)throw Error('The draft is no longer available.');
      return workspace();
    case 'document-draft':
      await readPaper(paper.documentId,i);bodyMode='edit';return workspace();
    case 'discard-checkpoint':case 'discard-document':{
      if(!confirm('Discard this saved draft?'))return;
      if(id==='discard-checkpoint'){
        await scoped('work.discardDraft',{draftId:checkpointDraft.draftId,draftRevision:checkpointDraft.revision});
        checkpointDraft=undefined;
      }else{
        await scoped('document.discardDraft',{documentId:paper.documentId,draftId:documentDraft.draftId,expectedRevision:documentDraft.revision});
        documentDraft=undefined;
      }
      await refresh();return workspace();
    }
    case 'rebase-checkpoint':{
      const draft=checkpointDraft;
      const fields=draft.collisions.map(key=>`<div class="facts"><strong>${esc(checkpointFields[key])}</strong>
        <p><small>Saved checkpoint</small> ${esc(checkpoint.checkpoint[key])}</p><p><small>Draft</small> ${esc(draft.body[key])}</p></div>`).join('');
      return modal('Review checkpoint conflict',`${fields||'<p>The changed fields can be combined.</p>'}
        <label>For conflicting fields<select name="prefer"><option value="draft">Keep draft values</option><option value="latest">Keep saved values</option></select></label>`,'Rebase draft',async({prefer})=>{
        await scoped('work.rebaseDraft',{draftId:draft.draftId,draftRevision:draft.revision,expectedRevision:checkpoint.checkpointRevision,prefer});
        await refresh();workspace();note('Draft rebased.');
      });
    }
    case 'select':
      if(!rows[i].taskId)return addTask(rows[i]);

      return enter(rows[i]);
    case 'discard':if(discard()){await refresh();workspace()}break;
    case 'save':return save();
    case 'seen':await scoped('work.review',{reviewToken:checkpoint.reviewToken});await refresh();workspace();break;
    case 'docs':case 'checkpoint':tab=id;workspace();break;
    case 'create-doc':return modal('New document','<label>Title<input required name="title" maxlength="160"></label>','Create',async input=>{
      bodyMode='edit';filter='open';const d=await scoped('document.create',{...input,expectedRevision:'0'});
      await refresh();await readPaper(d.documentId);workspace();
    });
    case 'doc':await readPaper(documents[i].documentId);bodyMode=tab==='review'?'read':'edit';filter='open';workspace();return;
    case 'back-doc':paper=undefined;workspace();return;
    case 'body-mode':bodyMode=bodyMode==='edit'?'read':'edit';workspace();return;
    case 'comment-selected':return discussion('comment',i??-1);
    case 'threads':$('#threads').scrollIntoView({block:'start'});return;
    case 'filter':filter=i;workspace();return;
    case 'jump':case 'locate':{
      const index=id==='locate'?i:paper.blocks.findIndex(b=>b.id===threads[i].anchor.blockId);
      const block=$('#block-'+index);if(!block)return;
      block.scrollIntoView({block:'center'});block.classList.add('locating');setTimeout(()=>block.classList.remove('locating'),1500);return;
    }
    case 'save-doc':return savePaper();
    case 'rewrite':case 'propose':return propose(threads[i],id==='rewrite');
    case 'inspect':return inspect(threads[i]);
    case 'reply':case 'resolve':case 'reopen':case 'comment':return discussion(id,i);
    case 'record':return record();
    case 'send':return ask();
    case 'guide-help':return popup('Guide & browser teaching',`<div class="stack"><p>In Rig for Mac, open a private task. Choose <strong>Guide & Act</strong> to highlight a control or approve one navigation step. Choose <strong>Open offline browser</strong> for the practice pages.</p><p>In Private commands, use <strong>Open browser teaching</strong> for local pages or <strong>Open browser journey</strong> to review a permitted test site. Review any site reads separately on the Mac. No site was opened here.</p>${btn('close','Done')}</div>`);
    case 'silence':audioEpoch++;return speech.silence();
    case 'listen':
      if(!canReadReply(chat[i],mode))return note('Playback is unavailable for this answer.');
      return playOnce(chat[i].content,chat[i].speechRevision);
    case 'clear':resetChat();requests=[];recent=[];assistant();break;
    case 'apply':case 'append':{
      const text=chat[i].content;
      tab=id==='apply'?'checkpoint':'docs';bodyMode='edit';
      await load();workspace();
      const field=$(id==='apply'?'[name=nextStep]':'#paragraph');
      if(!field)throw Error('Open an editable document first.');
      field.value=text;editing=true;editorTarget=id==='apply'?'checkpoint':'document';field.focus();note('Review your draft and save to keep it.');break;
    }
  }
}

let selected=-1;
document.addEventListener('pointerdown',e=>{
  tempSelection=undefined;
  const el=e.target.closest('[data-act=comment-selected],[data-act=comment]');
  if(!el)return;
  selected=el.dataset.act==='comment-selected'?selectedBlock():Number(el.dataset.i);
  if(selected>=0&&paper&&!editing){
    try{tempSelection={index:selected,documentId:paper.documentId,revision:paper.revision,anchor:selection(selected)}}catch{}
  }
});
async function handle(b){
  if(!b||b.disabled||working)return;
  if(commandProposal&&!['private-run','private-end','private-command'].includes(b.dataset.act))return keepProposal();
  if(commandActive&&!['private-run','private-end','private-command','private-compare'].includes(b.dataset.act))
    void resetCommands()?.catch(()=>{});
  if(b.dataset.act==='conversation'&&mode.speak&&mode.transcribe){
    if(conversation)return endConversation();
    if(!thinking&&!starting&&!recording&&!transcribing)return converse();
    return;
  }
  if(conversation)return;
  if(thinking&&!['silence','clear','ask-side'].includes(b.dataset.act)){note('Wait for the answer or clear the chat.');return}
  const id=b.dataset.act;
  if(id==='private-run'&&!$('#private-command')?.value.trim()){
    // Keep the current challenge visible and retain its original deadline.
    $('#private-command')?.focus();
    return;
  }
  if(id==='incident-refresh')return refreshIncident(b);
  const replacesQuestion=['private-command','private-run','open-hit','workspace','project','task','related-task','incident','design','feature','relay','scope-set',
    'open','jump-task','choose','recall','clear','project-open','preview-open','session-select','session-new'];
  if(assistantActive()&&query.trim()&&replacesQuestion.includes(id)&&
    !confirm('Continue and discard the unsent question?'))return;
  const leavesWorkspace=[...replacesQuestion,'assistant','harbor','checks','area','tab','select','theme','stop','engineering-citation',
    'inbound-open','inbound-review','inbound-plan','attach-task','preview-attach','discuss','docs','checkpoint','save','keep-checkpoint','discard','apply','append'];
  if((recording||starting||transcribing)&&!['record','silence'].includes(id)){
    speech.cancel();
    if(id==='send')return;
  }
  if(editing&&['comment','comment-selected'].includes(id)){note('Save the current revision before commenting.');return}
  const keepFile=files.dirty&&id!=='preference-dismiss-next-step'&&!['focus','ask-side','record','send','silence','listen','clear','brief','triage','close','cancel'].includes(id);
  const keepBefore=editing&&id!=='preference-dismiss-next-step'&&!['save','save-doc','discard','update-save','keep-checkpoint','keep-document','focus','ask-side',
    'record','send','silence','listen','clear','brief','triage','conversation','close','cancel'].includes(id);
  if(editing&&((id==='update-save'&&$('#update')?.readOnly)||(id==='save'&&$('#unote')?.readOnly))){
    note('Save the field you were editing first.');return;
  }
  if((keepBefore||leavesWorkspace.includes(id))&&!leaveSnapshotForm())return;
  let restore=rememberView();
  const locked=keepFile||keepBefore||!['record','send','clear','silence','listen','brief','triage'].includes(id);
  if(locked){working=true;view.inert=true}
  if(sheet.open&&sheet.contains(b))sheet.close();
  const idx=b.dataset.i;
  const value=id==='comment-selected'?selected:/^-?\d+$/.test(idx)?Number(idx):idx;
  const reviewed=providerCheck;
  b.disabled=true;
  try{
    if(keepFile)await files.persist();
    if(keepBefore){
      await keepEditor();
      restore=rememberView();
    }
    if((id==='discuss'||id==='rewrite')&&reviewed!==providerCheck){
      note('Model settings changed. Review the current options and try again.');return;
    }
    await action(id,value);
  }
  catch(e){
    if(e.accessLost)lockWorkspace(e);
    else{if(locked&&!['save','save-doc','update-save','keep-checkpoint','keep-document'].includes(id))restore();error(e)}
  }
  finally{
    if(locked){working=false;view.inert=false}
    if(b.isConnected&&!(id==='record'&&(starting||transcribing||conversation))&&!(id==='send'&&thinking))b.disabled=false;
    if(sheet.open)sheet.querySelector('[autofocus]')?.focus();
  }
}
view.addEventListener('click',e=>{
  const button=e.target.closest('[data-trial]');
  if(button&&!working)figureInput(button);
});
for(const root of [view,sheet])root.addEventListener('click',event=>void handle(event.target.closest('[data-act]')));
view.addEventListener('input',e=>{
  if(e.target.matches('.editor textarea[name],#unote,#update,#paragraph,textarea[data-block]')){
    editing=true;
    editorTarget=e.target.id==='update'?'update':e.target.matches('#paragraph,[data-block]')?'document':'checkpoint';
  }
  if(e.target.id==='unote'){
    fit(e.target);$('#dropQuick').hidden=!editing;
    if($('#update'))$('#update').readOnly=editing;
  }
  if(e.target.id==='update'&&$('#unote'))$('#unote').readOnly=editing;
  if(e.target.matches('[data-figure] input'))figureInput(e.target);
});
document.addEventListener('keydown',e=>{
  if(conversation){if(e.key==='Escape')endConversation();return}
  if(e.isComposing||sheet.open||board.active||adaptive.active||working||thinking||!mode.ready)return;
  if(e.key==='Escape'&&(recording||starting||transcribing)){speech.cancel();return}
  if(!(e.metaKey||e.ctrlKey))return;
  if(e.shiftKey&&!e.altKey&&(e.code==='KeyL'||e.key.toLowerCase()==='l')){
    if(!['workspace','assistant'].includes(screen))return;
    e.preventDefault();
    const button=document.createElement('button');button.dataset.act='private-command';
    void handle(button);return;
  }
  if(e.shiftKey&&!e.altKey&&(e.code==='KeyJ'||e.key.toLowerCase()==='j')){
    e.preventDefault();
    if(screen==='assistant'||askPanel)$('#query')?.focus();
    else if(screen==='workspace'&&task)void handle(view.querySelector('[data-act=ask-side]'));
    else findWork();
    return;
  }
  if(e.key.toLowerCase()==='k'){
    e.preventDefault();
    speech.cancel();
    const search=document.createElement('button');search.dataset.act='all';search.dataset.i='';
    void handle(search);
  }
  if((e.code==='KeyM'||e.key.toLowerCase()==='m')&&e.altKey&&$('#blocks')&&!editing){
    e.preventDefault();selected=selectedBlock();void handle($('[data-act=comment-selected]'));
  }
  if(e.key.toLowerCase()==='s'&&editing){
    e.preventDefault();
    const active=document.activeElement;
    const target=active?.id==='update'||$('#unote')?.readOnly?'update-save':$('#blocks')?'save-doc':'save';
    void handle(view.querySelector('[data-act='+target+']'));
  }
});
window.addEventListener('beforeunload',e=>{if(commandProposal||editing||files.dirty||files.formDirty||query.trim()){e.preventDefault();e.returnValue=true}});
window.addEventListener('hashchange',e=>{
  const destination=new URL(e.newURL).hash;
  if(commandProposal&&!working){
    history.replaceState(null,'',e.oldURL);
    keepProposal();return;
  }
  board.close();adaptive.close(false);endConversation(false);
  if(working||(assistantActive()&&query.trim()&&destination.startsWith('#workspace')&&
      !confirm('Open the workspace and discard the unsent question?'))||!leaveSnapshotForm()){
    history.replaceState(null,'',e.oldURL);
    if(working)note('Wait for the current action to finish.');
    return;
  }
  if(commandActive)void resetCommands()?.catch(()=>{});
  sheet.close();leaveJourney();pauseAudio();cancelQuestion();
  let restore=rememberView(),flushed=false;
  working=view.inert=true;
  (async()=>{
    const route=currentRoute(destination);
    if(files.dirty)await files.persist();
    if(editing){await keepEditor(false);restore=rememberView();flushed=true}
    await go(route);
  })().catch(e=>{
    if(e.accessLost)lockWorkspace(e);
    else{
      restore();history.replaceState(null,'',e.oldURL);
      if(flushed)workspace();
      error(e);
    }
  }).finally(()=>working=view.inert=false);
});
let settingsWindow,settingsScope,providerCheck=0;
function clearProviderConsent(){
  if(dictation)query=dictation.typed;
  dictation=undefined;
  endConversation(false);pauseAudio();cancelQuestion();
  chat=[];result=undefined;interruptions=spoken=talk=attach=false;
  requests=requests.filter(row=>!row.transcript);
  recent=[];
  if(sheet.open&&sheet.querySelector('[data-act=recall]')){sheet.close();sheet.replaceChildren()}
}
async function updateProviders(){
  const check=++providerCheck;
  const routing=await api('provider-status');
  if(check!==providerCheck)return false;
  if(mode.revision&&mode.revision!==routing.revision)clearProviderConsent();
  Object.assign(mode,{revision:undefined,chatDestination:undefined,workChat:undefined,workCode:undefined,transcribeLocal:false,speakLocal:false,talkLocal:false,chatLocal:false,talkDestinations:undefined},
    routing,{voice:routing.chat,mcp:!mode.central&&(mode.launchMcp||routing.connectors>0)});
  return true;
}
function refreshModelControls(){
  // Only slots rendered by current eligible discussions and task editors
  // can acquire these actions. Rebuilding the workspace would discard edits.
  if(screen==='workspace'){
    files.setCodeEnabled(codingAvailable());
    for(const slot of view.querySelectorAll('template[data-model-button],button[data-act="discuss"],button[data-act="rewrite"]')){
      const {act,modelButton:pending,i}=slot.dataset;
      slot.outerHTML=modelButton(act??pending,i);
    }
  }
  if(assistantActive())assistant();
}
async function settingsChanged(){
  // Invalidate queued transcript sends and playback before waiting for the
  // new status. A failed refresh cannot restore the previous permissions.
  clearProviderConsent();
  Object.assign(mode,{voice:false,revision:undefined,chat:false,speak:false,transcribe:false,code:false,rewrite:false,
    transcribeLocal:false,speakLocal:false,talkLocal:false,chatLocal:false,audioLocal:false,talkDestinations:undefined,chatDestination:undefined,workChat:undefined,workCode:undefined});
  refreshModelControls();
  if(await updateProviders())refreshModelControls();
}
function openSettings(section=''){
  settingsScope=jobKey();
  // Same-origin settings opened here inherit a copy of this tab's session
  // storage. Keep section fragments separate from the strict key handoff.
  const link=section&&sessionStorage.getItem('rig')===key?section:'key='+key;
  settingsWindow=window.open('/settings.html#'+link,'_blank');
  if(!settingsWindow)note('Allow this local settings window and try again.');
}
window.addEventListener('message',async event=>{
  if(!settingsWindow||event.origin!==location.origin||event.source!==settingsWindow)return;
  if(event.data?.type==='rig-settings'){
    try{await settingsChanged();note('Model and connector settings refreshed.')}catch(e){error(e)}
  }
  if(event.data?.type!=='rig-navigate')return;
  if(!settingsScope||settingsScope!==jobKey()||!task||screen!=='workspace'||board.active||working||sheet.open||editing||files.dirty||files.formDirty)
    return note('Return to the same task and finish any edits first.');
  const target=event.data.target==='documents'?'docs':event.data.target;
  if(!['checkpoint','docs','files','signals','investigate','sources','activity'].includes(target)||!availableTabs().some(([key])=>key===target))
    return note('This control is unavailable for the current task.');
  if(confirm('Open '+target+' in '+task.title+'?'))await action('tab',target);
});
function journeyPanel(){
  const scopeKey=jobKey(),job=engineeringJobs.get(scopeKey);
  const current=()=>screen==='workspace'&&scopeKey===jobKey()&&tab==='plan';
  const projectId=project.id,ids={...taskIds(task),sessionId,contextId:account.contextId};
  const call=async(op,input={})=>{
    if(!current())throw Error('Reopen the original session.');
    const result=await api('workspace',{op,projectId,input:{...ids,...input}});
    if(!current())throw Error('The task changed. Reopen the original session.');
    return result;
  };
  return openJourney({call,api,current,task,scopeKey,reviewedPlan:job?.card?{investigationId:job.plan.planId,card:job.card}:undefined,
    go:(target,purpose)=>{
      if(!current())return;
      if(target==='prepare')return prepareEngineering(purpose);
      if(target==='settings')return openSettings();
      if(target==='docs'||target==='files')return action('tab',target);
    }});
}
function sharedDirectory(study,filter){
  if(!mode.central||!account.capabilities?.includes('teamBoard.v1'))throw Error('Shared projects are unavailable.');
  // Queries and excerpts never travel in the directory or board request.
  // The private project is pinned separately from the managed project.
  pauseAudio();
  const {contextId,profileId}=account;
  const current=()=>mode.central&&account.profileId===profileId&&account.contextId===contextId;
  const privateCall=(op,input={})=>api('workspace',{op,projectId:filter,input:{contextId,...input}});
  board.open({current,study,privateCall,call:()=>api('workspace',{op:'team.directory',input:{contextId}}),
    select:(projectId,turn)=>board.open({current,study:turn,privateCall,projectId,contextId,
      call:(op,input={})=>api('workspace',{op,projectId,input:{contextId,...input}})})});
}

function adaptivePanel(pane,initialGoalId){
  const chosen=screen==='workspace'?project:displayProject();
  const target=chosen||project;
  const researchProject=adaptiveProject(chosen)?chosen:undefined;
  const profileId=account.profileId,contextId=account.contextId,projectId=target?.id,originalScreen=screen;
  const ids=screen==='workspace'&&project?.id===target?.id&&task&&sessionId?{...taskIds(task),sessionId}:undefined;
  const taskRevision=ids?task.taskRevision:undefined;
  const available=[
    ...(canMap(target)?['context']:[]),
    ...(supportsAdaptive('research.v1')?['research']:[]),
    ...(ids&&canUseAdaptiveWork()?['goals',...(supportsAdaptive('playbooks.v1')?['playbooks']:[]),...(supportsAdaptive('skills.v1')?['skills']:[]),
      ...(supportsAdaptive('delivery.v1')?['delivery']:[])]:[]),
  ];
  if(!available.includes(pane))throw Error('Open an eligible local project or task.');
  pauseAudio();
  const current=()=>screen===originalScreen&&account.profileId===profileId&&account.contextId===contextId&&
    (!projectId||account.projects.some(p=>p.id===projectId&&p.checkoutGeneration===target.checkoutGeneration))&&
    (!ids||task?.taskId===ids.taskId&&sessionId===ids.sessionId&&task.taskRevision===taskRevision);
  const navigateFromPanel=async handler=>{
    if(working||!current()||!leaveSnapshotForm())return;
    working=view.inert=true;
    try{
      adaptive.close(false);
      await handler();
    }catch(e){if(e.accessLost)lockWorkspace(e);else error(e)}
    finally{working=view.inert=false}
  };
  adaptive.open(pane,{current,panes:available,projectLabel:target?.name,taskLabel:ids?task.title:undefined,taskKind:ids?task.kind:undefined,
    pairingCurrent:()=>!thinking&&!recording&&!starting&&!transcribing&&!conversation,
    pairingScope:!mode.central&&canMap(target)&&supportsAdaptive('connectionReference.v1')?
      {profileId,projectId,checkoutGeneration:target.checkoutGeneration,...(ids??{})}:undefined,
    operatorScope:!mode.central&&ids&&adaptiveProject(target)?{profileId,projectId,...ids,taskRevision}:undefined,
    canReadPull:!mode.central&&supportsAdaptive('deliveryReadback.v1'),
    canReadBranch:!mode.central&&supportsAdaptive('deliveryBranchReadback.v1'),
    canReadActions:!mode.central&&supportsAdaptive('deliveryActionsReadback.v1'),
    taskRevision,initialGoalId,providerCall:api,researchLabel:researchProject?.name,
    intakeAvailable:!mode.central&&canMap(target),comparisonAvailable:!mode.central,accessLost:lockWorkspace,
    call:(op,input={},signal,researchScope)=>{
      const research=op.startsWith('research.');
      if(research&&researchScope==='project'&&!researchProject)throw Error('Reopen the selected project before searching.');
      const researchId=researchScope==='project'?researchProject.id:undefined;
      const sessionBound=/^(goal|playbook|skill|delivery|file|document)\./.test(op)||op==='context.import';
      return api('workspace',{op,projectId:research?researchId:projectId,input:{contextId,...(sessionBound?ids:{}),...input}},undefined,signal);
    },
    continueTeam:mode.central&&supportsAdaptive('teamBoard.v1')?
      (turnId,scope)=>navigateFromPanel(()=>sharedDirectory({turnId,scope:'private',nextScope:'team'},
        scope==='project'?researchProject?.id:undefined)):undefined,
    openHit:hit=>navigateFromPanel(async()=>{hits=[hit];await action('open-hit',0)}),
    openInbox:()=>navigateFromPanel(()=>action('inbox')),
    openDocument:documentId=>navigateFromPanel(async()=>{
      await refresh();await readPaper(documentId);tab='docs';bodyMode='edit';filter='open';workspace();
    })});
}
let teamCheck;
function stopTeamCheck(){
  if(!teamCheck)return;
  const {controller,timer}=teamCheck;
  teamCheck=undefined;
  clearTimeout(timer);
  controller.abort();
}
function clearTeamReport(){
  stopTeamCheck();
  if(!sheet.querySelector('[data-team-report]'))return;
  if(sheet.open)sheet.close();
  sheet.replaceChildren();
}
sheet.addEventListener('close',()=>{if(!sheet.open)clearTeamReport()});
function leaveForeground(){
  clearTeamReport();
  leaveJourney();files.cancelModel();
  if(commandActive)void resetCommands()?.catch(()=>{});
  if(sheet.querySelector('#private-command,[data-act=private-compare]')){
    if(sheet.open)sheet.close();
    sheet.replaceChildren();
  }
  board.close();adaptive.close(false);pauseAudio();
}
window.addEventListener('blur',leaveForeground);
document.addEventListener('visibilitychange',()=>{if(document.hidden)leaveForeground()});
window.addEventListener('pagehide',()=>{
  leaveForeground();
  if(thinking){
    cancelQuestion();
    if(assistantActive())assistant();
  }
});
try{
  if(key){mode=await api('status');mode.launchMcp=mode.mcp;await updateProviders();mode.ready=true}
}catch(e){error(e)}
working=true;
try{
  try{await go()}
  catch(e){
    if(!mode.ready||!/^#workspace(?:[/?]|$)/.test(location.hash))throw e;
    clearTask();scope=project=undefined;rows=[];
    history.replaceState(null,'','#assistant');
    await go();
    note('This workspace link could not be opened. Find current work in Assistant.');
  }
}catch(e){
  error(e);
  view.innerHTML='<div class="stopped"><h1>Unable to load Rig</h1><p>Check the running server and reopen your private link.</p></div>';
}
working=false;
if(location.pathname==='/team.html'&&mode.central&&account.contextId)await action('directory').catch(error);
