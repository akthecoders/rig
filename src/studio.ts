import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import {invoke} from './client.ts';
import {id,only,revisionText,type Data} from './contracts.ts';
import {describe,type Block} from './documents/model.ts';
import {adaptiveFields} from './adaptive-operations.ts';
import {diagnosticInput} from './service-recovery.ts';
import {studioObservations,observationHelp,studioConnectorPause} from './studio-observations.ts';
import {adaptiveCapability,adaptiveHelp,isAdaptiveCommand,studioAdaptive} from './studio-adaptive.ts';
import {studioLibrary} from './onboarding/studio.ts';
import {studioJourney} from './studio-journey.ts';
import {requestedPanel,verifiedPanel,settingsSection,panelLabel,panelDenial} from '../ui/workspace/private-panels.js';
import {trendRows,trendDetail,trendShape} from './incident-trends.ts';
import {localVoice} from './voice-client.ts';
import {fileHelp,isFileCommand,studioFiles} from './studio-files.ts';
import {interactive,plain,terminal,type Line,type Action,type View} from './studio-terminal.ts';

const evidenceStyle=(value:unknown):value is 'compact'|'expanded'=>value==='compact'||value==='expanded';
const localHour=(hour:number)=>String(hour).padStart(2,'0')+':00';
const expiry=(time:number)=>new Date(time).toLocaleDateString();
type DraftKind='checkpoint'|'document';
type DraftTarget={revision:string;draftId:string;draftRevision:string;draftBaseRevision?:string};
type DraftList={scope:string;revision:string;rows:Data[]};
type DocumentPresentation='editor'|'draft'|'document'|'thread'|'comparison';
const help=[
  'Control      /settings   /models   /model TEXT   /assist REQUEST   /go TARGET   /team   /sync-status [LIMIT_MS]   /close-panel',
  'Journey      /journey   /journey start FILE_ID   /journey submit STAGE JSON   /mcp configured',
  'Private      /do REQUEST   /do help   /capabilities [GROUP]   /stop to end private commands and discard unsaved proposals',
  'Assistant    /voice for browser setup   /ask TEXT for private navigation   /model TEXT for Chat   /clear to cancel',
  'Local MCP    /mcp discover /absolute/sources.json   /mcp refresh   /mcp watch   /mcp unwatch   /mcp rank TEXT   /mcp rate N yes|no   /mcp clear',
  'Onboarding  /library   /onboard [TOPIC]   /onboard add TITLE | TEXT   /tools [TOPIC]',
  'Navigation   /home   /project N   /brief   /review   /attention   /unseen   /focus [on|off]   /task   /quit',
  'Switch       /work   /work N to resume   /open N for a new session   /build (features)   /page (incidents)   /doc (designs)',
  'Recovery     /pending   /fence REQUEST_ID    (cancel a local edit with unknown outcome)',
  'Work         /projects   /new PROJECT_NUMBER local|feature|design|incident TITLE   /resume N',
  'Monitoring   /signals [latency|errors|queue] [seconds]   /incident [timeline]   Inspect saved reports and changes',
  'Related      /related OBJECTIVE   Create and open a private task under the current work item',
  'Checkpoint   /note TEXT   /blocker TEXT   /save   /refresh   /drafts',
  'Drafts       /checkpoint-drafts [N]   /document-drafts [N]',
  'Context      /objective TEXT   /tried TEXT   /unresolved TEXT   /compare   /rebase draft|latest   /reviewed',
  'Documents    /docs   /doc N   /blank TITLE   /append TEXT   /edit N TEXT   /publish-local   /discard-edit',
  'Discussion   /comment N MESSAGE   /thread N   /reply MESSAGE   /resolve   /reopen',
  'Selection    /comment N:START:END MESSAGE   /reattach N:START:END confirm   (zero-based)',
  'Review       /suggest REPLACEMENT   /draft-ai   /inspect   /accept   /reject   /history',
  'Search       Type open followed by a task title, project name or reference.',
  'Fictional Relay lab   /lab [mixed|current|legacy|direct]'
];

export async function studio(){
  const rich=interactive();
  const lines:Line[]=[];
  const print=(text:string,tone?:Line['tone'])=>{
    if(rich)lines.push({text:plain(text),tone});
    else console.log('  '+plain(text));
  };
  const say=(...parts:unknown[])=>print(parts.map(plain).join(' '),
    parts[0]==='!'||parts[0]==='−'?'bad':parts[0]==='+'?'good':undefined);
  const heading=(title:string)=>{
    if(rich)print('◆  '+title,'head');
    else console.log('\n  '+plain(title));
  };
  const visits=new Map<string,string>();
  const positions=new Map<string,{documentId:string;threadId?:string}>();
  const selectedDrafts=new Map<string,string>();
  let draftLists:Partial<Record<DraftKind,DraftList>>={};
  const key=(t:Data)=>JSON.stringify([profile.profileId,profile.principalId,profile.deviceId,profile.generation,t.projectId,t.workItemId,t.taskId]);
  const notes=new Map([['/note','nextStep'],['/blocker','blocker'],['/objective','objective'],['/tried','failedApproaches'],['/unresolved','unresolved']]);
  let catalogVersion:string|undefined,compared:Data|undefined;
  let discovery:ReturnType<typeof import('./lab/manifest.ts').createTaskDiscovery>|undefined,discoveryVersion='';
  let profile=await invoke('project.list'),choices:Data[]=[],turn:string|undefined;
  let projectId:string|undefined=profile.home?.projectId,focused=false,screenTitle=projectId?'Project workspace':'Your work';
  let sessionChoices:{task:Data;sessions:Data[];selectProject:boolean}|undefined;
  let rewriteConsent:{binding:string;until:number}|undefined;
  let aiDraft:{text:string;revision:string;threadRevision:string}|undefined;
  let task:Data|undefined,sessionId:string|undefined,checkpoint:Data={},draft:Data|undefined,policy:Data|undefined;
  let doc:Data|undefined,edit:Data|undefined,thread:Data|undefined,inspection:Data|undefined;
  let documentPresentation:DocumentPresentation|undefined;
  let preview:Data|undefined,plan:Data|undefined,job:Data|undefined,docs:Data[]=[],threads:Data[]=[];
  let proposalCard:Data|undefined,preparedPlan=false;
  let files:ReturnType<typeof studioFiles>|undefined,journey:ReturnType<typeof studioJourney>|undefined;
  let panel:Awaited<ReturnType<typeof import('../scripts/web.ts').startWeb>>|undefined,panelTimer:ReturnType<typeof setTimeout>|undefined;
  const closePanel=async()=>{adaptive.cancelMapping();clearTimeout(panelTimer);const old=panel;panel=undefined;await old?.close()};
  const modelSession=new AbortController();
  modelSession.signal.addEventListener('abort',()=>discovery?.clear(),{once:true});
  const modelCall=async(action:string,body:Data={},revision?:string)=>JSON.parse((await localVoice(action,Buffer.from(JSON.stringify(body)),revision,modelSession.signal)).toString());
  const shownReminders=new Map<string,string>();
  const shownSuggestions=new Map<string,string>();
  const fileCapability=()=>profile.capabilities?.includes('fileDraft.v1')===true;
  const proposalCapability=()=>profile.capabilities?.includes('adaptiveAssistant.v1')===true;
  const preferenceCapability=()=>profile.capabilities?.includes('preference.v1')===true;
  const privateProjectFor=(id=task?.projectId??projectId):Data|undefined=>
    profile.projects.find((p:Data)=>p.id===id&&p.authority==='local'&&p.available&&!p.detached&&!p.lab);
  const preferenceProject=(id=task?.projectId??projectId)=>preferenceCapability()?privateProjectFor(id):undefined;
  const labProject=(id:string)=>profile.projects.find((p:Data)=>p.id===id&&p.lab);
  const projectLabel=(id:string,name:string)=>profile.projects.some((p:Data)=>p.id!==id&&p.name===name)
    ?name+' · '+id.slice(0,8):name;
  const workLabel=(row:Data)=>row.title+(row.taskNumber?' · Task '+row.taskNumber:'');
  const relay=()=>task&&labProject(task.projectId)?.enabled&&
    ((task.kind==='feature'&&task.reference==='DEV-284')||(task.kind==='incident'&&task.reference==='INC-42'));
  const scripted=()=>relay()&&task?.kind==='feature'&&doc?.blocks.some((b:Data)=>b.type==='retry')&&
    thread?.anchor?.quote==='Retry server errors twice with exponential backoff.';
  const ask=(operation:string,input:Data={},p?:string,signal?:AbortSignal)=>invoke(operation,{contextId:profile.contextId,...input},p,
    signal?AbortSignal.any([modelSession.signal,signal]):modelSession.signal);
  const scoped=(operation:string,input:Data={},signal?:AbortSignal)=>{
    if(!task||!sessionId)throw Error('Choose a task with /open N first.');
    return ask(operation,{workItemId:task.workItemId,taskId:task.taskId,sessionId,...input},task.projectId,signal);
  };
  const adaptiveEnabled=(capability:string)=>profile.capabilities?.includes(capability)===true;
  const observations=studioObservations(scoped,()=>task&&sessionId&&privateProjectFor()?{
    projectId:task.projectId,contextId:profile.contextId,workItemId:task.workItemId,taskId:task.taskId,sessionId,kind:task.kind
  }:undefined,adaptiveEnabled,say,modelSession.signal);
  const adaptiveProject=()=>privateProjectFor()?.id as string|undefined;
  const library=studioLibrary(ask,say,()=>({projectId:adaptiveProject(),scope:privateProjectFor()?.name??'Personal library',
    selected:task?.projectId??projectId,context:profile.contextId,rich,tools:adaptiveEnabled('toolCatalog.v1'),library:adaptiveEnabled('onboarding.v1'),
    target:task&&sessionId&&adaptiveProject()&&adaptiveEnabled('playbooks.v1')?
      {workItemId:task.workItemId,taskId:task.taskId,sessionId,expectedTaskRevision:String(task.taskRevision)}:undefined}));
  const adaptive=studioAdaptive(async(operation,input={},researchProject,signal)=>{
    if(operation==='document.create'&&adaptiveEnabled('adaptiveGoals.v1'))return scoped(operation,input);
    if(!adaptiveEnabled(adaptiveCapability(operation)))throw Error('This profile does not provide that operation.');
    if(operation.startsWith('research.'))return ask(operation,input,researchProject,signal);
    const fields=adaptiveFields[operation].split(' ');
    if(fields.includes('taskId')){
      if(fields.includes('expectedTaskRevision')&&input.expectedTaskRevision===undefined)
        input={...input,expectedTaskRevision:String((await scoped('work.get')).taskRevision)};
      return scoped(operation,input,signal);
    }
    const project=adaptiveProject();
    if(!project)throw Error('Open a project with /projects and /project N first.');
    return ask(operation,input,project,signal);
  },adaptiveProject,adaptiveEnabled,say,async()=>String((await scoped('work.get')).taskRevision),modelCall,
    ()=>task&&sessionId&&privateProjectFor(task.projectId)?JSON.stringify([profile.contextId,task.projectId,task.workItemId,
      task.taskId,sessionId,commandPanel,doc?.documentId]):undefined,
    ()=>task&&sessionId&&privateProjectFor(task.projectId)&&!adaptiveEnabled('centralBoard.v1')?
      {profileId:profile.profileId,projectId:task.projectId,workItemId:task.workItemId,taskId:task.taskId,
       sessionId,taskRevision:String(task.taskRevision)}:undefined);
  const paper=(operation:string,input:Data={})=>{
    if(!doc)throw Error('Open a document with /docs and /doc N.');
    return scoped(operation,{documentId:doc.documentId,...input});
  };
  const chat=(operation:string,input:Data={})=>{
    if(!thread||!doc)throw Error('Choose a discussion with /thread N.');
    return paper(operation,{threadId:thread.threadId,...input});
  };
  const target=()=>({expectedRevision:doc?.revision,expectedThreadRevision:thread?.threadRevision});
  function preferenceNotice(id:string,state:Data){
    const reminder=state.reminder;
    if(!reminder)return;
    const key=reminder.day+'\0'+reminder.reason;
    if(shownReminders.get(id)===key)return;
    shownReminders.set(id,key);
    say(reminder.reason,'·',reminder.count,'work item(s) · /brief');
  }
  async function showPreferenceNotices(project:Data|undefined){
    if(!project)return;
    const state=await ask('preference.list',{},project.id);
    preferenceNotice(project.id,state);
    const suggestion=state.suggestion;
    if(!suggestion)return;
    const key=suggestion.style+'\0'+suggestion.expiresAt;
    if(shownSuggestions.get(project.id)===key)return;
    shownSuggestions.set(project.id,key);
    say('Suggested evidence style',suggestion.style,'· /preferences to review');
  }
  function showPreferences(project:Data,state:Data){
    heading('Personal preferences · '+projectLabel(project.id,project.name));
    say('Saved evidence style',state.style,state.expiresAt?'· until '+expiry(state.expiresAt):'');
    say(state.nextStepLearning?'Next-step suggestions are on. Action order stays on this device for up to 30 days. /preferences next off clears it.':'Next-step suggestions are off. /preferences next on remembers completed action categories in this project for 30 days.');
    say(state.patternLearning?'Private workflow counts are on. Only patterns across three tasks are shown.':'Private workflow counts are off.');
    for(const row of state.patterns??[])say(row.patternId,'·',row.tasks,'distinct tasks');
    say(state.learning?'Learning from explicit evidence choices is on.':'Learning from explicit evidence choices is off.');
    const schedule=state.schedule;
    say(schedule?'Briefing at '+localHour(schedule.hour)+' local time'+
      (schedule.quietStart===schedule.quietEnd?' · no quiet hours':' · quiet hours '+localHour(schedule.quietStart)+'–'+localHour(schedule.quietEnd))+
      (schedule.onCall?' · on-call priority on':''):
      'No briefing scheduled.');
    if(state.reminder)say(state.reminder.reason,'·',state.reminder.count,'work item(s)');
    if(state.suggestion){
      say('Suggested evidence style',state.suggestion.style,'· until '+expiry(state.suggestion.expiresAt));
      say(state.suggestion.reason);
      if(task?.projectId===project.id)say('/preferences keep to save this suggestion for the project.');
      else say('Open a task in this project to save the suggestion.');
      say('/preferences dismiss to dismiss the suggestion.');
    }
  }
  async function preferences(words:string[]){
    const project=preferenceProject();
    if(!project)throw Error('Open a private local project or one of its tasks to manage personal preferences.');
    const [action,value]=words;
    let state=await ask('preference.list',{},project.id);
    const expectedRevision=state.revision;
    if(action==='learn'&&['on','off'].includes(value)&&words.length===2){
      state=await ask('preference.configure',{expectedRevision,learning:value==='on'},project.id);
      if(value==='off')shownSuggestions.delete(project.id);
    }else if(action==='patterns'&&['on','off'].includes(value)&&words.length===2){
      state=await ask('preference.configure',{expectedRevision,patternLearning:value==='on'},project.id);
    }else if(action==='next'&&['on','off'].includes(value)&&words.length===2){
      state=await ask('preference.configure',{expectedRevision,nextStepLearning:value==='on'},project.id);
    }else if(action==='next'&&value==='dismiss'&&words.length===2){
      const hint=checkpoint.nextStepSuggestion;
      if(!task||task.projectId!==project.id||!state.nextStepLearning||hint?.version!==1||hint.sessionId!==sessionId||
         hint.taskRevision!==task.taskRevision||hint.preferenceRevision!==expectedRevision||hint.expiresAt<=Date.now()||!hint.nextStepId)
        throw Error('Refresh the task to review its current next-step suggestion.');
      state=await ask('preference.dismiss',{expectedRevision,nextStepId:hint.nextStepId},project.id);
      delete checkpoint.nextStepSuggestion;
    }else if(action==='schedule'){
      let schedule:null|{hour:number;quietStart:number;quietEnd:number;onCall:boolean}=null;
      if(!(words.length===2&&value==='off')){
        const hours=words.slice(1,4),onCall=words[4];
        if(words.length!==5||hours.some(hour=>!/^\d{1,2}$/.test(hour)||Number(hour)>23)||!['on','off'].includes(onCall))
          throw Error('Use /preferences schedule HOUR QUIET_START QUIET_END on|off, or /preferences schedule off.');
        const [hour,quietStart,quietEnd]=hours.map(Number);
        schedule={hour,quietStart,quietEnd,onCall:onCall==='on'};
      }
      state=await ask('preference.configure',{expectedRevision,schedule},project.id);
      shownReminders.delete(project.id);
    }else if(action==='forget'&&['setting','history','all'].includes(value)&&words.length===2){
      state=await ask('preference.forget',{expectedRevision,what:value},project.id);
      shownSuggestions.delete(project.id);
      if(value==='all')shownReminders.delete(project.id);
    }else if(action==='dismiss'&&words.length===1){
      if(!state.suggestion)throw Error('No preference suggestion is available.');
      state=await ask('preference.dismiss',{expectedRevision},project.id);
      shownSuggestions.delete(project.id);
    }else if(action==='keep'&&words.length<=2){
      const style=value??state.suggestion?.style;
      if(!evidenceStyle(style))throw Error('Use /preferences keep compact or /preferences keep expanded.');
      if(!task||task.projectId!==project.id)throw Error('Open a task in this project before saving its evidence style.');
      state=await scoped('assistant.keep',{expectedRevision,expectedTaskRevision:task.taskRevision,style});
    }else if(action)throw Error('Use /help for the personal preference commands.');
    showPreferences(project,state);
  }
  async function pages(read:(a:Data)=>Promise<Data>,key:string){
    const first=await read({});
    let cursor=first.nextCursor;
    while(cursor){
      const page=await read({cursor});
      first[key].push(...page[key]);cursor=page.nextCursor;
    }
    return first;
  }
  function reset(){
    library.clear();
    void endCommands()?.catch(()=>{});
    lastChart=undefined;
    documentPresentation=undefined;
    commandPanel='checkpoint';
    adaptive.reset();
    catalogVersion=compared=undefined;
    discovery?.clear();discovery=undefined;discoveryVersion='';
    checkpoint={};
    draftLists={};
    sessionChoices=aiDraft=proposalCard=undefined;preparedPlan=false;
    void files?.revokeFolder().catch(()=>{});
    files=journey=undefined;
    draft=policy=doc=edit=thread=inspection=plan=job=preview=undefined;docs=[];threads=[];
  }
  function list(items:Data[],turnId?:string){
    choices=items;turn=turnId;sessionChoices=undefined;
    if(rich){
      for(const [i,t] of items.entries()){
        const status=!t.taskId?'no task':visits.has(key(t))?'resume':t.draftCount?t.draftCount+' draft(s)':'';
        print(' '+String(i+1).padStart(2)+'  '+(t.kind==='incident'?'● ':'· ')+projectLabel(t.projectId,t.projectName)+
          (labProject(t.projectId)?' · lab':'')+' / '+(t.reference||t.kind)+'   '+workLabel(t)+
          (status?'  · '+status:''),t.kind==='incident'?'warn':'normal');
        if(t.reason)print('       '+t.reason,'muted');
      }
      if(items.length)print('/work N opens or resumes  ·  /open N starts a new session','accent');
      else if(profile.projects.length)print('No matching work. Use /projects to start a task or /work for all work.','accent');
      else{
        heading('Start a workspace');
        print('Register a checkout with ./rig add PATH in another terminal, then use /projects here.');
        print('Or type /lab to create the fictional Relay project on this device.','accent');
      }
      return;
    }
    items.forEach((t,i)=>say(String(i+1).padStart(2),t.kind==='incident'?'●':'·',projectLabel(t.projectId,t.projectName)+(labProject(t.projectId)?' · lab':''),'/',t.reference||t.kind,' ',workLabel(t),
      t.reason?' · '+t.reason:t.draftCount?' · '+t.draftCount+' draft(s)':'',t.taskId?'':' · no task'));
    say(items.length?'Use /work N to resume or /open N to start a new session.':'Use /home for all tasks or /projects to create work.');
  }
  async function home(state='all'){
    if(!rich){
      heading('Rig    /    Assistant                                   LOCAL');
      say('Find work by title, project or reference. Use /help to list commands.');
    }
    if(profile.pending?.length)say('Unresolved edits. Check request.status before continuing.',profile.pending.map((m:Data)=>m.requestId).join(', '));
    const page=await pages(a=>ask('inbox.list',{...a,state},projectId),'items');
    if(page.resolutionView)say('Private reconciliation · Use Review holds in the Mac inbox.');
    if(!rich&&state!=='all')say(state==='attention'?'Needs attention':'Unseen changes');
    if(state!=='all'&&!page.items.length){choices=[];turn=undefined;sessionChoices=undefined;say('No matching changes. Use /home to see all work.');return}
    list(page.items);
    if(projectId)await showPreferenceNotices(preferenceProject(projectId));
  }
  const draftScope=(documentId?:string)=>JSON.stringify([key(task!),sessionId,documentId??null]);
  const sessionDrafts=(rows:Data[]=[])=>rows.filter(row=>row.sessionId===sessionId);
  function hasDrafts(kind:DraftKind){
    const target=kind==='checkpoint'?checkpoint:doc;
    const list=draftLists[kind];
    return (list?.scope===draftScope(target?.documentId)?list.rows:sessionDrafts(target?.drafts)).length>0;
  }
  function listedDraft(kind:DraftKind,scope:string,ordinal:string):DraftTarget{
    const list=draftLists[kind];
    const row=list?.scope===scope&&/^[1-9]\d*$/.test(ordinal)?list.rows[Number(ordinal)-1]:undefined;
    if(!row||!list)throw Error('Choose a draft number from /'+kind+'-drafts.');
    return {revision:list.revision,draftId:row.draftId,draftRevision:row.revision,draftBaseRevision:row.baseRevision};
  }
  function showDraftList(kind:DraftKind,scope:string,revision:string,rows:Data[]){
    draftLists[kind]={scope,revision,rows};
    if(!rows.length){say('No '+kind+' drafts in this session.');return}
    const selected=selectedDrafts.get(scope);
    heading(kind==='checkpoint'?'Checkpoint drafts':'Document drafts');
    if(selected&&!rows.some(row=>row.draftId===selected))say('The previously selected draft is no longer available.');
    rows.forEach((row,i)=>say(i+1,row.draftId,'· revision '+row.revision,'· base '+row.baseRevision,
      row.draftId===selected?'· selected':'',row.conflict?'· needs comparison':'',
      kind==='checkpoint'?row.body.nextStep:''));
    say('Use /'+kind+'-drafts N to open a specific draft.');
  }
  function recoverDraft(rows:Data[],scope:string,revision:string,expected?:DraftTarget){
    const wanted=expected?.draftId??selectedDrafts.get(scope);
    const row=wanted?rows.find(candidate=>candidate.draftId===wanted):rows.length===1?rows[0]:undefined;
    if(expected&&(!row||expected.revision!==revision||expected.draftRevision!==row.revision||
        expected.draftBaseRevision!==undefined&&expected.draftBaseRevision!==row.baseRevision))
      throw Error('The draft or saved revision changed. List drafts again before choosing.');
    return row;
  }
  async function refresh(resumed?:Data,selection?:DraftTarget){
    compared=undefined;
    const next=resumed?.checkpoint??await scoped('work.get');
    const scope=draftScope(),available=sessionDrafts(next.drafts);
    const recovered=recoverDraft(available,scope,next.checkpointRevision,selection);
    const drafts=(resumed?.flows??await scoped('flow.list')).drafts as Data[];
    checkpoint=next;
    task={...task,taskRevision:checkpoint.taskRevision};
    draft=recovered;
    delete draftLists.checkpoint;
    if(draft)selectedDrafts.set(scope,draft.draftId);
    policy=drafts.find(d=>d.sessionId===sessionId&&!d.stale);
    if(!rich)heading(task!.projectName+'    /    '+(task!.reference??task!.kind)+'    /    '+workLabel(task!));
    const current=checkpoint.checkpoint;
    if(rich)print(current.objective===task!.title?'Checkpoint '+checkpoint.checkpointRevision+'  ·  '+task!.kind:current.objective,'muted');
    else say('Checkpoint',checkpoint.checkpointRevision,' · ',current.objective);
    if(checkpoint.contextSummary)for(const line of checkpoint.contextSummary.split('\n'))say(line);
    if(checkpoint.unreviewed)say('New checkpoint, assignment or evidence updates · /reviewed to mark seen');
    if(current.nextStep&&!rich)say('Next',current.nextStep);
    if(current.blocker)say('Blocked by',current.blocker);
    if(current.failedApproaches)say('Tried',current.failedApproaches);
    if(current.unresolved)say('Unresolved',current.unresolved);
    if(draft){
      say('Draft',draft.revision,rich?'':draft.body.nextStep,draft.conflict?'· Run /compare to review newer checkpoint':'');
      for(const key of draft.changes)if(key!=='nextStep')say('·',key,draft.body[key]||'(cleared)');
    }
    if(available.length&&!draft)showDraftList('checkpoint',scope,checkpoint.checkpointRevision,available);
    else if(available.length>1)say('Use /checkpoint-drafts to choose among drafts in this session.');
    if(checkpoint.nextStepSuggestion){
      const hint=checkpoint.nextStepSuggestion;
      if(hint.version===1&&hint.expiresAt>Date.now()&&hint.taskRevision===checkpoint.taskRevision&&hint.sessionId===sessionId)
        say('Private suggestion',hint.suggestion,hint.reason,'· /preferences next dismiss');
    }
    if(checkpoint.evidenceSuggestion){
      const hint=checkpoint.evidenceSuggestion;
      if(hint.expiresAt>Date.now()&&hint.taskRevision===checkpoint.taskRevision)say('Private suggestion',hint.suggestion,hint.reason);
    }
    if(checkpoint.incoming){
      const match=checkpoint.incoming.sessionId===sessionId;
      say('Prepared for review ·',checkpoint.incoming.summary);
      const history=checkpoint.incoming.providerHistory;
      if(match&&checkpoint.incoming.investigation){
        say('Private incident review ·',checkpoint.incoming.investigation.summary);
        say('Use /incident for changes and next checks, or /incident timeline for the evidence.');
      }
      if(match&&history?.assessment){
        say('Latest provider assessment',history.assessment.summary);
        if(history.assessment.telemetry?.trends?.length)say('Reported trends · /signals   /signals latency 60');
        for(const item of history.assessment.telemetry?.timeline??[])say(item.at,'·',item.kind,'·',item.freshness,'·',item.summary);
        say('Handoff',history.assessment.handoff);
        for(const gap of history.assessment.gaps)say('Still unknown',gap);
      }
      if(history?.observations?.length){
        say('Provider reports ·',history.total,'total · latest receipts first · provider time may be out of order');
        for(const row of history.observations)say(row.transition,'·',row.reportedAt);
      }
      say(match?'/journey to review evidence':'Use /drafts and then /resume N to open the original intake session.');
    }
    if(policy)say(policy.kind==='incident'?'Unsent update':'Retry policy',policy.payload.text??
      (rich?policy.payload.mode+' · '+policy.payload.delay+'s initial delay':JSON.stringify(policy.payload)));
    if(checkpoint.drafts.length||drafts.length)say(rich?'/drafts  Sessions   /resume N  Recover':'Use /drafts to list earlier sessions and /resume N to recover one.');
    if(!rich)say(relay()?(task!.kind==='incident'?'Relay lab · /read   /update   /message TEXT   /home':'Relay lab · /read   /try exponential 2   /design   /docs   /home'):'/note TEXT   /save   /blank TITLE   /docs   /home');
  }
  const scopeFor=(t:Data)=>({workItemId:t.workItemId,taskId:t.taskId});
  let pairing:{visible:()=>boolean;redrawAt:number}|undefined;
  function dismissPairing(){
    if(pairing){pairing=undefined;lines.length=0}
  }
  async function showPairing(){
    if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error('Use /pairing in a private interactive terminal.');
    const project=privateProjectFor(),selected=task,sid=sessionId,account=profile;
    if(!project||!adaptiveEnabled('connectionReference.v1')||!!selected!==!!sid)
      throw Error('Select a private local project with /projects and /project N first.');
    const p=id(project.id),profileId=id(account.profileId),context=account.contextId;
    const session=selected?{workItemId:id(selected.workItemId),taskId:id(selected.taskId),sessionId:id(sid)}:undefined;
    const current=()=>!modelSession.signal.aborted&&profile===account&&profile.contextId===context&&
      privateProjectFor()===project&&task===selected&&sessionId===sid&&adaptiveEnabled('connectionReference.v1');
    const changed=()=>Error('Pairing details changed or expired. Refresh /projects and review /context-map.');
    const map=await ask('context.list',{},p);
    if(!current()||!Number.isSafeInteger(map.generation)||map.generation<0||!Array.isArray(map.sources))throw changed();
    const start=Date.now(),clock=performance.now();
    const reference=await ask('context.pairing',{generation:map.generation,...session},p);
    only(reference,'version profileId projectId checkoutGeneration generation validForMs sources journey');
    const {checkoutGeneration,generation,validForMs,sources,journey}=reference;
    if(reference.version!==1||reference.profileId!==profileId||reference.projectId!==p||
       revisionText(checkoutGeneration)!==project.checkoutGeneration||generation!==map.generation||
       !Number.isInteger(validForMs)||validForMs<1||validForMs>60000||
       !Array.isArray(sources)||sources.length>map.sources.length)throw changed();
    const rows=['profileId '+profileId,'projectId '+p,'checkoutGeneration '+checkoutGeneration,'generation '+generation];
    if(session){
      only(journey,'projectId workItemId taskId sessionId');
      if(journey.projectId!==p||Object.entries(session).some(([key,value])=>journey[key]!==value))throw changed();
      for(const [key,value] of Object.entries(session))rows.push(key+' '+value);
    }else if(journey!==undefined)throw changed();
    const seen=new Set<string>();
    for(const row of sources){
      only(row,'kind sourceId checkoutInstance');
      const sourceId=id(row.sourceId),index=map.sources.findIndex((s:Data)=>s.id===sourceId);
      const source=map.sources[index],repo=row.kind==='repo';
      if(seen.has(sourceId)||index<0||map.sources.findLastIndex((s:Data)=>s.id===sourceId)!==index||
         (!repo&&row.kind!=='service')||source.kind!==row.kind||
         (repo?typeof row.checkoutInstance!=='string'||!/^[a-f0-9]{64}$/.test(row.checkoutInstance)||
           source.checkout?.instance!==row.checkoutInstance:row.checkoutInstance!==undefined))throw changed();
      seen.add(sourceId);
      rows.push('/context-map '+(index+1)+' · '+row.kind,'sourceId '+sourceId);
      if(repo)rows.push('checkoutInstance '+row.checkoutInstance);
    }
    const expires=start+validForMs;
    const visible=()=>current()&&Date.now()>=start&&Date.now()<expires&&performance.now()-clock<validForMs;
    if(!visible())throw changed();
    pairing={visible,redrawAt:clock+validForMs};
    say('Private setup · Keep these IDs on this device. Terminal scrollback may retain them.');
    say('Snapshot valid until',new Date(expires).toISOString(),'· Run /pairing again after changes.');
    for(const row of rows)say(row);
    if(!sources.length)say('No eligible repository or service sources.');
  }
  async function choose(t:Data){
    if(!t?.taskId)throw Error('Choose an available task number.');
    if(!turn)return t;
    const selected=await ask('assistant.select',{...scopeFor(t),turnId:turn},t.projectId);
    turn=undefined;
    return selected;
  }
  async function open(t:Data,sid?:string,restorePosition=false,intake?:Data){
    if(intake&&(!sid||intake.incoming?.sessionId!==sid))throw Error('List assignments again to verify the original intake.');
    const s=await ask(sid?'session.resume':'session.open',{...scopeFor(t),sessionId:sid},t.projectId);
    if(intake&&(s.sessionId!==sid||s.checkpoint?.incoming?.sessionId!==sid||
        s.checkpoint.taskId!==t.taskId||s.checkpoint.workItemId!==t.workItemId||
        s.taskRevision!==intake.taskRevision||s.checkpointRevision!==intake.checkpointRevision))
      throw Error('The assignment changed. List assignments again.');
    reset();turn=undefined;task=t;sessionId=s.sessionId;
    task={...t,taskRevision:s.taskRevision};
    visits.set(key(t),s.sessionId);
    if(s.listing)docs=s.listing.documents;
    try{await refresh(sid?s:undefined)}
    catch(e){reset();task=undefined;sessionId=undefined;throw e}
    const position=restorePosition&&positions.get(s.sessionId);
    if(position){
      await showDoc(position.documentId);
      const previous=threads.find(t=>t.threadId===position.threadId);
      if(previous)await showThread(previous);
    }
  }
  function listSessions(t:Data,work:Data,flows:Data[]=[],selectProject=false){
    const sessions=work.sessions as Data[];
    sessionChoices={task:t,sessions,selectProject};
    heading('Sessions · '+projectLabel(t.projectId,t.projectName)+' / '+workLabel(t));
    sessions.forEach((s,i)=>{
      const drafts=work.drafts.filter((entry:Data)=>entry.sessionId===s.sessionId);
      const proposals=flows.filter(entry=>entry.sessionId===s.sessionId);
      say(i+1,new Date(s.opened).toISOString(),s.sessionId.slice(0,8),s.sessionId===sessionId?'· current':'',
        s.sessionId===work.incoming?.sessionId?'· original intake':'',s.hasDraft?'· saved draft':'',
        drafts.length>1?'· '+drafts.length+' checkpoint drafts':drafts[0]?.body.nextStep,
        ...proposals.map(entry=>entry.stale?'Stale proposal':entry.payload.text??JSON.stringify(entry.payload)));
    });
    say(sessions.length?'Use /resume N to recover the chosen session.':'No saved sessions. Choose /open N to start one.');
  }
  async function showDoc(documentId:string,expected?:Data){
    const next=await scoped('document.get',{documentId});
    if(expected&&expected.revision!==next.revision)throw Error('Document changed. Reopen it.');
    const scope=draftScope(documentId),available=sessionDrafts(next.drafts);
    const row=recoverDraft(available,scope,next.revision,expected?.draftId?expected as DraftTarget:undefined);
    const recovered=row?await scoped('document.getDraft',{documentId,draftId:row.draftId}):undefined;
    if(row&&(recovered?.draftId!==row.draftId||recovered?.revision!==row.revision||recovered?.baseRevision!==row.baseRevision))
      throw Error('The private document draft changed. List drafts again before choosing.');
    const listed=(await pages(a=>scoped('thread.list',{documentId,...a}),'threads')).threads;
    commandPanel='documents';
    positions.set(sessionId!,{documentId});
    doc=next;threads=listed;thread=inspection=aiDraft=undefined;
    edit=recovered;
    delete draftLists.document;
    if(edit)selectedDrafts.set(scope,edit.draftId);
    heading(next.title+'    /    v'+next.revision);
    next.summaries.forEach((s:string,i:number)=>say(String(i+1).padStart(2),s));
    if(next.drafts.length)say('Unpublished body drafts',next.drafts.length,'· recover the original session with /resume N.');
    if(edit) say('Session draft',edit.revision,'·',edit.blocks.map((b:Data)=>b.text??b.type).join('  /  '));
    if(available.length&&!edit)showDraftList('document',scope,next.revision,available);
    else if(available.length>1)say('Use /document-drafts to choose among drafts in this session.');
    threads.forEach((t,i)=>say('Discussion',i+1,t.status,t.attachment,t.anchor.quote??'Block comment'));
    say('/comment BLOCK MESSAGE   /thread N   /suggest   /history');
    documentPresentation='editor';
  }
  async function showThread(t:Data,expected?:Data){
    if(!t)throw Error('Choose an available discussion.');
    thread=await pages(a=>paper('thread.get',{threadId:t.threadId,...a}),'messages');inspection=aiDraft=undefined;
    if(expected&&thread.threadRevision!==expected.threadRevision){
      thread=undefined;
      throw Error('Discussion changed. Reopen the document.');
    }
    positions.set(sessionId!,{documentId:doc!.documentId,threadId:t.threadId});
    heading('Discussion    /    '+thread.status+'    /    '+thread.attachment+'    /    v'+thread.threadRevision);
    say(thread.anchor.quote??'Block comment');
    for(const m of thread.messages)say('›',m.message);
    if(thread.pendingSuggestionId)say('A suggestion awaits review. Use /inspect.');
    documentPresentation='thread';
  }
  async function inspect(suggestionId:string,expected?:Data){
    inspection=await chat('suggestion.get',{suggestionId});
    if(expected&&(!inspection.inspectionToken||inspection.revision!==expected.revision||
        inspection.threadRevision!==expected.threadRevision||inspection.suggestionRevision!==expected.suggestionRevision)){
      inspection=undefined;
      throw Error('The suggestion changed. Inspect the current wording.');
    }
    say('−',inspection.before);say('+',inspection.after);say(inspection.rationale);
    say(inspection.inspectionToken?'Review before /accept or /reject.':inspection.state);
    documentPresentation=inspection.inspectionToken?'comparison':'document';
  }
  async function saveFlow(kind:string,payload:Data,confirmation?:Data){
    const previous=confirmation?undefined:policy;
    const response=await scoped('flow.saveDraft',{kind,payload,draftId:previous?.draftId??randomUUID(),
      expectedRevision:previous?.revision??'0',expectedTaskRevision:task!.taskRevision,...confirmation});
    policy={...response,payload,kind};preview=undefined;
    return response;
  }
  async function checkRetry(){
    if(policy?.kind!=='retry')throw Error('Run /read then /try exponential 2 to start a private retry policy.');
    const s=await scoped('flow.simulate',{draftId:policy.draftId,draftRevision:policy.revision});
    if(!rich){say(s.summary);say(s.proposal);return}
    heading('Proposed timing change  ·  private simulation');
    for(const row of s.proposal.split('\n'))print('  '+row,row.startsWith('//')?'muted':'good');
    heading('Retry plan  ·  '+policy.payload.mode+'  ·  '+policy.payload.delay+'s initial delay');
    print(s.attempts.map((a:Data)=>a.wait?'── '+a.wait+'s ─→ '+a.status:a.status).join(' ')+'   '+s.total+'s / '+s.budget+'s','warn');
    const check=(ok:boolean,text:string)=>print((ok?'✓ PASS  ':'× FAIL  ')+text,ok?'good':'bad');
    check(s.total<=s.budget&&s.recovered.at(-1)===200,'Recover within '+s.budget+' seconds  ·  '+s.recovered.join(' → '));
    check(s.stop.length===1,'Skip client errors  ·  '+s.stop.join(' → '));
    check(s.cap.length===3,'Stop after three attempts  ·  '+s.cap.join(' → '));
    print('Duplicate prevention unverified. No repository changes.','muted');
    print('❯ /check   '+s.summary,'accent');
  }
  let commandStream:string|undefined,unsavedProposal=false,dismissChoices=false;
  let commandReview:{id:string;until:number}|undefined;
  // An intervening terminal command invalidates the prior screen's choices.
  // Clear them before the next /do, even after returning to the same view.
  // Ending the stream here would discard an unsaved draft on /focus or Esc.
  function abandonSelection(){
    commandReview=undefined;
    dismissChoices=!!commandStream;
  }
  function endCommands(cleared=false){
    const stream=commandStream;
    commandStream=commandReview=undefined;
    unsavedProposal=dismissChoices=false;
    // Cleanup must still be possible after cancelling foreground work on quit.
    if(stream&&!cleared)return invoke('assistant.endDrive',{contextId:profile.contextId,stream},undefined,
      modelSession.signal.aborted?AbortSignal.timeout(1000):undefined);
  }
  let commandPanel='checkpoint',lastChart:Data|undefined;
  function terminalPanels(){
    return ['checkpoint',...(task?.kind==='incident'&&(relay()||privateProjectFor()&&checkpoint.incoming?.sessionId===sessionId)?['signals']:[]),'documents',...(fileCapability()?['files']:[]),
      'activity',...(fileCapability()?['sources']:[]),...(proposalCapability()?['plan']:[])];
  }
  function leaveDocument(){
    doc=edit=thread=inspection=aiDraft=undefined;threads=[];
    documentPresentation=undefined;
    if(sessionId)positions.delete(sessionId);
  }
  function hideScreenOutput(){
    documentPresentation=undefined;
    lastChart=undefined;
    compared=undefined;
    files?.hideObservation();
  }
  async function privateCommand(text:string){
    if(!text)throw Error('Use /do help for available private commands.');
    const p=task?.projectId??projectId;
    commandStream??=randomUUID();
    const view:Data={stream:commandStream,panel:doc?'documents':commandPanel,workspace:!!p};
    if(task&&sessionId)view.focus={...scopeFor(task),sessionId};
    if(view.panel==='files'&&view.focus)view.screen=files?.observation();
    if(doc&&documentPresentation&&view.focus){
      const editor=documentPresentation==='editor',draftVisible=editor||documentPresentation==='draft';
      const visibleThread=['thread','comparison'].includes(documentPresentation)?thread:undefined;
      const comparison=documentPresentation==='comparison'&&visibleThread&&inspection?.inspectionToken&&
        inspection.threadId===visibleThread.threadId&&inspection.documentId===doc.documentId&&inspection.revision===doc.revision?inspection:undefined;
      view.screen={version:1,surface:'document',focus:comparison?'comparison':visibleThread?'thread':editor?'editor':'workspace',
        ...(comparison?{suggestion:{id:comparison.suggestionId,revision:comparison.suggestionRevision}}:{}),
        controls:[...(editor?['documentEditor','threads']:[]),...(visibleThread?['threadDetail']:[]),...(comparison?['suggestionDiff']:[])],
        document:{id:doc.documentId,revision:doc.revision,...(draftVisible&&edit?{draftId:edit.draftId,draftRevision:edit.revision}:{})},
        ...(visibleThread?{thread:{id:visibleThread.threadId,revision:comparison?.threadRevision??visibleThread.threadRevision}}:{})};
    }
    if(view.focus){
      const panels=terminalPanels();
      view.screen={version:1,surface:'task',focus:'workspace',...view.screen,client:'studio',panels,focused,
        controls:[...new Set([...panels.filter(name=>name!=='plan'),...(view.screen?.controls??[]),
          ...(view.panel==='signals'&&lastChart?['incidentChart']:[])])],
        ...(view.panel==='signals'&&lastChart?{chart:lastChart}:{})};
    }
    if(dismissChoices){
      const cleared=await ask('assistant.command',{...view,text:'dismiss private command choices'},p);
      unsavedProposal=cleared.unsavedProposal===true;
      dismissChoices=false;
    }
    const prior=commandReview,started=performance.now();
    let answer=await ask('assistant.command',{...view,text},p);
    if(requestedPanel(text)&&!panelDenial(answer)&&!verifiedPanel(answer,text)){
      commandReview=undefined;
      throw Error('The panel command was not recognized. Refresh and ask again.');
    }
    unsavedProposal=answer.unsavedProposal===true;
    if(answer.permit){
      const {version,proposalId,phase,automaticRetry,remainingMs}=answer.action??{};
      if(!prior||version!==1||prior.id!==proposalId||phase!=='permitted'||automaticRetry!==false||
        !Number.isSafeInteger(remainingMs)||remainingMs<=0||remainingMs>5000||
        performance.now()>=Math.min(prior.until,started+remainingMs)){
        abandonSelection();
        throw Error('Private review changed or expired. Review the action again.');
      }
      commandReview=undefined;
      answer=await ask('assistant.commandConfirm',{...view,permit:answer.permit},p);
      if(!answer.recovered)unsavedProposal=answer.unsavedProposal===true;
    }
    commandReview=undefined;
    if(answer.review){
      const {version,phase,proposalId,remainingMs,automaticRetry}=answer.action??{};
      if(version!==1||phase!=='proposed'||typeof proposalId!=='string'||!proposalId||automaticRetry!==false||
        !Number.isSafeInteger(remainingMs)||remainingMs<=0||remainingMs>300000||performance.now()>=started+remainingMs)
        throw Error('Private review unavailable or expired. Review the action again.');
      commandReview={id:proposalId,until:started+remainingMs};
    }
    // Only a pending review retains its originating screen for the next
    // command. An ordinary response replaces the terminal's previous output.
    if(!answer.review){
      hideScreenOutput();
      if(answer.tab==='documents'&&doc)documentPresentation='document';
    }
    if(answer.recovered){say('Previous action recorded. Refresh before continuing.');return}
    say(answer.summary);
    if(answer.detail&&answer.detail!==answer.summary)for(const line of answer.detail.split('\n'))say(line);
    if(answer.review)say('Review only. Use /do',answer.review,'or /do dismiss review. Other commands outside /do close this review.');
    if(answer.display?.kind==='adaptive'){
      const page=verifiedPanel(answer,text);
      if(!page||prior)throw Error('Finish the current review and request the panel again.');
      const knowledge=page==='knowledge'||page==='discovery';
      const settings=settingsSection(page);
      if(unsavedProposal||doc||aiDraft||p&&!privateProjectFor(p)||
         !knowledge&&settings===undefined&&(page!=='research'&&!p||!['research','context'].includes(page)&&!view.focus))
        throw Error('Return to a private workspace before opening this panel.');
      // Revalidate the same project before changing the terminal view.
      if(p){
        const project=privateProjectFor(p)!,current=await ask('project.get',{},p);
        if(!current.available||current.detached||current.lab||current.authority!=='local'||
          ['id','localRevision','grantRevision','checkoutGeneration'].some(key=>project[key]!==current[key]))
          throw Error('Project changed. Refresh before opening the panel.');
      }
      if(view.focus){
        const current=await scoped('work.get');
        if(current.taskRevision!==task?.taskRevision||current.taskId!==view.focus.taskId||
           current.workItemId!==view.focus.workItemId||!current.sessions?.some((row:Data)=>row.sessionId===view.focus.sessionId))
          throw Error('The task or session changed. Refresh before opening the panel.');
      }
      await endCommands();
      if(settings!==undefined){
        say('Use /settings in a private interactive terminal to open Settings.'+
          (settings?' Select '+panelLabel(page)+' in the settings sidebar.':'')+' No settings changed.');
        return;
      }
      if(page==='teaching'||page==='siteJourney'){
        say('Use “Open '+panelLabel(page)+'” in Rig for Mac from a private task. No site was opened.');
        return;
      }
      if(page==='journey')return command('/journey');
      if(knowledge){
        if(!adaptiveEnabled(page==='knowledge'?'onboarding.v1':'toolCatalog.v1'))throw Error('Private panel unavailable in this profile.');
        if(page==='knowledge')say('Use /library to list private sources or /onboard TOPIC for a cited brief. /onboard add TITLE | TEXT previews a private note.');
        else say('Use /tools to list saved tools, /tools TOPIC to rank them, or /tools scan rig to review configured connections. No scan or inspection started.');
        return;
      }
      if(page==='research'){
        if(!adaptiveEnabled('research.v1'))throw Error('Private Research is unavailable.');
        say('Private Research · /research QUESTION searches private projects. Use /research project QUESTION for the selected project.');
        say('Use /research follow QUESTION to continue. /research stop clears the turn.');
        return;
      }
      if(page==='context')return command('/context-map');
      if(page==='goals')return command('/goals');
      if(page==='playbooks')return command('/playbooks');
      if(page==='delivery')return command('/deliveries');
      return command('/adaptive skill.list');
    }
    if(answer.selectProject){
      await endCommands();
      profile=await invoke('project.list');
      const index=profile.projects.findIndex((r:Data)=>r.id===answer.selectProject);
      if(index<0)throw Error('Project no longer available.');
      return command('/project '+(index+1));
    }
    if(answer.selectTask){
      const selected=answer.selectTask;
      const {items}=await pages(a=>ask('inbox.list',{...a,state:'all'},selected.projectId),'items');
      const found=items.find((r:Data)=>r.taskId===selected.taskId&&r.workItemId===selected.workItemId&&r.projectId===selected.projectId);
      if(!found)throw Error('Task no longer available.');
      const work=await ask('work.get',scopeFor(found),found.projectId);
      if(selected.sessionId!==undefined){
        const sid=selected.sessionId,known=privateProjectFor(found.projectId);
        if(!known||typeof sid!=='string'||!sid||work.incoming?.sessionId!==sid||
            !work.sessions.some((row:Data)=>row.sessionId===sid))
          throw Error('The original intake session changed. List assignments again.');
        const fresh=await ask('project.get',{},found.projectId);
        if(!fresh.available||fresh.detached||fresh.lab||fresh.authority!=='local'||
            ['id','checkoutGeneration','localRevision'].some(field=>known[field]!==fresh[field]))
          throw Error('Project access changed. Refresh your projects.');
        await open(found,sid,false,work);
        projectId=found.projectId;
        return;
      }
      if(work.sessions.length>1&&!visits.has(key(found)))return listSessions(found,work,[],true);
      await open(found,visits.get(key(found))??work.sessions[0]?.sessionId,true);
      projectId=found.projectId;
      return;
    }
    if(typeof answer.focusMode==='boolean')return command(answer.focusMode?'/focus on':'/focus off');
    if(answer.home)return command('/home');
    if(answer.refresh&&task)await refresh();
    const target=answer.display;
    if(target?.kind==='closeDocument')return command('/task');
    if(answer.tab&&target)commandPanel=answer.tab;
    if(target?.documentId){
      await showDoc(target.documentId,target);
      if(target.threadId){
        const found=threads.find(t=>t.threadId===target.threadId);
        if(!found||found.threadRevision!==target.threadRevision||
           target.suggestionId&&found.pendingSuggestionId!==target.suggestionId)throw Error('Discussion changed. Reopen the document.');
        await showThread(found,target);
        if(target.suggestionId)await inspect(target.suggestionId,target);
      }
      return;
    }
    if(target?.fileId){
      files??=studioFiles(scoped,async()=>String((await scoped('work.get')).taskRevision),say,modelCall,
        ()=>task&&sessionId&&privateProjectFor(task.projectId)?draftScope():undefined);
      doc=edit=thread=inspection=aiDraft=undefined;threads=[];
      positions.delete(sessionId!);
      await files.open(target.fileId,target);
      return;
    }
    if(answer.workspace&&answer.tab)return command('/go '+(answer.tab==='overview'?'checkpoint':answer.tab));
    if(answer.workspace)return command(task?'/task':'/work');
  }
  async function command(line:string,manual=false):Promise<void>{
    const [cmd,...words]=line.split(/\s+/),arg=line.slice(cmd.length).trim(),n=Number(words[0])-1,rest=words.slice(1).join(' ');
    if(!line)return;
    // The file model handler consumes and revalidates each review, including
    // critique and correction. Unrelated commands abandon the pending review.
    if(!isFileCommand(cmd)||!cmd.startsWith('/file-model'))files?.cancelModel();
    if(!isAdaptiveCommand(cmd))adaptive.cancelResearchReview();
    if(cmd!=='/draft-ai')rewriteConsent=undefined;
    if(cmd!=='/onboard'&&cmd!=='/tools'&&cmd!=='/library')library.clear();
    if(cmd==='/stop'&&!arg){
      await endCommands();
      say('Private commands ended. Unsaved command proposals were discarded. Saved work is unchanged.');
      return;
    }
    // These commands change the private drive's scope or replace its context.
    // In particular /save advances the checkpoint head. Lists and same-task
    // navigation stay available while a file or document proposal is open.
    if(unsavedProposal&&(['/home','/review','/attention','/unseen','/project','/projects','/related','/new','/open','/resume','/save'].includes(cmd)||
      cmd==='/work'&&arg||/^\d+$/.test(cmd))){
      sessionChoices=undefined;
      say('Finish your unsaved private proposal first. Use /do where did we leave off, then /do save document draft or /do save file draft for review. Use /stop to discard unsaved command proposals.');
      return;
    }
    if(cmd==='/help'||cmd==='?'){
      if(adaptiveProject()&&['playbooks.v1','adaptiveGoals.v1','projectContext.v1','research.v1','skills.v1','delivery.v1'].some(adaptiveEnabled))
        adaptiveHelp.forEach(s=>say(s));
      else if(adaptiveEnabled('research.v1'))say('Research     /research QUESTION   /research follow QUESTION   /research sources [FILTER]   /adaptive');
      if(adaptiveEnabled('incidentUpdates.v1'))say('Project      /updates   Unread incidents and their sources');
      if(adaptiveEnabled('connectionReference.v1'))say('Setup        /pairing   Show private setup IDs in this terminal');
      if(['deliveryReadback.v1','deliveryBranchReadback.v1','deliveryActionsReadback.v1','incidentPager.v1','incidentLogs.v1','incidentMetrics.v1'].some(key=>adaptiveEnabled(key)))observationHelp.forEach(s=>say(s));
      help.forEach(s=>say(s));
      if(task?.kind==='incident')say('Incident     /message TEXT   (private, unsent)');
      if(relay()){
        say('Lab reads    /read   /catalog   /find WORDS   /who EMAIL_OR_USERNAME   /plan   /start   /progress   /cancel');
        say('Lab ranking  /rank QUERY   /rate CAPABILITY yes|no   /sources work|media CASE');
        say(task!.kind==='incident'?'Lab update   /update   /confirm':'Retry lab    /try exponential 2   /delay 4   /strategy fixed   /check   /design   /confirm');
        if(scripted())say('Lab wording  /suggest   (scripted retry explanation)');
      }
      if(doc)say('Figure       /add-figure fixed 2 10   /figure N exponential 2   /draft-view');
      if(fileCapability())fileHelp.forEach(line=>say(line));
      if(proposalCapability()){
        say('Proposal     /proposal-files   /prepare feature|design|review|incident [transport] [fileIds]');
        say('Services     /prepare incident mixed services=relay   (or services=media, services=work)');
        say('Read         /start   /progress   /cancel   /proposal [compact|expanded]   /save-proposal');
      }
      if(preferenceCapability()){
        say('Preferences  /preferences   /preferences learn on|off   /preferences patterns on|off   /preferences keep [compact|expanded]');
        say('Next steps   /preferences next on|off|dismiss   · Remember action order privately for 30 days. Off clears history.');
        say('Briefings    /preferences schedule HOUR QUIET_START QUIET_END on|off   /preferences schedule off');
        say('Review       /preferences dismiss   /preferences forget setting|history|all');
      }
      return;
    }
    if(cmd==='/pairing'){
      if(!manual||arg)throw Error('Type /pairing by itself in a private terminal.');
      return showPairing();
    }
    if(cmd==='/observe')return observations.command(arg);
    if(isAdaptiveCommand(cmd))return adaptive.command(cmd,arg);
    if(cmd==='/sync-status'){
      if(!adaptiveEnabled('serviceRecovery.v1'))throw Error('A connected team profile is required.');
      const view=await ask('sync.status',diagnosticInput(arg));
      say([view.heading,...view.lines].join('\n'));
      return;
    }
    if(cmd==='/settings'||cmd==='/team'){
      const central=profile.capabilities.includes('centralBoard.v1');
      if(cmd==='/team'&&!central)throw Error('A central profile is required.');
      if(!process.stdout.isTTY)throw Error('Use a private interactive terminal for this link.');
      await closePanel();
      const {startWeb}=await import('../scripts/web.ts');
      panel=await startWeb({central,voice:false,port:0,settingsOnly:cmd==='/settings',stop:closePanel});
      panelTimer=setTimeout(()=>void closePanel(),600000).unref();
      say('Private link valid for ten minutes. Do not share. Use /close-panel to end access.');
      say(cmd==='/team'?panel.link.replace('/#key=','/team.html#key='):panel.link);
      return;
    }
    if(cmd==='/close-panel'){await closePanel();say('Private panel closed.');return}
    if(['/models','/model','/assist'].includes(cmd)){
      const status=await modelCall('status');
      if(cmd==='/models'){
        say(status.description);
        for(const role of ['chat','code','speak','transcribe','image','video','control','embed'])say(role,status[role]?'ready':'off');
        return;
      }
      if(!arg)throw Error('Enter a message. Only this text goes to the configured provider.');
      const r=cmd==='/model'?await modelCall('ask',{text:arg,history:[],context:''},status.revision):
        await modelCall('assist',{text:arg,revision:status.revision});
      if(r.usedFallback===true)say('Fallback assignment ·',r.model);
      if(r.action==='navigate')say('Proposed navigation. Use /go',r.target,'to confirm for the current task.');
      else if(r.text)say(r.text);
      else say('Settings proposal',JSON.stringify(r),'· Review and save in /settings.');
      return;
    }
    if(cmd==='/go'){
      const panel=arg==='investigate'?'plan':arg;
      if(!task||!terminalPanels().includes(panel))throw Error('Choose an available Studio destination for this task.');
      if(panel==='activity'){
        const current=await scoped('work.get');
        const drafts=(await scoped('flow.list')).drafts;
        const papers=(await pages(a=>scoped('document.list',a),'documents')).documents;
        leaveDocument();commandPanel=panel;
        heading('Activity · '+task.title);
        say('Checkpoint',current.checkpointRevision,'·',current.sessions.length,'sessions ·',drafts.length,'workflow drafts');
        for(const d of papers)say('Document',d.title,'v'+d.revision);
        return;
      }
      if(panel==='sources'){
        const {files:items}=await scoped('file.list');
        leaveDocument();commandPanel=panel;
        heading('Source snapshots · '+task.title);
        for(const source of items)say(source.name,source.kind,'v'+source.revision,source.conflict?' · conflict':'');
        if(!items.length)say('No saved source snapshots.');
        return;
      }
      const destination=new Map([['documents','/docs'],['files','/files'],['checkpoint','/task'],['signals',relay()?'/read':'/signals'],['plan','/journey']]).get(panel);
      if(!destination)throw Error('Choose a Studio destination.');
      await command(destination);
      if(panel!=='files')leaveDocument();
      commandPanel=panel;
      return;
    }
    if(cmd==='/preferences')return preferences(words);
    if(cmd==='/do')return privateCommand(arg);
    if(cmd==='/capabilities'){
      const {actions,scope}=await ask('assistant.capabilities');
      say(scope);
      for(const row of actions.filter((r:Data)=>!arg||r.operation.startsWith(arg+'.')))
        say(row.operation,'·',row.assistant,'·',row.effect,'·',row.recovery);
      return;
    }
    if(cmd==='/voice'){
      heading('Voice in the browser');
      say('If this profile already has a daemon running, save your work and stop it first.');
      say('From the Rig folder, run ./rig start --voice');
      say('Follow setup in the terminal, then allow microphone access in the browser when prompted.');
      return;
    }
    if(cmd==='/clear'){
      await adaptive.clear();
      discovery?.clear();discoveryVersion='';
      choices=[];turn=preview=plan=job=inspection=undefined;
      aiDraft=sessionChoices=proposalCard=undefined;preparedPlan=false;
      await ask('assistant.clear');endCommands(true);
      say('Assistant cleared. Saved work is unchanged.');return;
    }
    if(['/home','/review','/attention','/unseen'].includes(cmd)){
      reset();task=undefined;sessionId=undefined;
      if(cmd==='/home')projectId=undefined;
      focused=false;
      screenTitle=cmd==='/home'?'Your work':cmd==='/unseen'?'Unseen changes':'Needs attention';
      return home(cmd==='/home'?'all':cmd==='/unseen'?'unreviewed':'attention');
    }
    if(cmd==='/project'){
      const project=profile.projects[n];
      if(!project||!/^\d+$/.test(arg))throw Error('Choose a project number from /projects.');
      reset();task=undefined;sessionId=undefined;focused=false;projectId=project.id;
      screenTitle='Project workspace';
      heading(projectLabel(project.id,project.name));
      const {items}=await pages(a=>ask('inbox.list',{...a,state:'all'},project.id),'items');
      list(items);
      say('Use /build, /page, /doc or /review to filter this project.');
      await showPreferenceNotices(preferenceProject(project.id));
      return;
    }
    if(cmd==='/focus'){
      if(!task||arg&&!['on','off'].includes(arg))throw Error('Open a task, then use /focus [on|off].');
      focused=arg?arg==='on':!focused;
      if(!rich)say(focused?'Focus on':'Focus off',task.title);
      return;
    }
    if(cmd==='/task'){
      if(!task)throw Error('Open a task first.');
      leaveDocument();commandPanel='checkpoint';
      return refresh();
    }
    if(cmd==='/onboard'||cmd==='/tools'||cmd==='/library')return library.run(cmd,arg);
    if(cmd==='/brief'){
      const r=await ask('assistant.brief',{},projectId);say(r.summary);list(r.items);
      await showPreferenceNotices(preferenceProject());
      return;
    }
    if(cmd==='/work'&&arg){
      if(!/^\d+$/.test(arg))throw Error('Choose a task from /work.');
      const t=await choose(choices[n]);
      const previous=visits.get(key(t));
      if(previous)return open(t,previous,true);
      const work=await ask('work.get',scopeFor(t),t.projectId);
      if(work.sessions.length>1)return listSessions(t,work);
      return open(t,work.sessions[0]?.sessionId,true);
    }
    if(cmd==='/work'||cmd==='/build'||cmd==='/page'||cmd==='/doc'&&!arg){
      const kind=cmd==='/build'?'feature':cmd==='/page'?'incident':cmd==='/doc'?'design':undefined;
      const {items}=await pages(a=>ask('inbox.list',{...a,state:'all'},projectId),'items');
      heading(kind?'Choose '+kind+' work':projectId?'Project work':'All work');
      list(kind?items.filter((item:Data)=>item.kind===kind):items);
      return;
    }
    if(cmd==='/pending'||cmd==='/fence'){
      const account=await invoke('project.list');
      if(cmd==='/pending'){
        if(!account.pending.length)say('No unresolved edits.');
        for(const m of account.pending)say(m.invalid?'Invalid recovery marker. Inspect the private store before editing.':m.operation,m.requestId,m.canFence?'· can fence locally':'');
      }else{
        const m=account.pending.find((x:Data)=>x.canFence&&x.requestId===arg);
        if(!m)throw Error('No eligible unresolved edit. Check /pending.');
        const r=await ask('request.fenceLocal',{originalRequestId:m.requestId,originalOperation:m.operation,generation:account.generation,deviceId:account.deviceId},m.projectId);
        say(r.status,'· Refresh before editing.');
      }
      return;
    }
    if(cmd==='/lab'){
      const result=await ask('lab.seed',{route:arg||'mixed'});
      const project=await ask('project.get',{},result.projectId);
      profile.projects=profile.projects.filter((p:Data)=>p.id!==result.projectId).concat(project);
      say(project.enabled?'Fictional services enabled for Relay.':'Relay lab access is disabled.');list(result.items);return;
    }
    if(cmd==='/projects'){
      await endCommands();
      profile=await invoke('project.list');reset();task=undefined;sessionId=turn=undefined;choices=[];
      adaptive.reset(true);
      projectId=undefined;focused=false;screenTitle='Projects';
      profile.projects.forEach((p:Data,i:number)=>say(i+1,projectLabel(p.id,p.name),p.lab?'· fictional':''));
      say('Use /project N to open a workspace or /new N feature TITLE to create work.');return;
    }
    if(cmd==='/related'){
      const known=privateProjectFor();
      if(!task||!sessionId||!known||known.id!==task.projectId||!task.workRevision)
        throw Error('Open a private task with /work N first.');
      if(!arg)throw Error('Use /related OBJECTIVE to add a task under '+workLabel(task)+'.');
      const fresh=await ask('project.get',{},known.id);
      if(!fresh.available||fresh.detached||fresh.lab||fresh.authority!=='local'||
          ['id','checkoutGeneration','localRevision'].some(field=>known[field]!==fresh[field]))
        throw Error('Project access changed. Refresh your projects.');
      const {workItemId,workRevision}=task;
      const relatedTo={taskId:task.taskId,sessionId,checkoutGeneration:fresh.checkoutGeneration};
      const created=await ask('task.create',{workItemId,expectedRevision:workRevision,objective:arg,target:'checkout',relatedTo},known.id);
      // Resolve the returned task ID only. A lost response is reconciled by
      // the client receipt path, never by creating another task.
      const {items}=await pages(a=>ask('work.list',a,known.id),'items');
      const related=items.find((row:Data)=>row.projectId===known.id&&row.workItemId===workItemId&&row.taskId===created.taskId);
      if(!related||!related.taskNumber)throw Error('Check /work for the newly created task before continuing.');
      projectId=known.id;
      list(items);
      await open(related);
      say('Added a related task. Use /work to return to the original session.');
      return;
    }
    if(cmd==='/new'){
      const project=profile.projects[n];
      if(!project)throw Error('Select a project number from /projects.');
      const title=words.slice(2).join(' '),kind=words[1];
      const item=await ask('work.create',{title,kind},project.id);
      await ask('task.create',{workItemId:item.workItemId,objective:title,target:project.lab?'fixture':'checkout',expectedRevision:item.revision},project.id);
      projectId=project.id;
      screenTitle='Project workspace';
      list((await pages(a=>ask('work.list',a,project.id),'items')).items);return;
    }
    if(cmd==='/open'||/^\d+$/.test(cmd))return open(await choose(choices[cmd==='/open'?n:Number(cmd)-1]));
    if(cmd==='/resume'){
      const choice=sessionChoices;
      sessionChoices=undefined;
      if(!choice||!choice.sessions[n]||!/^\d+$/.test(arg))throw Error('Choose a session from /drafts or /work N.');
      const current=await ask('work.get',scopeFor(choice.task),choice.task.projectId);
      if(current.sessions.length!==choice.sessions.length||
         choice.sessions.some((s,index)=>s.sessionId!==current.sessions[index]?.sessionId))
        throw Error('Sessions changed. List them again with /drafts or /work N.');
      await open(choice.task,choice.sessions[n].sessionId,true);
      if(choice.selectProject)projectId=choice.task.projectId;
      return;
    }
    if(cmd==='/ask'||!cmd.startsWith('/')){
      if(cmd==='/ask'&&!arg){say('Type a question after /ask or use /voice for browser setup.');return}
      const input:Data={text:cmd==='/ask'?arg:line};
      if(turn&&choices.length)input.previousTurnId=turn;
      if(task&&sessionId&&(!projectId||projectId===task.projectId))
        input.focus={projectId:task.projectId,...scopeFor(task),sessionId};
      const reply=await ask('assistant.route',input,projectId);
      if(reply.chat==='question'&&!reply.choices?.length&&reply.status==='unavailable'){
        say('For a general question use /model TEXT. Only the text you enter there goes to the configured Chat model.');
        say('For private evidence use /research QUESTION. No question was sent.');
      }else{
        say(reply.summary);
        if(task&&reply.intent==='context'&&reply.chat==='never'&&reply.contextual&&Array.isArray(reply.sections)){
          for(const section of reply.sections)
            if(typeof section?.summary==='string'&&section.summary&&!reply.summary.includes(section.summary))
              say('  ·',section.summary);
        }
      }
      if(reply.intent==='switch'){
        if(reply.switchTo==='project'){
          profile.projects.forEach((p:Data,i:number)=>{
            if(!reply.projectId||p.id===reply.projectId)say('/project '+(i+1),projectLabel(p.id,p.name));
          });
        }else say('Use /task for the current task or /docs for its documents.');
        return;
      }
      list(reply.choices,reply.turnId);return;
    }
    if(cmd==='/mcp'&&(!arg||arg==='help')){
      heading('Local MCP  ·  discovery only');
      say('Choose a task, then /mcp discover /absolute/sources.json');
      say('{"version":1,"sources":[{"id":"relay","protocol":"current","fixture":"relay"}]}');
      say('An authorized local source may use "url":"http://127.0.0.1:8123/mcp" instead of fixture.');
      say('Use /mcp refresh, /mcp watch, /mcp unwatch, /mcp rank QUERY, /mcp rate N yes|no, /mcp clear.');
      return;
    }
    if(!task)throw Error('Select work first. Use /help to see all commands.');
    if(isFileCommand(cmd)){
      if(task&&sessionId){commandPanel='files';doc=edit=thread=inspection=aiDraft=undefined;threads=[];positions.delete(sessionId)}
      if(!fileCapability())throw Error('This Rig profile does not provide source snapshots.');
      files??=studioFiles(scoped,async()=>String((await scoped('work.get')).taskRevision),say,modelCall,
        ()=>task&&sessionId&&privateProjectFor(task.projectId)?draftScope():undefined);
      return files.command(cmd,arg);
    }
    if(cmd==='/journey'){
      journey??=studioJourney(scoped,say);
      return journey(arg,task,proposalCard);
    }
    if(['/prepare','/proposal-files','/proposal','/save-proposal'].includes(cmd)&&!proposalCapability())
      throw Error('This Rig profile does not provide engineering proposals.');
    if(cmd==='/proposal-files'){
      adaptive.rememberDrafts();
      const listing=await scoped('file.list'),{files}=listing;
      heading('Snapshot IDs for this proposal');
      for(const file of files)say(file.fileId,file.kind,file.name,'· snapshot v'+file.revision+
        (file.hasDraft?' · draft v'+file.draftRevision+(file.conflict?' · conflict':file.changed?' · changed':' · unchanged'):''));
      if(!files.length)say('Use /file-import to add a snapshot.');
      adaptive.rememberDrafts(listing);
      return;
    }
    if(cmd==='/prepare'){
      const [purpose,...inputs]=words;
      if(!['feature','design','review','incident'].includes(purpose))
        throw Error('Use /prepare feature|design|review|incident [transport] [fileIds].');
      const transports=['local','direct','mixed','current','legacy'];
      const transport=transports.includes(inputs[0])?inputs.shift():undefined;
      const serviceSet=/^services=(relay|media|work)$/.test(inputs[0]??'')?inputs.shift()?.slice(9):undefined;
      const fileIds=inputs.flatMap(input=>input.split(','));
      if(fileIds.length>10||new Set(fileIds).size!==fileIds.length||
        fileIds.some(id=>!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)))
        throw Error('Choose up to ten different snapshot IDs from /proposal-files.');
      if(transport&&transport!=='local'&&!labProject(task.projectId)?.enabled)
        throw Error('Choose local transport in this project.');
      const prepared=await scoped('assistant.prepare',{purpose,expectedTaskRevision:task.taskRevision,
        ...(fileIds.length?{fileIds}:{}),...(transport?{transport}:{}),...(serviceSet?{serviceSet}:{})});
      plan=prepared;preparedPlan=true;proposalCard=job=preview=undefined;
      heading('Read-only plan · '+prepared.transport);
      if(prepared.manifestDigest)say('Snapshot manifest',prepared.manifestDigest);
      for(const [i,step] of prepared.steps.entries()){
        say(i+1,step.name,'·',step.kind??step.capability,'·',step.source,'· v'+step.revision,step.state);
        if(step.reason)say(' ',step.reason);
        if(step.baseDigest)say('  Base',step.baseDigest);
        if(step.after?.length)say('  Depends on',step.after.map((index:number)=>index+1).join(', '));
      }
      if(prepared.omitted)say('Omitted',Array.isArray(prepared.omitted)?prepared.omitted.join(', '):prepared.omitted);
      say('/start to run the previewed reads.');
      return;
    }
    if(cmd==='/proposal'){
      if(arg&&!evidenceStyle(arg))throw Error('Use /proposal, /proposal compact or /proposal expanded.');
      proposalCard=undefined;
      if(!preparedPlan||!job||!['complete','partial'].includes(job.status))
        throw Error('Run /prepare then /start and use /progress until the reads finish.');
      const card=await scoped('assistant.card',{investigationId:job.investigationId});
      const privateProject=preferenceProject(task.projectId);
      const preference=privateProject?await ask('preference.list',{},privateProject.id):undefined;
      const style=evidenceStyle(arg)?arg:evidenceStyle(preference?.style)?preference.style:'expanded';
      if(privateProject&&preference?.learning&&evidenceStyle(arg)&&card.citations?.length){
        await scoped('preference.observe',{expectedRevision:preference.revision,expectedTaskRevision:task.taskRevision,style:arg});
      }
      proposalCard=card;
      heading(card.title+' / Proposal');
      say(card.summary);
      const text=String(card.text);
      text.split('\n').forEach(line=>say(line));
      if(card.citations?.length){
        heading('Selected evidence');
        for(const [i,citation] of card.citations.entries())
          say('['+(i+1)+']',citation.name+':'+citation.line,'· snapshot v'+citation.revision,style==='expanded'?citation.excerpt:'');
        if(style==='compact')say('/proposal expanded to read source excerpts.');
      }
      const gaps=(card.gaps as string[]|undefined)?.filter(gap=>!text.includes(gap))??[];
      if(gaps.length){
        heading('Evidence gaps');
        for(const gap of gaps)say(gap);
      }
      if(card.previewId&&card.previewDigest)say('/save-proposal to save the reviewed text as a private document.');
      return;
    }
    if(cmd==='/save-proposal'){
      if(!proposalCard?.previewId||!proposalCard.previewDigest)throw Error('Review the current text with /proposal first.');
      const {previewId,previewDigest}=proposalCard;
      proposalCard=undefined;
      const result=await scoped('document.create',{expectedRevision:'0',previewId,previewDigest});
      return showDoc(result.documentId);
    }
    if(cmd==='/mcp'){
      if(arg==='clear'){discovery?.clear();discoveryVersion='';say('Local MCP session cleared.');return}
      const {createTaskDiscovery}=await import('./lab/manifest.ts');
      const input=arg.slice(words[0].length).trim();
      const prefs=arg==='configured'?await modelCall('settings'):undefined;
      if(prefs||words[0]==='discover'&&input){
        discovery?.clear();discoveryVersion='';
        discovery=createTaskDiscovery({contextId:profile.contextId,projectId:task.projectId,
          taskId:task.taskId,workItemId:task.workItemId,sessionId:sessionId!},prefs?async()=>{
            if((await modelCall('status')).revision!==prefs.revision)throw Error('Refresh settings.');
          }:undefined,prefs?.revision);
      }
      if(!discovery)throw Error('Select an authorized manifest with /mcp discover first.');
      if(arg==='unwatch'){discovery.unwatch();say('Automatic discovery refresh stopped.');return}
      if(arg==='watch'){
        discovery.watch((result,pause)=>{
          if(!result){
            discoveryVersion='';
            say(pause?'Discovery stopped. '+pause+' Reopen the catalog with /mcp configured or /mcp discover.':
              'Discovery stopped. Reopen the catalog to check current access.');
            return;
          }
          const delta=result.drift;
          if(discoveryVersion&&discoveryVersion!==result.version&&delta){
            discoveryVersion='';
            say('Catalog changed ·',delta.added,'added ·',delta.changed,'changed ·',delta.removed,'removed ·',result.withheld??0,
              'withheld. Use /mcp refresh to review.');
          }
        });
        say('Checking approved source metadata every 30 seconds for this task. Use /mcp unwatch to stop.');return;
      }
      const result=prefs?await discovery.configured(prefs.config.connectors):words[0]==='discover'&&input?await discovery.discover(input):
        arg==='refresh'?await discovery.refresh():
        words[0]==='rank'?await discovery.rank(input):
        /^rate [1-9]\d* (yes|no)$/.test(arg)?await discovery.rate(discoveryVersion,Number(words[1]),words[2]==='yes'):undefined;
      if(!result)throw Error('Use /mcp help for local discovery commands.');
      discoveryVersion=result.version;
      heading('Local MCP  ·  '+result.sources+(result.sources===1?' source':' sources')+
        '  ·  '+result.entries.length+(result.entries.length===1?' capability':' capabilities'));
      if(result.expiresAt)say('Pairing expires',new Date(result.expiresAt).toLocaleString(),'· Refresh to check current access.');
      if(result.withheld)say(result.withheld,'withheld because a name or selector may contain a private value.');
      if(result.drift&&(result.drift.added||result.drift.changed||result.drift.removed)){
        say(result.drift.added,'added ·',result.drift.changed,'changed ·',result.drift.removed,'removed');
      }
      print('Metadata only. No tool or skill execution. Votes last for this task session.','muted');
      for(const item of result.entries)say(String(item.index).padStart(2),item.source,item.protocol,'/',item.kind,item.name,
        '·',item.match,item.helpful===null?'':item.helpful?'· helpful':'· unhelpful',
        item.reasons.length?'· '+item.reasons.join(' · '):'',item.usefulness.useful+item.usefulness.lessUseful?
          '· topic ratings '+item.usefulness.useful+' useful, '+item.usefulness.lessUseful+' less useful':'');
      print('/mcp rank QUERY   /mcp rate N yes|no   /mcp refresh   /mcp watch   /mcp unwatch   /mcp clear','accent');
      return;
    }
    const retry=['/try','/design','/check','/delay','/strategy'].includes(cmd);
    if((['/read','/catalog','/find','/who','/plan','/rank','/rate','/sources','/update','/confirm'].includes(cmd)&&!relay())||
      (retry&&(!relay()||task.kind!=='feature'))||(cmd==='/update'&&task.kind!=='incident')){
      say('This command needs the matching fictional Relay task. Use /help for available actions.');return;
    }
    if(cmd==='/refresh'){
      const previous=thread;
      await refresh();
      if(doc)await showDoc(doc.documentId);
      if(previous)await showThread(previous);
      return;
    }
    if(cmd==='/drafts'){
      const work=await scoped('work.get');
      const flows=(await scoped('flow.list')).drafts;
      listSessions(task,work,flows);
      if(sessionDrafts(work.drafts).length)say('Use /checkpoint-drafts to choose a draft in this session.');
      return;
    }
    if(cmd==='/checkpoint-drafts'){
      const scope=draftScope();
      if(arg){
        await refresh(undefined,listedDraft('checkpoint',scope,arg));
        leaveDocument();commandPanel='checkpoint';
      }else{
        const current=await scoped('work.get');
        showDraftList('checkpoint',scope,current.checkpointRevision,sessionDrafts(current.drafts));
      }
      return;
    }
    if(cmd==='/reviewed'){
      if(!checkpoint.unreviewed)throw Error('No unseen updates in this view. Use /refresh for the latest checkpoint.');
      await scoped('work.review',{reviewToken:checkpoint.reviewToken});
      return refresh();
    }
    if(cmd==='/compare'){
      await refresh();
      if(!draft&&hasDrafts('checkpoint'))throw Error('Choose the draft to compare with /checkpoint-drafts N.');
      if(!draft)throw Error('No checkpoint draft in this session.');
      for(const key of notes.values()){
        const base=draft.base[key],latest=checkpoint.checkpoint[key],mine=draft.body[key];
        if(base===latest&&base===mine)continue;
        say(key,draft.collisions.includes(key)?'· choose a side':'');
        say('  Base',base||'—');say('  Latest',latest||'—');say('  Draft',mine||'—');
      }
      if(draft.conflict){
        compared={draftId:draft.draftId,draftRevision:draft.revision,expectedRevision:checkpoint.checkpointRevision};
        say('Run /rebase draft or /rebase latest. The choice applies to all conflicting fields. Other changes are kept.');
      }
      return;
    }
    if(cmd==='/rebase'){
      if(!compared||!['draft','latest'].includes(arg))throw Error('Use /compare before choosing /rebase draft or /rebase latest.');
      const request=compared;compared=undefined;
      draft=await scoped('work.rebaseDraft',{...request,prefer:arg});
      say('Draft rebased. Review it before /save.');return refresh();
    }
    if(notes.has(cmd)){
      if(!draft&&hasDrafts('checkpoint'))throw Error('Choose the draft to edit with /checkpoint-drafts N.');
      compared=undefined;
      draft=await scoped('work.saveDraft',{draftId:draft?.draftId,baseRevision:draft?.baseRevision??checkpoint.checkpointRevision,
        expectedRevision:draft?.revision??'0',patch:{[notes.get(cmd)!]:arg}});
      selectedDrafts.set(draftScope(),draft.draftId);
      say('Draft saved locally · v'+draft.revision);return;
    }
    if(cmd==='/save'){
      if(!draft&&hasDrafts('checkpoint'))throw Error('Choose the draft to save with /checkpoint-drafts N.');
      if(!draft)throw Error('No checkpoint draft in this session.');
      await scoped('work.save',{draftId:draft.draftId,draftRevision:draft.revision,expectedRevision:checkpoint.checkpointRevision});return refresh();
    }
    if(cmd==='/updates'){
      if(arg)throw Error('Use /updates without arguments for the current private project.');
      const selected=privateProjectFor();
      if(!selected||!adaptiveEnabled('incidentUpdates.v1'))throw Error('Select a private project first.');
      const start=performance.now(),report=await ask('incident.updates',{},selected.id);
      if(report.version!==1||report.projectId!==privateProjectFor()?.id||!Array.isArray(report.updates)||
        !Number.isInteger(report.validForMs)||report.validForMs<1||report.validForMs>5000||
        performance.now()-start>=report.validForMs||Date.now()<report.asOf||Date.now()>=report.asOf+report.validForMs)
        throw Error('This incident summary expired. Request a fresh review.');
      heading('Incident updates · '+new Date(report.asOf).toISOString());
      say(report.updates.length,'verified unread incidents ·',report.unavailable,'unavailable ·',report.omitted,'more intakes');
      for(const entry of report.updates){
        say(entry.taskId===task?.taskId&&entry.sessionId===sessionId?'This session':'Task '+entry.taskId.slice(0,8),
          '·',entry.status,'·',entry.unread,'of',entry.total,'snapshots unread');
        for(const note of entry.changes)say('Change ·',note.summary,'· Sources',note.fileIds.join(', '));
        if(entry.omittedChanges)say(entry.omittedChanges,'more changes in the original session.');
        for(const note of entry.nextChecks)say('Check ·',note.summary,'· Sources',note.fileIds.join(', '));
      }
      say('Saved evidence at the stated time. No reviews were recorded. Use /updates to check again.');
      return;
    }
    if(cmd==='/incident'){
      if(arg&&arg!=='timeline')throw Error('Use /incident or /incident timeline.');
      if(task?.kind!=='incident'||!privateProjectFor())throw Error('Open a private incident intake session first.');
      const intake=(await scoped('work.get')).incoming;
      if(!intake||intake.sessionId!==sessionId||!intake.investigation)
        throw Error('Open the original incident intake session to review linked reports.');
      const review=intake.investigation;
      leaveDocument();commandPanel='investigate';lastChart=undefined;
      heading('Private incident review · '+new Date(review.asOf).toISOString());
      say(review.summary);
      if(review.status==='unavailable')return;
      say('Based on',review.total,'saved inputs. Run /incident again for a fresh assessment.');
      if(arg){
        for(const row of review.timeline){
          say(row.reportedAt??'Event time unknown','·',row.state,'·',row.freshness,row.late?'· late arrival':'',row.summary);
          say('Received',new Date(row.receivedAt).toISOString(),'· files',row.fileIds.join(', '));
        }
      }else{
        for(const line of review.changes)say('Change ·',line.summary);
        for(const check of review.nextChecks)say('Check ·',check.summary);
        say('Open /incident timeline to inspect event times and source IDs.');
      }
      return;
    }
    if(cmd==='/signals'){
      const choice=/^(?:(latency|errors|queue)(?: ([1-9]\d{0,3}))?)?$/.exec(arg);
      if(!choice)throw Error('Use /signals [latency|errors|queue] [seconds].');
      if(task?.kind!=='incident'||!privateProjectFor())throw Error('Open a private incident intake session first.');
      const incoming=(await scoped('work.get')).incoming;
      if(!incoming||incoming.sessionId!==sessionId)throw Error('Open the original incident intake session to review readings.');
      const {selected,options,more}=trendRows(incoming.providerHistory?.assessment?.telemetry,choice[1],choice[2]);
      leaveDocument();commandPanel='signals';lastChart=undefined;
      if(!selected.length){say(options?'No matching trend in the displayed series. Available · '+options:'No comparable metrics in the displayed selection.');return}
      if(selected.length===1)lastChart={kind:'reported',readingId:selected[0].points.at(-1).readingId};
      heading('Reported windows · oldest to newest');
      say('Bars show individual readings, equally spaced by order. ! conflict · ? future. Freshness at read time.'+more);
      for(const series of selected){
        say(series.label,series.windowSeconds+' s',trendShape(series.points));
        say(series.summary);
        if(choice[1])for(const point of series.points)say('·',trendDetail(point),'·',point.fileIds.join(', '));
      }
      if(!choice[1])say('Use /signals latency, /signals errors or /signals queue to inspect individual windows.');
      return;
    }
    if(cmd==='/read'){
      const report=await scoped('lab.read',{dataset:'relay',case:task.kind==='incident'?'incident':'feature'});
      const r=report.incident;
      if(r&&task.kind==='incident'){
        leaveDocument();commandPanel='signals';
        lastChart=r.sampleTime?{sampleTime:r.sampleTime,p95Ms:r.p95Ms,baselineMs:r.baselineMs}:undefined;
      }
      if(rich&&r){
        heading('Incident timeline  ·  UTC');
        if(r.releaseTime)print(r.releaseTime+'    Release v'+r.release);
        print(r.pageTime+'    '+r.severity+' page  ·  '+r.incidentId,'warn');
        if(r.sampleTime)print(r.sampleTime+'    p95 '+r.p95Ms+' ms  ·  baseline '+r.baselineMs+' ms');
        print('On call  ·  '+(r.responder??'Unknown')+'    Cause  ·  '+r.cause+'    Impact  ·  '+r.impact,'muted');
      }
      say(report.summary);
      if(r?.baselineMs&&r.p95Ms)say((r.p95Ms/r.baselineMs).toFixed(1)+'× baseline',r.series.map((v:number)=>'▁▂▃▄▅▆▇█'[Math.min(7,Math.floor(v*8/Math.max(...r.series)))]).join(''));
      for(const row of report.observations)say('·',row.source,row.id,'v'+row.revision,row.route);
      return;
    }
    if(cmd==='/sources'){
      const r=await scoped('lab.read',{dataset:words[0],case:words[1]});say(r.summary);return;
    }
    if(cmd==='/rate'){
      if(!['yes','no'].includes(words[1]))throw Error('Use /rate name.read yes or no.');
      if(!catalogVersion)throw Error('Run /rank before rating a capability.');
      const version=catalogVersion;catalogVersion=undefined;
      try{
        const r=await ask('catalog.feedback',{catalogVersion:version,capability:words[0],helpful:words[1]==='yes'},task.projectId);
        say(r.decision);return;
      }catch(e){
        if((e as Data).code==='STALE_REVISION')throw Error('Catalog changed. Run /rank again.');
        throw e;
      }
    }
    if(cmd==='/rank'){
      const r=await ask('catalog.rank',{query:arg},task.projectId);
      catalogVersion=r.items.length?r.catalogVersion:undefined;
      if(!r.items.length)say('Refresh with /catalog.');
      for(const x of r.items)say(x.capability,x.match,'·',x.evidenceCount,'observations',x.helpful===null?'':x.helpful?'· helpful':'· unhelpful');
      return;
    }
    if(['/find','/who','/catalog'].includes(cmd)){
      const r=await ask(cmd==='/find'?'knowledge.search':cmd==='/who'?'identity.resolve':'catalog.discover',
        cmd==='/catalog'?{}:{dataset:'work',query:arg},task.projectId);
      say(r.summary);for(const x of r.people??[])say(x.name,x.email,x.username,x.team);return;
    }
    if(cmd==='/plan'){
      plan=await scoped('assistant.plan');job=proposalCard=undefined;preparedPlan=false;
      say('Read-only proposal',plan.steps.map((s:Data)=>s.capability).join(' · '),'/start to run');return;
    }
    if(cmd==='/start'||cmd==='/progress'||cmd==='/cancel'){
      if(cmd==='/start'){
        if(!plan)throw Error('Preview the reads with /prepare or /plan first.');
        const {planId,planDigest}=plan;
        plan=proposalCard=undefined;
        job=await scoped('investigation.start',{planId,planDigest});
      }else{
        if(!job)throw Error('Start a reviewed plan first.');
        if(cmd==='/cancel')proposalCard=undefined;
        job=await scoped(cmd==='/cancel'?'investigation.cancel':'investigation.get',{investigationId:job.investigationId});
      }
      say(job.status,'·',job.calls,'reads');
      for(const step of job.steps)say(step.name??step.capability,step.state,step.reason,step.observations?.map((x:Data)=>x.id).join(', '));
      for(const gap of job.gaps??[])say(gap);
      if(preparedPlan&&['complete','partial'].includes(job.status))say('/proposal to read the draft from these results.');
      return;
    }
    if(cmd==='/check')return checkRetry();
    if(cmd==='/try'||cmd==='/delay'||cmd==='/strategy'){
      const {mode='exponential',delay=2}=policy?.payload??{};
      if(cmd==='/delay'&&!/^[1-5]$/.test(arg))throw Error('Use /delay 1 through /delay 5.');
      if(cmd==='/strategy'&&!['fixed','exponential'].includes(arg))throw Error('Use /strategy fixed or /strategy exponential.');
      await saveFlow('retry',cmd==='/try'?{mode:words[0],delay:Number(words[1])}:
        cmd==='/delay'?{mode,delay:Number(arg)}:{mode:arg,delay});
      return checkRetry();
    }
    if(cmd==='/design'||cmd==='/update'){
      proposalCard=undefined;
      preview=await scoped('assistant.preview',{purpose:cmd==='/design'?'design':'incident',expectedTaskRevision:task.taskRevision,
        ...(cmd==='/design'&&policy?{draftId:policy.draftId,draftRevision:policy.revision}:{})});
      heading(preview.title+'    /    Preview');say(preview.summary);
      for(const b of preview.blocks??[])say(b.text??JSON.stringify(b));
      say('/confirm within 60 seconds to save privately.');return;
    }
    if(cmd==='/message'){if(!policy)await saveFlow('incident',{text:''});await saveFlow('incident',{text:arg});say('Saved locally · unsent');return}
    if(cmd==='/confirm'){
      if(!preview)throw Error('Preview the draft first.');
      const {previewId,previewDigest,text}=preview;preview=undefined;
      if(text){await saveFlow('incident',{text},{previewId,previewDigest});say('Saved locally · unsent');return}
      const r=await scoped('document.create',{expectedRevision:'0',previewId,previewDigest});return showDoc(r.documentId);
    }
    if(cmd==='/blank')return showDoc((await scoped('document.create',{title:arg,expectedRevision:'0'})).documentId);
    if(cmd==='/docs'){
      docs=(await pages(a=>scoped('document.list',a),'documents')).documents;
      leaveDocument();commandPanel='documents';
      docs.forEach((d,i)=>say(i+1,d.title,'v'+d.revision));if(!docs.length)say('No documents. Use /blank TITLE.');return;
    }
    if(cmd==='/doc'){
      if(!docs[n]||!/^\d+$/.test(arg))throw Error('Choose a document from /docs.');
      return showDoc(docs[n].documentId);
    }
    if(!doc)throw Error('Select a document first. See /help.');
    if(cmd==='/document-drafts'){
      const scope=draftScope(doc.documentId);
      if(arg)return showDoc(doc.documentId,listedDraft('document',scope,arg));
      const current=await paper('document.get');
      showDraftList('document',scope,current.revision,sessionDrafts(current.drafts));
      return;
    }
    if(cmd==='/history'){
      for(const entry of (await pages(a=>paper('document.history',a),'history')).history)say('v'+entry.revision,entry.title,entry.savedAt);
      documentPresentation='document';return;
    }
    if(cmd==='/draft-view'){
      if(!edit&&hasDrafts('document'))throw Error('Choose the draft to read with /document-drafts N.');
      if(!edit)throw Error('No document draft in this session.');
      heading(edit.title+' / Draft '+edit.revision);
      edit.blocks.forEach((b:Block,i:number)=>say(i+1,describe(b)));
      documentPresentation='draft';
      return;
    }
    if(['/append','/edit','/figure','/add-figure'].includes(cmd)){
      if(!edit&&hasDrafts('document'))throw Error('Choose the draft to edit with /document-drafts N.');
      const body=edit??doc,blocks=structuredClone(body.blocks);
      if(cmd==='/append')blocks.push({type:'paragraph',text:arg});
      else if(cmd==='/add-figure'){
        const [mode,delay,budget]=words;
        if(words.length!==3||!['fixed','exponential'].includes(mode)||!/^[1-5]$/.test(delay)||!/^\d+$/.test(budget)||Number(budget)<1||Number(budget)>86400)
          throw Error('Use /add-figure fixed 2 10 with a delay of 1–5 and a budget of 1–86400 seconds.');
        blocks.push({type:'retry',mode,delay:Number(delay),budget:Number(budget)});
      }
      else if(cmd==='/figure'){
        if(blocks[n]?.type!=='retry'||!['fixed','exponential'].includes(words[1])||!/^[1-5]$/.test(words[2]))throw Error('Use a retry figure number, mode, and delay from 1 to 5.');
        blocks[n]={...blocks[n],mode:words[1],delay:Number(words[2])};
      }
      else if(typeof blocks[n]?.text==='string')blocks[n].text=arg.slice(words[0].length).trimStart();
      else throw Error('Select a text block.');
      const baseRevision=edit?.baseRevision??doc.revision;
      const saved=await paper('document.saveDraft',{baseRevision,blocks,title:body.title,draftId:edit?.draftId,expectedRevision:edit?.revision??'0'});
      edit={...saved,baseRevision,title:body.title};
      selectedDrafts.set(draftScope(doc.documentId),edit.draftId);
      say('Body draft v'+saved.revision,'· /draft-view to review or /publish-local to commit.');
      if(cmd==='/figure'||cmd==='/add-figure')say(describe(edit.blocks[cmd==='/figure'?n:edit.blocks.length-1]));
      return;
    }
    if(cmd==='/publish-local'||cmd==='/discard-edit'){
      if(!edit&&hasDrafts('document'))throw Error('Choose a draft with /document-drafts N first.');
      if(!edit)throw Error('No document draft in this session.');
      if(cmd==='/publish-local')await paper('document.save',{draftId:edit.draftId,draftRevision:edit.revision,expectedRevision:doc.revision});
      else await paper('document.discardDraft',{draftId:edit.draftId,expectedRevision:edit.revision});
      return showDoc(doc.documentId);
    }
    if(cmd==='/comment'||cmd==='/reattach'){
      const range=words[0]?.split(':');
      const b=doc.blocks[Number(range?.[0])-1];
      if(!b||![1,3].includes(range.length)||range.some(x=>!/^\d+$/.test(x)))throw Error('Choose a block number and optional range.');
      const from=Number(range[1]??0),chars=Array.from(String(b.text??'')),to=Number(range[2]??chars.length);
      if(range.length===3&&(!b.text||from>=to||to>chars.length))throw Error('Select a valid passage.');
      const anchor={blockId:b.id,...(b.text?{from,to,quote:chars.slice(from,to).join('')}:{})};
      if(cmd==='/reattach'){
        if(rest!=='confirm'){say('Selected',anchor.quote??b.type,'· Repeat with confirm to move this discussion.');return}
        const r=await chat('thread.reattach',{...target(),anchor,confirmed:true});return showThread(r);
      }
      const r=await paper('thread.create',{expectedRevision:doc.revision,expectedThreadRevision:'0',anchor,message:rest});
      await showDoc(doc.documentId);return showThread(r);
    }
    if(cmd==='/thread')return showThread(threads[n]);
    if(['/reply','/resolve','/reopen'].includes(cmd)){
      const r=await chat('thread.'+cmd.slice(1),{...target(),...(cmd==='/reply'?{message:arg}:{})});return showThread(r);
    }
    if(cmd==='/draft-ai'){
      if(!thread)throw Error('Choose a discussion with /thread N.');
      aiDraft=undefined;
      const current=await paper('document.get');
      const discussion=await pages(a=>chat('thread.get',a),'messages');
      if(current.sourcesCurrent===false)throw Error('Reopen the original session and check the document sources before sending.');
      const passage=discussion.anchor.quote,review=discussion.messages.map((m:Data)=>m.message).join('\n');
      if(discussion.status!=='open'||discussion.attachment!=='attached'||!passage||discussion.pendingSuggestionId)
        throw Error('Choose an open passage discussion without a pending proposal.');
      if(passage.length>3000||review.length>1000)throw Error('This discussion is too long for AI drafting. Suggest wording manually.');
      const route=await modelCall('status');
      if(route.chatDestination){
        const binding=JSON.stringify([profile.contextId,task?.projectId,sessionId,current.documentId,current.revision,
          discussion.threadId,discussion.threadRevision,passage,review,route.revision]);
        if(arg!=='confirm'||rewriteConsent?.binding!==binding||performance.now()>=rewriteConsent.until){
          rewriteConsent={binding,until:performance.now()+60000};
          say('Review sending this passage and discussion to',route.chatDestination);
          say(passage);say(review);say('Use /draft-ai confirm within one minute to send. Any other command cancels.');
          return;
        }
        rewriteConsent=undefined;
      }
      const request={passage,review};
      const selection={kind:'thread',documentId:current.documentId,expectedRevision:current.revision,
        threadId:discussion.threadId,expectedThreadRevision:discussion.threadRevision};
      const sourceReview=await scoped('assistant.reviewSource',{route:'rewrite',routeRevision:route.revision,selection,request});
      const result=await modelCall('rewrite',{...request,sourceReview},route.revision);
      if(result.usedFallback)say('Fallback model',result.model);
      const latest=await paper('document.get'),latestThread=await chat('thread.get');
      if(latest.revision!==current.revision||latestThread.threadRevision!==discussion.threadRevision)
        throw Error('The document or discussion changed. Refresh before drafting again.');
      if(result.unchanged){say('The model repeated the selection.');return}
      if(typeof result.text!=='string'||!result.text.trim()||result.text.length>1500||/[\r\n]/.test(result.text))
        throw Error('The model did not return a single usable line. Use /suggest to propose wording manually.');
      aiDraft={text:result.text,revision:current.revision,threadRevision:discussion.threadRevision};
      say('Current:',passage);
      say('AI draft:',result.text);
      say('Use /suggest REPLACEMENT to submit the wording you reviewed, then /inspect to review the proposal.');
      return;
    }
    if(cmd==='/suggest'){
      if(!arg&&!scripted()){say('Use /suggest REPLACEMENT to propose your wording.');return}
      const revisions=aiDraft?{expectedRevision:aiDraft.revision,expectedThreadRevision:aiDraft.threadRevision}:target();
      aiDraft=undefined;
      const s=await chat('suggestion.prepare',{...revisions,replacement:arg||undefined});return inspect(s.suggestionId);
    }
    if(cmd==='/inspect'&&thread){
      await showThread(thread);if(!thread.pendingSuggestionId)throw Error('No pending suggestion.');return inspect(thread.pendingSuggestionId);
    }
    if(cmd==='/accept'||cmd==='/reject'){
      if(documentPresentation!=='comparison'||!inspection?.inspectionToken)throw Error('Inspect a current suggestion first.');
      const s=inspection;inspection=undefined;
      await chat('suggestion.decide',{decision:cmd.slice(1),expectedRevision:s.revision,expectedThreadRevision:s.threadRevision,
        suggestionId:s.suggestionId,expectedSuggestionRevision:s.suggestionRevision,proposalDigest:s.proposalDigest,inspectionToken:s.inspectionToken});
      const previous=thread;
      await showDoc(doc.documentId);
      return showThread(previous!);
    }
    say('Unknown command. Type /help.');
  }
  function view():View{
    if(pairing){
      const page=pairing;
      return {actions:[],project:'Private workspace',identity:'Local setup',title:'Pairing identifiers',
        status:'Local daemon',revision:'Private',shortcuts:'/context-map   /help',redrawAt:page.redrawAt,
        get lines(){
          if(page===pairing&&page.visible())return lines;
          if(page===pairing)dismissPairing();
          return [{text:'Pairing details closed. Use /pairing again.'}];
        }};
    }
    const actions:Action[]=[];
    const add=(cmd:string,label:string,edit?:string)=>actions.push({cmd,label,edit});
    const all=(pairs:[string,string][])=>pairs.forEach(([cmd,label])=>add(cmd,label));
    const body=[...lines];
    add('/do','Review private commands without a model','help');
    if(commandStream)add('/stop','End private commands and discard unsaved command proposals');
    add('/capabilities','Show operations and recovery');
    let shortcuts='/work  Tasks   /projects  Projects   /brief  Briefing';
    if(task){
      if(relay()){
        add('/read','Read fictional evidence');
        if(task.kind==='feature'){
          shortcuts='/read  Evidence   /try  Policy   /check  Simulate   /design  Proposal';
          add('/try exponential 2','Start a private retry policy');
          add('/check','Run the current simulation');
          for(let d=1;d<=5;d++)add('/delay '+d,'Set first wait to '+d+'s');
          all([['/strategy exponential','Double each wait'],['/strategy fixed','Equal waits'],['/design','Preview design']]);
        }else{
          shortcuts='/read  Timeline   /update  Preview   /message  Private draft';
          add('/update','Preview an incident update');
        }
        if(preview)add('/confirm','Save this preview privately');
        all([['/catalog','Discover fictional capabilities'],['/plan','Plan investigation']]);
      }else shortcuts='/note  Next step   /save  Checkpoint   /docs  Documents';
      const current=draft?.body??checkpoint.checkpoint??{};
      if(task.kind==='incident')add('/message','Edit unsent update',policy?.payload?.text??'');
      if(draft||!hasDrafts('checkpoint')){
        add('/note','Edit next step',current.nextStep??'');
        for(const [cmd,field] of notes)if(cmd!=='/note')add(cmd,'Edit '+cmd.slice(1),current[field]??'');
      }
      if(draft)all([['/save','Save checkpoint'],['/compare','Review checkpoint changes']]);
      all([['/refresh','Reload checkpoint'],['/drafts','Review sessions'],['/checkpoint-drafts','List checkpoint drafts'],['/docs','List documents']]);
      if(adaptiveProject()&&adaptiveEnabled('adaptiveGoals.v1')){
        add('/goals','List goals for this session');
        add('/goal new','Create a goal with an outcome','');
      }
      if(adaptiveProject()&&adaptiveEnabled('incidentUpdates.v1'))add('/updates','Inspect unread changes across private incidents');
      if(adaptiveProject()&&['deliveryReadback.v1','deliveryBranchReadback.v1','deliveryActionsReadback.v1','incidentPager.v1','incidentLogs.v1','incidentMetrics.v1'].some(key=>adaptiveEnabled(key)))
        add('/observe help','Review a metric window or pull request through a local relay');
      if(adaptiveProject()&&adaptiveEnabled('delivery.v1'))add('/deliveries','Review delivery bundles and rehearsal policies');
      if(task.kind==='incident'&&privateProjectFor()&&checkpoint.incoming?.sessionId===sessionId){
        add('/signals','Review incident metric trends');
        if(checkpoint.incoming.investigation)add('/incident','Inspect linked incident changes and next checks');
      }
      if(privateProjectFor())add('/related','Add a related task under this work item','');
      if(fileCapability()){
        if(files)actions.push(...files.actions());
        else add('/files','List source snapshots');
      }
      if(proposalCapability()){
        add('/proposal-files','List snapshot IDs for an explicit proposal');
        for(const purpose of ['feature','design','review','incident'])
          add('/prepare '+purpose,'Preview reads for '+purpose);
        if(preparedPlan&&job&&['complete','partial'].includes(job.status)){
          add('/proposal','Review the generated wording and citations');
          add('/proposal compact','Show citation references');
          add('/proposal expanded','Show citation references and excerpts');
        }
        if(proposalCard?.previewId&&proposalCard.previewDigest)add('/save-proposal','Save the reviewed text as a private document');
      }
      if(plan)add('/start','Run the previewed reads');
      if(job){
        add('/progress','Check the current investigation');
        if(['pending','running','queued'].includes(job.status))add('/cancel','Cancel pending reads');
      }
      add('/focus',focused?'Exit Focus':'Focus on this task');
      if(doc)add('/task','Return to the task');
      add('/mcp discover','Absolute path to authorized MCP manifest','');
      if(discoveryVersion){
        add('/mcp rank','Rank local capabilities','');
        all([['/mcp refresh','Refresh metadata'],['/mcp watch','Watch for metadata changes'],['/mcp unwatch','Stop automatic updates'],
          ['/mcp rate','Number and yes or no'],['/mcp clear','Clear local catalog']]);
      }
      add('/blank','New document title','');
      docs.forEach((d,i)=>add('/doc '+(i+1),d.title));
      if(doc){
        shortcuts='/append  Paragraph   /edit N  Change   /comment N  Discuss   /history';
        if(edit||!hasDrafts('document')){
          add('/append','Append a paragraph','');
          add('/add-figure','Add a retry simulation with mode, delay and budget','exponential 2 10');
          add('/edit','Block number and text');
        }
        all([['/comment','Block number and comment'],['/history','Review revisions'],['/document-drafts','List document drafts']]);
        if(edit)all([['/draft-view','Read the document draft'],['/publish-local','Save document revision'],['/discard-edit','Discard unpublished edits']]);
        threads.forEach((t,i)=>add('/thread '+(i+1),t.status+' discussion'));
        if(thread){
          add('/reply','Reply to this discussion','');
          add(thread.status==='open'?'/resolve':'/reopen',thread.status==='open'?'Resolve the discussion':'Reopen the discussion');
          if(thread.pendingSuggestionId)add('/inspect','Review pending wording');
          if(documentPresentation==='comparison'&&inspection?.inspectionToken)
            all([['/accept','Accept reviewed wording'],['/reject','Reject reviewed wording']]);
          if(thread.status==='open'&&thread.attachment==='attached'&&thread.anchor.quote){
            add('/draft-ai','Draft wording with AI');
            add('/suggest','Propose replacement wording',aiDraft?.text??'');
          }
        }
      }
      if(current.nextStep){
        body.push({text:'◆  Next step  ·  '+(draft?'Private draft':'Checkpoint '+checkpoint.checkpointRevision),tone:'head'},
          {text:current.nextStep});
      }
    }
    all([['/work','Switch work'],['/build','Features'],['/page','Incidents'],['/doc','Designs'],['/brief','Briefing'],
      ['/review','Needs attention'],['/attention','Needs attention'],['/unseen','Unreviewed work'],['/projects','List projects'],['/new','Project number, kind and title'],
      ['/home','Assistant home'],['/voice','Voice setup'],['/help','List all commands'],['/quit','Leave Studio']]);
    if(adaptiveEnabled('research.v1')){
      add('/research','Search permitted knowledge','');
      const action=adaptive.researchAction();
      if(action==='answer')add('/research answer','Review the question, passages and Chat destination');
      if(action==='answer-confirm')add('/research answer confirm','Send the reviewed request to Chat once');
      if(action==='review')add('/research review','Preview the passages and local Chat destination');
      if(action==='confirm')add('/research select confirm','Send the reviewed question and passages to local Chat once');
    }
    if(adaptiveProject()&&adaptiveEnabled('projectContext.v1'))
      all([['/context-map','Review project context sources'],['/context-map forge','Review paired GitHub reference reads'],['/graph','Explore the project map']]);
    if(['adaptiveGoals.v1','projectContext.v1','research.v1','skills.v1','delivery.v1'].some(adaptiveEnabled))
      add('/adaptive','List and run adaptive operations');
    if(preferenceProject()){
      all([['/preferences','Review private project preferences'],
        ['/preferences next on','Remember action order privately for 30 days'],
        ['/preferences next off','Disable next-step suggestions and clear action history'],
        ['/preferences next dismiss','Hide this next-step suggestion'],
        ['/preferences patterns on','Count reviewed workflows privately'],
        ['/preferences patterns off','Clear private workflow counts'],
        ['/preferences learn on','Opt in to learning from explicit choices'],
        ['/preferences learn off','Stop learning and clear recorded choices'],
        ['/preferences schedule','Set local briefing and quiet hours'],
        ['/preferences schedule off','Turn off the briefing schedule'],
        ['/preferences dismiss','Dismiss the suggested evidence style'],
        ['/preferences forget','Forget setting, history or all']]);
      if(task)all([['/preferences keep compact','Save compact evidence for this project'],
        ['/preferences keep expanded','Save expanded evidence for this project']]);
    }
    profile.projects.forEach((p:Data,i:number)=>{
      add('/project '+(i+1),'Open '+projectLabel(p.id,p.name));
      for(const kind of ['feature','incident','design','local'])add('/new '+(i+1)+' '+kind,projectLabel(p.id,p.name)+' · '+kind+' title','');
    });
    sessionChoices?.sessions.forEach((s,i)=>add('/resume '+(i+1),'Recover '+new Date(s.opened).toLocaleString()+' · '+s.sessionId.slice(0,8)));
    for(const [i,t] of choices.entries()){
      if(t.taskId)add('/work '+(i+1),projectLabel(t.projectId,t.projectName)+' / '+(t.reference||t.kind)+' · '+workLabel(t));
    }
    const project=profile.projects.find((p:Data)=>p.id===projectId);
    return {
      actions,lines:body,shortcuts,focused,
      project:task?projectLabel(task.projectId,task.projectName):project?projectLabel(project.id,project.name):'Assistant',
      identity:task?[task.kind[0].toUpperCase()+task.kind.slice(1),task.reference||task.taskId.slice(0,8),doc?.title].filter(Boolean).join(' · '):
        profile.projects.length+(profile.projects.length===1?' project':' projects')+'  ·  '+choices.length+(choices.length===1?' choice':' choices'),
      status:task&&labProject(task.projectId)?'Fictional lab':'Local daemon',
      kind:task?.kind??'',title:task?workLabel(task):screenTitle,
      revision:task?'r'+checkpoint.checkpointRevision+' · session '+sessionId?.slice(0,8)+(draft?' · draft v'+draft.revision:'')+(edit?' · doc draft v'+edit.revision:''):'Local session'
    };
  }
  async function run(line:string){
    dismissPairing();
    if(line!=='/adaptive delivery.prepare confirm')adaptive.cancelMapping();
    if(!/^\/observe(?:\s|$)/.test(line))observations.reset();
    if(!/^\/resume\s+\d+$/.test(line))sessionChoices=undefined;
    const closingReview=!!commandReview&&!/^\/do\s+\S/.test(line);
    if(!/^\/do\s+\S/.test(line))abandonSelection();
    if(!line)return;
    if(line!=='/delivery change-send confirm'&&line!=='/delivery repair-send confirm')adaptive.cancelModel();
    if(closingReview||adaptive.researchAction()==='confirm'||adaptive.researchAction()==='answer-confirm'||!/^\/focus(?:\s|$)/.test(line))lines.length=0;
    if(closingReview&&/^\/focus(?:\s|$)/.test(line))say('Private review closed. Request a fresh review before confirming.');
    if(closingReview||!/^\/(?:do|focus|accept|reject|rebase|file-rebase)(?:\s|$)/.test(line))hideScreenOutput();
    try{await command(line,true)}
    catch(e){
      sessionChoices=undefined;
      if(/^\/do(?:\s|$)/.test(line))abandonSelection();
      hideScreenOutput();
      if(rich)lines.length=0;
      if(['NOT_AVAILABLE','ACCESS_DENIED','INVALID_CONTEXT'].includes((e as Data)?.code)){
        task=undefined;sessionId=turn=projectId=undefined;choices=[];focused=false;
        visits.clear();positions.clear();shownReminders.clear();shownSuggestions.clear();reset();
        adaptive.reset(true);
      }
      const pause=studioConnectorPause(e);
      if(pause&&line.startsWith('/mcp ')){
        discoveryVersion='';
        say('!',pause,'Reopen the catalog with /mcp configured or /mcp discover.');
      }else say('!',pause??(e instanceof Error?e.message:'Command failed.'));
    }
  }
  async function closeStudio(){
    library.clear();modelSession.abort();files?.cancelModel();
    await endCommands()?.catch(()=>{});
    await closePanel();
  }
  await home();
  if(rich)try{return await terminal(view,run,()=>{dismissPairing();library.clear();adaptive.cancelResearchReview();observations.reset();sessionChoices=undefined;abandonSelection()})}
  finally{await closeStudio()}
  const rl=createInterface({input:process.stdin,output:process.stdout,terminal:!!process.stdin.isTTY,historySize:0,crlfDelay:Infinity});
  rl.once('SIGINT',()=>{library.clear();modelSession.abort();files?.cancelModel();rl.close()});
  try{
    const prompt=()=>{if(process.stdin.isTTY)process.stdout.write('  '+plain(pairing?'Rig':task?.reference??'Rig')+' › ')};
    prompt();
    for await(const raw of rl){
      const line=raw.trim();
      if(['/quit','/q','exit'].includes(line))break;
      await run(line);
      prompt();
    }
  }finally{await closeStudio();rl.close();process.stdin.pause()}
}
