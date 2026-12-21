import type {DatabaseSync} from 'node:sqlite';
import {digest, expected, fail, id, isRecord, missing, stale, textField, type Data} from './contracts.ts';
import {sourceWorkspace, unified} from './source-files.ts';
import {snapshotEvidenceId} from './snapshot-evidence.ts';
import {delivery} from './delivery/index.ts';
import {readCheckReport} from './delivery/check-evidence.ts';
import {Fault} from './registry.ts';

export const journeySchema = `
CREATE TABLE engineering_journey_events (
  project_id TEXT NOT NULL, work_item_id TEXT NOT NULL, task_id TEXT NOT NULL, session_id TEXT NOT NULL,
  principal_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
  stage TEXT NOT NULL, action TEXT NOT NULL, created_at INTEGER NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body)),
  PRIMARY KEY(project_id,work_item_id,task_id,session_id,principal_id,revision),
  FOREIGN KEY(project_id,work_item_id,task_id,session_id) REFERENCES sessions ON DELETE CASCADE
) STRICT;`;

const phases = ['ticket', 'questions', 'evidence', 'design', 'implementation', 'testing', 'critique', 'handover'] as const;
type Phase = typeof phases[number] | 'diagnosis';
type Kind = 'feature' | 'incident';
type Verdict = 'passed' | 'failed' | 'blocked' | 'not_run';
type TestingEvidence = {status:'manual'|'incomplete'|'conflict'|'reported';reason:string;pin?:string};
type FileProof = {fileId:string; name:string; kind:string; revision:string; baseDigest:string; draftRevision:string; baseOnly:boolean};
type Analysis = {
  investigationId:string; purpose:string; title:string; summary:string; text:string; gaps:string[];
  citations:{fileId:string; name:string; revision:string; line:number; excerpt:string}[];
  reviewed:FileProof[]; links:Data[];
};
type Step = {
  text:string; files:FileProof[]; links:Data[]; analysis?:Analysis; verdict?:Verdict;
  implementationPin?:string; testingPin?:string;
  diffs?:{fileId:string; name:string; diff:string}[];
  decision?:'accept'|'revise'; note?:string; approvalDigest?:string;
};
type Journey = {kind:Kind; steps:Partial<Record<Phase, Step>>};
type Stored = {revision:string; state?:Journey};
type Action = 'started'|'restarted'|'submitted'|'accepted'|'changes_requested'|'diagnosis_prepared'|'research_prepared';
type Status = 'ready'|'waiting'|'pending'|'accepted'|'changes_requested'|'stale';
export type JourneyApprovals=Map<string,{proof:string;kinds:Set<string>}>;

const where='project_id=? AND work_item_id=? AND task_id=? AND session_id=? AND principal_id=?';
const order=(kind:Kind):Phase[]=>kind==='incident'?['ticket','diagnosis',...phases.slice(1)]:[...phases];
const labels:Record<Phase,string>={
  ticket:'Review the requested outcome and the source snapshot.',
  diagnosis:'Compare recorded timing and signals. Separate observations, hypotheses and missing evidence.',
  questions:'Define the questions that must be answered before choosing a design.',
  evidence:'Run the approved read plan and review the evidence and its limits.',
  design:'Record the chosen approach, alternatives, compatibility constraints and risks.',
  implementation:'Select saved private drafts and review the exact proposed diff.',
  testing:'Record focused findings and attach the results for this revision.',
  critique:'Use a fresh review investigation of the proposed revision and record remaining issues.',
  handover:'Review the local handover and identify ownership, follow-up and rollback conditions.',
};
const suggestions:Record<Phase,string[]>={
  ticket:['What observed outcome or acceptance example defines success?'],
  diagnosis:['When did the signal first change?', 'What reliable evidence connects the symptoms with a candidate cause?'],
  questions:['Which callers or owners could be affected?', 'Which boundary, failure case or open decision constrains the change?'],
  evidence:['Which sources answer each question?', 'Which required observations are still missing?'],
  design:['What alternatives were considered?', 'How will compatibility and rollback be handled?'],
  implementation:['Do the changed lines match the accepted design and its scope?'],
  testing:['What result was observed at the critical boundary and for an unchanged caller?', 'What remains untested?'],
  critique:['What contradicts the proposed conclusion?', 'Which regression or operational failure is still plausible?'],
  handover:['Who owns the next decision?', 'What evidence should trigger rollback or a follow-up?'],
};
const reviewVerdicts = new Set(['passed','failed','blocked','not_run']);
const trim = (value:unknown, limit:number) => Array.from(String(value??'')).slice(0,limit).join('').toWellFormed();
const incomplete:TestingEvidence={status:'incomplete',
  reason:'Attach a current candidate, withheld or retest report from a reviewed comparison for these exact drafts. Then resubmit testing.'};
const conflict:TestingEvidence={status:'conflict',
  reason:'A reported failure or conflicting observation prevents a pass. Review the results and attach the corrected comparison.'};

function resultKind(text:string) {
  if(!text.trimStart().startsWith('{'))return;
  // Keep damaged exports and duplicate keys out of the free-form notes path.
  if(/"kind"\s*:\s*"delivery-checks"/u.test(text))return 'checks';
  try{
    const row=JSON.parse(text);
    if(!isRecord(row))return;
    if(row.kind==='delivery-checks')return 'checks';
    // A projected log counter is telemetry even when copied or annotated.
    if('at' in row&&'windowSeconds' in row&&
      (row.kind==='logs'&&'pattern' in row&&'count' in row||row.kind==='metrics'&&'metric' in row&&'value' in row))return 'telemetry';
  }catch{return}
}

function proof(file:Data):FileProof {
  const {fileId,name,kind,revision,baseDigest,draftRevision}=file;
  return {fileId,name,kind,revision,baseDigest,draftRevision,baseOnly:!file.hasDraft};
}

function backend(db:DatabaseSync,ctx:Data,approvalOnly=false) {
  const keys=[ctx.projectId,ctx.workItemId,ctx.taskId,ctx.sessionId,ctx.principalId];
  const workspace=sourceWorkspace(db,ctx.projectId,ctx);
  const files=new Map<string,Data>();
  if(!approvalOnly)for(const file of workspace.list())files.set(file.fileId,file);
  const sourceAllowed=(source:Data,current:boolean)=>isRecord(source)&&ctx.sourceAllowed(source,current);
  const latest=():Stored=>{
    const row=db.prepare('SELECT revision,body FROM engineering_journey_events WHERE '+where+' ORDER BY revision DESC LIMIT 1').get(...keys);
    return row?{revision:String(row.revision),state:JSON.parse(String(row.body))}:{revision:'0'};
  };
  function record(state:Journey,prior:Stored,stage:Phase,action:Action) {
    if(Number(prior.revision)>=128)fail(413,'Engineering journey history limit reached.');
    const revision=Number(prior.revision)+1;
    const body=JSON.stringify(state);
    if(Buffer.byteLength(body)>196000)fail(413,'Engineering journey evidence exceeds its storage limit.');
    db.prepare('INSERT INTO engineering_journey_events VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(...keys,revision,stage,action,Date.now(),body);
    return view({revision:String(revision),state});
  }
  function selected(ids:unknown):Data[] {
    if(ids===undefined)return [];
    if(!Array.isArray(ids)||ids.length>10||new Set(ids).size!==ids.length)fail(400,'Choose up to ten private snapshot IDs.');
    return ids.map(value=>{
      const file=files.get(id(value));
      if(!file)missing();
      if(file.conflict)fail(409,'Review the changed snapshot base first.', 'FILE_REVIEW');
      return workspace.open(file.fileId);
    });
  }
  function link(file:Data) {
    const result=ctx.resolveSource(snapshotEvidenceId(file,ctx.sessionId));
    if(!sourceAllowed(result,true))stale();
    return result as Data;
  }
  function exact(file:FileProof,baseline=false) {
    const now=files.get(file.fileId);
    return !!now&&file.revision===now.revision&&file.baseDigest===now.baseDigest&&
      (baseline&&file.baseOnly||!now.conflict&&file.draftRevision===now.draftRevision);
  }
  // Evaluate once per synchronous read, including playbook and later-stage
  // checks. The implementation's links and files are in the same order.
  const implementations=new WeakMap<Step,{current:boolean;unavailable:boolean;pin?:string}>();
  function implementation(step:Step,state:Journey){
    const cached=implementations.get(step);
    if(cached)return cached;
    const changed=step.files.flatMap(({fileId},index)=>step.diffs?.some(diff=>diff.fileId===fileId)?
      [{fileId,source:step.links[index]}]:[]);
    if(!changed.length||changed.length!==step.diffs?.length||changed.some(row=>!isRecord(row.source)))
      return {current:false,unavailable:true,pin:undefined};
    const status=delivery(db,ctx.projectId,ctx).implementationLinks(changed,state.steps.ticket?.files[0]?.fileId);
    implementations.set(step,status);
    return status;
  }
  function testEvidence(step:Step,state:Journey,selected?:Data[]):TestingEvidence {
    if(step.files.some(file=>!exact(file)))return incomplete;
    const reports:{fileId:string;deliveryId:string;revision:string;bundleDigest:string}[]=[];
    let invalid=false,manual=false,candidate=false,telemetry=false;
    for(const file of step.files){
      if(!['ci','logs','metrics'].includes(file.kind))continue;
      const current=selected?.find(row=>row.fileId===file.fileId)??workspace.open(file.fileId);
      const base=resultKind(current.base),draft=current.hasDraft?resultKind(current.text):undefined;
      if(!/^Checks\/[0-9a-f]{32}\.json$/u.test(file.name)&&base!=='checks'&&draft!=='checks'){
        if(file.kind==='metrics'||base==='telemetry'||draft==='telemetry')telemetry=true;
        else if(current.text.trim())manual=true;
        continue;
      }
      if(file.kind!=='ci'||current.hasDraft){invalid=true;continue}
      let report:ReturnType<typeof readCheckReport>;
      try{report=readCheckReport(current.base)}
      catch(error){
        if(!(error instanceof Fault&&error.status===400))throw error;
        invalid=true;
        continue;
      }
      if(report.stage!=='baseline'){
        if(report.checks.some(row=>row.outcome==='failed'))return conflict;
        candidate=true;
      }
      if(report.checks.some(row=>row.outcome==='unavailable'))invalid=true;
      reports.push({fileId:file.fileId,deliveryId:report.deliveryId,revision:report.revision,bundleDigest:report.bundleDigest});
    }
    if(!invalid&&!reports.length&&manual)return {status:'manual',
      reason:'The engineer supplied these findings. Rig has no reviewed test comparison for this attachment.'};
    if(!invalid&&!reports.length&&telemetry)return {status:'incomplete',
      reason:'Service metrics and log counts do not establish a test outcome. Attach test findings in CI or logs, or a reviewed comparison for these drafts.'};
    if(invalid||!candidate)return incomplete;
    const first=reports[0];
    if(reports.some(r=>r.deliveryId!==first.deliveryId||r.revision!==first.revision||r.bundleDigest!==first.bundleDigest))
      return {status:'conflict',reason:'Choose results from a single reviewed delivery revision.'};
    const implementation=state.steps.implementation;
    const changed=implementation?.files.filter(file=>implementation.diffs?.some(diff=>diff.fileId===file.fileId))??[];
    if(!changed.length||changed.some(file=>!exact(file)))return incomplete;
    try{
      if(ctx.canReviewGoal?.()!==true)return incomplete;
      const proof=delivery(db,ctx.projectId,ctx).testingProof(first.deliveryId,reports,changed,state.steps.ticket?.files[0]?.fileId);
      if(proof?.conflict)return conflict;
      if(proof?.pin)return {status:'reported',pin:proof.pin,
        reason:'The supplied results match the reviewed comparison for these drafts. Rig did not execute the tests.'};
    }catch(error){
      if(!(error instanceof Fault&&[400,403,404,409].includes(error.status)))throw error;
    }
    return incomplete;
  }
  // A synchronous journey read validates the same testing step for display,
  // blockers and any later stage. Never reuse this across RPCs.
  const assessed=new WeakMap<Step,TestingEvidence>();
  function testing(step:Step,state:Journey){
    const cached=assessed.get(step);
    if(cached)return cached;
    const observed=testEvidence(step,state);
    const current=observed.status==='reported'&&observed.pin!==step.testingPin?incomplete:observed;
    assessed.set(step,current);
    return current;
  }
  function valid(phase:Phase,step:Step,current:boolean,state?:Journey) {
    const reviewed=[...step.files,...(step.analysis?.reviewed??[])];
    const baseline=phase==='evidence'||phase==='diagnosis';
    const available=[...step.links,...(step.analysis?.links??[])].every(source=>{
      if(sourceAllowed(source,current))return true;
      if(!current)return false;
      // The research stages can retain an approved base observation while a
      // new private draft is prepared. A replaced base or revoked grant stops it.
      const file=baseline&&reviewed.find(file=>file.baseOnly&&
        snapshotEvidenceId(file,ctx.sessionId)===source.evidenceId);
      return !!file&&exact(file,true)&&sourceAllowed(source,false);
    })&&(!current||reviewed.every(file=>exact(file,baseline)));
    if(!available)return false;
    if(phase==='implementation'){
      if(!state)return false;
      const linked=implementation(step,state);
      // A replacement selection cannot prove access to the original. An
      // older linked review without a pin needs a fresh submission.
      if(linked.unavailable||step.implementationPin&&linked.pin!==step.implementationPin)return false;
      return !current||linked.current&&linked.pin===step.implementationPin;
    }
    if(!current||phase!=='testing')return true;
    if(!state)return false;
    const evidence=testing(step,state);
    return evidence.pin===step.testingPin&&(step.decision!=='accept'||evidence.status==='manual'||evidence.status==='reported');
  }
  // A saved decision alone does not mean this stage is still accepted.
  // Recheck only the prefix needed by this read, including the original
  // investigation links and any testing proof. Never return work content.
  function approvals(requested:ReadonlySet<string>):JourneyApprovals {
    const result:JourneyApprovals=new Map();
    const {state}=latest();
    if(!state||(state.kind==='incident')!==(ctx.kind==='incident'))return result;
    const sequence=order(state.kind);
    const last=sequence.findLastIndex(stage=>requested.has(stage));
    const prefix=sequence.slice(0,last+1);
    const ids=new Set<string>();
    for(const stage of prefix){
      const step=state.steps[stage];
      if(step?.decision!=='accept')break;
      for(const file of [...step.files,...(step.analysis?.reviewed??[])])ids.add(file.fileId);
    }
    for(const file of workspace.metadata(ids))files.set(file.fileId,file);
    for(const stage of prefix){
      const step=state.steps[stage];
      if(!step||step.decision!=='accept'||!step.approvalDigest||
        !valid(stage,step,false,state)||!valid(stage,step,true,state))break;
      if(requested.has(stage))result.set(stage,{proof:step.approvalDigest,kinds:new Set(step.files.map(file=>file.kind))});
    }
    return result;
  }
  // Revising a stage drops its successors, and restarting may select another
  // ticket. Only the ingress event describes the original assignment. Never
  // return its historical review token or restore steps to the live journey.
  function intakeSummary() {
    if(ctx.kind!=='incident'&&ctx.kind!=='feature')return;
    const target=ctx.kind==='incident'?'diagnosis':'evidence';
    const action=target==='diagnosis'?'diagnosis_prepared':'research_prepared';
    const row=db.prepare('SELECT body FROM engineering_journey_events WHERE '+where+' AND revision=1 AND stage=? AND action=?')
      .get(...keys,target,action);
    if(!row)return;
    const state:Journey=JSON.parse(String(row.body));
    const ticket=state.steps.ticket,step=state.steps[target];
    if(state.kind!==ctx.kind||!ticket||!step?.analysis||!valid('ticket',ticket,true)||!valid(target,step,true))return;
    return {summary:step.analysis.summary,gaps:step.analysis.gaps};
  }
  function reviewToken(revision:string, phase:Phase, step:Step) {
    return digest(['engineering-journey.v1',keys,ctx.taskRevision,revision,phase,step]);
  }
  function blockers(phase:Phase,step:Step,state:Journey) {
    const stops:string[]=[];
    if(phase==='testing'){
      if(step.verdict!=='passed')stops.push('Record a passing outcome before accepting testing.');
      const evidence=testing(step,state);
      if(evidence.status==='conflict'||evidence.status==='incomplete')stops.push(evidence.reason);
    }
    if(phase==='critique'){
      if(step.verdict!=='passed')stops.push('Resolve or review remaining critique findings.');
      if(!state.steps.implementation?.diffs?.every(diff=>step.analysis?.reviewed.some(file=>file.fileId===diff.fileId)))
        stops.push('Review every changed file from the exact proposed change.');
    }
    return stops;
  }
  function view(saved:Stored) {
    const state=saved.state;
    if(!state)return {schemaVersion:1,revision:'0',stages:[],history:[]};
    const history=db.prepare('SELECT revision,stage,action,created_at FROM engineering_journey_events WHERE '+where+' ORDER BY revision DESC')
      .all(...keys).map(row=>({revision:String(row.revision),stage:row.stage,action:row.action,at:row.created_at}));
    let preceding=true,disclosable=true,currentStage:Phase|null=null;
    const stages=order(state.kind).map(stage=>{
      const step=state.steps[stage];
      const allowed=disclosable&&(!step||valid(stage,step,false,state));
      const current=allowed&&(!step||valid(stage,step,true,state));
      const canReview=preceding&&current&&step&&!step.decision;
      const status:Status=!allowed||!current?'stale':!preceding?'waiting':!step?'ready':
        step.decision==='accept'?'accepted':step.decision==='revise'?'changes_requested':'pending';
      if(currentStage===null&&status!=='accepted')currentStage=stage;
      preceding=preceding&&status==='accepted';
      disclosable=allowed;
      const questions=[...suggestions[stage],...(allowed&&stage==='evidence'?(step?.analysis?.gaps??[]).slice(0,5):[])];
      const nextAction=status==='stale'?(stage==='implementation'?
        'Reopen the changed drafts, review any linked requirement, design and feedback, and resubmit the implementation.':
        'Refresh the selected evidence and submit a new review.'):labels[stage];
      const base={stage,status,questions,nextAction,blockers:allowed&&step?blockers(stage,step,state):[]};
      if(!allowed||!step)return base;
      const {text,files,diffs,verdict,note,approvalDigest}=step;
      const analysis=step.analysis?{
        investigationId:step.analysis.investigationId,purpose:step.analysis.purpose,title:step.analysis.title,
        summary:step.analysis.summary,text:step.analysis.text,gaps:step.analysis.gaps,citations:step.analysis.citations,
      }:undefined;
      const evidence=stage==='testing'?testing(step,state):undefined;
      return {...base,text,files,diffs,verdict,note,analysis,...(status==='accepted'&&{approvalDigest}),
        ...(evidence&&{testingEvidence:{status:evidence.status,reason:evidence.reason}}),
        ...(canReview?{reviewToken:reviewToken(saved.revision,stage,step)}:{})};
    });
    return {schemaVersion:1,kind:state.kind,revision:saved.revision,currentStage,stages,history};
  }
  function ticket(kind:Kind,ticketId:unknown):Step {
    const [file]=selected([id(ticketId)]);
    if(file.kind!=='ticket'&&(kind!=='incident'||file.kind!=='pager'))fail(400,'Choose a ticket or incident snapshot.');
    if(!file.text.trim())fail(400,'The ticket snapshot is empty.');
    return {text:trim(file.text,2000),files:[proof(file)],links:[link(file)]};
  }
  function examined(stage:Phase,kind:Kind,investigationId:unknown,data:unknown):Analysis {
    const cardId=id(investigationId);
    if(!isRecord(data)||data.schemaVersion!==1||data.cardId!==cardId||!Array.isArray(data.sources)||
       !data.sources.length||data.sources.length>64||!data.sources.every(source=>sourceAllowed(source,true))||
       !Array.isArray(data.reviewed)||data.reviewed.length>10||!data.reviewed.every(row=>isRecord(row)&&files.has(row.fileId)))stale();
    const {purpose}=data;
    const purposes=stage==='critique'?['review']:kind==='incident'?['incident']:['feature','design','review'];
    if(!purposes.includes(purpose))fail(400,'The investigation purpose does not match this stage.');
    const reviewed=data.reviewed.map(row=>{
      const file=files.get(row.fileId)!;
      if(row.revision!==file.revision||row.baseDigest!==file.baseDigest||row.draftRevision!==file.draftRevision||file.conflict)stale();
      return proof(file);
    });
    const gaps=Array.isArray(data.gaps)?data.gaps.slice(0,24).map(gap=>trim(gap,500)):[];
    const citations=Array.isArray(data.citations)?data.citations.slice(0,24).filter(c=>isRecord(c)&&Number.isInteger(c.line)&&c.line>0)
      .map(c=>({fileId:trim(c.fileId,80),name:trim(c.name,180),revision:trim(c.revision,24),line:c.line,excerpt:trim(c.excerpt,180)})):[];
    return {investigationId:cardId,purpose,title:trim(data.title,160),summary:trim(data.summary,760),
      text:trim(data.text,10000),gaps,citations,reviewed,links:data.sources};
  }
  function stageDraft(stage:Phase,state:Journey,a:Data,trusted?:{card?:unknown}):Step {
    const text=textField(a.text,4000);
    const chosen=selected(a.fileIds);
    const step:Step={text,files:chosen.map(proof),links:chosen.map(link)};
    if(['diagnosis','evidence','critique'].includes(stage)){
      step.analysis=examined(stage,state.kind,a.investigationId,trusted?.card);
      if(stage==='critique'&&step.analysis.investigationId===state.steps.evidence?.analysis?.investigationId)
        fail(400,'Run a separate review investigation for the critique.');
    }else if(a.investigationId!==undefined){
      fail(400,'Attach investigations to diagnosis, evidence or critique.');
    }
    if(stage==='implementation'){
      if(chosen.some(file=>!['source','test','contract','ci'].includes(file.kind)))fail(400,'Choose implementation snapshots.');
      const diffs=chosen.filter(file=>file.changed).map(file=>({fileId:file.fileId,name:file.name,diff:unified(file.name,file.base,file.text)}));
      if(!diffs.length)fail(400,'Save a changed private draft for the proposed implementation.');
      if(Buffer.byteLength(JSON.stringify(diffs))>50000)fail(413,'Review a smaller exact change.');
      step.diffs=diffs;
      const linked=implementation(step,state);
      if(!linked.current)fail(409,'Review the changed drafts against this ticket and refresh any linked requirement, design or discussion before submitting.','STALE_REVISION');
      if(linked.pin)step.implementationPin=linked.pin;
    }
    if(stage==='testing'&&!chosen.length)fail(400,'Attach the snapshots used to record testing findings.');
    if(stage==='testing'){
      const evidence=testEvidence(step,state,chosen);
      if(evidence.pin)step.testingPin=evidence.pin;
      assessed.set(step,evidence);
    }
    if(stage==='testing'||stage==='critique'){
      if(!reviewVerdicts.has(a.verdict))fail(400,'Record the outcome of this review.');
      step.verdict=a.verdict as Verdict;
    }else if(a.verdict!==undefined){
      fail(400,'Record an outcome only for testing or critique.');
    }
    return step;
  }
  function prefix(state:Journey,stage:Phase) {
    const stages=order(state.kind);
    if(!stages.includes(stage))fail(400,'Choose a current journey stage.');
    const before=stages.slice(0,stages.indexOf(stage));
    const next:Journey={kind:state.kind,steps:{}};
    for(const key of before){
      const step=state.steps[key];
      if(!step||step.decision!=='accept'||!valid(key,step,true,state))stale();
      next.steps[key]=step;
    }
    return next;
  }
  function handle(op:string,a:Data,trusted?:{card?:unknown}) {
    const saved=latest();
    if(op==='journey.get')return view(saved);
    expected(a.expectedRevision,saved.revision);
    if(op==='journey.start'){
      expected(a.expectedTaskRevision,ctx.taskRevision);
      const kind=a.kind;
      if(kind!=='feature'&&kind!=='incident'||(kind==='incident')!==(ctx.kind==='incident')||
        saved.state&&saved.state.kind!==kind)fail(400,'The journey kind must match the selected work.');
      return record({kind,steps:{ticket:ticket(kind,a.ticketFileId)}},saved,'ticket',saved.state?'restarted':'started');
    }
    const state=saved.state;
    if(!state)missing();
    const stage=a.stage as Phase;
    const next=prefix(state,stage);
    if(op==='journey.submit'){
      if(stage==='ticket')fail(400,'Restart the journey to submit a different ticket snapshot.');
      next.steps[stage]=stageDraft(stage,state,a,trusted);
      return record(next,saved,stage,'submitted');
    }
    if(op!=='journey.review')missing();
    const step=state.steps[stage];
    if(!step||step.decision||!valid(stage,step,true,state)||a.reviewToken!==reviewToken(saved.revision,stage,step))stale();
    const decision=a.decision;
    if(decision!=='accept'&&decision!=='revise')fail(400,'Accept the proposal or request changes.');
    if(decision==='accept'&&blockers(stage,step,state).length)fail(409,'Resolve the stage’s stop conditions before accepting.', 'JOURNEY_BLOCKED');
    const needsNote=decision==='revise'||(step.analysis?.gaps.length??0)>0;
    const note=textField(a.note??'',2000,!needsNote);
    const accepted={...step,decision,note,approvalDigest:decision==='accept'?a.reviewToken:undefined} as Step;
    // The automatic incident read can arrive before the ticket is reviewed.
    // Keep that pending read only when the exact ticket has been accepted.
    if(stage==='ticket'&&decision==='accept'&&state.steps.diagnosis)next.steps.diagnosis=state.steps.diagnosis;
    if(decision==='accept'&&state.kind==='feature'&&(stage==='ticket'||stage==='questions')&&state.steps.evidence&&!state.steps.evidence.decision){
      if(stage==='ticket'&&state.steps.questions&&!state.steps.questions.decision)next.steps.questions=state.steps.questions;
      next.steps.evidence=state.steps.evidence;
    }
    next.steps[stage]=accepted;
    return record(next,saved,stage,decision==='accept'?'accepted':'changes_requested');
  }
  function incident(a:{ticketFileId:string;fileIds:string[];investigationId:string;card:unknown}) {
    if(ctx.kind!=='incident'&&ctx.kind!=='feature')missing();
    const target=ctx.kind==='incident'?'diagnosis':'evidence';
    const saved=latest();
    if(saved.state){
      if(saved.state.steps[target]?.analysis?.investigationId===a.investigationId)return view(saved);
      return stale();
    }
    const state:Journey={kind:ctx.kind,steps:{ticket:ticket(ctx.kind,a.ticketFileId)}};
    const analysis=examined(target,ctx.kind,a.investigationId,a.card);
    const chosen=selected(a.fileIds);
    if(target==='evidence'){
      const questions=[...suggestions.questions,...analysis.gaps].join('\n');
      state.steps.questions={text:trim(questions,2000),files:[],links:[]};
    }
    state.steps[target]={text:analysis.summary,files:chosen.map(proof),links:chosen.map(link),analysis};
    return record(state,saved,target,target==='diagnosis'?'diagnosis_prepared':'research_prepared');
  }
  return {handle,incident,intakeSummary,approvals};
}

export function currentJourneyApprovals(db:DatabaseSync,ctx:Data,stages:ReadonlySet<string>) {
  return backend(db,ctx,true).approvals(stages);
}

export function incomingSummary(db:DatabaseSync,ctx:Data) {
  return backend(db,ctx).intakeSummary();
}

export function journey(db:DatabaseSync,op:string,ctx:Data,input:Data,trusted?:{card?:unknown}) {
  return backend(db,ctx).handle(op,input,trusted);
}

// Only the validated fixture ingress may call this in the same transaction
// that rechecks task access and the investigation card. It prepares a review.
export function recordIncomingAnalysis(db:DatabaseSync,ctx:Data,receipt:{
  ticketFileId:string;fileIds:string[];investigationId:string;card:unknown
}) {
  return backend(db,ctx).incident(receipt);
}
