import type {DatabaseSync} from 'node:sqlite';
import {digest,fail,stale,type Data} from './contracts.ts';
import {incidentInstant} from './incident-time.ts';
import {assignmentPin,assignmentReference,matchesAssignment,type AssignmentPin} from './provider-relay/assignment.ts';

// Only an independently pinned assignment has this link. An old receipt
// or a manually supplied CloudEvent never joins a task by reference.
export const assignmentSchema=`CREATE TABLE paired_assignment_revisions(
  project_id TEXT NOT NULL,event_key TEXT NOT NULL,scope_key TEXT NOT NULL,
  position INTEGER NOT NULL CHECK(position BETWEEN 1 AND 64),
  task_at TEXT NOT NULL,page_at TEXT NOT NULL,page_version INTEGER NOT NULL CHECK(page_version>0),
  ticket_file_id TEXT NOT NULL,page_file_id TEXT NOT NULL,ticket_digest TEXT NOT NULL,page_digest TEXT NOT NULL,
  PRIMARY KEY(project_id,event_key),UNIQUE(project_id,scope_key,position),
  FOREIGN KEY(project_id,event_key) REFERENCES incoming_receipts(project_id,event_key) ON DELETE CASCADE
) STRICT;`;

type Revision={task_at:string;page_at:string;page_version:number;ticket_digest:string;page_digest:string};
const receiptKey=(scope:string,position:number)=>digest(['rig.assignment-receipt.v2',scope,position]);
const prefix=(key:string)=>'Inbox/'+key.slice(0,20)+'/';
const binding=(scope:string,key:string,task:Data,row:Revision,files:Data[])=>digest([
  'rig.assignment-body.v2',scope,key,task.workItemId,task.taskId,task.sessionId,
  row.task_at,row.page_at,row.page_version,row.ticket_digest,row.page_digest,
  files.map(file=>[file.fileId,file.baseDigest])]);

function advances(prior:Revision,next:Revision){
  const ticket=incidentInstant(next.task_at).ns-incidentInstant(prior.task_at).ns;
  const page=incidentInstant(next.page_at).ns-incidentInstant(prior.page_at).ns;
  if(ticket<0n||!ticket&&next.ticket_digest!==prior.ticket_digest||
     page<0n||next.page_version<prior.page_version||(page>0n)!==(next.page_version>prior.page_version)||
     !page&&next.page_digest!==prior.page_digest)stale();
  return ticket>0n||page>0n;
}

// Called in the delivery transaction. Reconstruct the entire bounded
// sequence under the current owner, checkout and original intake session.
// A missing link must not turn a renewal into a new automatic read.
export function prepareAssignment(db:DatabaseSync,p:string,actor:string,event:Data,source:string,review:AssignmentPin){
  const pin=assignmentPin(review);
  if(!matchesAssignment(event,source,pin))stale();
  const owner=db.prepare(`SELECT s.profile_id,s.device_id,r.generation FROM store_identity s
    JOIN root_identity r ON r.project_id=? WHERE s.principal_id=?`).get(p,actor);
  if(!owner||typeof owner.generation!=='number'||!Number.isSafeInteger(owner.generation)||owner.generation<1)
    fail(403,'Private intake scope is unavailable.');
  const scope=digest(['rig.paired-assignment.v2',p,actor,owner,source,pin.stamp]);
  const rows=db.prepare(`SELECT a.*,r.body_hash,r.work_item_id AS workItemId,r.task_id AS taskId,r.session_id AS sessionId,
      s.principal_id,w.kind,w.reference,t.target
    FROM paired_assignment_revisions a LEFT JOIN incoming_receipts r USING(project_id,event_key)
    LEFT JOIN sessions s USING(project_id,work_item_id,task_id,session_id)
    LEFT JOIN work_items w USING(project_id,work_item_id)
    LEFT JOIN tasks t USING(project_id,work_item_id,task_id)
    WHERE a.project_id=? AND a.scope_key=? ORDER BY a.position LIMIT 65`).all(p,scope) as (Data&Revision)[];
  const first=rows[0],inputs=event.data.inputs;
  const revision={task_at:pin.taskUpdatedAt,page_at:pin.pageUpdatedAt,page_version:pin.pageVersion,
    ticket_digest:digest(inputs[0].text),page_digest:digest(inputs[1].text)};
  let existing:Data|undefined;
  if(first){
    const {workItemId,taskId,sessionId}=first;
    if(rows.length>64||rows.some((row,i)=>row.position!==i+1||row.event_key!==receiptKey(scope,row.position)||
      row.workItemId!==workItemId||row.taskId!==taskId||row.sessionId!==sessionId||row.principal_id!==actor||
      row.kind!=='feature'||row.reference!==assignmentReference(pin)||row.target!=='checkout'))stale();
    existing={workItemId,taskId,sessionId};
    const task=[p,workItemId,taskId];
    if(db.prepare(`SELECT count(*) AS n FROM incoming_receipts WHERE project_id=? AND work_item_id=? AND task_id=?`)
      .get(...task)?.n!==rows.length)stale();
    const files=db.prepare(`SELECT f.file_id AS fileId,f.base_digest AS baseDigest,f.kind,f.name,f.revision,f.content
      FROM incoming_inputs i JOIN source_entries f USING(project_id,file_id)
      WHERE i.project_id=? AND i.work_item_id=? AND i.task_id=? AND f.principal_id=? AND f.generation=? LIMIT 129`)
      .all(...task,actor,owner.generation);
    const byId=new Map(files.map(f=>[f.fileId,f]));
    if(byId.size!==rows.length*2)stale();
    for(const [i,row] of rows.entries()){
      const pair=[row.ticket_file_id,row.page_file_id].map((id,index)=>{
        const file=byId.get(id),kind=index?'contract':'ticket';
        if(!file||file.kind!==kind||file.name!==prefix(row.event_key)+(index+1)+'-'+kind+'.txt'||file.revision!==1||
           file.baseDigest!==digest([id,1,file.content])||digest(file.content)!==(index?row.page_digest:row.ticket_digest))stale();
        return file;
      });
      if(binding(scope,row.event_key,existing,row,pair)!==row.body_hash||i&&!advances(rows[i-1],row))stale();
    }
    if(!advances(rows[rows.length-1],revision))return;
  }
  const position=rows.length+1,key=receiptKey(scope,position);
  if(position>64)fail(413,'Assignment snapshot limit reached.','SNAPSHOT_LIMIT');
  if(db.prepare('SELECT 1 FROM incoming_receipts WHERE project_id=? AND event_key=?').get(p,key))stale();
  return {key,existing,
    hash:(task:Data,files:Data[])=>binding(scope,key,task,revision,files),
    record(files:Data[]){
      db.prepare(`INSERT INTO paired_assignment_revisions VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(p,key,scope,position,
        revision.task_at,revision.page_at,revision.page_version,files[0].fileId,files[1].fileId,revision.ticket_digest,revision.page_digest);
    }};
}

// Metadata only, after the caller checks private intake access. Keep the
// original goal, journey and requirement proposal on their original pins.
export function assignmentSummary(db:DatabaseSync,p:string,ctx:Data){
  const row=db.prepare(`SELECT a.*,r.body_hash,t.base_digest AS ticketBase,d.base_digest AS pageBase,t.name AS ticket,d.name AS page
    FROM paired_assignment_revisions a JOIN incoming_receipts r USING(project_id,event_key)
    JOIN sessions s USING(project_id,work_item_id,task_id,session_id)
    JOIN root_identity root USING(project_id)
    JOIN incoming_inputs i USING(project_id,work_item_id,task_id)
    JOIN incoming_inputs j USING(project_id,work_item_id,task_id)
    JOIN source_entries t ON t.project_id=a.project_id AND t.file_id=i.file_id AND t.principal_id=s.principal_id AND t.generation=root.generation
    JOIN source_entries d ON d.project_id=a.project_id AND d.file_id=j.file_id AND d.principal_id=s.principal_id AND d.generation=root.generation
    WHERE r.project_id=? AND r.work_item_id=? AND r.task_id=? AND r.session_id=? AND s.principal_id=?
      AND i.file_id=a.ticket_file_id AND t.kind='ticket' AND t.revision=1
      AND j.file_id=a.page_file_id AND d.kind='contract' AND d.revision=1
      AND a.position=(SELECT count(*) FROM incoming_receipts x WHERE x.project_id=r.project_id AND x.work_item_id=r.work_item_id AND x.task_id=r.task_id)
      AND a.position>1`).get(p,ctx.workItemId,ctx.taskId,ctx.sessionId,ctx.principalId) as (Data&Revision)|undefined;
  if(!row||row.event_key!==receiptKey(row.scope_key,row.position)||row.ticket!==prefix(row.event_key)+'1-ticket.txt'||
    row.page!==prefix(row.event_key)+'2-contract.txt'||binding(row.scope_key,row.event_key,ctx,row,[
      {fileId:row.ticket_file_id,baseDigest:row.ticketBase},{fileId:row.page_file_id,baseDigest:row.pageBase}])!==row.body_hash)return;
  return {summary:'Latest supplied assignment in Files: '+row.ticket+' ('+row.task_at+') and '+row.page+
    ' (version '+row.page_version+', '+row.page_at+').',
    gaps:['Review the new snapshots separately. Earlier requirements and analysis have not been updated.']};
}
