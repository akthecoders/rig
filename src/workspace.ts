import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {decode,digest,expected,fail,id,isRecord,missing,only,stale,textField,type Data} from './contracts.ts';
import {assignmentSchema} from './incoming-assignment.ts';
import {librarySchema} from './onboarding/library.ts';
import {toolsSchema} from './onboarding/catalog.ts';
import {playbookSchema} from './playbooks.ts';
import {receiptResolutionSchema} from './receipt-resolution.ts';
import {contextSchema,intakeSeenSchema,taskContext,markReviewed,snapshotContext,type ObservedHead} from './task-context.ts';
import {installCatalog} from './lab/catalog.ts';
import {preferenceSchema,patternSchema,evidenceChoiceSchema,patternReviewSchema} from './preferences.ts';
import {templateSchema} from './guide-templates.ts';
import {journeySchema} from './journey.ts';
import {fileSchema} from './source-files.ts';
import {homeSchema} from './home.ts';
import {installDocuments} from './documents.ts';
import {repoTrackingSchema} from './context/tracking-schema.ts';
import {incidentLeaseSchema} from './incident-lease.ts';
import {nextStepSchema} from './next-step.ts';
import {goalSchema} from './goals/index.ts';
import {documentGoalSchema} from './documents/goal.ts';
import {goalResourceSchema} from './goals/resources.ts';
import {contextSchema as mapSchema} from './context/index.ts';
import {skillSchema} from './skills/index.ts';
import {requirementLinksSchema} from './delivery/requirement-links.ts';
import {designLinksSchema} from './delivery/design-links.ts';
import {deliverySchema,reversalSchema,runnerHistorySchema,backfillRunnerHistory} from './delivery/index.ts';

const T='project_id,work_item_id,task_id';
const where='project_id=? AND work_item_id=? AND task_id=?';
const feedSchema=`CREATE TABLE incoming_receipts(
  project_id TEXT NOT NULL REFERENCES projects(id),event_key TEXT NOT NULL,body_hash TEXT NOT NULL,
  work_item_id TEXT NOT NULL,task_id TEXT NOT NULL,session_id TEXT NOT NULL,
  created INTEGER NOT NULL,PRIMARY KEY(project_id,event_key),
  FOREIGN KEY(project_id,work_item_id,task_id,session_id) REFERENCES sessions ON DELETE CASCADE
) STRICT;
CREATE TABLE incoming_inputs(
  project_id TEXT NOT NULL,file_id TEXT NOT NULL,work_item_id TEXT NOT NULL,task_id TEXT NOT NULL,
  PRIMARY KEY(project_id,file_id),
  FOREIGN KEY(project_id,file_id) REFERENCES source_entries ON DELETE CASCADE,
  FOREIGN KEY(project_id,work_item_id,task_id) REFERENCES tasks ON DELETE CASCADE
) STRICT;`;

const migrations=[
`CREATE TABLE store_identity(profile_id TEXT PRIMARY KEY,device_id TEXT NOT NULL,principal_id TEXT NOT NULL,generation TEXT NOT NULL) STRICT;
CREATE TABLE lab_projects(project_id TEXT PRIMARY KEY REFERENCES projects(id), route TEXT NOT NULL,grant_revision INTEGER NOT NULL,enabled INTEGER NOT NULL,variant TEXT NOT NULL DEFAULT 'feature') STRICT;
CREATE TABLE local_receipts(principal TEXT,request_id TEXT,project_id TEXT,operation TEXT,hash TEXT,result TEXT,created INTEGER,PRIMARY KEY(principal,request_id)) STRICT;
CREATE TABLE device_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,project_id TEXT,kind TEXT,subject TEXT,revision TEXT,created INTEGER) STRICT;`,
`CREATE TABLE work_items(project_id TEXT REFERENCES projects(id),work_item_id TEXT,title TEXT NOT NULL,kind TEXT NOT NULL,reference TEXT,revision INTEGER NOT NULL DEFAULT 1,PRIMARY KEY(project_id,work_item_id)) STRICT;
CREATE TABLE tasks(project_id TEXT,work_item_id TEXT,task_id TEXT,objective TEXT,target TEXT,revision INTEGER NOT NULL DEFAULT 1,head INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(${T}),UNIQUE(project_id,task_id),FOREIGN KEY(project_id,work_item_id) REFERENCES work_items) STRICT;
CREATE TABLE sessions(project_id TEXT,work_item_id TEXT,task_id TEXT,session_id TEXT,principal_id TEXT,opened INTEGER,PRIMARY KEY(${T},session_id),FOREIGN KEY(${T}) REFERENCES tasks) STRICT;
CREATE TABLE checkpoints(project_id TEXT,work_item_id TEXT,task_id TEXT,revision INTEGER,session_id TEXT,body TEXT NOT NULL,saved_at INTEGER,PRIMARY KEY(${T},revision),FOREIGN KEY(${T},session_id) REFERENCES sessions) STRICT;
CREATE TABLE drafts(project_id TEXT,work_item_id TEXT,task_id TEXT,session_id TEXT,draft_id TEXT,revision INTEGER,base INTEGER,body TEXT,state TEXT,updated INTEGER,PRIMARY KEY(${T},session_id,draft_id),FOREIGN KEY(${T},session_id) REFERENCES sessions) STRICT;
CREATE INDEX open_drafts ON drafts(project_id,task_id,state,updated);`,
`CREATE TABLE lab_evidence(project_id TEXT REFERENCES projects(id),id TEXT,route TEXT,object_id TEXT,revision TEXT,grant_revision INTEGER,body TEXT,observed INTEGER,PRIMARY KEY(project_id,id,route,grant_revision)) STRICT;
CREATE INDEX lab_head ON lab_evidence(project_id,object_id,observed);
CREATE TABLE lab_reports(project_id TEXT REFERENCES projects(id),kind TEXT,report TEXT,grant_revision INTEGER,PRIMARY KEY(project_id,kind)) STRICT;
CREATE TABLE preview_consumption(preview_id TEXT PRIMARY KEY,request_id TEXT UNIQUE) STRICT;`,
`CREATE TABLE flow_draft(project_id TEXT,work_item_id TEXT,task_id TEXT,session_id TEXT,draft_id TEXT,kind TEXT,revision INTEGER,payload TEXT,basis TEXT,state TEXT,updated INTEGER,PRIMARY KEY(${T},session_id,draft_id),UNIQUE(project_id,task_id,draft_id),FOREIGN KEY(${T},session_id) REFERENCES sessions) STRICT;
CREATE TABLE flow_basis(project_id TEXT,work_item_id TEXT,task_id TEXT,session_id TEXT,draft_id TEXT,evidence_id TEXT,route_id TEXT,PRIMARY KEY(${T},session_id,draft_id,evidence_id,route_id),FOREIGN KEY(${T},session_id,draft_id) REFERENCES flow_draft) STRICT;
CREATE INDEX flow_deps ON flow_basis(project_id,evidence_id,route_id);`,
'documents.v1:'+installDocuments.toString(),
'catalog.v1:'+installCatalog.toString(),
contextSchema,
homeSchema,
fileSchema,
preferenceSchema,
templateSchema,
journeySchema,
feedSchema,
patternSchema,
goalSchema,
mapSchema,
skillSchema,
deliverySchema,
`CREATE TABLE adaptive_map_roots(
  project_id TEXT NOT NULL, principal TEXT NOT NULL, source_id TEXT NOT NULL, identity TEXT NOT NULL,
  PRIMARY KEY(project_id,principal,source_id),
  FOREIGN KEY(project_id,principal,source_id) REFERENCES adaptive_map_sources ON DELETE CASCADE
) STRICT;`,
reversalSchema,
`CREATE TABLE provider_incident_observations(
  project_id TEXT NOT NULL,event_key TEXT NOT NULL,case_key TEXT NOT NULL,file_id TEXT NOT NULL,
  transition TEXT NOT NULL,reported_at TEXT NOT NULL,
  PRIMARY KEY(project_id,event_key),UNIQUE(project_id,file_id),
  FOREIGN KEY(project_id,event_key) REFERENCES incoming_receipts(project_id,event_key) ON DELETE CASCADE,
  FOREIGN KEY(project_id,file_id) REFERENCES incoming_inputs(project_id,file_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX provider_incident_case ON provider_incident_observations(project_id,case_key);
CREATE INDEX incoming_receipt_task ON incoming_receipts(project_id,work_item_id,task_id,session_id);`,
repoTrackingSchema,
incidentLeaseSchema,
evidenceChoiceSchema,
nextStepSchema,
designLinksSchema,
requirementLinksSchema,
goalResourceSchema,
documentGoalSchema,
runnerHistorySchema,
patternReviewSchema,
intakeSeenSchema,
receiptResolutionSchema,
playbookSchema,
librarySchema,
toolsSchema,
assignmentSchema
];
export const workspaceSchemaVersion=migrations.length;
export function transaction<T>(db:DatabaseSync,fn:()=>T):T{
  db.exec('BEGIN IMMEDIATE');
  try{const x=fn();db.exec('COMMIT');return x}catch(e){db.exec('ROLLBACK');throw e}
}
export function validateSchema(db:DatabaseSync) {
  const prior=db.prepare('SELECT * FROM schema_migrations ORDER BY version').all();
  for(const [i,r] of prior.entries())if(i>=migrations.length||r.version!==i+1||r.minimum_writer!==2||digest(migrations[i])!==r.checksum)
    throw Object.assign(Error('Unrecognized or partial Rig schema. No migration applied.'),{code:'SCHEMA'});
  return prior;
}
// The verifier replays just these definitions in a scratch database.
// Data repair, generation and ledger writes only occur in upgrade().
export function installWorkspaceVersion(db:DatabaseSync,index:number){
  if(!Number.isSafeInteger(index)||index<0||index>=migrations.length)throw Error('Invalid workspace version');
  if(index===4)installDocuments(db);else if(index===5)installCatalog(db);else db.exec(migrations[index]);
}
export const workspaceLedgerSchema='CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY,checksum TEXT,applied_at INTEGER,minimum_writer INTEGER) STRICT';
export function installWorkspaceGuards(db:DatabaseSync){
  // Older binaries do not register the writer function. Reject their writes,
  // including automatic registration in old project/outbox paths.
  for(const table of ['projects','sync_outbox','evidence_policy','project_knowledge','approvals','sync_meta','sync_links','sync_projects']){
    for(const op of ['INSERT','UPDATE','DELETE']){
      db.exec('CREATE TRIGGER IF NOT EXISTS guard_'+table+'_'+op+' BEFORE '+op+' ON '+table+
        " WHEN rig_writer()<>2 BEGIN SELECT RAISE(ABORT,'Unsupported writer'); END;");
    }
  }
}
export function upgrade(db:DatabaseSync) {
  db.exec(workspaceLedgerSchema);
  const prior=validateSchema(db);
  for(let i=prior.length;i<migrations.length;i++)transaction(db,()=>{
    installWorkspaceVersion(db,i);
    if(migrations[i]===runnerHistorySchema)backfillRunnerHistory(db);
    if(i===0)db.prepare('INSERT INTO store_identity VALUES(?,?,?,?)').run(randomUUID(),randomUUID(),randomUUID(),randomUUID());
    if(i===1){
      const owner=db.prepare('SELECT principal_id FROM store_identity').get()!;
      for(const p of db.prepare('SELECT * FROM projects').all()){
        const keys=[p.id,randomUUID(),randomUUID(),randomUUID()];
        db.prepare('INSERT INTO work_items VALUES(?,?,?,?,?,1)').run(keys[0],keys[1],p.name,'local',null);
        db.prepare('INSERT INTO tasks VALUES(?,?,?,?,?,1,1)').run(...keys.slice(0,3),p.objective,'checkout');
        db.prepare('INSERT INTO sessions VALUES(?,?,?,?,?,?)').run(...keys,owner.principal_id,Date.now());
        db.prepare('INSERT INTO checkpoints VALUES(?,?,?,?,?,?,?)').run(...keys.slice(0,3),1,keys[3],JSON.stringify({objective:p.objective,nextStep:p.next,blocker:p.blocker,unresolved:'',legacyVerifiedNote:p.verified,failedApproaches:''}),Date.now());
      }
    }
    if(db.prepare('PRAGMA foreign_key_check').get())throw Error('Foreign key violation');
    db.prepare('INSERT INTO schema_migrations VALUES(?,?,?,2)').run(i+1,digest(migrations[i]),Date.now());
  });
  installWorkspaceGuards(db);
  if(db.prepare('PRAGMA quick_check').get()?.quick_check!=='ok')throw Error('Workspace integrity check failed');
  return db.prepare('SELECT profile_id AS profileId, device_id AS deviceId, principal_id AS principalId, generation FROM store_identity').get() as Record<string,string>;
}
export function workList(db:DatabaseSync,p?:string){
  const rows=db.prepare(`SELECT w.project_id AS projectId,p.name AS projectName,w.work_item_id AS workItemId,t.task_id AS taskId,
  w.title,w.kind,w.reference,CAST(w.revision AS TEXT) AS workRevision,CAST(t.revision AS TEXT) AS taskRevision,CAST(t.head AS TEXT) AS checkpointRevision,
  (SELECT count(*) FROM drafts d WHERE d.task_id=t.task_id AND d.project_id=w.project_id AND d.work_item_id=w.work_item_id AND d.state='open'
    AND EXISTS(SELECT 1 FROM sessions s JOIN store_identity u ON s.principal_id=u.principal_id
      WHERE s.project_id=d.project_id AND s.work_item_id=d.work_item_id AND s.task_id=d.task_id AND s.session_id=d.session_id)) AS draftCount
  FROM work_items w JOIN projects p ON p.id=w.project_id LEFT JOIN tasks t USING(project_id,work_item_id)
  WHERE p.archived=0 ${p?'AND p.id=?':''} ORDER BY w.rowid,t.rowid`).all(...(p?[p]:[])) as Data[];
  // Tasks append within a work item. Archive and deletion operate on the
  // whole project. Number siblings before filtering, ranking or paging so
  // their labels stay stable without exposing checkpoint objectives.
  let first=0;
  for(let i=1;i<rows.length;i++){
    const row=rows[i],parent=rows[first];
    if(row.projectId!==parent.projectId||row.workItemId!==parent.workItemId){first=i;continue}
    parent.taskNumber=1;
    row.taskNumber=i-first+1;
  }
  return rows;
}
export function createWork(db:DatabaseSync,p:string,title:string,kind:string,reference?:string){
  if(!['feature','incident','design','local'].includes(kind))fail(400,'Unknown work type.');
  const w=randomUUID();
  db.prepare('INSERT INTO work_items VALUES(?,?,?,?,?,1)').run(p,w,textField(title,160),kind,reference===undefined?null:textField(reference,120));
  return {workItemId:w,revision:'1'};
}
export function session(db:DatabaseSync,p:string,a:Data,principal:string,open=false){
  const keys:[string,string,string]=[p,id(a.workItemId),id(a.taskId)];
  const task=db.prepare('SELECT * FROM tasks WHERE '+where).get(...keys);
  if(!task)missing();
  if(open&&a.sessionId===undefined){
    const sid=randomUUID();
    db.prepare('INSERT INTO sessions VALUES(?,?,?,?,?,?)').run(...keys,sid,principal,Date.now());
    return {sessionId:sid,taskRevision:String(task.revision),checkpointRevision:String(task.head)};
  }
  const sid=id(a.sessionId);
  if(!db.prepare('SELECT 1 FROM sessions WHERE '+where+' AND session_id=? AND principal_id=?').get(...keys,sid,principal))missing();
  return {sessionId:sid,taskRevision:String(task.revision),checkpointRevision:String(task.head)};
}
const fields='objective failedApproaches blocker nextStep unresolved';
// The caller also checks the live context, project availability and device
// binding on every use. Read the selected session and saved head together.
function assistantHead(db:DatabaseSync,p:string,a:Data,principal:string,includeFacts:boolean){
  const workItemId=id(a.workItemId),taskId=id(a.taskId),sessionId=id(a.sessionId);
  if(a.projectId!==undefined&&a.projectId!==p)stale();
  // Only the internal attachment path projects text. Exclude drafts, legacy
  // notes and any other checkpoint metadata before leaving SQLite.
  const facts=includeFacts?`,w.title,CASE WHEN t.head=0 THEN t.objective END AS initial,
    CASE WHEN t.head>0 AND author.session_id IS NOT NULL AND json_valid(c.body) THEN (
      SELECT json_group_object(f.key,CASE WHEN f.type='text' THEN f.value END)
      FROM json_each(c.body) f WHERE f.key IN ('objective','nextStep','blocker','unresolved','failedApproaches')
    ) END AS saved`:'';
  const row=db.prepare(`SELECT CAST(t.revision AS TEXT) AS taskRevision,CAST(t.head AS TEXT) AS checkpointRevision,
      CASE WHEN t.head=0 THEN 1 WHEN t.head>0 AND author.session_id IS NOT NULL THEN json_valid(c.body) END AS readable${facts}
    FROM tasks t JOIN projects p ON p.id=t.project_id AND p.archived=0
    JOIN work_items w USING(project_id,work_item_id)
    JOIN sessions selected USING(project_id,work_item_id,task_id)
    JOIN store_identity owner ON owner.principal_id=selected.principal_id
    LEFT JOIN checkpoints c ON c.project_id=t.project_id AND c.work_item_id=t.work_item_id
      AND c.task_id=t.task_id AND c.revision=t.head
    LEFT JOIN sessions author ON author.project_id=c.project_id AND author.work_item_id=c.work_item_id
      AND author.task_id=c.task_id AND author.session_id=c.session_id AND author.principal_id=selected.principal_id
    WHERE t.project_id=? AND t.work_item_id=? AND t.task_id=? AND selected.session_id=? AND selected.principal_id=?
      AND t.revision>0
      AND p.root<>('detached:'||p.id)
      AND NOT EXISTS(SELECT 1 FROM explicit_shares WHERE project_id=p.id)
      AND NOT EXISTS(SELECT 1 FROM sync_links WHERE id=p.id)
      AND NOT EXISTS(SELECT 1 FROM lab_projects WHERE project_id=p.id AND enabled<>1)`)
    .get(p,workItemId,taskId,sessionId,principal);
  if(!row)missing();
  const {taskRevision,checkpointRevision}=row;
  if(!row.readable||typeof taskRevision!=='string'||typeof checkpointRevision!=='string')stale();
  return {row,workItemId,taskId,current:{sessionId,taskRevision,checkpointRevision}};
}
export function assistantFocus(db:DatabaseSync,p:string,a:Data,principal:string){
  const {workItemId,taskId,current}=assistantHead(db,p,a,principal,false);
  return {workItemId,taskId,...current};
}
export function assistantCheckpoint(db:DatabaseSync,p:string,a:Data,principal:string){
  const {row,current}=assistantHead(db,p,a,principal,true);
  let saved:Data;
  if(current.checkpointRevision==='0'){
    saved={objective:row.initial,nextStep:'',blocker:'',unresolved:'',failedApproaches:''};
  }else{
    if(typeof row.saved!=='string')stale();
    saved=decode(row.saved);
  }
  const {objective,nextStep,blocker,unresolved,failedApproaches}=saved;
  if(typeof row.title!=='string'||fields.split(' ').some(key=>typeof saved[key]!=='string'))stale();
  return {current,values:{title:row.title,objective,nextStep,blocker,unresolved,failedApproaches}};
}
export function work(db:DatabaseSync,op:string,p:string,a:Data,principal:string,lastHead?:ObservedHead,canUseIntake=false):Data{
  if(op==='work.create')return createWork(db,p,a.title,a.kind??'feature',a.reference);
  if(op==='task.create'){
    const w=id(a.workItemId);
    const item=db.prepare('SELECT revision FROM work_items WHERE project_id=? AND work_item_id=?').get(p,w);
    if(!item)missing();
    expected(a.expectedRevision,String(item.revision));
    const taskId=randomUUID();
    if(a.target!=='checkout'&&!(a.target==='fixture'&&db.prepare('SELECT 1 FROM lab_projects WHERE project_id=? AND enabled=1').get(p)))fail(400,'Choose an eligible target.');
    db.prepare('INSERT INTO tasks VALUES(?,?,?,?,?,1,0)').run(p,w,taskId,textField(a.objective),a.target);
    db.prepare('UPDATE work_items SET revision=revision+1 WHERE project_id=? AND work_item_id=?').run(p,w);
    return {workItemId:w,taskId,taskRevision:'1',checkpointRevision:'0',revision:String(Number(item.revision)+1)};
  }
  if(op==='session.open')return session(db,p,a,principal,true);
  const keys:[string,string,string]=[p,id(a.workItemId),id(a.taskId)];
  const task=db.prepare('SELECT * FROM tasks WHERE '+where).get(...keys);
  if(!task)missing();
  const observed=()=>task.target==='checkout'?lastHead?.(p):undefined;
  const checkpoint=(n:number)=>{
    if(n===0)return {objective:task.objective,failedApproaches:'',blocker:'',nextStep:'',unresolved:''};
    const r=db.prepare('SELECT body FROM checkpoints WHERE '+where+' AND revision=?').get(...keys,n);
    if(!r)stale();
    return JSON.parse(String(r.body));
  };
  function compare(d:Data,head:Data){
    const base=checkpoint(Number(d.base)),body=JSON.parse(String(d.body));
    const changes=fields.split(' ').filter(k=>body[k]!==base[k]);
    const collisions=changes.filter(k=>head[k]!==base[k]&&head[k]!==body[k]);
    return {base,body,changes,collisions};
  }
  if(op==='work.get'){
    const head=checkpoint(Number(task.head));
    const sessions=db.prepare('SELECT session_id AS sessionId, opened FROM sessions WHERE '+where+' AND principal_id=? ORDER BY opened DESC').all(...keys,principal);
    const drafts=db.prepare('SELECT drafts.* FROM drafts JOIN sessions USING('+T+',session_id) WHERE '+where+
      " AND principal_id=? AND state='open' ORDER BY updated DESC").all(...keys,principal).map(d=>({
      sessionId:d.session_id,draftId:d.draft_id,revision:String(d.revision),baseRevision:String(d.base),...compare(d,head),conflict:d.base!==task.head
    }));
    return {taskId:a.taskId,workItemId:a.workItemId,taskRevision:String(task.revision),checkpointRevision:String(task.head),checkpoint:head,sessions,drafts,
      ...taskContext(db,keys,Number(task.head),principal,observed(),canUseIntake,a.sessionId)};
  }
  session(db,p,a,principal);
  if(op==='work.review')return markReviewed(db,keys,Number(task.head),principal,a.reviewToken,canUseIntake,a.sessionId);
  const dkey=[...keys,a.sessionId,a.draftId===undefined&&op==='work.saveDraft'?randomUUID():id(a.draftId)];
  const query=where+' AND session_id=? AND draft_id=?';
  const d=db.prepare('SELECT * FROM drafts WHERE '+query).get(...dkey);
  if(d&&d.state!=='open')stale();
  if(op==='work.saveDraft'){
    expected(a.expectedRevision,String(d?.revision??0));
    const base=Number(a.baseRevision);
    if(!Number.isSafeInteger(base)||base<0||String(base)!==a.baseRevision||(d&&d.base!==base))stale();
    const body=d?JSON.parse(String(d.body)):checkpoint(base);
    if(!isRecord(a.patch))fail(400,'Missing draft fields.');
    only(a.patch,fields);
    for(const [k,v] of Object.entries(a.patch))body[k]=textField(v,2000,true);
    const n=Number(d?.revision??0)+1;
    db.prepare(`INSERT INTO drafts VALUES(?,?,?,?,?,?,?,?, 'open',?)
      ON CONFLICT DO UPDATE SET body=excluded.body,revision=excluded.revision,updated=excluded.updated`)
      .run(...dkey,n,base,JSON.stringify(body),Date.now());
    return {draftId:dkey[4],revision:String(n),baseRevision:String(base)};
  }
  if(!d)missing();
  expected(a.draftRevision,String(d.revision));
  if(op==='work.rebaseDraft'){
    expected(a.expectedRevision,String(task.head));
    if(d.base===task.head)stale();
    if(a.prefer!=='draft'&&a.prefer!=='latest')fail(400,'Choose the draft or latest values for conflicting fields.');
    // Re-read both sides inside this transaction. Keep untouched fields and
    // the latest server-only metadata. Rebase never publishes a checkpoint.
    const head=checkpoint(Number(task.head)),diff=compare(d,head);
    for(const key of diff.changes){
      if(a.prefer==='draft'||!diff.collisions.includes(key))head[key]=diff.body[key];
    }
    db.prepare('UPDATE drafts SET body=?,base=?,revision=revision+1,updated=? WHERE '+query)
      .run(JSON.stringify(head),task.head,Date.now(),...dkey);
    return {draftId:a.draftId,revision:String(Number(d.revision)+1),baseRevision:String(task.head)};
  }
  if(op==='work.save'){
    expected(a.expectedRevision,String(task.head));
    if(d.base!==task.head)stale();
    const revision=Number(task.head)+1;
    db.prepare('INSERT INTO checkpoints VALUES(?,?,?,?,?,?,?)').run(...keys,revision,a.sessionId,d.body,Date.now());
    snapshotContext(db,keys,revision,observed());
    db.prepare('UPDATE tasks SET head=? WHERE '+where).run(revision,...keys);
  }else if(op!=='work.discardDraft')fail(400,'Unknown work operation.');
  db.prepare('UPDATE drafts SET body=NULL,state=?,revision=revision+1 WHERE '+query).run(op==='work.save'?'consumed':'discarded',...dkey);
  return {draftId:a.draftId,revision:String(op==='work.save'?Number(task.head)+1:Number(d.revision)+1)};
}
