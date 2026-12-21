import type {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {type Data,digest,stale,fail} from './contracts.ts';
import {createWork,work,session} from './workspace.ts';
import {recordIncomingAnalysis} from './journey.ts';
import {proposal} from './proposal.ts';
import {sourceWorkspace} from './source-files.ts';
import {snapshotEvidenceId} from './snapshot-evidence.ts';
import {goals} from './goals/index.ts';
import {proposeBrief} from './goals/brief.ts';
import {Fault} from './registry.ts';
import {enrolledEventOrigin,matchesEnrollment,validateInbound,type InboundAdmission} from './incident-feed.ts';
import {assessSignals} from './incident-signals.ts';
import {incidentInstant,millisecondsToNs} from './incident-time.ts';
import {prepareAssignment} from './incoming-assignment.ts';

const observedSources=`FROM provider_incident_observations o JOIN incoming_receipts r USING(project_id,event_key)
  JOIN incoming_inputs i ON i.project_id=o.project_id AND i.file_id=o.file_id
    AND i.work_item_id=r.work_item_id AND i.task_id=r.task_id
  JOIN source_entries f ON f.project_id=o.project_id AND f.file_id=o.file_id
  JOIN root_identity root ON root.project_id=f.project_id AND root.generation=f.generation
  WHERE r.project_id=? AND r.work_item_id=? AND r.task_id=? AND f.principal_id=?`;

export function providerUpdateAt(db:DatabaseSync,p:string,workItemId:string,taskId:string,principal:string){
  const row=db.prepare('SELECT max(r.created) AS latest '+observedSources).get(p,workItemId,taskId,principal);
  return typeof row?.latest==='number'?row.latest:undefined;
}

type Report={fileId:string;transition:string;reportedAt:string;receivedAt:number};

function assessReports(receipts:Report[],now:number){
  // Keep every receipt visible, but never let a clock-skewed page override
  // a valid transition, even after the local clock catches up to its date.
  const reports:Report[]=[];
  let future:Report|undefined;
  for(const row of receipts){
    if(incidentInstant(row.reportedAt).ns<=millisecondsToNs(Math.min(row.receivedAt,now)))reports.push(row);
    else future??=row;
  }
  const gaps=['Current service impact, cause and recovery still require telemetry.'];
  if(future)gaps.push('A provider report dated '+future.reportedAt+' was ahead of receipt or the local clock. Verify its timestamp.');
  if(!reports.length)return {version:1,summary:'All provider reports are future-dated. The current incident state is unknown.',
    lateArrival:false,conflictingLatest:false,gaps,handoff:'Verify the provider clock and request a current incident report.',
    evidenceFileIds:[receipts[0].fileId]};
  // The adapters normalize to UTC and remove trailing fractional zeros. Drop
  // the final Z so an exact second sorts before its nanosecond fractions.
  const time=(row:Report)=>row.reportedAt.slice(0,-1);
  const newest=reports.reduce((a,b)=>time(b)>time(a)?b:a);
  function at(when:string|undefined){
    const types=new Map<string,Report>();
    // Receipts arrive newest first. Keep the freshest file for each distinct
    // transition even when multiple provider IDs report the same instant.
    for(const row of reports)if(row.reportedAt===when&&!types.has(row.transition))types.set(row.transition,row);
    return types;
  }
  const byType=at(newest.reportedAt);
  const conflictingLatest=byType.size>1,lateArrival=receipts[0]===reports[0]&&time(reports[0])<time(newest);
  const previous=reports.reduce<Report|undefined>((prior,row)=>{
    if(time(row)>=time(newest)||prior&&time(prior)>=time(row))return prior;
    return row;
  },undefined);
  const summary=conflictingLatest?'Provider reports disagree at '+newest.reportedAt+' ('+[...byType.keys()].join(', ')+').':
    'The provider reported '+newest.transition+' at '+newest.reportedAt+'.';
  if(lateArrival)gaps.push('The newest receipt describes an earlier event at '+reports[0].reportedAt+'.');
  const handoff=conflictingLatest?'Compare the conflicting reports and confirm the incident state with fresh telemetry.':
    newest.transition.endsWith('.resolved')?'Check current symptoms and recovery telemetry before closing the incident.':
    newest.transition.endsWith('.acknowledged')?'Confirm who is investigating and record the next diagnostic check.':
    'Review current symptoms, service impact and recent changes before assigning a cause.';
  const earlier=at(previous?.reportedAt);
  const priorSummary=!previous?'':earlier.size>1?' Earlier reports disagreed at '+previous.reportedAt+' ('+[...earlier.keys()].join(', ')+').':
    ' An earlier report recorded '+previous.transition+' at '+previous.reportedAt+'.';
  const evidence=[reports[0],...byType.values(),...earlier.values()];
  if(future)evidence.push(future);
  return {version:1,summary:summary+priorSummary+(future?' Future-dated reports were excluded from the sequence.':''),
    latestReportedAt:newest.reportedAt,lateArrival,conflictingLatest,gaps,handoff,
    evidenceFileIds:[...new Set(evidence.map(row=>row.fileId))]};
}

export function providerHistory(db:DatabaseSync,p:string,ctx:Data){
  // A task can retain at most 128 visible snapshots. Assess all retained
  // reports so older receipts with newer provider times remain represented.
  const reports=db.prepare(`SELECT o.file_id AS fileId,o.transition,o.reported_at AS reportedAt,r.created AS receivedAt
    ${observedSources} AND r.session_id=? AND f.kind='pager' ORDER BY r.rowid DESC`).all(p,ctx.workItemId,ctx.taskId,ctx.principalId,ctx.sessionId) as Report[];
  if(!reports.length)return;
  const signals=db.prepare(`SELECT o.file_id AS fileId,o.transition,o.reported_at AS reportedAt,r.created AS receivedAt,f.content AS body
    ${observedSources} AND r.session_id=? AND f.kind IN ('metrics','logs','release') AND o.transition=('evidence.'||f.kind)
    ORDER BY r.rowid DESC`).all(p,ctx.workItemId,ctx.taskId,ctx.principalId,ctx.sessionId) as (Report&{body:string})[];
  const now=Date.now(),assessment=assessReports(reports,now),telemetry=assessSignals(signals,now,assessment.latestReportedAt);
  return {total:reports.length,observations:reports.slice(0,12),assessment:telemetry?{...assessment,telemetry,
    summary:assessment.summary+' '+telemetry.summary,
    gaps:[...assessment.gaps.filter(gap=>gap!=='Current service impact, cause and recovery still require telemetry.'),
      'Service impact, cause and recovery still require independent confirmation.',...telemetry.gaps],
    handoff:assessment.handoff+' '+telemetry.handoff,
    evidenceFileIds:[...new Set([...assessment.evidenceFileIds,...telemetry.evidenceFileIds])]}:assessment};
}

function openIncoming(db:DatabaseSync,p:string,actor:string,e:Data,kind:string){
  const {workItemId}=createWork(db,p,e.title,kind,e.reference);
  const {taskId}=work(db,'task.create',p,{workItemId,expectedRevision:'1',target:'checkout',objective:e.title},actor,()=>undefined);
  const {sessionId}=session(db,p,{workItemId,taskId},actor,true);
  return {workItemId,taskId,sessionId};
}

// A relink retires the old snapshots, even when the project ID is unchanged.
// Keep the original source/ID semantics inside the device owner's checkout.
// Confirmation-key rotation alone does not replace a checkout or its inputs.
function privateIntakeKey(db:DatabaseSync,p:string,actor:string,legacy:string,hash:string,inputs:Data[]){
  const owner=db.prepare(`SELECT s.profile_id,s.device_id,r.generation FROM store_identity s
    JOIN root_identity r ON r.project_id=? WHERE s.principal_id=?`).get(p,actor);
  if(!owner||typeof owner.generation!=='number'||!Number.isSafeInteger(owner.generation)||owner.generation<1)
    fail(403,'Private intake scope is unavailable.');
  const key=digest(['private-intake.v2',p,actor,owner,legacy]);
  const prior=db.prepare(`SELECT r.event_key,r.body_hash,r.work_item_id,r.task_id,s.principal_id,t.target
    FROM incoming_receipts r
    LEFT JOIN sessions s USING(project_id,work_item_id,task_id,session_id)
    LEFT JOIN tasks t USING(project_id,work_item_id,task_id)
    WHERE r.project_id=? AND r.event_key IN (?,?) ORDER BY r.event_key=? DESC LIMIT 1`).get(p,key,legacy,key);
  if(!prior)return key;
  if(prior.principal_id!==actor||prior.target!=='checkout'||typeof prior.body_hash!=='string'||
     !/^[a-f0-9]{64}$/.test(prior.body_hash))stale();
  if(prior.event_key===legacy){
    // Legacy receipts carry no generation. Infer it only from one intact,
    // non-provider intake, without opening the retired files or their drafts.
    const task=[p,prior.work_item_id,prior.task_id];
    if(db.prepare(`SELECT 1 FROM incoming_receipts r LEFT JOIN provider_incident_observations o USING(project_id,event_key)
        WHERE r.project_id=? AND r.work_item_id=? AND r.task_id=? AND (r.event_key<>? OR o.event_key IS NOT NULL)`)
      .get(...task,legacy))stale();
    const files=db.prepare(`SELECT i.file_id,f.principal_id,f.name,f.kind,f.generation,f.revision,f.base_digest
      FROM incoming_inputs i LEFT JOIN source_entries f USING(project_id,file_id)
      WHERE i.project_id=? AND i.work_item_id=? AND i.task_id=? LIMIT 11`).all(...task);
    const generation=files[0]?.generation;
    const same=prior.body_hash===hash;
    if(typeof generation!=='number'||!Number.isSafeInteger(generation)||generation<1||generation>owner.generation||
       files.length>10||same&&files.length!==inputs.length)stale();
    const prefix='Inbox/'+legacy.slice(0,20)+'/';
    for(let index=0;index<files.length;index++){
      const file=files.find(row=>row.name===prefix+(index+1)+'-'+row.kind+'.txt');
      if(!file||file.principal_id!==actor||file.generation!==generation||typeof file.kind!=='string'||
         !/^[a-z]+$/.test(file.kind)||typeof file.revision!=='number'||file.revision<1||
         typeof file.base_digest!=='string'||!/^[a-f0-9]{64}$/.test(file.base_digest))stale();
      if(same&&(file.kind!==inputs[index].kind||file.revision===1&&
         file.base_digest!==digest([file.file_id,1,inputs[index].text])))stale();
    }
    if(generation<owner.generation)return key;
  }
  if(prior.body_hash!==hash)stale();
  return;
}

function initialAnalysis(db:DatabaseSync,p:string,e:Data,kind:string,primary:string|undefined,records:Data[],ctx:Data,
  enrollment?:InboundAdmission){
  // An enrolled event grants one bounded window on its own supplied inputs.
  // An event type is descriptive, never an operation or permission.
  const runtime=goals(db,p,ctx,()=>[]);
  const ticket=primary?records.find(row=>row.kind===primary):undefined;
  let proposalFromTicket:ReturnType<typeof proposeBrief>|undefined;
  if(kind==='feature'&&ticket){
    try{proposalFromTicket=proposeBrief(ticket)}
    catch(error){
      // A heading-only or redacted ticket can still be received and reviewed.
      if(!(error instanceof Fault&&error.status===400))throw error;
    }
  }
  const sourceIds=records.filter(row=>kind!=='feature'||row.kind!=='ticket').map(r=>r.fileId);
  const checks=proposalFromTicket?.criteria??[{type:'research',query:e.title}];
  const created=runtime.handle('goal.open',{outcome:e.title,expectedTaskRevision:ctx.taskRevision,
    brief:proposalFromTicket?.brief,criteria:checks.map(check=>sourceIds.length?{...check,sourceIds}:check)});
  // A ticket alone proposes checks. Without companion evidence, leave the
  // choice of additional snapshots and the first read window to the engineer.
  if(sourceIds.length){
    const preview=runtime.handle('goal.preview',{goalId:created.goalId,expectedRevision:created.revision});
    enrollment?.check();
    if(preview.previewId)runtime.handle('goal.start',{goalId:created.goalId,expectedRevision:preview.revision,previewId:preview.previewId});
  }
}

// A retained non-trigger or an earlier event is evidence only. Even a
// first receipt needs a pinned card for the timeline, without opening a
// research goal or granting a read window for the historical transition.
function intakeCard(db:DatabaseSync,e:Data,kind:string,primary:string|undefined,records:Data[],ctx:Data,history?:string){
  const ticket=primary?records.find(row=>row.kind===primary):undefined;
  if(ticket){
    const {sessionId}=ctx;
    const investigationId=randomUUID(),fileIds=records.map(row=>row.fileId);
    const sources=records.map(row=>ctx.resolveSource(snapshotEvidenceId(row,sessionId)));
    const card={schemaVersion:1,cardId:investigationId,purpose:kind,sources,
      ...proposal(kind,{title:e.title,reference:e.reference,objective:e.title},records),
      reviewed:records.map(({fileId,revision,baseDigest,draftRevision})=>({fileId,revision,baseDigest,draftRevision}))};
    if(history)card.summary='The first retained report described '+history+'. No automatic research started. Review the timeline for the latest state.';
    recordIncomingAnalysis(db,ctx,{ticketFileId:ticket.fileId,fileIds,investigationId,card});
  }
}

// Called under the same transaction that rechecks the original project grant.
// No server-provided command, path, query, URL or model selection is executed.
export function deliver(db:DatabaseSync,p:string,actor:string,event:Data,origin:string,context:(a:Data)=>Data,
  enrollment?:InboundAdmission){
  const envelope=validateInbound(event),generic=envelope.specversion==='1.0';
  if(origin===enrolledEventOrigin){
    if(!enrollment||!matchesEnrollment(envelope,enrollment))fail(403,'Event is outside the enrolled source and type.');
    enrollment.check();
  }else if(enrollment)fail(403,'The event subscription is unavailable.');
  const e=generic?envelope.data:envelope;
  // Provenance travels alongside a validated native projection inside the feed,
  // never in caller-controlled CloudEvent data. Bind across reviewed event
  // types only within the same device, project generation and loopback bridge.
  const provider=enrollment?.provider;
  let caseKey:string|undefined,key:string,hash:string|undefined;
  let assignment:ReturnType<typeof prepareAssignment>;
  if(enrollment?.assignment){
    if(provider||enrollment.historyOnly||enrollment.purpose!=='feature'||enrollment.type!=='task.assigned')
      fail(403,'Assignment scope is unavailable.');
    assignment=prepareAssignment(db,p,actor,envelope,enrollment.source,enrollment.assignment);
    if(!assignment)return false;
    key=assignment.key;
  }else if(provider){
    const identity=db.prepare(`SELECT s.profile_id,s.device_id,s.generation AS profile_generation,r.generation AS checkout_generation
      FROM store_identity s JOIN root_identity r ON r.project_id=? WHERE s.principal_id=?`).get(p,actor);
    if(!identity||enrollment?.purpose!=='incident')fail(403,'Provider incident scope is unavailable.');
    const namespace=digest(['provider-incident-scope.v1',p,actor,identity,provider.bridge,provider.format,envelope.source]);
    caseKey=digest(['provider-occurrence.v1',namespace,provider.occurrence]);
    key=digest(['provider-event.v1',namespace,envelope.id]);
    if(provider.signal){
      const {kind,parentId}=provider.signal;
      const parentKey=digest(['provider-event.v1',namespace,parentId]);
      if(!enrollment.instance||!enrollment.evidence?.includes(kind)||e.inputs.length!==1||e.inputs[0].kind!==kind||
        !db.prepare(`SELECT 1 FROM provider_incident_observations WHERE project_id=? AND event_key=? AND case_key=? AND transition=?`)
          .get(p,parentKey,caseKey,envelope.type))fail(403,'The incident and its evidence subscription must match the retained page.');
    }
    hash=provider.signal?digest(['native-evidence-receipt.v1',caseKey,provider.reportedAt,provider.signal.kind,e.inputs]):
      digest([caseKey,provider.reportedAt,envelope]);
    const saved=db.prepare('SELECT body_hash FROM incoming_receipts WHERE project_id=? AND event_key=?').get(p,key);
    if(saved){if(saved.body_hash!==hash)stale();return false}
  }else{
    const legacy=digest(generic?['cloudevents.v1',origin,envelope.source,envelope.id]:[origin,envelope.id]);
    hash=digest(envelope);
    const fresh=privateIntakeKey(db,p,actor,legacy,hash,e.inputs);
    if(!fresh)return false;
    key=fresh;
  }
  const kind=generic?enrollment?.purpose==='incident'||enrollment?.purpose==='feature'?enrollment.purpose:'local':
    e.type==='incident.triggered'?'incident':'feature';
  const primary=kind==='incident'?'pager':kind==='feature'?'ticket':undefined;
  if(primary&&!provider?.signal&&!e.inputs.some((input:Data)=>input.kind===primary))fail(400,'The event is missing its enrolled primary input.');
  const existing=assignment?.existing??(caseKey?db.prepare(`SELECT r.work_item_id AS workItemId,r.task_id AS taskId,r.session_id AS sessionId
    FROM provider_incident_observations o JOIN incoming_receipts r USING(project_id,event_key)
    WHERE o.project_id=? AND o.case_key=? LIMIT 1`).get(p,caseKey):undefined);
  const {workItemId,taskId,sessionId}=existing??openIncoming(db,p,actor,e,kind);
  const ctx=context({workItemId,taskId,sessionId}),files=sourceWorkspace(db,p,{...ctx,inbound:true});
  const records:Data[]=e.inputs.map((input:Data,i:number)=>{
    const name='Inbox/'+key.slice(0,20)+'/'+String(i+1)+'-'+input.kind+'.txt';
    const row=files.open(files.handle('file.import',{name,kind:input.kind,text:input.text}).fileId);
    db.prepare('INSERT INTO incoming_inputs VALUES(?,?,?,?)').run(p,row.fileId,workItemId,taskId);
    return row;
  });
  if(!existing){
    if(!enrollment?.historyOnly)initialAnalysis(db,p,e,kind,primary,records,ctx,enrollment);
    intakeCard(db,e,kind,primary,records,ctx,enrollment?.historyOnly?envelope.type:undefined);
  }
  enrollment?.check();
  const now=Date.now();
  if(assignment)hash=assignment.hash({workItemId,taskId,sessionId},records);
  if(!hash)stale();
  db.prepare('INSERT INTO incoming_receipts VALUES(?,?,?,?,?,?,?)').run(p,key,hash,workItemId,taskId,sessionId,now);
  assignment?.record(records);
  if(provider&&caseKey){
    db.prepare('INSERT INTO provider_incident_observations(project_id,event_key,case_key,file_id,transition,reported_at) VALUES(?,?,?,?,?,?)')
      .run(p,key,caseKey,records[0].fileId,provider.signal?'evidence.'+provider.signal.kind:envelope.type,provider.reportedAt);
  }
  enrollment?.charge?.();
  const eventKind=kind==='local'?'goal.received':kind!=='incident'?'task.received':
    existing||enrollment?.historyOnly?'incident.observed':'incident.diagnosed';
  db.prepare('INSERT INTO device_events(project_id,kind,subject,revision,created) VALUES(?,?,?,?,?)')
    .run(p,eventKind,taskId,ctx.taskRevision,now);
  return true;
}
