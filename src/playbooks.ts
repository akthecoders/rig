import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {decodeIntegerRecord,digest,expected,fail,id,isRecord,missing,only,stale,textField,type Data} from './contracts.ts';
import type {JourneyApprovals} from './journey.ts';
import {sensitiveModelInput} from './source-checks.ts';

// A template belongs to one private project. A session keeps its own frozen
// definition, even if the template is later edited or removed.
export const playbookSchema=`
CREATE TABLE private_playbook_templates(
 project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 principal_id TEXT NOT NULL,authority TEXT NOT NULL,template_id TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision>0),definition TEXT NOT NULL CHECK(json_valid(definition)),
 PRIMARY KEY(project_id,principal_id,authority,template_id)
) STRICT;
CREATE TABLE private_playbook_runs(
 project_id TEXT NOT NULL,principal_id TEXT NOT NULL,authority TEXT NOT NULL,
 work_item_id TEXT NOT NULL,task_id TEXT NOT NULL,session_id TEXT NOT NULL,
 run_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),
 stopped INTEGER NOT NULL CHECK(stopped IN (0,1)),
 template_id TEXT NOT NULL,template_revision INTEGER NOT NULL CHECK(template_revision>0),
 definition TEXT NOT NULL CHECK(json_valid(definition)),decisions TEXT NOT NULL CHECK(json_valid(decisions)),
 PRIMARY KEY(project_id,principal_id,authority,work_item_id,task_id,session_id,run_id),
 FOREIGN KEY(project_id,work_item_id,task_id,session_id) REFERENCES sessions ON DELETE CASCADE
) STRICT;
CREATE UNIQUE INDEX private_playbook_current ON private_playbook_runs(
 project_id,principal_id,authority,work_item_id,task_id,session_id
) WHERE stopped=0;`;

type Step={
  id:string;label:string;prompt:string;required:boolean;after:string[];
  evidence:'note'|'goal'|'journey';stage?:string;
};
type Definition={version:1;name:string;steps:Step[]};
export function requiresIncident(steps:Pick<Step,'required'|'stage'>[]){
  return steps.some(step=>step.required&&step.stage==='diagnosis');
}
type Template={templateId:string;revision:string;definition:Definition};
type Decision={
  stepId:string;decision:'record'|'skip'|'reopen';reason:string;pin:string;goalId?:string;
};
type Run={
  runId:string;revision:string;stopped:boolean;templateId:string;templateRevision:string;
  definition:Definition;decisions:Decision[];
};
type Goal={goalId:string;revision:string;outcome:string;reportBasis:string};
type State='ready'|'blocked'|'recorded'|'skipped'|'stale';
type Progress={
  stepId:string;state:State;detail:string;canSkip:boolean;canRecord:boolean;canReopen:boolean;
  goalId?:string;reason?:string;
};
export type PlaybookLookup={
  goals:()=>Data[];
  journey:(stages:ReadonlySet<string>)=>JourneyApprovals;
};

const stages=new Set(['ticket','diagnosis','questions','evidence','design','implementation','testing','critique','handover']);
const boot=randomUUID();
const owner='project_id=? AND principal_id=? AND authority=?';
const scope=owner+' AND work_item_id=? AND task_id=? AND session_id=?';
const invalid=():never=>fail(400,'Use a version 1 playbook with one to twelve steps and at least one required step.');
const credential=(text:string)=>sensitiveModelInput(text)||/\bsk-[a-z0-9_-]{12,}/i.test(text)||
  /\b(?:password|passwd|secret|access[_-]?token|refresh[_-]?token|api[_-]?key|cookie|authorization)\s*[:=]\s*\S+/i.test(text);

function display(value:unknown,limit:number){
  const text=textField(value,limit);
  const normalized=text.normalize('NFKC');
  if(text!==text.trim()||/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(limit===500?text.replaceAll('\n',''):text)||
    credential(normalized)||/<\s*[/!?a-z][^>]*>|(?:javascript|vbscript)\s*:|data\s*:\s*text\/html|:\/\//iu.test(normalized))
    fail(400,'Use plain text without surrounding whitespace, credentials, markup or links.');
  return text;
}
function key(value:unknown){
  if(typeof value!=='string'||!/^[a-z][a-z0-9_-]{0,39}$/.test(value)||credential(value)||['constructor','prototype'].includes(value))
    fail(400,'Use a short lowercase step ID starting with a letter.');
  return value;
}
function parseStep(input:unknown):Step{
  if(!isRecord(input))return invalid();
  const {evidence,stage,required,after}=input;
  only(input,'id label prompt required after evidence'+(evidence==='journey'?' stage':''));
  if(!['note','goal','journey'].includes(evidence)||evidence==='journey'&&!stages.has(stage)||
    typeof required!=='boolean'||!Array.isArray(after)||after.length>11||new Set(after).size!==after.length)return invalid();
  return {id:key(input.id),label:display(input.label,80),prompt:display(input.prompt,500),
    required,after:after.map(key),evidence,...(evidence==='journey'&&{stage})};
}

// Order controls presentation only. Keys, never labels or row numbers, define
// prerequisites. A skipped optional step can never fulfill a required step.
export function readPlaybookDefinition(input:unknown):Definition{
  if(typeof input==='string'){
    if(Buffer.byteLength(input)>48*1024)fail(413,'Use at most 48 KiB of playbook JSON.');
    input=decodeIntegerRecord(input);
  }
  if(!isRecord(input))return invalid();
  only(input,'version name steps');
  if(input.version!==1||!Array.isArray(input.steps)||!input.steps.length||input.steps.length>12)return invalid();
  const steps:Step[]=input.steps.map(parseStep);
  const byId=new Map(steps.map(step=>[step.id,step]));
  if(byId.size!==steps.length)fail(400,'Give each playbook step a distinct ID.');
  if(!steps.some(step=>step.required))return invalid();
  const done=new Set<string>(),path=new Set<string>();
  function visit(step:Step){
    if(done.has(step.id))return;
    if(path.has(step.id))fail(400,'Remove the cycle in the playbook prerequisites.');
    path.add(step.id);
    for(const dependency of step.after){
      const before=byId.get(dependency);
      if(!before)fail(400,'Choose prerequisites from this playbook.');
      if(step.required&&!before.required)fail(400,'A required step cannot depend on an optional step.');
      visit(before);
    }
    path.delete(step.id);
    done.add(step.id);
  }
  steps.forEach(visit);
  const definition:Definition={version:1,name:display(input.name,80),steps};
  if(Buffer.byteLength(JSON.stringify(definition))>16*1024)fail(413,'Keep the compact playbook definition within 16 KiB.');
  return definition;
}

function template(row:Data):Template{
  return {templateId:row.template_id,revision:String(row.revision),definition:readPlaybookDefinition(row.definition)};
}
function run(row:Data):Run{
  return {runId:row.run_id,revision:String(row.revision),stopped:!!row.stopped,
    templateId:row.template_id,templateRevision:String(row.template_revision),
    definition:readPlaybookDefinition(row.definition),decisions:JSON.parse(row.decisions)};
}

// The caller evaluates goal metadata against the authorized session, including
// intake expiry and mapped source coverage. Never fetch passages here. A goal
// may include an engineer's own decision, even when its status is verified.
function verifiedGoals(lookup:PlaybookLookup){
  const goals=new Map<string,Goal>();
  const rows=lookup.goals();
  if(rows.length>64)stale();
  for(const row of rows){
    if(row.status!=='verified')continue;
    const {revision,outcome,reportBasis}=row,goalId=id(row.goalId);
    if(goals.has(goalId)||typeof revision!=='string'||!/^[1-9]\d*$/.test(revision)||
      typeof reportBasis!=='string'||!/^[0-9a-f]{64}$/.test(reportBasis))stale();
    if(typeof outcome!=='string'||!outcome.trim()||!outcome.isWellFormed()||[...outcome].length>2000||
      /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(outcome.replace(/[\n\r\t]/g,''))||credential(outcome.normalize('NFKC')))continue;
    goals.set(goalId,{goalId,revision,outcome,reportBasis});
  }
  return goals;
}

// Take one consistent set of current references per call. These lookups only
// consume private evidence. No playbook decision can mint a goal verdict,
// approve a journey stage or authorize a read, publication or other action.
function assess(run:Run,lookup:PlaybookLookup,origin:string,contextId:string){
  const {runId,templateId,templateRevision,revision,definition,stopped}=run;
  const steps=new Map(definition.steps.map(step=>[step.id,step]));
  const decisions=new Map(run.decisions.map(entry=>[entry.stepId,entry]));
  const goals=definition.steps.some(step=>step.evidence==='goal')?verifiedGoals(lookup):new Map<string,Goal>();
  const requested=new Set(definition.steps.flatMap(step=>step.stage?[step.stage]:[]));
  const approvals:JourneyApprovals=requested.size?lookup.journey(requested):new Map();
  const proofs=new Map([...requested].map(stage=>[stage,approvals.get(stage)?.proof]));
  const basis=digest(['playbook.v1',origin,runId,templateId,templateRevision,definition]);
  const reviewToken=digest([boot,contextId,basis,revision,stopped,run.decisions,[...goals],[...proofs]]);
  function pin(step:Step,decision:Decision['decision'],goalId?:string){
    if(decision!=='record')return digest([basis,step.id,decision]);
    const evidence=step.stage?proofs.get(step.stage):goalId?goals.get(goalId)?.reportBasis:null;
    const before=step.after.map(dependency=>decisions.get(dependency));
    return digest([basis,step.id,decision,before,goalId,evidence]);
  }
  const assessed=new Map<string,Progress>();
  function evaluate(step:Step):Progress{
    const previous=assessed.get(step.id);
    if(previous)return previous;
    const waiting=step.after.some(dependency=>evaluate(steps.get(dependency)!).state!=='recorded');
    const saved=decisions.get(step.id);
    const decided=!!saved&&saved.decision!=='reopen';
    const eligible=step.stage?!!proofs.get(step.stage):step.evidence==='goal'?goals.size>0:true;
    let state:State='ready',detail='Record your observation and the reason for it.';
    let reason:string|undefined,goalId:string|undefined;
    if(decided){
      const current=saved.pin===pin(step,saved.decision,saved.goalId);
      if(!current||saved.decision==='record'&&(waiting||!eligible||step.evidence==='goal'&&!goals.has(saved.goalId!))){
        state='stale';
        detail='A prerequisite, task or evidence reference changed. Reopen this step to review it again.';
      }else{
        state=saved.decision==='skip'?'skipped':'recorded';
        reason=saved.reason;
        goalId=saved.goalId;
        detail=state==='skipped'?'Skipped by choice. This cannot satisfy another step.':
          goalId?'You linked a current verified goal. Its checks may include human decisions.':
          step.stage?'You linked an accepted engineering stage.':'Recorded as a private observation.';
      }
    }else if(waiting){
      state='blocked';
      detail='Record all prerequisites first. A skipped step cannot satisfy a prerequisite.';
    }else if(!eligible){
      state='blocked';
      detail=step.stage?'Review and accept this stage in the engineering journey first.':
        'Review a goal in this session first. Only current verified goals can be linked.';
    }else if(step.stage)detail='Review the current engineering stage before linking it here.';
    else if(step.evidence==='goal')detail='Choose the verified goal that supports this step. Check the evidence and any human decisions.';
    if(saved?.decision==='reopen'&&saved.pin===pin(step,'reopen'))reason=saved.reason;
    const row:Progress={stepId:step.id,state,detail:stopped?'Stopped. Decisions are read-only. Evidence reflects the current session.':detail,
      canRecord:!stopped&&state==='ready',canSkip:!stopped&&!decided&&!step.required,canReopen:!stopped&&decided,
      ...(reason&&{reason}),...(goalId&&{goalId})};
    assessed.set(step.id,row);
    return row;
  }
  const progress=definition.steps.map(evaluate);
  const complete=definition.steps.every(step=>!step.required||assessed.get(step.id)?.state==='recorded');
  return {pin,steps,goals,assessed,view:{runId,revision,reviewToken,templateId,templateRevision,definition,progress,
    status:stopped?'stopped':complete?'complete':'open',
    goals:[...goals.values()].filter(goal=>!stopped||progress.some(row=>row.goalId===goal.goalId))
      .map(({goalId,revision,outcome})=>({goalId,revision,outcome}))}};
}

function decide(run:Run,a:Data,review:ReturnType<typeof assess>){
  const {steps,goals,assessed,pin}=review;
  const {decision}=a,stepId=key(a.stepId),step=steps.get(stepId),row=assessed.get(stepId);
  if(!step||!row||!['record','skip','reopen'].includes(decision))fail(400,'Choose a current step and decision.');
  if(!(decision==='record'?row.canRecord:decision==='skip'?row.canSkip:row.canReopen))
    fail(409,'This step cannot take that decision. Review the current prerequisites and evidence.');
  const reason=display(a.reason,500);
  let goalId:string|undefined;
  if(decision==='record'&&step.evidence==='goal'){
    goalId=id(a.goalId);
    if(!goals.has(goalId))stale();
  }else if(a.goalId!==undefined)fail(400,'Choose a goal only when recording a goal step.');
  const discard=new Set([stepId]);
  if(decision==='reopen'){
    // A user may have reordered the steps. Invalidate the transitive closure
    // in the dependency graph, never a suffix of the display order.
    for(let size=0;size!==discard.size;){
      size=discard.size;
      for(const step of steps.values())if(step.after.some(k=>discard.has(k)))discard.add(step.id);
    }
  }
  run.decisions=run.decisions.filter(d=>!discard.has(d.stepId));
  run.decisions.push({stepId,decision,reason,pin:pin(step,decision,goalId),...(goalId&&{goalId})});
}

// The caller checks private project authority and session access in the same
// transaction as the write and its local receipt. No client chooses the owner.
export function playbook(db:DatabaseSync,ctx:Data,op:string,a:Data,lookup:PlaybookLookup):Data{
  const {profileId,deviceId,principalId,generation,projectId,taskRevision,contextId,checkoutGeneration}=ctx;
  if(!['feature','incident','design','local'].includes(ctx.kind)||ctx.target!=='checkout'||
    typeof checkoutGeneration!=='string'||!/^(0|[1-9]\d*)$/.test(checkoutGeneration)||
    !db.prepare('SELECT 1 FROM store_identity WHERE profile_id=? AND device_id=? AND principal_id=? AND generation=?')
      .get(id(profileId),id(deviceId),id(principalId),id(generation)))missing();
  const authority=digest([profileId,deviceId,generation]);
  const project=[id(projectId),principalId,authority];
  const session=[...project,id(ctx.workItemId),id(ctx.taskId),id(ctx.sessionId)];
  const origin=digest([session,ctx.kind,taskRevision,checkoutGeneration]);
  const review=(current:Run)=>assess(current,lookup,origin,contextId);
  if(op==='playbook.preview')return {definition:readPlaybookDefinition(a.definition)};
  if(op==='playbook.list'){
    const templates=db.prepare('SELECT * FROM private_playbook_templates WHERE '+owner+' ORDER BY rowid DESC')
      .all(...project).map(template);
    const current=db.prepare('SELECT * FROM private_playbook_runs WHERE '+scope+' AND stopped=0').get(...session);
    const history=db.prepare("SELECT run_id AS runId,json_extract(definition,'$.name') AS name,"+
      "CAST(revision AS TEXT) AS revision,CAST(template_revision AS TEXT) AS templateRevision,'stopped' AS status "+
      'FROM private_playbook_runs WHERE '+scope+' AND stopped=1 ORDER BY rowid DESC LIMIT 64').all(...session);
    return {templates,run:current?review(run(current)).view:null,history};
  }
  if(op!=='playbook.get')expected(a.expectedTaskRevision,taskRevision);
  if(op==='playbook.save'||op==='playbook.remove'||op==='playbook.start'){
    if(op==='playbook.save'&&a.templateId===undefined){
      if(a.expectedRevision!==undefined)fail(400,'Choose a saved template to revise it.');
      const definition=readPlaybookDefinition(a.definition),templateId=randomUUID();
      if(Number(db.prepare('SELECT count(*) AS n FROM private_playbook_templates WHERE '+owner).get(...project)?.n)>=12)
        fail(413,'Keep up to twelve private playbook templates in this project.');
      db.prepare('INSERT INTO private_playbook_templates VALUES(?,?,?,?,1,?)').run(...project,templateId,JSON.stringify(definition));
      return {templateId,revision:'1',definition};
    }
    const templateId=id(a.templateId),keys=[...project,templateId],where=owner+' AND template_id=?';
    const row=db.prepare('SELECT * FROM private_playbook_templates WHERE '+where).get(...keys);
    // The caller already has access to this task and project. A deleted
    // selection is a stale edit, not a reason to lock the workspace. Keep
    // IDs from outside this owner's library indistinguishable from deletion.
    if(!row)stale();
    const draft=template(row);
    expected(a.expectedRevision,draft.revision);
    if(op==='playbook.remove'){
      if(db.prepare('DELETE FROM private_playbook_templates WHERE '+where+' AND revision=?').run(...keys,row.revision).changes!==1)stale();
      return {templateId,revision:draft.revision,removed:true};
    }
    if(op==='playbook.save'){
      const definition=readPlaybookDefinition(a.definition);
      if(db.prepare('UPDATE private_playbook_templates SET definition=?,revision=revision+1 WHERE '+where+' AND revision=?')
        .run(JSON.stringify(definition),...keys,row.revision).changes!==1)stale();
      return {templateId,revision:String(Number(draft.revision)+1),definition};
    }
    if(db.prepare('SELECT 1 FROM private_playbook_runs WHERE '+scope+' AND stopped=0').get(...session))
      fail(409,'Stop the current playbook before starting another one.');
    if(ctx.kind!=='incident'&&requiresIncident(draft.definition.steps))
      fail(409,'This playbook requires an incident journey. Open an incident or adapt a copy of the playbook.');
    if(Number(db.prepare('SELECT count(*) AS n FROM private_playbook_runs WHERE '+scope).get(...session)?.n)>=64)
      fail(413,'Session playbook limit reached.');
    const current:Run={runId:randomUUID(),revision:'1',stopped:false,templateId,
      templateRevision:draft.revision,definition:draft.definition,decisions:[]};
    db.prepare("INSERT INTO private_playbook_runs VALUES(?,?,?,?,?,?,?,1,0,?,?,?,'[]')")
      .run(...session,current.runId,templateId,row.revision,row.definition);
    return review(current).view;
  }
  if(!['playbook.get','playbook.stop','playbook.decide'].includes(op))missing();
  const keys=[...session,id(a.runId)],where=scope+' AND run_id=?';
  const row=db.prepare('SELECT * FROM private_playbook_runs WHERE '+where).get(...keys);
  if(!row)missing();
  const current=run(row);
  if(op==='playbook.get')return review(current).view;
  expected(a.expectedRevision,current.revision);
  if(current.stopped)fail(409,'This playbook run has stopped.');
  const before=review(current);
  if(a.reviewToken!==before.view.reviewToken)stale();
  if(op==='playbook.stop')current.stopped=true;
  else decide(current,a,before);
  if(db.prepare('UPDATE private_playbook_runs SET revision=revision+1,stopped=?,decisions=? WHERE '+where+' AND revision=? AND stopped=0')
    .run(Number(current.stopped),JSON.stringify(current.decisions),...keys,row.revision).changes!==1)stale();
  current.revision=String(Number(current.revision)+1);
  const after=review(current);
  // An expiring observation can cross its deadline during evaluation. The
  // enclosing writer transaction rolls back a decision that already went stale.
  if(op==='playbook.decide'&&a.decision==='record'&&after.assessed.get(a.stepId)?.state!=='recorded')stale();
  return after.view;
}
