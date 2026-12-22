import {randomInt,randomUUID} from 'node:crypto';
import {digest,fail,id,isRecord,only,stale,textField,type Data} from './contracts.ts';
import {reads as readOps,reviewed as writeOps} from './action-registry.ts';
import {routeCommand} from './route-command.ts';
import {changes} from './operations.ts';
import {voicePlaybooks,playbookVoiceHelp,voicePlaybookChoices} from './voice-playbooks.ts';
import {libraryRequest,libraryVoiceHelp,voiceLibrary} from './voice-library.ts';
import {progressRequest} from './task-progress.ts';
import {asksForSuggestion,navigationRequest,switchRequest} from './assistant-context.ts';
import {observation,inspectScreen,selectionCommand,panelNames} from './observed-screen.ts';
import {artifacts} from './voice-work-artifacts.ts';
import {pinLabel,type ReviewedEndpoint} from './model/identity.ts';
import {expiredCorrection} from './voice-work-change.ts';
import {analysis,intakeFollowupRequest,voiceResearch} from './voice-work-analysis.ts';
import {assignmentLabel,ordinal,projectLabel,taskLabel,taskTitle,workLists} from './voice-work-lists.ts';
import {requestedPanel,panelLabel,settingsSection} from '../ui/workspace/private-panels.js';

export type VoiceResult={
  summary:string;detail?:string;observedTrend?:true;workChatAnswer?:true;workCodeAnswer?:true;unsavedProposal?:true;
  codeProposal?:{version:1;source:'local'|'primary'|'fallback';basis:string;previewDigest:string;
    selection:{fileIds:string[];instruction:string;expectedTaskRevision:string};edits:{fileId:string;text:string}[]};
  focusMode?:boolean;display?:Data;settingsChanged?:boolean;tab?:string;refresh?:boolean;workspace?:boolean;home?:boolean;
  review?:string;permit?:string;selectProject?:string;selectTask?:Data;resume?:string;reloadProjects?:boolean;
};
export type LocalCode={
  model:string;
  generate:(request:{format:'coordinated-v1';text:string;context:string},signal?:AbortSignal)=>Promise<string>;
};
type CodeRequest=Parameters<LocalCode['generate']>[0];
type CodePlan=ReviewedEndpoint&{fallback?:ReviewedEndpoint};
type CodeReply={text:string;usedFallback:boolean};
export type ConnectedCode=CodePlan & {
  generate:(request:CodeRequest,signal:AbortSignal,recheck:()=>void)=>Promise<CodeReply>;
};
export type VoiceWork={
  text:string;command:string;projectId:string;focus:Data;state:Data;confirming:boolean;screen?:Data;
  explain:(instruction:string,source:string)=>Promise<string>;
  call:(op:string,input?:Data)=>Promise<Data>;project:(op:string,input?:Data)=>Promise<Data>;
  code:(instruction:string,source:string)=>Promise<string>;
  reviewedCode?:()=>{model:string;plan?:CodePlan;generate:(request:CodeRequest)=>Promise<CodeReply>}|undefined;
  review:(label:string,details:string,fingerprint:unknown,apply:()=>Promise<VoiceResult>)=>Promise<VoiceResult>;
};
export type WorkModels={
  manualCode?:{
    current:(revision:string)=>boolean;
    propose:(revision:string,request:CodeRequest|{format:'diagnostic-v1'|'regions-v1';text:string;context:string},signal:AbortSignal,recheck:()=>void)=>Promise<CodeReply>;
  };
  localCode?:(revision:string,approval?:string)=>LocalCode|undefined;
  connectedCode?:(revision:string,codeApproval:string,approval?:string)=>ConnectedCode|undefined;
  goalCatalog?:()=>{revision:string;connectors:unknown[];directSources?:unknown[]};
  research?:import('./retrieval/shortlist.ts').ResearchAdvisor;
  comparison?:import('./onboarding/comparison.ts').ComparisonModel;
  settings?:{status:()=>Data;preview:(a:Data)=>Data;apply:(a:Data)=>Data};
  deterministic?:boolean;
  commandsOnly?:(revision:string)=>boolean;
  available:(revision:string,approval?:string,codeApproval?:string)=>boolean;
  generate:(revision:string,role:'code'|'chat'|'control',text:string,source:string,approval?:string,signal?:AbortSignal)=>Promise<string>;
  question?:(revision:string,approval:string,text:string,signal?:AbortSignal,recheck?:()=>void)=>Promise<string>;
};
type Environment={
  session:Data; input:Data; projectId:string; projects:Data[]; rows:Data[];
  readEpoch:()=>string; check:()=>void; taskVersion:string; models:WorkModels; signal?:AbortSignal;toolCatalog?:boolean;
  execute:(op:string,input:Data,write:boolean,live:()=>void)=>Promise<Data>;
};
const wordList='amber silver winter meadow river purple garden sunset lemon tiger window summer forest panda ocean copper echo falcon dragon island paper pencil seven blue yellow orange apple mountain planet coffee velvet violet'.split(' ');
function challenge(){
  const word=()=>wordList[randomInt(wordList.length)];
  const first=word();
  let second=word();
  while(first===second)second=word();
  return first+' '+second;
}
function normalize(input:string){
  return input.normalize('NFKC').toLowerCase().replace(/’/g,"'").replace(/\s+/g,' ').trim().replace(/[.!?]+$/,'').trim();
}
function simplify(input:string){
  return normalize(input).replace(/^(?:(?:hey )?rig[, ]+|please[, ]+|(?:can|could|would|will) you |i (?:want|need) you to |i (?:want|need) to |let's ){1,4}/,'')
    .replace(/[, ]+please$/,'').replace(/^goto /,'go to ');
}
function payload(original:string,suffix:string){
  const raw=original.normalize('NFKC').replace(/’/g,"'").replace(/\s+/g,' ').trim().replace(/[.!?]+$/,'').replace(/[, ]+please$/i,'').trim();
  const offset=raw.toLowerCase().lastIndexOf(suffix);
  if(offset<0||offset+suffix.length!==raw.length)fail(400,'Repeat the request with an explicit name or value.');
  return raw.slice(offset);
}
const spokenName=(name:string)=>normalize(name).replace(/[-–—.,_·]/g,' ').replace(/\s+/g,' ').trim();
const nativePanels=new Set(['overview','checkpoint','documents','sources','files','activity']);
const panelExamples=['research','knowledge','discovery','settings','context','goals','playbooks','skills','delivery','journey','teaching','siteJourney'];
const help=[
  'Progress · What is left on this task? Check goals, private playbook, stages, document reviews and delivery evidence in the current task.',
  ...playbookVoiceHelp,
  'Panels · Open research panel, open project map panel, open goals panel, open playbooks panel, open private skills panel, open delivery review panel. The panel opens without starting a search or approving a change.',
  libraryVoiceHelp,
  'Knowledge and tools · Open knowledge panel to add sources or prepare a first-task brief. In a private device profile, open tool discovery panel to choose scan locations. Opening these panels ends voice control. Review each request in the panel.',
  'Navigation · Open onboarding, open repository map, show engineering journey status, open engineering journey. In a private Mac task, open browser teaching or open browser journey. Choose the page and approve any reads there. Use “open project named Map” or “open task named Settings” for work with a panel name.',
  'Sources · Search my library for who owns Catalog. Which source? Read passage one for its citation. What does it depend on? Search checks private saved work and the library, and shows only library matches. Connector reads need separate manual review.',
  'Workspace · Enter focus mode, exit focus mode, list projects, read more projects, next projects, create project named Cedar, open project Cedar, list tasks, read task five, next tasks, previous tasks, resume DEV 284, next tab, what is on screen?',
  'Assignments · List assignments, next assignments, previous assignments, open assignment one, review my assignment, show assignment plan, preview assignment reads, run assignment investigation or review incident follow-up. This uses the original intake session and separately reviewed local reads.',
  'Work · Create a feature called retry policy, add a related task named update the reader, list related tasks, create incident named slow delivery, set next step to check the logs, what is blocking me? What do I usually do next?',
  'Analysis · Plan how to verify retries, show my plan, show goal options, cross-check the retry budget, mark check one satisfied because the contract agrees, read the incident handoff, revise goal to check the queue, preview goal reads, run goal investigation, preview design document from this goal, save goal report, research retries, who calls GET slash items on orders, what does orders depend on, investigate this incident, show monitoring status, show latency trend, show queue trend, show test evidence, review delivery, show delivery order, show requirement proof, show pending checks, what is next for this delivery, show delivery diff, record private review for delivery one.',
  'Files · List files, read file one, open file named One, plan from file one, show tracked repositories, critique the proposed code, draft code for file one saying handle empty requests, check the proposed file draft, fix syntax errors, show the diff, save file draft.',
  'Code · List files, next files, list files matching a name, check files one and two. In Work by voice, draft code for files one and two saying raise the retry limit. Review the coordinated diff before a separate private save. TypeScript requires clear types and syntax. Try show type errors or fix type errors. Classic JavaScript gets syntax checks only. Python, Go, Swift, Rust and Java proposals need manual review in Files. Each Code request requires review. Connected Code also needs session consent.',
  'Documents · List documents, read document one, read document named Recovery, read document draft, create document titled Recovery, append paragraph saying the worker retried, save document draft, discard proposed document draft, save document as a new private revision, comment on paragraph one saying explain the limit. Inspect suggestion, then review accepting this suggestion.',
  'Settings · Open settings, open model settings, open provider settings, open MCP settings, open research source settings, open intake settings, open settings diagnostics or open settings assistant. Show model routes to read them here. Changes need a fresh review.',
  'Incidents · What changed in this incident? Read the next incident checks. Show the incident evidence timeline. Read the latency trend.',
  'Delivery · What are the risks for delivery one? What needs retesting for delivery one? Resume the delivery review. Rig reads supplied observations only.',
  'Review · Read the review, repeat, dismiss review, cancel that, hold off on saving. Ask where did we leave off, or resume my coordinated draft. Resuming checks the proposal again. Each send and save needs a fresh review. End conversation stops the microphone.'
];

// An interruption retires the current challenge, including an issued permit.
// Keep the intent local even if speech recognition adds a trailing qualifier.
function cancelsReview(command:string){
  return /^(?:no|never mind|nevermind|wait|hold on|pause|stop|cancel|hold off)(?: for now)?$/u.test(command)||
    /^(?:(?:no|wait|stop|actually) )?(?:(?:dismiss|discard|cancel|stop|pause|close) (?:it|that|this|(?:(?:the|my|current|pending|this) )?(?:(?:code|model|save|delivery) )?(?:review|request|approval|send|save))|(?:don't|dont|do not) (?:send|save|confirm|approve|run|apply|submit|proceed)|hold off on (?:sending|saving|applying|confirming|that))\b/u.test(command);
}

function openDrafts(state:Data){
  return [
    ...(state.coordinated?['coordinated draft']:[]),
    ...(state.artifacts?.fileDraft?['file draft']:[]),
    ...(state.artifacts?.documentDraft?['document draft']:[])
  ];
}

function beforeLeaving(state:Data):VoiceResult|undefined{
  const drafts=openDrafts(state);
  if(!drafts.length)return;
  const choices=drafts.map(name=>'Say save '+name+' to review it, or discard '+
    (name==='coordinated draft'?'':'proposed ')+name+'.');
  return {summary:'Finish the unsaved '+(drafts.length===1?'proposal':'proposals')+
    ' in this task first. '+choices.join(' ')+' Then ask again.'};
}

async function resumeReview(w:VoiceWork):Promise<VoiceResult|undefined>{
  const recap=/^(?:where did (?:we|i) leave off|what (?:was i|were we) reviewing|what (?:is|was) awaiting (?:my )?review)$/u.test(w.command);
  const resume=/^(?:resume|revisit|return to|continue reviewing) (?:the |my |this )?(coordinated draft|delivery review|file draft|document draft)$/u.exec(w.command);
  if(!recap&&!resume){
    if(/^(?:resume|revisit|return to|continue reviewing)\b.*\b(?:coordinated draft|delivery review|file draft|document draft)\b/u.test(w.command))
      return {summary:'Resume one existing proposal in the current task. Open a different task separately.'};
    return;
  }
  const choices=[
    ...openDrafts(w.state),
    ...(w.state.analysisDeliveryId?['delivery review']:[])
  ];
  if(recap&&!choices.length&&w.command.startsWith('where did'))return;
  if(!resume&&choices.length>1)return {summary:'Choose which review to resume. Say resume my '+choices.join(', or resume my ')+'.'};
  const target=resume?.[1]??choices[0];
  if(!choices.includes(target))return {summary:'There is no matching review in this task session. Ask for a fresh review.'};
  // Reconstruct a read only. Never replay the old prompt, model call, review
  // words or save operation. The read checks the current file or delivery pin.
  const delivery=target==='delivery review';
  const command=delivery?'show delivery status':target==='coordinated draft'?'show coordinated diff':'show proposed '+target;
  const read={...w,text:command,command};
  const result=await (delivery?analysis(read):artifacts(read));
  if(!result)return {summary:'Ask for a fresh review.'};
  return {...result,summary:'Review only. Nothing was sent or saved. '+result.summary};
}

async function navigate(w:VoiceWork,env:Environment,active?:Data):Promise<VoiceResult|undefined>{
  const {command:c,projectId:p,state}=w,{projects,rows,input}=env;
  const current=projects.find(x=>x.id===p);
  const lists=workLists(state,projects,rows,p);
  const relay=!!current?.lab&&['INC-42','DEV-284'].includes(active?.reference);
  const reported=w.screen?.client!==undefined;
  const tabs:string[]=reported?w.screen!.panels:relay?['overview','checkpoint','documents','sources','files','activity']:['overview','documents','files','activity'];
  const label=(tab:string)=>reported?panelNames[tab]:tab==='overview'?(relay?(active?.kind==='incident'?'Incident':'Behavior'):'Checkpoint'):tab==='sources'?'Lab sources':panelNames[tab];
  if(active&&typeof w.screen?.focused==='boolean'&&/^(?:(?:enter|enable|start|open|exit|leave|disable|stop) focus(?: mode)?|focus (?:on|off)(?: this (?:work|task))?|turn (?:on|off) focus mode)$/.test(c)){
    const focusMode=!/\b(?:exit|leave|disable|stop|off)\b/.test(c);
    return {focusMode,summary:focusMode?'Focus mode on.':'Focus mode off.'};
  }
  if(/^(?:help|commands|what can (?:i|you|we) do(?: here)?|what are my options|how (?:do i|can i) use this)$/.test(c))
    return {summary:'I can open work, prepare private drafts, investigate supplied evidence and read reviews. Try list projects, list incidents, or show my plan. Ask for help with files or documents.',detail:help.join('\n\n')};
  if(/^(?:help (?:with|on)|show commands for) /.test(c)){
    const topic=c.split(' ').at(-1)!;
    return {summary:help.find(line=>line.toLowerCase().includes(topic))??'Choose a topic in the command list.',detail:help.join('\n\n')};
  }
  if(/^(?:what (?:is|do you see|can you see) on (?:my |the )?screen|what(?:'s| is) (?:open|visible|on (?:my |the )?screen)|where am i|what am i looking at|describe (?:this|the|my) (?:screen|view)|what can you see)$/.test(c)){
    const location=[input.workspace?'Workspace':'Assistant home',current?.name??'All private projects',active?.reference,active&&taskTitle(active),active&&input.workspace?label(input.panel):''].filter(Boolean);
    if(w.screen)return inspectScreen(w,w.screen,location);
    return {summary:location.join('. ')+'. '+(active&&input.workspace?'Available tabs. '+tabs.map(label).join(', ')+'.':'Say list projects or list tasks.'),detail:'Rig workspace state only\n'+location.join('\n')};
  }
  if(/^(?:show|go to|open|back to|return to|take me to|switch to) (?:the )?(?:home|assistant|assistant home|workspace)$/.test(c))
    return c.endsWith('workspace')?{summary:'Workspace.',workspace:true}:{summary:'Assistant home.',home:true};
  const read=lists.read(c);
  if(read)return read;
  // Exact panel and saved-catalog commands have their own handlers. An
  // unfamiliar invocation must not select a similarly named project or
  // let a model substitute an unrelated read from the command list.
  if(/^(?:use|try|call|run|execute|open|enable|connect to|discover|scan for|list) (?:the |my |our |an? )?(?:new |saved |configured |local )?(?:m ?c ?p|tools?|connectors?|operation (?:named|called))\b/u.test(c)||
     /^invoke\b|^(?:use|try|call|execute|run|connect to) .*\b(?:tool|connector|operation)\b/u.test(c)){
    const discovery=env.toolCatalog===true&&!current?.lab&&!w.screen?.document;
    return {summary:'No tool was called. '+(discovery?
      'Say open tool discovery panel to review available tools, or rank my saved tools for a topic.':
      'Use a private device profile for tool discovery. Connector reads require separate review in Research.')};
  }
  // A follow-up is a scoped review of the current intake, not a request
  // to open a task named “follow-up” or consume an assignment number.
  if(intakeFollowupRequest(c))return;
  const assignment=/^(?:open|resume|select|go to|switch to) (?:the |my )?(?:incoming )?assignment(?: (.+))?$/u.exec(c);
  if(assignment||/^(?:(?:list|show|read|find)(?: me)? (?:my |all |the )?(?:incoming )?assignments|what (?:are my assignments|has been assigned to me|was assigned to me))$/u.test(c)){
    // Only private task rows with an authorized intake receipt qualify.
    // Re-resolve each selection against the current project and permissions.
    if(assignment?.[1]){
      const selected=lists.item('assignment',ordinal(assignment[1]));
      if(selected?.intakeSessionId){
        const warning=beforeLeaving(state);
        if(warning)return warning;
      }
      delete state.taskOrder;
      delete state.assignmentOrder;
      if(!selected?.intakeSessionId)return lists.unavailable('assignment');
      return {summary:'Selected '+assignmentLabel(selected)+'. Say review my assignment.',
        selectTask:{projectId:selected.projectId,workItemId:selected.workItemId,taskId:selected.taskId,
          sessionId:id(selected.intakeSessionId)},workspace:true};
    }
    return lists.begin('assignment');
  }
  const action=switchRequest(c)?.switchTo;
  if(action==='project'||/^(?:list|show|show me|what are|read|open) (?:all |the |my |available )?projects$/.test(c)){
    const options=projects.filter(r=>!action||r.id!==p);
    if(action&&options.length===1)return {summary:'Selected '+projectLabel(options[0])+'.',selectProject:options[0].id,workspace:true};
    return lists.begin('project',action?options:undefined);
  }
  // An explicit artifact destination belongs to the task even when a
  // project or task has that full label, or the name ends in “project”.
  if(/^open(?: me)? (?:the )?(?:file|document|doc)(?: |$)/.test(c))
    return active?undefined:{summary:'Open a task session before working with its private files and documents.'};
  const select=c.match(/^(?:open|resume|switch to|go to|take me to|select|load|move to) (.+)$/)?.[1];
  // Explicit work kinds own their complete target, even if a project is
  // named "incident Queue" or the work title itself ends in "project".
  const workTarget=/^(?:the )?(task|work item|incident|feature|design) (?:(named|called|titled) )?(.+)$/u.exec(select??'');
  const newTask=/^(?:create|start|make|add|open (?:a |an )?new) (?:a |an )?(?:new )?(task|feature|incident|design|work item|review)(?: (?:named|called|titled|for|to))?(?: (.+))?$/.exec(c);
  const named=workTarget||newTask?undefined:
    select?.match(/^(?:the )?project (.+)$/)?.[1]??select?.match(/^(?:the )?(.+) project$/)?.[1];
  if(named){
    const literal=/^(?:named|called|titled) (.+)$/.exec(named)?.[1];
    const index=literal===undefined?ordinal(named):-1;
    if(index>=0){
      const selected=lists.item('project',index);
      if(!selected)return lists.unavailable('project');
      return {summary:'Selected '+projectLabel(selected)+'.',selectProject:selected.id,workspace:true};
    }
    const matches=projects.filter(t=>spokenName(t.name)===spokenName(literal??named));
    if(matches.length===1)return {summary:'Selected '+projectLabel(matches[0])+'.',selectProject:matches[0].id,workspace:true};
    return lists.begin('project',matches.length?matches:undefined);
  }
  const makeProject=/^(?:create|start|make|add) (?:a )?(?:new )?(?:private )?project(?: (?:named|called|titled))?(?: (.+))?$/.exec(c);
  if(makeProject){
    const name=makeProject[1]&&payload(w.text,makeProject[1]);
    if(!name||name.length>120||/[\x00-\x1f/\\]/.test(name))return {summary:'Give the new private project a short name. For example, create project named Cedar.'};
    if(projects.some(t=>spokenName(t.name)===spokenName(name)))return {summary:'That project already exists. Say open project named '+name+'.'};
    return w.review('Create private project '+name,'Creates an empty local workspace. No existing folder or repository will be used.',{name},async()=>{
      const fresh=await w.project('voice.newProject',{name});
      return {summary:'Created '+name+'. Say create task named, followed by a title.',selectProject:fresh.id,reloadProjects:true,workspace:true};
    });
  }
  const related=/^(?:add|create|start|make) (?:a )?(?:new )?related task(?: (?:named|called|titled|for|to))?(?: (.+))?$/u.exec(c);
  if(related||/^(?:list|show|read)(?: me)? (?:the |my )?related tasks$/u.test(c)){
    if(!active||!input.workspace||!current?.available||current.detached||current.lab||current.authority!=='local')
      return {summary:'Open the original task in a private workspace first.'};
    if(!related)return lists.begin('task',rows.filter(row=>row.projectId===p&&row.workItemId===active.workItemId));
    const title=related[1]&&payload(w.text,related[1]);
    if(!title||title.length>160)return {summary:'Say add a related task named, followed by a short objective.'};
    const expectedRevision=active.workRevision;
    const details='Add a task under the same work item as '+taskLabel(active)+'. The objective is '+title+
      '. Existing sessions and drafts stay in their original tasks.';
    return w.review('Add a related private task',details,{op:'voice.newTask',projectId:p,...w.focus,title,expectedRevision},async()=>{
      const created=await w.call('voice.newTask',{title,expectedRevision});
      if(created.workItemId!==active.workItemId||created.taskId===active.taskId)stale();
      return {summary:'Related task created. Say list related tasks to return to the original work.',
        selectTask:{projectId:p,workItemId:active.workItemId,taskId:id(created.taskId)},workspace:true};
    });
  }
  if(newTask){
    if(!current)return {summary:'Select a private project before creating work.'};
    const category=newTask[1]==='work item'?'task':newTask[1];
    const kind=({task:'local','work item':'local',review:'local'} as Record<string,string>)[newTask[1]]??newTask[1];
    const title=newTask[2]&&payload(w.text,newTask[2]);
    if(!title||title.length>160)return {summary:'Please include a short title. For example, create incident named slow delivery.'};
    return w.review('Create '+category+' '+title+' in '+current.name,'Private work. The title is also the initial objective.',{title,kind},async()=>{
      const created=await w.project('voice.newTask',{title,kind});
      return {summary:'Created '+title+'.',selectTask:{...created,projectId:p},workspace:true};
    });
  }
  if(/^(?:list|show|show me|read|find|what are) (?:my |all |the |open )?(?:tasks|work|features|incidents|alerts|pages|designs)$/.test(c)){
    const filter=/(?:incidents|alerts|pages)$/.test(c)?'incident':c.endsWith('features')?'feature':c.endsWith('designs')?'design':'';
    return lists.begin('task',undefined,filter);
  }
  const nav=navigationRequest(c.replace(/^(?:return|back) to /,'go to '),'mac');
  const namedTab=/^(?:go to|open|show|switch to|take me to) (?:the )?(overview|behavior|incident|lab sources|work plan|investigate|code change|checks|update|review)(?: tab)?$/.exec(c);
  if(action||nav||namedTab||/^(?:list|show|read) (?:the |visible |available )?tabs$/.test(c)){
    if(!active)return {summary:'Open a task first. Say list tasks or name a task.'};
    if(nav?.startsWith('attached.'))return {summary:'Attached browser pages require Guide and Act in the current task.'};
    const at=tabs.indexOf(input.panel);
    const key=action==='previousTab'||action==='nextTab'||action==='tab'?tabs[(Math.max(0,at)+(action==='previousTab'?-1:1)+tabs.length)%tabs.length]:
      namedTab?tabs.find(t=>label(t).toLowerCase()===namedTab[1]||namedTab[1]==='overview'&&t==='overview')??
        (reported&&namedTab[1]==='overview'?tabs[0]:reported&&namedTab[1]==='incident'?'signals':undefined):
      reported?nav:nav==='checkpoint'&&!relay?'overview':nav==='signals'&&relay&&active.kind==='incident'?'overview':nav;
    if(key&&tabs.includes(key))return {summary:label(key)+' for '+taskTitle(active)+'.',tab:key,workspace:true,...(key==='documents'&&w.screen?.document?{display:{kind:'closeDocument'}}:{})};
    return {summary:'Available tabs. '+tabs.map(label).join(', ')+'.'};
  }
  // An explicit project command always wins. Bare navigation belongs
  // to the displayed workspace even if another project has the tab name.
  const subject=spokenName(workTarget?.[3]??select??'');
  const index=workTarget?.[2]?-1:ordinal(subject);
  const matchesWork=(t:Data)=>[t.reference,t.title].some(v=>v&&spokenName(v)===subject);
  if(select&&!workTarget&&index<0){
    const matches=projects.filter(t=>spokenName(t.name)===subject);
    if(matches.length&&rows.some(matchesWork)){
      delete state.projectOrder;
      delete state.taskOrder;
      return {summary:'That name matches both a task and a project. Say open task named or open project named, followed by its name.'};
    }
    if(matches.length===1)return {summary:'Selected '+projectLabel(matches[0])+'.',selectProject:matches[0].id,workspace:true};
    if(matches.length>1)return lists.begin('project',matches);
  }
  if(select&&(!/^(file|document|thread|comment|goal|delivery|investigation|report|diff|research|monitoring|test|plan)\b/.test(select))){
    const requestedKind=workTarget&&['incident','feature','design'].includes(workTarget[1])?workTarget[1]:undefined;
    const selected=index>=0?lists.item('task',index):undefined;
    const matches=rows.filter(t=>(!requestedKind||t.kind===requestedKind)&&
      (index>=0?t===selected:matchesWork(t)));
    const local=matches.filter(t=>t.projectId===p);
    const list=local.length?local:matches;
    if(list.length===1){
      const t=list[0];
      return {summary:'Selected '+taskLabel(t)+'.',selectTask:{projectId:t.projectId,workItemId:t.workItemId,taskId:t.taskId},workspace:true};
    }
    if(list.length>1)return lists.begin('task',list,requestedKind);
    if(index>=0)return lists.unavailable('task');
    if(workTarget){
      delete state.taskOrder;
      const kind=requestedKind??'task';
      return {summary:'No '+kind+' matches that exact name or reference. Say list '+kind+'s to choose an entry.'};
    }
  }
}

async function nextStepHint(w:VoiceWork,task?:Data):Promise<VoiceResult>{
  if(!task)return {summary:'Open a private task to check for a next-step suggestion.'};
  // The scoped read computes a hint only while private learning is enabled.
  const snapshot=await w.call('work.get');
  const hint=snapshot.nextStepSuggestion;
  if(snapshot.taskId!==task.taskId||snapshot.workItemId!==task.workItemId||snapshot.taskRevision!==task.taskRevision||
     !isRecord(hint)||hint.version!==1||hint.sessionId!==w.focus.sessionId||!hint.taskRevision||hint.taskRevision!==snapshot.taskRevision||
     !Number.isSafeInteger(hint.expiresAt)||hint.expiresAt<=Date.now()||
     ![hint.nextStepId,hint.suggestion,hint.reason].every(value=>typeof value==='string'&&value.trim()))
    return {summary:'There is no current private next-step suggestion for this task session.'};
  return {summary:'Private suggestion. '+hint.suggestion+' '+hint.reason};
}

async function notes(w:VoiceWork):Promise<VoiceResult|undefined>{
  const match=/^(?:set|update|change|record) (?:my |the )?(next step|blocker|objective|unresolved question|failed approach)(?: to| as| saying|:)? (.+)$/.exec(w.command);
  const save=/^(?:save|keep) (?:my |the )?(?:checkpoint|status)(?: draft)?$/.test(w.command);
  if(!match&&!save)return;
  const snap=await w.call('work.get');
  const drafts=(snap.drafts as Data[]).filter(d=>d.sessionId===w.focus.sessionId);
  const draft=drafts[0];
  if(drafts.length>1||draft?.conflict)return {summary:'This checkpoint has competing drafts. Compare them in the editor first.'};
  const body=draft?.body??snap.checkpoint;
  if(save){
    if(!draft)return {summary:'There is no pending checkpoint draft in this session.'};
    // Committing the checkpoint advances the revision in the voice scope.
    const warning=beforeLeaving(w.state);
    if(warning)return warning;
    const fields={draftId:draft.draftId,draftRevision:draft.revision,expectedRevision:snap.checkpointRevision};
    return w.review('Save private checkpoint','Review each field before saving.\n'+Object.entries(body).map(([k,v])=>k+' · '+v).join('\n'),fields,async()=>{
      const result=await w.call('work.save',fields);
      return {summary:'Saved private checkpoint '+result.revision+'.',refresh:true};
    });
  }
  const key=({'next step':'nextStep',blocker:'blocker',objective:'objective','unresolved question':'unresolved','failed approach':'failedApproaches'} as Data)[match![1]];
  const value=payload(w.text,match![2]);
  const fields={draftId:draft?.draftId,baseRevision:snap.checkpointRevision,expectedRevision:draft?.revision??'0',patch:{[key]:value}};
  return w.review('Update the private '+match![1]+' draft',String(body[key]||'(empty)')+'\n→ '+value,fields,async()=>{
    await w.call('work.saveDraft',fields);
    return {summary:'Saved the '+match![1]+' draft locally. Say save checkpoint to review the full checkpoint.',refresh:true};
  });
}

// Models can select a read from a fixed vocabulary. All selection, scoping,
// revision checks and writes stay outside inference. Generated text is never a turn.
const readChoices=[...voicePlaybookChoices,'what is left on this task','list tasks','list projects','list incidents','what is on screen','show my plan','show goals',
  'list documents','list files','show the diff','list comments','show monitoring status','show test evidence',
  'review delivery','show incident changes','show incident investigation','show tracked repositories','read the incident handoff','what is my next step','what is blocking me','what am I working on'];
// TTS normally removes punctuation and collapses whitespace. Spell the
// operators in a private patch before paginating the actual speech.
function readSource(value:string){
  const special:Record<string,string>={'!':'bang','=':'equals','>':'greater than','<':'less than',
    '+':'plus','-':'minus','*':'star','/':'slash','\\':'backslash','"':'double quote',"'":'single quote',
    '(':'open paren',')':'close paren','[':'open bracket',']':'close bracket','{':'open brace','}':'close brace',
    '.':'dot',',':'comma',';':'semicolon',':':'colon','_':'underscore','\r':'carriage return','\n':'new line',
    '\t':'tab',' ':'space','?':'question mark','|':'pipe','&':'ampersand','#':'hash','%':'percent'};
  return value.replace(/[^a-z0-9]/gu,ch=>' '+(special[ch]??(/[A-Z]/.test(ch)?'capital '+ch:
    'unicode '+ch.codePointAt(0)!.toString(16).split('').join(' ')))+' ').replace(/ +/g,' ');
}
function reviewText(details:string,fingerprint:unknown){
  if(!isRecord(fingerprint))return details;
  if(fingerprint.op==='file.import')return fingerprint.input.text?readSource(fingerprint.input.text):details;
  if(fingerprint.op==='voice.coordinated'){
    const plan:CodePlan|undefined=fingerprint.plan;
    const route=(r:CodePlan)=>readSource(r.model+pinLabel(r.pin))+' at '+readSource(r.destination)+'. ';
    const consent=plan?'Send the instruction and the contents of '+fingerprint.files.length+' selected '+
      (fingerprint.files.length===1?'file':'files')+' to '+route(plan)+
      (plan.fallback?'If unavailable, also allow the same request to '+route(plan.fallback):'No fallback. '):'';
    return consent+fingerprint.limits+' No files will be saved. Instruction. '+readSource(fingerprint.request.text)+'. '+
      fingerprint.files.map((file:Data,i:number)=>'Source '+(i+1)+', '+readSource(file.name)+'. '+readSource(file.text)).join('. ');
  }
  if(fingerprint.op==='delivery.review'||fingerprint.op==='delivery.changeSave')return fingerprint.summary+' '+fingerprint.files.map((file:Data)=>
    'File '+readSource(file.name)+'. '+reviewText(file.diff,{op:'file.saveDraft'})).join(' ');
  if(fingerprint.op!=='file.saveDraft')return details;
  return details.split('\n').slice(2).map(line=>{
    if(line.startsWith('@@'))return 'Change at '+readSource(line);
    if(line.startsWith('\\'))return 'No newline at end of file.';
    if(!line)return '';
    return (line[0]==='+'?'Added ':line[0]==='-'?'Removed ':'Context ')+readSource(line.slice(1))+'.';
  }).join(' ');
}
function reviewResult(pending:Data,typed=false):VoiceResult{
  // Each part is short enough to finish on the bounded local playback route.
  const parts=pending.parts as string[],index=pending.page as number;
  const last=index===parts.length-1;
  const spoken=parts[index];
  const page=parts.length>1?' Part '+(index+1)+' of '+parts.length+'. ':' ';
  if(typed)return {summary:pending.label+page+spoken+(last?' Type the confirmation shown below or dismiss review.':
    ' Type next part or dismiss review.'),detail:pending.details,review:last?'Confirm '+pending.words:'Next part'};
  return {summary:pending.label+page+spoken+(last?' To confirm, say confirm followed by these two words. '+pending.words+'. Or say dismiss review.':
    ' Say next part or dismiss review.'),
    detail:pending.details,review:last?'Confirm '+pending.words:'Next part'};
}
function bounded(s:string,max:number){
  return s.length<=max?s:s.slice(0,max-20)+' … (shortened)';
}
export async function drive(env:Environment):Promise<VoiceResult>{
  const {session,input,projectId:p,rows,projects,check,models}=env;
  const stream=id(input.stream), revision=id(input.revision);
  const approval=input.workChatApproval;
  const commandsOnly=approval===undefined&&!!models.commandsOnly?.(revision);
  if(approval!==undefined&&(models.deterministic||!models.question||typeof approval!=='string'||!/^[a-f0-9]{64}$/.test(approval)))
    fail(400,'Invalid connected chat selection.');
  const codeApproval=input.workCodeApproval;
  if(codeApproval!==undefined&&(models.deterministic||!models.connectedCode||typeof codeApproval!=='string'||
    !/^[a-f0-9]{64}$/.test(codeApproval)||codeApproval===approval))fail(400,'Invalid connected Code selection.');
  if(!models.available(revision,approval,codeApproval))fail(409,'Review the current voice and model destinations before starting.');
  if(typeof input.workspace!=='boolean'||!Object.hasOwn(panelNames,input.panel))fail(400,'Unknown work surface.');
  const focus:Data=input.focus??{};
  only(focus,'workItemId taskId sessionId');
  if(Object.keys(focus).length){
    if(!p)stale();
    id(focus.workItemId);id(focus.taskId);id(focus.sessionId);
  }
  const task=rows.find(t=>t.taskId===focus.taskId&&t.workItemId===focus.workItemId&&t.projectId===p);
  if(focus.taskId&&!task)stale();
  const scope=digest([stream,revision,approval??null,codeApproval??null,projects.find(x=>x.id===p),focus,env.taskVersion]);
  const screen=observation(input);
  if(screen?.client?!models.deterministic:!nativePanels.has(input.panel))fail(400,'Unknown client work surface.');
  const view=digest([scope,input.panel,input.workspace,screen??null]);
  const now=performance.now();
  let sessionWork=session.work;
  if(sessionWork?.running)fail(409,'Finish the active voice request first.');
  // A typed client can leave the command view without leaving this session.
  // Keep same-scope drafts, undo data and separately rechecked investigation
  // work. No challenge, numbering or previous answer survives. Do not renew
  // the deadline, or interfere with an unrelated stream.
  if(models.deterministic&&input.permit===undefined&&input.text==='dismiss private command choices'){
    check();
    if(sessionWork?.scope===scope&&now<sessionWork.until){
      const {artifacts,coordinated,analysisPlan,analysisInvestigation}=sessionWork.state;
      const state:Data={coordinated,analysisInvestigation};
      if(analysisPlan?.expires>now)state.analysisPlan=analysisPlan;
      if(artifacts){
        const {scope,fileDraft,documentDraft,undo,documentUndo}=artifacts;
        state.artifacts={scope,fileDraft,documentDraft,undo,documentUndo};
      }
      sessionWork.state=state;
      delete sessionWork.pending;
      delete sessionWork.last;
      return {summary:'Private command choices closed.',...(openDrafts(state).length>0&&{unsavedProposal:true as const})};
    }
    if(sessionWork?.stream===stream){
      clearTimeout(sessionWork.timeout);
      delete session.work;
    }
    return {summary:'No current private command choices.'};
  }
  if(!sessionWork||sessionWork.scope!==scope||now>sessionWork.until){
    clearTimeout(sessionWork?.timeout);
    sessionWork=session.work={scope,stream,until:now+300000,state:{}};
  }
  const s=sessionWork;
  const epoch=env.readEpoch();
  // Numbered playbook choices describe a page in one foreground view.
  // Returning to a previous view does not restore its old positions.
  if(s.playbookView!==view){
    delete s.state.playbookPage;
    delete s.state.analysisResearch;
    s.playbookView=view;
  }
  if(s.lastView!==view||s.lastEpoch!==epoch){delete s.last;delete s.lastView;delete s.lastEpoch}
  let repeatable=true;
  const live=()=>{
    check();
    if(session.work!==s||!models.available(revision,approval,codeApproval)||performance.now()>=s.until)stale();
  };
  const generateLocal=async(role:'chat'|'control'|'code',text:string,context:string,consent?:string)=>{
    live();
    const abort=new AbortController();
    s.questionAbort=abort;
    const signal=env.signal?AbortSignal.any([abort.signal,env.signal]):abort.signal;
    signal.throwIfAborted();
    const result=await models.generate(revision,role,text,context,consent,signal);
    signal.throwIfAborted();
    live();
    return result;
  };
  s.running=true;
  s.until=now+300000;
  clearTimeout(s.timeout);
  const ref=new WeakRef(session);
  s.timeout=setTimeout(()=>{
    const owner=ref.deref();
    if(owner&&owner.work?.stream===stream&&owner.work.until<=performance.now())delete owner.work;
  },300100).unref();
  let applying=false,hasWritten=false;
  async function respond():Promise<VoiceResult>{
    live();
    let text:string;
    const confirming=input.permit!==undefined;
    let approvingCode=false;
    const prior=s.pending;
    delete s.pending;
    if(confirming){
      if(!prior||prior.permit!==id(input.permit)||prior.view!==view||now>=prior.expires)stale();
      text=prior.text;
    }else{
      text=textField(input.text,1000).trim();
      const heard=normalize(text).replace(/[., ]+/g,' ');
      if(cancelsReview(simplify(heard))){
        delete s.last;
        return {summary:'Review closed. Nothing was approved.'+(prior?.codeRequest?' This request was not sent.':
          s.state.coordinated?' The unsaved proposal is still available. Say resume my coordinated draft.':'')};
      }
      const paging=/^(?:read (?:the )?review|repeat|repeat (?:that|review)|next part|previous part)$/.test(heard);
      if(prior?.repairExpiresAt!==undefined&&(paging||/^confirm\b/.test(heard))&&Date.now()>=prior.repairExpiresAt){
        if(s.state.coordinated)delete s.state.coordinated.repair;
        return {summary:expiredCorrection};
      }
      if(/^(?:confirm|approve|accept|authorize|yes|okay|ok|do it|go ahead|looks good)\b/.test(heard)){
        if(prior&&prior.view===view&&prior.epoch===epoch&&!prior.permit&&prior.page===prior.parts.length-1&&now<prior.expires&&heard==='confirm '+prior.words){
          // A proposal request has no write authority. Reconstruct its review
          // on this cancellable read, without issuing a mutation permit.
          if(prior.codeRequest){
            approvingCode=true;
            text=prior.text;
          }else{
            prior.permit=randomUUID();prior.expires=Math.min(now+5000,prior.expires);
            s.pending=prior;
            return {summary:'Rechecking the selected revision.',permit:prior.permit};
          }
        }else return {summary:'No approval recorded. Request a fresh review for the specific action.'};
      }
      if(prior&&prior.view===view&&prior.epoch===epoch&&now<prior.expires&&!prior.permit&&paging){
        if(heard==='next part')prior.page=Math.min(prior.page+1,prior.parts.length-1);
        if(heard==='previous part')prior.page=Math.max(0,prior.page-1);
        s.pending=prior;
        return reviewResult(prior,models.deterministic);
      }
    }
    const command=simplify(text);
    if(!confirming&&/^(?:approve|accept|confirm|authorize|do it|go ahead)\b/.test(command))
      return {summary:'No approval recorded. Use the exact phrase for a current private review.'};
    const state=s.state as Data;
    // Match only the original literal request. Model-selected actions never pass this gate.
    const page=requestedPanel(text);
    if(!confirming&&!approvingCode&&(page||command==='which panels can i open')){
      // Sheet handoff can end the entire stream. Do not silently discard
      // provisional changes, carry over approvals, or replay this result.
      delete s.last;
      const project=projects.find(x=>x.id===p);
      if(prior)return {summary:'The previous review closed without approval. Ask again to change panels.'};
      const warning=beforeLeaving(state);
      if(warning)return warning;
      if(state.analysisPlan&&now<state.analysisPlan.expires)
        return {summary:'A private proposal is still open. Finish or discard it before changing panels.'};
      if(project?.lab||screen?.document||input.focus&&!input.workspace)
        return {summary:'Return to a regular private workspace or the Assistant first.'};
      const allowed=(panel:string)=>panel==='research'||panel==='knowledge'||settingsSection(panel)!==undefined||
        (panel==='discovery'?env.toolCatalog===true:panel==='context'?!!project:!!task&&input.workspace);
      if(!page)return {summary:'Available commands. '+panelExamples.filter(allowed).map(value=>
        (value==='teaching'?'On Mac, ':'')+'open '+panelLabel(value)).join(', ')+'.'};
      if(!allowed(page))
        return {summary:page==='discovery'?'Use a private device profile for tool discovery.':
          page==='context'?'Select a private project first.':'Open a private task first.'};
      live();
      delete state.playbookPage;
      if(page==='knowledge'||page==='discovery')
        return {summary:page==='knowledge'?'Private knowledge. Choose the sources to review.':
          'Tool discovery. Choose the locations to review. No scan has started.',display:{kind:'adaptive',page}};
      return {summary:'Requested '+panelLabel(page)+'.',display:{kind:'adaptive',page}};
    }
    if(!confirming&&/^(?:repeat|repeat that|say that again)$/.test(command))
      return s.lastView===view&&s.last?s.last:{summary:'No earlier answer in this task.'};
    async function invoke(op:string,fields:Data){
      live();
      const write=changes.has(op)||op.startsWith('voice.')||op==='investigation.start';
      if(write){
        if(!applying||!confirming||hasWritten||!writeOps.has(op)||performance.now()>=prior.expires)stale();
        hasWritten=true;
      }else if(!readOps.has(op))fail(403,'That read is unavailable in voice mode.');
      // Transient sources and generated answers have no durable revision
      // proof. Their contents must not enter replay or later model prompts.
      if(write||/^(?:assistant\.|playbook\.|feed\.|investigation\.|delivery\.|research\.|context\.|impact\.|graph\.|goal\.(?:report|options)|knowledge\.|onboarding\.|discovery\.)/.test(op))repeatable=false;
      const out=await env.execute(op,fields,write,live);
      if(op==='work.get'&&out.incoming)repeatable=false;
      live();
      return out;
    }
    let reviewedRequest:string|undefined;
    const w:VoiceWork={text,command,projectId:p,focus,state,confirming,screen,
      reviewedCode(){
        if(models.deterministic)return;
        const remote=codeApproval===undefined?undefined:models.connectedCode?.(revision,codeApproval,approval);
        const local=codeApproval===undefined?models.localCode?.(revision,approval):undefined;
        if(!remote&&!local)return;
        const plan=remote&&{model:remote.model,destination:remote.destination,...(remote.pin&&{pin:remote.pin}),fallback:remote.fallback};
        return {model:remote?.model??local!.model,plan,async generate(request){
          if(!applying||!approvingCode||reviewedRequest!==digest(request)||performance.now()>=prior.expires)stale();
          live();
          reviewedRequest=undefined;
          repeatable=false;
          const abort=new AbortController();
          s.questionAbort=abort;
          const signal=env.signal?AbortSignal.any([abort.signal,env.signal]):abort.signal;
          // The primary may take long enough for a draft to change or the
          // review to expire. Check again before any second destination.
          const recheck=()=>{
            signal.throwIfAborted();
            live();
            if(prior.repairExpiresAt!==undefined&&Date.now()>=prior.repairExpiresAt)fail(400,expiredCorrection);
            if(env.readEpoch()!==prior.epoch||performance.now()>=prior.expires)stale();
          };
          recheck();
          const reply=await (remote?remote.generate(request,signal,recheck):
            local!.generate(request,signal).then(text=>({text,usedFallback:false}))).catch(()=>undefined);
          recheck();
          if(!reply?.text||reply.usedFallback&&!plan?.fallback)fail(400,(remote?'Connected':'On-device')+
            ' Code could not propose this change. Review it manually in Files.');
          return reply;
        }};
      },
      explain:async(instruction,source)=>{
        if(confirming)stale();
        live();
        if(models.deterministic||commandsOnly)fail(400,'Use Ask Rig with an authorized model to explain selected code.');
        repeatable=false;
        if(approval)fail(400,'Work by voice does not send code to connected chat. Review selected text in Ask Rig.');
        const reply=await generateLocal('chat',instruction,source);
        live();
        return reply;
      },
      call:(op,input={})=>{
        if(!task)fail(400,'Open a private task first.');
        return invoke(op,{...input,...focus});
      },
      project:(op,input={})=>invoke(op,input),
      code:async(instruction,source)=>{
        if(confirming)stale();
        live();
        if(models.deterministic||commandsOnly)fail(400,'Code generation requires an enabled, authorized model. Use the editor or Work by voice.');
        const reply=await generateLocal('code',instruction,source,approval).catch(()=>undefined);
        live();
        if(!reply)fail(400,'This operation needs on-device Code. For connected drafting, enable reviewed Code requests and choose supported source files.');
        return reply;
      },
      async review(label,details,fingerprint,apply){
        live();
        const proof=digest([label,details,fingerprint,view]);
        const codeRequest=isRecord(fingerprint)&&fingerprint.op==='voice.coordinated';
        const playbookRequest=isRecord(fingerprint)&&['playbook.start','playbook.decide','playbook.stop'].includes(fingerprint.op);
        if(!confirming&&!approvingCode){
          const parts=reviewText(details,fingerprint).match(/[\s\S]{1,290}(?:\s|$)|[\s\S]{1,290}/gu)??[''];
          if(parts.length>12||label.length>240)return {summary:'This review is too large for a spoken decision. Review it in the editor.',detail:details};
          const repairExpiresAt=codeRequest?fingerprint.repairExpiresAt:undefined;
          const now=performance.now();
          const lifetime=Math.min(270000,60000+parts.length*30000,repairExpiresAt===undefined?Infinity:repairExpiresAt-Date.now(),
            playbookRequest&&fingerprint.selectionExpires!==undefined?fingerprint.selectionExpires-now:Infinity);
          if(playbookRequest&&lifetime<=0)return {summary:'The numbered playbook choices expired. List them again before reviewing a change.'};
          if(lifetime<=0)return {summary:expiredCorrection};
          const pending={proposalId:randomUUID(),codeRequest,repairExpiresAt,epoch:env.readEpoch(),label,details,parts,page:0,proof,text,view,words:challenge(),expires:now+lifetime};
          s.pending=pending;
          return reviewResult(pending,models.deterministic);
        }
        if(approvingCode!==codeRequest||proof!==prior.proof||applying||performance.now()>=prior.expires)stale();
        if(playbookRequest&&env.readEpoch()!==prior.epoch)stale();
        if(codeRequest)reviewedRequest=digest(fingerprint.request);
        applying=true;
        try{return await apply()}finally{applying=false}
      }
    };
    const handle=async(work:VoiceWork)=>{
      const resumed=await resumeReview(work);
      if(resumed){
        repeatable=false;
        return resumed;
      }
      if(task&&progressRequest(work.command)){
        const current=await invoke('assistant.route',{text:work.command,surface:'mac',focus:{...focus,projectId:p}});
        if(current.intent==='context'){
          const detail=Array.isArray(current.sections)?current.sections.map((s:Data)=>s.summary).join('\n'):undefined;
          return {summary:current.summary,...(detail&&{detail})};
        }
      }
      const book=await voicePlaybooks(work,projects.find(x=>x.id===p)?.lab===true,task);
      if(book)return book;
      if(asksForSuggestion(work.command)){
        // Keep learned actions out of replay and subsequent model context.
        repeatable=false;
        return nextStepHint(work,task);
      }
      // Creating work navigates immediately after confirmation, and a route
      // change ends the stream. Block their reviews before any write. Plain
      // switches can be checked after resolving the exact destination.
      const warning=beforeLeaving(work.state);
      const guarded=warning?{...work,review:async()=>warning}:work;
      const route=await routeCommand(guarded,models.settings);
      if(route)return route;
      if(/\bassignments?\b/u.test(work.command))repeatable=false;
      const navigation=await selectionCommand(work)??await navigate(guarded,env,task);
      if(warning&&(navigation?.selectProject||navigation?.selectTask||navigation?.home))return warning;
      if(navigation)return navigation;
      if(task){
        const draft=await notes(work)??await artifacts(work);
        if(draft)return draft;
      }
      if(!task&&/\b(?:coordinated (?:draft|change|diff)|type(?:script)? errors?)\b/.test(work.command))
        return {summary:'Open a private task and list its source files first.'};
      return analysis(work);
    };
    let answer:VoiceResult|undefined;
    try{
      // Local evidence commands must be explicit. Never synthesize a
      // citation or a search from a model-selected action.
      if(!confirming&&!approvingCode){
        const request=libraryRequest(command);
        if(request){
          repeatable=false;
          if(state.analysisResearch){
            delete state.analysisResearch.cited;
            delete state.analysisResearch.labels;
          }
          const allowed=env.toolCatalog===true&&!screen?.document&&(!p||projects.some(x=>x.id===p&&!x.lab));
          answer=await voiceLibrary(w,request,allowed,request.topic?payload(text,request.topic):'',
            input.workspace&&task?{title:task.title}:undefined);
          if(env.readEpoch()!==epoch)stale();
        }else answer=await voiceResearch(w);
      }
      if(answer)repeatable=false;
      else answer=await handle(w);
    }
    catch(error){
      // Invalid selections and unsupported inputs can be corrected on the next
      // turn. Never continue an uncertain write or a stale access check.
      if(confirming||hasWritten||!(error instanceof Error)||!('status' in error)||error.status!==400)throw error;
      answer={summary:bounded(error.message,300)};
    }
    if(!answer&&(confirming||approvingCode))stale();
    if(!answer&&/^(?:run|execute|install|send|deploy|push|publish|merge|delete|acknowledge|approve|accept|reject|release|rollback|roll back|apply|remove|save|post|grant|start|create|change|modify|write|comment|edit|add|close)\b/.test(command))
      answer={summary:'That action is unavailable here. I made no change. Say help to review supported operations.'};
    if(!answer){
      const request=(clean:string)=>invoke('assistant.route',{text:clean,surface:'mac',...(task?{focus:{...focus,projectId:p},panel:['plan','review'].includes(input.panel)?'overview':input.panel}:{})});
      const local=await request(text);
      if(local.intent==='context'||local.status==='blocked'||local.intent==='brief')
        answer={summary:local.summary};
      else if(local.intent==='open'&&local.choices?.length)answer=workLists(state,projects,rows,p).begin('task',
        rows.filter(t=>local.choices.some((x:Data)=>x.projectId===t.projectId&&x.workItemId===t.workItemId&&x.taskId===t.taskId)));
      else if(!task&&/\b(?:files?|documents?|plan|goal|diff|checkpoint|tab|comments?|tasks?)\b/.test(command))
        answer={summary:'Open a task for that action. Say list tasks, or create task named followed by a title.'};
      else if(approval&&local.chat==='never')answer={summary:local.summary};
      else if(commandsOnly)answer={summary:'No matching private command. Connected questions are off. Say help for available actions.'};
      else if(models.deterministic)answer={summary:'No matching private command. Say help for options, or use Ask Rig to talk to a configured model.'};
      else if(!/^(?:what|when|where|how|why|who|which|explain|tell|summari[sz]e|compare|describe)\b/.test(command)&&
              !(approval&&/^(?:ask (?:rig|connected chat)|can you explain|could you explain|does|is|should|would|are|do)\b/.test(command))){
        const selected=await generateLocal('control',text,readChoices.join('\n'),approval).catch(()=>'');
        const action=readChoices.find(item=>normalize(item)===normalize(selected));
        if(action){
          const inferred={...w,command:normalize(action),text:action};
          answer=await handle(inferred);
          if(!answer){
            const result=await request(action);
            if(result.intent==='context')answer={summary:result.summary};
          }
          if(answer)answer.summary='I understood '+action+'. '+answer.summary;
        }
        answer??={summary:'I could not match that to an available action. Say help for options.'};
      }else if(approval){
        // A connected question has its own outward channel. It never receives
        // the ambient screen, saved work, prior answer or a model action parser.
        repeatable=false;
        live();
        const abort=new AbortController();
        s.questionAbort=abort;
        const signal=env.signal?AbortSignal.any([abort.signal,env.signal]):abort.signal;
        const reply=await models.question!(revision,approval,text,signal,live).catch(()=>undefined);
        live();
        answer=reply?{summary:'Connected chat. '+reply,detail:'Read-only answer from connected chat. No action was taken.\n'+reply,workChatAnswer:true}
          :{summary:models.research?.route()?.fallback?'Connected chat could not answer. Check the configured routes.':
            'Connected chat could not answer. No other model was tried.'};
      }else{
        const context=[task?.projectName,task?.title,input.panel,s.last?.summary,s.last?.detail].filter(Boolean).join('\n').slice(0,5500);
        const explanation=await generateLocal('chat',text,context);
        answer={summary:'My assessment. '+explanation,detail:'Read-only local answer. No operation was performed.\n'+explanation};
      }
    }
    live();
    if(confirming&&!hasWritten)stale();
    if(answer.review){
      if(answer.summary.length>720){ delete s.pending;return {summary:'The spoken review is too long. Inspect it in the editor.',detail:answer.detail} }
      return answer;
    }
    const result={...answer,summary:bounded(answer.summary,1450)};
    if(result.tab||result.display||result.selectTask||result.selectProject||result.home||result.workspace||
       result.focusMode!==undefined)delete state.playbookPage;
    if(repeatable&&!result.observedTrend&&!result.selectTask&&!result.selectProject&&env.readEpoch()===epoch){
      s.lastEpoch=epoch;
      s.last={summary:result.summary,detail:result.detail};
      s.lastView=view;
    }else{delete s.last;delete s.lastView}
    return result;
  }
  try{
    const result=await respond();
    return session.work===s&&openDrafts(s.state).length?{...result,unsavedProposal:true}:result;
  }finally{
    delete s.questionAbort;
    s.running=false;
  }
}
