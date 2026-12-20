import type {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {type Data,digest,stale,fail} from './contracts.ts';
import {createWork,work,session} from './workspace.ts';
import {recordIncomingAnalysis} from './journey.ts';
import {proposal} from './proposal.ts';
import {sourceWorkspace} from './source-files.ts';
import {snapshotEvidenceId} from './snapshot-evidence.ts';
import {goals} from './goals/index.ts';
import {enrolledEventOrigin,matchesEnrollment,validateInbound,type InboundAdmission} from './incident-feed.ts';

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
  const key=digest(generic?['cloudevents.v1',origin,envelope.source,envelope.id]:[origin,envelope.id]),hash=digest(envelope);
  const saved=db.prepare('SELECT body_hash FROM incoming_receipts WHERE project_id=? AND event_key=?').get(p,key);
  if(saved){if(saved.body_hash!==hash)stale();return false}
  const kind=generic?enrollment?.purpose==='incident'||enrollment?.purpose==='feature'?enrollment.purpose:'local':
    e.type==='incident.triggered'?'incident':'feature';
  const primary=kind==='incident'?'pager':kind==='feature'?'ticket':undefined;
  if(primary&&!e.inputs.some((input:Data)=>input.kind===primary))fail(400,'The event is missing its enrolled primary input.');
  const {workItemId}=createWork(db,p,e.title,kind,e.reference);
  const {taskId}=work(db,'task.create',p,{workItemId,expectedRevision:'1',target:'checkout',objective:e.title},actor,()=>undefined);
  const {sessionId}=session(db,p,{workItemId,taskId},actor,true);
  const ctx=context({workItemId,taskId,sessionId}),files=sourceWorkspace(db,p,{...ctx,inbound:true});
  const records:Data[]=e.inputs.map((input:Data,i:number)=>{
    const name='Inbox/'+key.slice(0,20)+'/'+String(i+1)+'-'+input.kind+'.txt';
    const row=files.open(files.handle('file.import',{name,kind:input.kind,text:input.text}).fileId);
    db.prepare('INSERT INTO incoming_inputs VALUES(?,?,?,?)').run(p,row.fileId,workItemId,taskId);
    return row;
  });
  // An enrolled event grants one bounded window on its own supplied inputs.
  // An event type is descriptive, never an operation or permission.
  const runtime=goals(db,p,ctx,()=>[]);
  const created=runtime.handle('goal.open',{outcome:e.title,expectedTaskRevision:ctx.taskRevision,
    criteria:[{type:'research',query:e.title,sourceIds:records.map(r=>r.fileId)}]});
  const preview=runtime.handle('goal.preview',{goalId:created.goalId,expectedRevision:created.revision});
  enrollment?.check();
  if(preview.previewId)runtime.handle('goal.start',{goalId:created.goalId,expectedRevision:preview.revision,previewId:preview.previewId});
  const ticket=primary?records.find(row=>row.kind===primary):undefined;
  if(ticket){
    const investigationId=randomUUID(),fileIds=records.map(row=>row.fileId);
    const sources=records.map(row=>ctx.resolveSource(snapshotEvidenceId(row,sessionId)));
    const card={schemaVersion:1,cardId:investigationId,purpose:kind,sources,
      ...proposal(kind,{title:e.title,reference:e.reference,objective:e.title},records),
      reviewed:records.map(({fileId,revision,baseDigest,draftRevision})=>({fileId,revision,baseDigest,draftRevision}))};
    recordIncomingAnalysis(db,ctx,{ticketFileId:ticket.fileId,fileIds,investigationId,card});
  }
  enrollment?.check();
  const now=Date.now();
  db.prepare('INSERT INTO incoming_receipts VALUES(?,?,?,?,?,?,?)').run(p,key,hash,workItemId,taskId,sessionId,now);
  db.prepare('INSERT INTO device_events(project_id,kind,subject,revision,created) VALUES(?,?,?,?,?)')
    .run(p,kind==='local'?'goal.received':kind==='incident'?'incident.diagnosed':'task.received',taskId,'1',now);
  return true;
}
