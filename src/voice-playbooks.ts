import {digest,revisionText,type Data} from './contracts.ts';
import {requiresIncident} from './playbooks.ts';
import {sensitive} from './retrieval/runtime-rank.ts';
import {sensitiveModelInput} from './source-checks.ts';
import {ordinal} from './voice-work-lists.ts';
import type {VoiceResult,VoiceWork} from './voice-work.ts';

export const playbookVoiceHelp:string[]=[
  'Playbooks · List playbooks, more playbooks, show playbook one, start playbook one. Show playbook progress, next playbook steps, more playbook steps, read playbook step two. Use numbers from the current spoken page.',
  'Playbook decisions · Record playbook step one because I reviewed the timeline. List playbook goals, more playbook goals, record playbook step two with goal one because it covers the risk. Skip playbook step three because it is optional. Reopen playbook step one because the evidence changed. Stop playbook. Each change needs review. No work is executed.'
];
export const voicePlaybookChoices:string[]=['list playbooks','show playbook progress','next playbook steps','list playbook goals'];

type List='templates'|'steps'|'goals';
type Page={indices:number[];offset:number;ready:boolean;expires:number};
type Selection={basis:string}&Partial<Record<List,Page>>;
type Step={id:string;label:string;prompt:string;required:boolean;after:string[];evidence:string;stage?:string};
type Definition={name:string;steps:Step[]};
type Progress={stepId:string;state:string;detail:string;canRecord:boolean;canSkip:boolean;canReopen:boolean;reason?:string};
type Goal={goalId:string;revision:string;outcome:string};
type Run={definition:Definition;progress:Progress[];goals:Goal[];status:string;runId:string;revision:string;templateRevision:string;reviewToken:string};
type Template={templateId:string;revision:string;definition:Definition};
type Decision='record'|'skip'|'reopen';

const panel={summary:'Review this private content in the Playbooks panel. It cannot be read or changed by voice.'};
const reasonHelp={summary:'Give a short plain reason after “because”, without credentials, links or private paths.'};
const prompt:Record<List,string>={templates:'list playbooks',steps:'show playbook progress',goals:'list playbook goals'};
const plural:Record<List,string>={templates:'playbooks',steps:'playbook steps',goals:'playbook goals'};
const refresh=(list:List)=>({summary:'That number is unavailable or the list changed. Say “'+prompt[list]+'” and choose a number from the current page.'});

function plain(value:string,limit:number){
  if(!value||value.length>limit||!value.isWellFormed())return;
  const normalized=value.normalize('NFKC');
  if(sensitive(normalized)||sensitiveModelInput(normalized)||
    /[<>\u2028\u2029]|(?:javascript|vbscript)\s*:|data\s*:\s*text\/html|(?:^|\s)(?:[a-z]:[\\/]|~?\/\w|\.\.?\/\w)/iu.test(normalized))return;
  return value.trim().replace(/\s+/gu,' ')||undefined;
}

// Match the daemon's command normalization but keep the dictated case. Never
// silently truncate a decision or use a model's paraphrase as its reason.
function reason(w:VoiceWork,suffix:string){
  if(/[\p{Cc}\p{Cf}]/u.test(w.text))return;
  const raw=w.text.normalize('NFKC').replace(/’/g,"'").replace(/\s+/gu,' ').trim()
    .replace(/[.!?]+$/u,'').trim().replace(/[, ]+please$/iu,'').trim();
  const offset=raw.toLowerCase().lastIndexOf(suffix);
  if(offset<0||raw.slice(offset).toLowerCase()!==suffix)return;
  return plain(raw.slice(offset),300);
}

function position(value:string){
  const match=/^(twenty|thirty|forty|fifty|sixty)(?:[ -](one|two|three|four|five|six|seven|eight|nine))?$/.exec(value);
  if(!match)return ordinal(value);
  const tens=['twenty','thirty','forty','fifty','sixty'].indexOf(match[1])+2;
  return tens*10+(match[2]?ordinal(match[2])+1:0)-1;
}

function visible(page:Page|undefined,index:number){
  return !!page&&performance.now()<page.expires&&page.indices.includes(index);
}

function listing(state:Selection,list:List,rows:string[],heading:string,move=0,ready=false):VoiceResult{
  const previous=state[list];
  if(move&&(!previous||performance.now()>=previous.expires))return refresh(list);
  const indices=rows.flatMap((row,i)=>row?[i]:[]);
  const size=list==='goals'?3:5;
  const offset=move&&previous?previous.offset+move*size:0;
  if(!indices.length){
    delete state[list];
    return {summary:heading};
  }
  if(offset<0||offset>=indices.length)return {summary:'No more '+plural[list]+' in that direction. The current page is unchanged.'};
  const page=indices.slice(offset,offset+size);
  state[list]={indices:page,offset,ready,expires:performance.now()+300000};
  const more=offset+size<indices.length?' Say more '+plural[list]+'.':'';
  return {summary:heading+' '+page.map(i=>(i+1)+'. '+rows[i]+'.').join(' ')+more};
}

function requirement(step:Step){
  return (step.required?'required':'optional')+', needs '+(step.stage?'accepted journey stage '+step.stage:
    step.evidence==='goal'?'a verified goal':'a private note');
}
function dependencies(step:Step,steps:Step[]){
  return step.after.length?'. Requires steps '+step.after.map(id=>steps.findIndex(item=>item.id===id)+1).join(', '):'';
}
function progress(run:Run){
  const required=run.definition.steps.filter(step=>step.required);
  const done=required.filter(step=>run.progress.some(row=>row.stepId===step.id&&row.state==='recorded')).length;
  const stale=run.progress.filter(row=>row.state==='stale').length;
  return done+' of '+required.length+' required steps recorded.'+(stale?' '+stale+' stale. Reopen stale steps before recording again.':'');
}

function showSteps(state:Selection,run:Run,ready:boolean,move:number){
  if(move)ready=!!state.steps?.ready;
  const rows=run.progress.map((row,i)=>{
    if(ready&&!row.canRecord)return '';
    const step=run.definition.steps[i];
    return (plain(step.label,80)??'Use the panel')+', '+row.state+', '+requirement(step);
  });
  const heading=run.definition.name+'. '+progress(run)+(ready?
    rows.some(Boolean)?' Ready to record.':' No ready steps. Say show playbook progress.':'');
  return listing(state,'steps',rows,heading,move,ready);
}

// Reopening invalidates the dependency graph, including decisions that
// appear before the selected row. The daemon applies the actual change.
function consequences(run:Run,step:Step){
  const impacted=new Set([step.id]);
  for(let previous=0;previous!==impacted.size;){
    previous=impacted.size;
    for(const item of run.definition.steps)if(item.after.some(key=>impacted.has(key)))impacted.add(item.id);
  }
  const affected:string[]=[];
  for(const [i,row] of run.progress.entries()){
    if(row.stepId===step.id||!impacted.has(row.stepId)||!row.canReopen&&!row.reason)continue;
    const label=plain(run.definition.steps[i].label,80);
    if(!label)return;
    affected.push((i+1)+'. '+label);
  }
  return 'This clears the current decision.'+(affected.length?' Also clear dependent decisions on steps '+affected.join(', ')+'.':
    ' No other recorded decisions will be cleared.');
}

export async function voicePlaybooks(w:VoiceWork,lab:boolean,task:Data|undefined):Promise<VoiceResult|undefined>{
  if(!/\bplay ?books?\b/u.test(w.command))return;
  const c=w.command.replace(/\bplay ?books?\b/u,word=>word.replace(' ',''));
  if(/^(?:help (?:with|on)|show commands for) playbooks?$/.test(c))
    return {summary:playbookVoiceHelp.join(' ')};
  const list=/^(?:list|show|read) (?:me )?(?:my |the |private )?(?:playbooks|playbook templates)$/.test(c);
  const template=/^(show|read|start) (?:the |my )?playbook (?:template )?(?:number )?([a-z0-9]+)$/.exec(c);
  const status=/^(?:(?:show|read|list) (?:me )?)?(?:my |the |current )?playbook(?: progress| status| steps)?$/.test(c);
  const ready=/^(?:(?:show|read|list) (?:the )?)?(?:next|ready) playbook steps?$/.test(c)||
    /^what(?:'s| is) next (?:for|in) (?:my |the |this )?playbook$/.test(c);
  const goals=/^(?:list|show|read) (?:my |the )?(?:verified )?playbook goals$/.test(c);
  const page=/^(?:(?:read|show) )?(more|previous|next) (playbooks|playbook steps|playbook goals)$/.exec(c);
  const read=/^(?:show|read|describe) (?:the )?playbook step (?:number )?([a-z0-9]+)$/.exec(c);
  const decision=/^(record|skip|reopen) (?:the )?playbook step (?:number )?([a-z0-9]+)(?: (?:with|using) (?:playbook )?goal (?:number )?([a-z0-9]+(?:[ -][a-z]+)?))? because (.+)$/u.exec(c);
  const stop=/^stop (?:the |my |this |current )?playbook$/.test(c);
  if(!(list||status||ready||goals||page||read||decision||stop||template)){
    // Leave payloads of other commands (a file named Playbook, a dictated
    // next step, a research topic) to their own explicit handlers.
    if(!/^(?:(?:\w+ ){0,2}(?:my |the |a |this |current |private |next |verified )?playbooks?\b|(?:what|which|how|why)\b)/.test(c)||
       /^(?:research |(?:open|read|show|create|edit|update|change) (?:my |the |a )?(?:file|document|project|task|assignment|goal)\b)/.test(c))return;
    return {summary:'Use private playbook commands only. Say help with playbooks. Nothing was changed.'};
  }
  if(lab||!task||!w.focus.taskId||!w.focus.sessionId||task.projectId!==w.projectId||
    task.workItemId!==w.focus.workItemId||task.taskId!==w.focus.taskId)
    return {summary:'Open a private task before using playbooks.'};
  const why=decision&&reason(w,decision[4]);
  if(decision&&!why)return reasonHelp;
  // Use the owner-filtered task already matched to this foreground session.
  // playbook.list and every write independently recheck session access.
  const taskRevision=revisionText(task.taskRevision);
  const {templates,run,history}=await w.call('playbook.list') as {templates:Template[];run:Run|null;history:Data[]};
  const basis=digest([w.projectId,w.focus,taskRevision,templates,run,history]);
  if(w.state.playbookPage?.basis!==basis)w.state.playbookPage={basis};
  const state:Selection=w.state.playbookPage;
  const move=page&&!ready?(page[1]==='previous'?-1:1):0;

  const review=(op:'playbook.start'|'playbook.stop'|'playbook.decide',label:string,details:string,input:Data,summary:string)=>{
    // A long review cannot extend the time to use a spoken number. Only
    // the pages actually used by this action constrain its deadline.
    const selectionExpires=op==='playbook.start'?state.templates!.expires:op==='playbook.decide'?
      Math.min(state.steps!.expires,input.goalId?state.goals!.expires:Infinity):undefined;
    return w.review(label,details,{op,basis,input,selection:state,selectionExpires},async()=>{
      delete w.state.playbookPage;
      if(op==='playbook.start')await w.call('playbook.start',input);
      else if(op==='playbook.stop')await w.call('playbook.stop',input);
      else await w.call('playbook.decide',input);
      // The active file or document has not changed. Reloading it here
      // would discard its transient inspection or editing position.
      return {summary};
    });
  };

  if(list||page?.[2]==='playbooks'){
    const rows=templates.map(t=>plain(t.definition.name,80)?t.definition.name+', revision '+t.revision:'Use the panel');
    return listing(state,'templates',rows,rows.length?'Private templates. Say show playbook followed by a number.':
      'No private templates. Open the Playbooks panel to create one.',move);
  }
  if(template&&!status&&!goals&&!ready){
    const i=position(template[2]);
    if(!visible(state.templates,i))return refresh('templates');
    const {definition,templateId,revision}=templates[i];
    const {name,steps}=definition;
    if(!plain(name,80)||steps.some(step=>!plain(step.label,80)||!plain(step.prompt,500)))return panel;
    const title='Playbook '+(i+1)+'. '+name+', revision '+revision+'.';
    const description=steps.map((step,index)=>(index+1)+'. '+step.label+', '+requirement(step)+dependencies(step,steps)+'.').join('\n');
    if(template[1]!=='start')return {summary:title+' '+steps.map((step,index)=>(index+1)+'. '+step.label+'.').join(' '),detail:description};
    if(run)return {summary:'This session already has a playbook. Review its progress and stop it separately before starting another.'};
    if(history.length>=64)return {summary:'This session has reached its playbook limit. Open a new session first.'};
    if(task.kind!=='incident'&&requiresIncident(steps))
      return {summary:'This playbook requires an incident journey. Open an incident or adapt a copy of the playbook.'};
    return review('playbook.start','Start a private playbook',title+' Keep this version for this session. No steps will execute.\n'+description,
      {expectedTaskRevision:taskRevision,templateId,expectedRevision:revision},'Private playbook started. Say show playbook progress.');
  }
  if(!run||run.status==='stopped')return {summary:'No current playbook in this session. Say list playbooks.'};
  const {runId,revision,reviewToken,definition,progress:rows}=run;
  const {name,steps}=definition;
  if(!plain(name,80))return panel;
  const input={expectedTaskRevision:taskRevision,runId,expectedRevision:revision,reviewToken};
  if(status||ready||page?.[2]==='playbook steps')return showSteps(state,run,ready,move);
  if(goals||page?.[2]==='playbook goals'){
    const choices=run.goals.map(goal=>plain(goal.outcome,240)??'Use the panel');
    return listing(state,'goals',choices,choices.length?'Verified goals for this playbook. Checks may include human decisions.':
      'No verified goals available to link in this playbook.',move);
  }
  const title=name+'. Template revision '+run.templateRevision+', session record revision '+revision+'.';
  if(stop)return review('playbook.stop','Stop the current private playbook',title+' '+progress(run)+
    ' Keep this record as read-only history. No further decisions can be made in it. This does not stop any external work.',
    input,'Stopped the private playbook. Its history is read-only.');
  const i=position(read?.[1]??decision![2]);
  if(!visible(state.steps,i))return refresh('steps');
  const step=steps[i],row=rows[i],text=plain(step.prompt,500);
  if(!plain(step.label,80)||!text)return panel;
  const description='Step '+(i+1)+'. '+step.label+', '+requirement(step)+dependencies(step,steps)+'. '+row.state+'.';
  if(read)return {summary:description+' '+row.detail+' Saved prompt. '+text};
  if(!decision||!why)return reasonHelp;
  const action=decision[1] as Decision;
  if(!(action==='record'?row.canRecord:action==='skip'?row.canSkip:row.canReopen))
    return {summary:description+' That decision is unavailable. '+row.detail};
  let goal:Goal|undefined,detail='';
  if(action==='record'&&step.evidence==='goal'){
    if(!decision[3])return {summary:'List playbook goals, then record the step with a specific goal number and a reason.'};
    const index=position(decision[3]);
    if(!visible(state.goals,index))return refresh('goals');
    goal=run.goals[index];
    const outcome=plain(goal.outcome,240);
    if(!outcome)return panel;
    detail='Link verified goal '+(index+1)+', revision '+goal.revision+'. '+outcome+'. Its checks may include human decisions.';
  }else if(decision[3])return {summary:'Only recording a goal step accepts a goal number.'};
  else if(action==='reopen'){
    const impact=consequences(run,step);
    if(!impact)return panel;
    detail=impact;
  }else if(action==='skip')detail='Skipping this optional step cannot satisfy a prerequisite.';
  else if(step.stage)detail='Link the existing accepted '+step.stage+' stage. No new approval is granted.';
  const change={...input,stepId:step.id,decision:action,reason:why,...(goal&&{goalId:goal.goalId})};
  return review('playbook.decide',({record:'Record',skip:'Skip',reopen:'Reopen'})[action]+' a private playbook step',
    [title,description,'Saved prompt. '+text,detail,'Your reason. '+why,'Only private progress changes. No work will execute.'].filter(Boolean).join('\n'),
    change,'Private step '+(i+1)+' '+({record:'recorded',skip:'skipped',reopen:'reopened'})[action]+'. Say show playbook progress.');
}
