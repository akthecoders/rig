import type {DatabaseSync} from 'node:sqlite';
import {isRecord, type Data} from './contracts.ts';
import {nextStepSuggestion} from './next-step.ts';
import {sensitive} from './local-search.ts';
import {taskProgress,type TaskProgressInput} from './task-progress.ts';
import {libraryRequest,libraryVoiceHelp} from './voice-library.ts';
import {requestedPanel,panelLabel,settingsSection} from '../ui/workspace/private-panels.js';

type Question = 'status'|'next'|'blocker'|'objective'|'tried'|'open'|'checkpoint';
type Focus = {projectId:string; workItemId:string; taskId:string; sessionId:string};
type Scope = {
  db:DatabaseSync; actor:string; rows:Data[]; project?:Data; focus?:Focus; panel?:string;
  previous:()=>Data[]|undefined; privateAccess:(projectId:string)=>boolean;
};

const ordinals=[
  'first','second','third','fourth','fifth','sixth','seventh','eighth','ninth','tenth',
  'eleventh','twelfth','thirteenth','fourteenth','fifteenth','sixteenth','seventeenth','eighteenth','nineteenth','twentieth',
  'twenty first','twenty second','twenty third','twenty fourth','twenty fifth',
];
const numbers=['one','two','three','four','five','six','seven','eight','nine','ten'];
const pronoun=/^(?:it|that|this)(?: (?:one|task|item|work))?$|^(?:the |my |our )?(?:current|active|selected) (?:task|work|item)$/;
const own=/^(?:this|my|our|the) (?:task|work|item|checkpoint)$|^(?:me|us|my work|our work)$/;

function normalize(input:string){
  return input.normalize('NFKC').toLowerCase().replace(/[’‘]/g,"'")
    .replace(/\b(dev|inc|rfc)\s+([0-9]+)\b/g,'$1-$2')
    .replace(/\b(what|who|where|how)'s\b/g,'$1 is').replace(/\bi'm\b/g,'i am')
    .replace(/[\s\u00a0]+/g,' ').trim().replace(/[.!?]+$/,'').trim()
    .replace(/^(?:hey rig[,:]?\s+|please\s+)/,'').replace(/[,\s]+please$/,'');
}

function positional(subject:string):number|undefined{
  const raw=subject.replace(/^(?:the )?(?:(?:option|number|task|item|choice) )?/,'').replace(/ (?:one|task|item|choice|option)$/,'');
  if(subject==='one'||subject==='the one')return undefined;
  if(raw==='last')return -1;
  const integer=/^(\d{1,2})(?:st|nd|rd|th)?$/.exec(raw)?.[1];
  if(integer)return Number(integer)>0?Number(integer)-1:-2;
  const digitWord=numbers.indexOf(raw);
  if(digitWord>=0)return digitWord;
  const ordinal=ordinals.indexOf(raw.replace(/-/g,' '));
  return ordinal<0?undefined:ordinal;
}

function readQuestion(text:string):{kind:Question;subject?:string}|undefined{
  const direct:Array<[RegExp,Question]>=[
    [/^(?:(?:what|who) is|what keeps) blocking (.+?)(?: (?:right now|now))?$/,'blocker'],
    [/^(?:am i|are we|is (?:it|this|that|my task|the task)) (?:still )?blocked(?: (?:on|in|by|with) (.+))?$/,'blocker'],
    [/^(?:what (?:am i|are we) blocked on|what (?:is|are) holding (?:me|us) up)$/,'blocker'],
    [/^(?:what (?:should|do|can|must) (?:i|we) (?:do|try|work on) next|what comes next|what is next)(?: (?:on|for|with) (.+))?$/,'next'],
    [/^(?:what (?:have|did) (?:i|we) (?:(?:already )?try|tried)|what did(?:n't| not) work)(?: (?:on|for|with) (.+))?$/,'tried'],
    [/^(?:where did (?:i|we) leave off|how is (?:it|my work|this task) going|what is (?:my|our) progress|how far along (?:am i|are we))(?: (?:on|for|with) (.+))?$/,'status'],
    [/^what (?:is left|remains|is outstanding)(?: (?:on|for|with) (.+))?$/,'open'],
    [/^what (?:am i|are we) trying to (?:do|accomplish)(?: (?:on|for|with) (.+))?$/,'objective'],
    [/^(?:why (?:am i|are we) blocked|do i have any blockers)$/,'blocker'],
  ];
  for(const [pattern,kind] of direct){
    const match=pattern.exec(text);
    if(match)return {kind,subject:match[1]};
  }
  const named=/^(?:what (?:is|are|was|were)|tell me|show me|give me|summari[sz]e|read(?: me)?) (?:(?:a|the|my|our|saved|current) )*(next steps?|blockers?|status(?: update)?|progress|objective|goal|intent|open questions?|unresolved (?:items?|questions?)|checkpoint|failed approaches)(?: (?:on|of|for|about|with|in) (.+))?$/.exec(text);
  if(!named)return;
  const [,detail,subject]=named;
  const kind=detail.startsWith('next step')?'next':detail.startsWith('blocker')?'blocker':
    ['objective','goal','intent'].includes(detail)?'objective':detail==='checkpoint'?'checkpoint':
      detail==='failed approaches'?'tried':/^(?:open|unresolved) /.test(detail)?'open':'status';
  return {kind,subject};
}

function title(row:Data){return reveal(row.title,150)||'the selected task'}
function projectName(name:unknown){return reveal(name,120)||'the selected project'}
function reveal(value:unknown,max:number){
  if(typeof value!=='string'||sensitive(value))return '';
  const text=value.trim().replace(/\s+/gu,' ');
  const chars=Array.from(text);
  return chars.length<=max?text:chars.slice(0,max-1).join('')+'…';
}
// Only navigation labels already visible in the focused view. No paths,
// documents, notes, sources or draft fields enter general chat.
export function workspaceLabel(row:Data,panel?:string){
  return JSON.stringify({panel,project:projectName(row.projectName),task:title(row),reference:reveal(row.reference,80),type:row.kind});
}
function nav(row:Data){
  const {projectId,workItemId,taskId,kind,workRevision,taskRevision,checkpointRevision}=row;
  return {projectId,workItemId,taskId,kind,workRevision,taskRevision,checkpointRevision,
    title:title(row),projectName:projectName(row.projectName),reference:reveal(row.reference,120)||null};
}
function reply(summary:string,rows:Data[]=[]){
  return {intent:'context',status:rows.length>1?'choose':rows.length?'open':'answered',summary,
    choices:rows.slice(0,25).map(nav),contextual:true,chat:'never'};
}

function sameTask(row:Data,focus:Focus){
  return row.projectId===focus.projectId&&row.workItemId===focus.workItemId&&row.taskId===focus.taskId;
}
function lookup(rows:Data[],subject:string){
  const ref=subject.match(/\b[a-z]+-\d+\b/g);
  if(ref?.length===1)return rows.filter(row=>String(row.reference??'').toLowerCase()===ref[0]);
  if(ref?.length)return [];
  const values=(row:Data)=>[row.title,row.reference,row.taskId,row.workItemId]
    .filter((x):x is string=>typeof x==='string').map(normalize);
  const exact=rows.filter(row=>values(row).includes(subject));
  if(exact.length)return exact;
  const terms=subject.split(/\s+/).filter(x=>x.length>1);
  return terms.length?rows.filter(row=>terms.every(term=>values(row).some(value=>value.includes(term)))):[];
}

function checkpoint(scope:Scope,row:Data):Data|undefined{
  if(!scope.privateAccess(row.projectId))return;
  const key=[row.projectId,row.workItemId,row.taskId];
  const record=scope.db.prepare(`SELECT t.objective,t.head,c.body,s.principal_id
    FROM tasks t LEFT JOIN checkpoints c ON c.project_id=t.project_id AND c.work_item_id=t.work_item_id
    AND c.task_id=t.task_id AND c.revision=t.head
    LEFT JOIN sessions s ON s.project_id=c.project_id AND s.work_item_id=c.work_item_id
    AND s.task_id=c.task_id AND s.session_id=c.session_id
    WHERE t.project_id=? AND t.work_item_id=? AND t.task_id=?`).get(...key);
  if(!record||String(record.head)!==String(row.checkpointRevision))return;
  if(record.head===0)return {objective:record.objective};
  if(record.principal_id!==scope.actor||typeof record.body!=='string')return;
  const saved=JSON.parse(record.body);
  return isRecord(saved)?saved:undefined;
}

// A recap may combine task-wide saved notes with session-specific progress.
// Keep both local, using the same visibility and redaction as a direct lookup.
export function progressWithCheckpoint(input:TaskProgressInput,scope:Scope){
  const focus=scope.focus,row=focus&&scope.rows.find(item=>sameTask(item,focus));
  const saved=row&&checkpoint(scope,row);
  const excerpts:string[]=[];
  const line=(key:'blocker'|'nextStep'|'unresolved'|'objective')=>{
    const value=reveal(saved?.[key],76);
    // Bound UTF-16 length too, without cutting a surrogate pair.
    const text=value.length<=76?value:reveal(saved?.[key],38);
    return text?labels[key]+text+(/[.!?…]$/.test(text)?'':'.'):'';
  };
  for(const key of ['blocker','nextStep','unresolved'] as const){
    const value=line(key);
    if(value)excerpts.push(value);
  }
  // Reserve space for the saved blocker and next step before shortening
  // progress. Clients that speak just the summary still get both.
  const important=excerpts.slice(0,2).join(' ');
  const progress=taskProgress(input,500-(important?important.length+1:0));
  if(progress.empty){
    const objective=line('objective');
    if(objective)excerpts.unshift(objective);
  }
  const base={intent:'context',status:'answered',contextual:true,choices:[],chat:'never'};
  if(!excerpts.length)return {...base,...progress};
  const notes=excerpts.join(' ');
  const summary=progress.empty?notes:progress.summary+' '+
    (progress.summary.length+notes.length<500?notes:important);
  return {...base,summary,sections:[{category:'checkpoint',summary:notes},...progress.sections]};
}

const labels={objective:'The saved objective is ',nextStep:'The saved next step is ',blocker:'The saved blocker is ',
  failedApproaches:'The checkpoint records these attempts. ',unresolved:'The checkpoint leaves these questions open. '} as const;
const fields:Record<Question,(keyof typeof labels)[]>={
  objective:['objective'],next:['nextStep'],blocker:['blocker'],tried:['failedApproaches'],open:['unresolved'],
  status:['objective','blocker','nextStep'],checkpoint:['objective','blocker','nextStep','unresolved','failedApproaches'],
};

function navigationCommand(input:string){
  return normalize(input)
    .replace(/^(?:hey )?rig[,\s]+/,'')
    .replace(/[,\s]+please$/,'')
    .replace(/^(?:i want to|i'd like to|i would like to|let's) /,'')
    .replace(/^please[,\s]+/,'')
    .replace(/^(?:can|could|would|will) you[,\s]+(?:please[,\s]+)?/,'')
    .replace(/^goto\s+/,'go to ');
}

type SwitchTarget='project'|'tab'|'nextTab'|'previousTab';

function switchReply(switchTo:SwitchTarget,projectId?:string){
  const summaries={
    project:'Choose a project to open.',
    tab:'Choose a workspace tab to open.',
    nextTab:'Review switching to the next workspace tab.',
    previousTab:'Review switching to the previous workspace tab.',
  };
  return {intent:'switch',status:'choose',switchTo,chat:'never',contextual:true,choices:[],
    summary:summaries[switchTo],...(projectId&&{projectId})};
}

export function switchRequest(input:string){
  const command=navigationCommand(input);
  const direction=/^(?:(?:go to|switch to|open|show me|take me to|move me to|navigate to) )?(?:the )?(next|previous|prior) tab$/.exec(command)?.[1];
  if(direction)return switchReply(direction==='next'?'nextTab':'previousTab');
  const generic=/^(?:switch|change|choose|select|pick) (?:to )?(?:the |my |current )?(projects?|tabs?)$/.exec(command)?.[1];
  if(generic)return switchReply(generic.startsWith('tab')?'tab':'project');
  const other=/^(?:(?:go to|switch to|change to|open|show me|choose|select|pick|take me to|move me to|navigate to) )?(?:the |a |an )?(?:another|other|different|new) (project|tab)$/.exec(command)?.[1];
  if(other==='project'||other==='tab')return switchReply(other);
}

export function projectSwitchRequest(input:string){
  if(requestedPanel(input))return;
  const command=navigationCommand(input);
  const prefix=/^(?:open|go to|switch to|take me to|move me to|navigate to) (?:the )?project (.+)$/.exec(command);
  const suffix=/^(?:switch to|go to|open|take me to|move me to|navigate to) (?:the )?(.+?) project$/.exec(command);
  const bare=/^(?:go to|switch to|take me to|move me to|navigate to) (.+)$/.exec(command);
  const subject=prefix?.[1]??suffix?.[1]??bare?.[1];
  if(!subject||(!prefix&&!suffix&&/^[a-z]+(?:-|\s)\d+$/.test(subject)))return;
  const names=new Set([subject,subject.replace(/^the /,'')]);
  if(suffix&&!prefix)names.add(subject+' project');
  return {
    explicit:!!(prefix||suffix),
    matches:(name:string)=>names.has(normalize(name)),
    reply:(available:string[])=>switchReply('project',available.length===1?available[0]:undefined)
  };
}

// This can only propose one registered target. Authorization still belongs
// to the current window and a separate, time-limited human confirmation.
export function navigationRequest(input:string,surface?:'web'|'mac'){
  const text=navigationCommand(input);
  if(surface==='web'&&!/^(?:go to|switch to|navigate to|take me to|move me to|open|show me) /.test(text))return;
  const match=/^(?:show me|show|open|highlight|take me to|move me to|navigate to|go to|switch to|where (?:is|are)) (?:the |my )?(.+?)(?: tab| section| panel)?$/.exec(text);
  if(!match)return;
  const targets=new Map([
    ['checkpoint','checkpoint'],['documents','documents'],['docs','documents'],['files','files'],['signals','signals'],
    ['incident signals','signals'],['investigation','investigate'],['plan investigation','investigate'],
    ['activity','activity'],['sources','sources'],['attached logs','attached.logs'],['attached tab logs','attached.logs'],
    ['attached history','attached.history'],['attached overview','attached.overview']
  ]);
  return targets.get(match[1]);
}

export function asksForSuggestion(command:string){
  return /^what do i (?:usually|normally|typically) do next(?: here| in this (?:task|project))?$/.test(command)||
    /^(?:what(?:'s| is)|(?:show|read|tell|give)(?: me)?) (?:my |the )?(?:private |personal |learned )?(?:next[ -]step suggestion|suggested next step|usual next step)$/.test(command);
}

// A request for private evidence is a local lookup, even if it sounds
// like a general question. Ordinary Chat can explain where to do it.
// Work by voice may use a scoped private research turn, never a connector.
export function privateEvidenceRequest(input:string):{kind:'library'|'connector'|'source';query?:string;number?:number}|undefined{
  const text=normalize(input).replace(/^(?:can|could|would) you (?:please )?/,'');
  const query=/^(?:search|check|ask|look (?:up )?in) (?:(?:my|our|the) )?(?:private )?(?:knowledge )?library (?:for |about )?(.+)$/.exec(text)?.[1]??
    /^what does (?:(?:my|our|the) )?(?:private )?(?:knowledge )?library (?:say|have|know) (?:about|on) (.+)$/.exec(text)?.[1]??
    /^(?:in|from|according to) (?:(?:my|our|the) )?(?:private )?(?:knowledge )?library[, ]+(.+)$/.exec(text)?.[1];
  if(query)return {kind:'library',query};
  if(/^(?:what|which|who|where|why|when|how|can|does|is|are|explain|tell|compare|summari[sz]e|describe|read|check|search|list)\b.*\b(?:(?:my|our|private|saved) (?:knowledge|library)|knowledge (?:library|sources?))\b/.test(text))
    return {kind:'library'};
  if(/^(?:(?:which|what) (?:mcp )?(?:connectors?|sources?|servers?) (?:has|have|contains?|lists?|offers?|holds?|can (?:find|read))\b|(?:what|which|who|where|why|when|how|can|does|is|are|explain|tell|compare|summari[sz]e|describe|read|check|search|list|inspect)\b.*\b(?:(?:my|our|saved|paired|configured|private) (?:mcp|connectors?|tool catalog)|mcp (?:resources?|connectors?) (?:for|with|about|named|called)))\b/.test(text))
    return {kind:'connector'};
  const numbered=/^(?:read|show|describe|explain|cite|what is|what was|where is)(?: me)? (?:the )?(?:source|citation|passage|excerpt) (?:number )?(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen)$/.exec(text);
  if(numbered){
    const number=numbered[1];
    return {kind:'source',number:/^\d+$/.test(number)?Number(number):[...numbers,'eleven','twelve','thirteen','fourteen','fifteen','sixteen'].indexOf(number)+1};
  }
  if(/^(?:(?:which|what) (?:source|passage|citation) (?:supports? (?:this|that|it|(?:the|your) answer)|did you (?:use|cite))|(?:what is|what was|show|read|cite) (?:the|your) (?:source|citation)(?: for (?:this|that|it))?|which source|where did (?:you (?:find|get) (?:that|this|it)|that come from))$/.test(text))
    return {kind:'source'};
}

export function privateEvidenceHint(kind:'library'|'connector'|'source'){
  if(kind==='connector')
    return 'Use “Open research panel” in Private commands. Search locally, then review the connector destinations and select one resource to read. No connector was contacted.';
  if(kind==='library')
    return 'In Private commands, say “Search my library for” followed by your question. Use “Open knowledge panel” to inspect the original sources.';
  return 'Use “Research” followed by your question in Private commands. Then ask “Which source?” or “Read passage one” for its citation.';
}

export function contextualRoute(input:string,scope:Scope){
  const prompt=normalize(input);
  const text=prompt.replace(/^(?:(?:can|could|would) you )?(?:tell me|show me) (?:please )?(?=(?:what|where|why|who|which|how|if) )/,'')
    .replace(/^and (?=what|who|where|which|how|the )/,'')
    .replace(/^what (?:is|are) its (status|progress|next steps?|blockers?|objective|goal|intent|open questions?)$/,'what is the $1 of that');
  if(/^(?:confirm|approve|authorize|accept|reject|apply|yes approve|go ahead and approve)\b/.test(text))
    return reply('No decision was recorded. In Rig for Mac, use Work by voice for reviewed private changes. Other decisions use their dedicated review controls.');
  if(/^(?:who are you|what are you|what is rig|are you rig|tell me about (?:rig|yourself)|introduce yourself)$/.test(text))
    return reply('I’m Rig, your engineering workspace assistant. I can help you find work, inspect saved context and prepare private reviews.');
  if(/^(?:what can (?:you|rig) (?:do|help (?:me|us) with)(?: here| for me)?|how can (?:you|rig) help(?: me)?|what are your capabilities|what do you do|what can i (?:do with|ask) (?:you|rig))$/.test(text))
    return reply('I can find projects and tasks, answer checkpoint questions and prepare plans and reviews. In a workspace, try “Go to Documents” or “Switch to another project”. You confirm where to go.');

  // Ordinary Chat can explain the exact private handoff, but cannot invoke it.
  // Keep the topic out of the hint and any connected Chat request. A
  // first-task brief here must not resolve to the ordinary inbox briefing.
  const library=libraryRequest(navigationCommand(text).replace(/^(?:i (?:want|need) (?:you )?to |please |(?:hey )?rig[, ]+|(?:can|could|would|will) you |let's ){1,4}/,''));
  if(library&&library.kind!=='help'){
    const example={list:'List my saved tools',rank:'Rank my saved tools for latency logs',
      brief:'Give me a first task brief',questions:'Which onboarding questions are unresolved?'}[library.kind];
    const topic=library.kind==='rank'?' Replace “latency logs” with your topic.':
      library.kind==='list'?'':' Open a task first or add “for” and a topic to the command.';
    return reply('Use Private commands on a private device profile. Try “'+example+'”.'+topic+
      ' In Studio, prefix the command with /do. No library or tool lookup has started.');
  }
  const panel=requestedPanel(input)??requestedPanel(text.replace(/^(?:show(?: me)?|where (?:is|are)|how (?:do|can) i (?:open|use|find)) (?:my )?/,'open '));
  if(panel&&settingsSection(panel)!==undefined)
    return reply('Use “Open '+panelLabel(panel)+'” in Private commands, even from Home. You can review saved settings there. No change, sample or provider check has started. In Studio, use /settings.');
  if(panel==='context')return reply('Select a private project, then use “Open repository map” in Private commands. Choose Compare tracked commits to review destinations before reading. In Studio, use /context-map.');
  if(panel==='journey')return reply('Open a private task and use “Open engineering journey” in Private commands to review its stages. In Studio, use /journey.');
  if(panel==='teaching'||panel==='siteJourney')return reply('In Rig for Mac, open a private task and use “Open '+panelLabel(panel)+'” in Private commands. Choose pages or review a specific site read there. No site was opened.');
  if(panel==='knowledge'||/^(?:(?:open|show|where is|how (?:do|can) i (?:open|use|find)) (?:my |the )?(?:knowledge (?:library|panel)|first[ -]task brief|onboarding)|how (?:do|can) i add (?:knowledge|(?:a )?knowledge source))$/.test(text))
    return reply('In Private commands, enter “Open knowledge panel”. Choose a private source to review or First task for a cited brief. Team and organization labels do not publish sources. In Studio, use /library or /onboard.');
  if(panel==='discovery'||/^(?:(?:open|show|where (?:is|are)|how (?:do|can) i (?:open|use|find)) (?:my |the )?(?:tool (?:discovery(?: panel)?|catalog)|saved tools)|how (?:do|can) i (?:discover|scan for) tools|(?:what|which) tools (?:are in (?:my |the )?(?:tool )?catalog|have i saved))$/.test(text))
    return reply('Use “Open tool discovery panel” in Private commands on a private device profile. Choose Saved tools to check your catalog or pick locations for a local scan. In Studio, use /tools. No tools were inspected.');
  if(panel)return reply('Use “Open '+panelLabel(panel)+'” in Private commands. Finish any pending review before changing panels.');
  if(library)return reply('Use Private commands on a private device profile, or /do in Studio. '+libraryVoiceHelp);
  const evidence=privateEvidenceRequest(text);
  if(evidence)return reply(privateEvidenceHint(evidence.kind));
  if(/^(?:research|look up in (?:my |the )?saved work) .+/.test(text))return reply(privateEvidenceHint('source'));

  if(/^(?:where (?:is|are)|how (?:do|can) i (?:open|use)|can you (?:control|see)) (?:the |my )?(?:screen|browser|desktop|offline browser|built.in browser|guide(?: and act)?|screen control)$/.test(text))
    return reply('In Rig for Mac, open a local task in Workspace. Guide & Act can highlight a control or request one navigation step. The offline browser is for practice pages only.');
  const focused=scope.focus?scope.rows.find(row=>sameTask(row,scope.focus!)):undefined;
  if(asksForSuggestion(text)){
    const focus=scope.focus;
    if(!focused||!focus||!scope.privateAccess(focus.projectId))return reply('Open a private task to check for a next-step suggestion.');
    const hint=nextStepSuggestion(scope.db,focus.projectId,scope.actor,focus);
    return reply(hint?'Private suggestion. '+hint.suggestion+' '+hint.reason:
      'There is no current private next-step suggestion for this task session.');
  }
  if(/^(?:what (?:can|do) you see(?: here| on (?:my|the) screen)?|what (?:am i looking at|is (?:on (?:my|the) screen|open|this screen))|which (?:tab|panel) (?:is open|am i in))$/.test(text)){
    if(!focused)return reply('I can see the work available in Rig. Open a task to give me its context.');
    return reply('You have '+title(focused)+' open in '+projectName(focused.projectName)+
      (scope.panel?' on the '+scope.panel+' panel':'')+'. I can use the task labels and answer saved-work questions.',[focused]);
  }
  if(/^(?:(?:what|which) (?:project|workspace) (?:am i|are we) (?:in|on|working in|working on)|what is (?:this|my|our|the selected|the current|my current) (?:project|workspace)|where am i(?: in rig)?)$/.test(text)){
    const project=focused?.projectName??scope.project?.name;
    return reply(project?'You’re in '+projectName(project)+'.':'You’re viewing all projects.');
  }
  if(/^(?:what (?:am i|are we) (?:working on|doing)(?: now)?|(?:what|which) (?:task|work item) (?:am i|are we) (?:on|working on)|what is (?:my|our|the) (?:(?:current|active|selected) )?(?:task|work))$/.test(text)){
    if(focused)return reply('You’re working on '+title(focused)+' in '+projectName(focused.projectName)+'.',[focused]);
    return reply(scope.rows.length?'No task is open. Choose from the saved work in this view.':'No task is open, and there is no saved work in this view.',scope.rows.slice(0,5));
  }
  if(/^(?:show(?: me)?|list|find) (?:all )?(?:(?:my|our|the) (?:work|tasks|work items)|tasks|work items)$|^what (?:work|tasks) do (?:i|we) have$/.test(text))
    return reply(scope.rows.length?'Here is the saved work in this view.':'There is no saved work in this view.',scope.rows.slice(0,5));

  if(/^why did (?:that|it|this) fail$/.test(text)){
    const prior=scope.previous();
    if(prior?.length&&prior.length>1)return reply('Which task failed? Choose its title or number.',prior);
    const row=prior?.[0]??focused;
    if(!row)return;
    const attempt=reveal(checkpoint(scope,row)?.failedApproaches,240);
    return reply(attempt?title(row)+'. The saved record of previous attempts says “'+attempt+'”':
      'I don’t have a saved failure for '+title(row)+'. What error did you see?',[row]);
  }
  const question=readQuestion(text)??(text.startsWith('what about ')?readQuestion('what is '+text.slice(11)):undefined);
  const reference=/^(?:(?:what|how) about|tell me about|show(?: me)?|open|resume|pick|choose|select|go to) (.+)$/.exec(text)?.[1]??text;
  const subject=question?.subject?.replace(/^(?:about|on|for)\s+/,'')??(question?undefined:reference);
  const position=subject!==undefined?positional(subject):undefined;
  const referring=subject!==undefined&&(position!==undefined||pronoun.test(subject));
  if(!question&&!referring)return;

  let targets:Data[]=[];
  if(referring){
    const previous=scope.previous();
    if(position!==undefined){
      if(!previous?.length)return reply('There’s no current list to select from. Ask to find the work first.');
      const selected=position===-1?previous.at(-1):previous[position];
      if(!selected)return reply('That number is outside the previous list. Choose one of the shown tasks.',previous);
      targets=[selected];
    }else if(previous&&previous.length>1){
      return reply('Which task do you mean? Use its title or position in the list.',previous);
    }else targets=previous?.length?previous:focused?[focused]:[];
  }else if(subject&&!own.test(subject)){
    targets=lookup(scope.rows,subject);
  }else if(focused){
    targets=[focused];
  }else if(!subject){
    targets=scope.previous()??[];
  }
  if(targets.length>1)return reply('Several tasks match. Choose one or ask by its exact reference.',targets);
  if(!targets.length)return reply('I couldn’t identify the task. Open a task or ask with its title or reference.');
  const row=targets[0];
  if(!question)return reply('You mean '+title(row)+' in '+projectName(row.projectName)+'.',[row]);
  const saved=checkpoint(scope,row);
  if(!saved)return reply('The saved checkpoint for '+title(row)+' is unavailable in this view.',[row]);
  const details=fields[question.kind].flatMap(key=>{
    const value=reveal(saved[key],240);
    return value?[labels[key]+value+(/[.!?…]$/.test(value)?'':'.')]:[];
  });
  return reply(details.length?title(row)+'. '+details.join(' '):
    'There’s no displayable '+(question.kind==='next'?'next step':question.kind==='tried'?'record of earlier attempts':question.kind==='open'?'open question':question.kind)+
    ' saved for '+title(row)+'.',[row]);
}
