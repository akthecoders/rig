import type {DatabaseSync} from 'node:sqlite';
import {digest,stale,type Data} from './contracts.ts';

// Local-only checkpoint references. Never add these tables to a sync projection.
export const contextSchema=`
CREATE TABLE task_signals(
  project_id TEXT NOT NULL,work_item_id TEXT NOT NULL,task_id TEXT NOT NULL,
  kind TEXT NOT NULL,grant_revision INTEGER NOT NULL,details TEXT NOT NULL CHECK(json_valid(details)),
  PRIMARY KEY(project_id,work_item_id,task_id,kind),
  FOREIGN KEY(project_id,work_item_id,task_id) REFERENCES tasks ON DELETE CASCADE
) STRICT;
CREATE TABLE checkpoint_context(
  project_id TEXT NOT NULL,work_item_id TEXT NOT NULL,task_id TEXT NOT NULL,
  revision INTEGER NOT NULL, checkout TEXT CHECK(json_valid(checkout)), signals TEXT CHECK(json_valid(signals)),
  PRIMARY KEY(project_id,work_item_id,task_id,revision),
  FOREIGN KEY(project_id,work_item_id,task_id,revision) REFERENCES checkpoints ON DELETE CASCADE
) STRICT;
CREATE TABLE task_seen(
  project_id TEXT NOT NULL,work_item_id TEXT NOT NULL,task_id TEXT NOT NULL,
  principal TEXT NOT NULL,token TEXT NOT NULL, PRIMARY KEY(project_id,work_item_id,task_id,principal),
  FOREIGN KEY(project_id,work_item_id,task_id) REFERENCES tasks ON DELETE CASCADE
) STRICT;`;

const clause='project_id=? AND work_item_id=? AND task_id=?';
// A private intake marker is independent from the checkpoint marker. Losing
// access must not reveal a prior receipt by making a seen checkpoint unseen.
export const intakeSeenSchema=`
CREATE TABLE task_intake_seen(
 project_id TEXT NOT NULL,work_item_id TEXT NOT NULL,task_id TEXT NOT NULL,
 principal TEXT NOT NULL,token TEXT NOT NULL,PRIMARY KEY(project_id,work_item_id,task_id,principal),
 FOREIGN KEY(project_id,work_item_id,task_id) REFERENCES tasks ON DELETE CASCADE
) STRICT;
CREATE INDEX incoming_task_files ON incoming_inputs(project_id,work_item_id,task_id,file_id);`;
type Head={branch:string|null;revision:string;generation:string;observedAt:string};
export type ObservedHead=(p:string)=>Head|undefined;
type Keys=[string,string,string];
type Signal={kind:string;grantRevision:string;label:string;refs:string[];reason:string};
function signals(db:DatabaseSync,ids:Keys):Signal[]{
  return db.prepare(`SELECT details FROM task_signals JOIN lab_projects USING(project_id)
    WHERE `+clause+' AND enabled=1 AND task_signals.grant_revision=lab_projects.grant_revision ORDER BY kind')
    .all(...ids).map(row=>JSON.parse(String(row.details)));
}

// A consulted fixture is a reference, never an assertion that the tests ran on
// the user's checkout. No provider text or identity payload is saved here.
export function consulted(db:DatabaseSync,p:string,a:Data,grantRevision:number,report:Data){
  if(report.synthetic!==true||report.dataset!=='work'||!['ci','handover'].includes(report.case))return;
  const ids:Keys=[p,a.workItemId,a.taskId];
  const kind=report.case;
  db.prepare('DELETE FROM task_signals WHERE '+clause+' AND kind=?').run(...ids,kind);
  if(!report.observations?.length||report.answer==='insufficient_evidence')return;
  const refs=report.observations.map((o:Data)=>o.evidenceId).sort();
  let reason:string,label:string;
  if(kind==='ci'){
    reason=report.unstable?.length?'Unstable checks':report.missing?.length?'Missing checks':report.blocked?'Failed checks':'Checks passed';
    label='Consulted North fixture • PR-71 @ '+report.revision+' • '+reason;
    if(report.missing?.length)label+=' · missing '+report.missing.join(', ');
    if(report.unstable?.length)label+=' · mixed outcomes for '+report.unstable.join(', ');
  }else{
    if(report.sent!==false)return;
    reason='Handover preview';label='North fixture • handover preview · unsent';
  }
  // The inbox reauthorizes each reference before it offers a reason. Retain
  // a versioned proof for this read, without copying any provider content.
  const save=db.prepare('INSERT OR IGNORE INTO lab_evidence VALUES(?,?,?,?,?,?,?,?)');
  for(const row of report.observations)save.run(p,row.evidenceId,row.route,'north:'+row.source+':'+row.id,
    String(row.revision),grantRevision,'{"referenceOnly":true}',Date.now());
  const signal:Signal={kind,grantRevision:String(grantRevision),refs,label,reason};
  db.prepare('INSERT INTO task_signals VALUES(?,?,?,?,?,?)').run(...ids,kind,grantRevision,JSON.stringify(signal));
}

export function snapshotContext(db:DatabaseSync,ids:Keys,revision:number,head?:Head){
  const active=signals(db,ids);
  if(head||active.length)db.prepare('INSERT INTO checkpoint_context VALUES(?,?,?,?,?,?)')
    .run(...ids,revision,head?JSON.stringify(head):null,active.length?JSON.stringify(active):null);
}

// Store only opaque receipt fingerprints. A previously seen receipt must
// not become new merely because a different receipt has been withdrawn.
function priorReceipts(raw:unknown,scope:string){
  const empty=new Set<string>();
  if(typeof raw!=='string'||raw.length>9000||!raw.startsWith('{'))return empty;
  try{
    const marker=JSON.parse(raw);
    if(marker?.version===2&&marker.scope===scope&&Array.isArray(marker.refs)&&marker.refs.length<=128&&
      marker.refs.every((ref:unknown)=>typeof ref==='string'&&/^[a-f0-9]{64}$/.test(ref)))return new Set<string>(marker.refs);
  }catch{/* A malformed marker cannot suppress a new observation. */}
  return empty;
}

// Only a currently visible private receipt may contribute. A native
// observation has one exact snapshot, a renewed assignment has an exact
// pair. An ordinary delivery has its own task. Never inspect file contents.
function intakeState(db:DatabaseSync,ids:Keys,principal:string,sessionId?:string){
  // The task-level inbox and an unscoped work.get navigate to the first
  // intake session. A different session can review the shared checkpoint
  // but must never receive or acknowledge that session's review challenge.
  const rows=db.prepare(`SELECT r.event_key,r.body_hash,r.session_id,r.created,
      f.file_id,f.base_digest,f.revision,f.generation,owner.generation AS profileGeneration
    FROM incoming_receipts r
    JOIN sessions s USING(project_id,work_item_id,task_id,session_id)
    JOIN store_identity owner ON owner.principal_id=s.principal_id
    JOIN projects p ON p.id=r.project_id AND p.archived=0
    JOIN root_identity root ON root.project_id=r.project_id
    LEFT JOIN provider_incident_observations o ON o.project_id=r.project_id AND o.event_key=r.event_key
    LEFT JOIN paired_assignment_revisions a ON a.project_id=r.project_id AND a.event_key=r.event_key
    JOIN incoming_inputs i ON i.project_id=r.project_id AND i.work_item_id=r.work_item_id AND i.task_id=r.task_id
      AND (i.file_id=o.file_id OR i.file_id IN (a.ticket_file_id,a.page_file_id) OR
        o.file_id IS NULL AND a.event_key IS NULL AND NOT EXISTS(
        SELECT 1 FROM incoming_receipts other WHERE other.project_id=r.project_id
          AND other.work_item_id=r.work_item_id AND other.task_id=r.task_id AND other.event_key<>r.event_key))
    JOIN source_entries f ON f.project_id=i.project_id AND f.file_id=i.file_id
      AND f.principal_id=s.principal_id AND f.generation=root.generation
    WHERE r.project_id=? AND r.work_item_id=? AND r.task_id=? AND s.principal_id=?
      AND r.session_id=(SELECT session_id FROM incoming_receipts
        WHERE project_id=? AND work_item_id=? AND task_id=? ORDER BY rowid LIMIT 1)
      AND (? IS NULL OR r.session_id=?)
    ORDER BY r.event_key,f.file_id LIMIT 129`).all(...ids,principal,...ids,sessionId??null,sessionId??null);
  if(!rows.length||rows.length>128)return;
  // Receipt identity, not a clock or a reported state, detects updates.
  // Two admissions can share a millisecond. A late report is still new.
  const receipts=new Set(rows.map(row=>row.event_key));
  const legacy=digest(['intake.seen.v1',ids,principal,rows[0].generation,[...receipts]]);
  const seen=db.prepare('SELECT token FROM task_intake_seen WHERE '+clause+' AND principal=?').get(...ids,principal);
  const scope=digest(['intake.seen.v2',ids,principal,rows[0].generation]);
  const prior=priorReceipts(seen?.token,scope);
  const current=rows.map(row=>digest([scope,row.session_id,row.event_key,row.body_hash]));
  const unread=new Set<string>();
  if(seen?.token!==legacy)rows.forEach((row,i)=>{
    if(!prior.has(current[i]))unread.add(String(row.file_id));
  });
  // Marking a new update must not erase an earlier seen marker during
  // partial access. Bind the review challenge to visible inputs only.
  const refs=[...new Set([...current,...prior])].slice(0,128);
  const token=JSON.stringify({version:2,scope,refs});
  return {unread,attention:{token,proof:digest([legacy,rows]),unreviewed:unread.size>0,
    at:Math.max(...rows.map(row=>Number(row.created)))}};
}

export function intakeAttention(db:DatabaseSync,ids:Keys,principal:string,sessionId?:string){
  return intakeState(db,ids,principal,sessionId)?.attention;
}

// A private briefing can compare membership without receiving the review
// challenge. Until an explicit work.review, every read sees the same set.
export function unreadIntakeFiles(db:DatabaseSync,ids:Keys,principal:string,sessionId:string){
  const state=intakeState(db,ids,principal,sessionId);
  if(state?.unread.size)return {unread:state.unread,proof:state.attention.proof};
}

export function attention(db:DatabaseSync,ids:Keys,revision:number,principal:string,canUseIntake=false,sessionId?:string){
  const active=signals(db,ids);
  const checkpointToken=digest([1,ids,principal,revision,active]);
  const last=db.prepare('SELECT token FROM task_seen WHERE '+clause+' AND principal=?').get(...ids,principal);
  const checkpointPending=(revision>0||active.length>0)&&last?.token!==checkpointToken;
  const intake=canUseIntake?intakeAttention(db,ids,principal,sessionId):undefined;
  const reviewToken=intake?digest(['task.review.v2',checkpointToken,intake.proof]):checkpointToken;
  return {active,reviewToken,checkpointToken,checkpointPending,intake,unreviewed:checkpointPending||!!intake?.unreviewed};
}
export function markReviewed(db:DatabaseSync,ids:Keys,revision:number,principal:string,token:unknown,canUseIntake:boolean,sessionId:string){
  if(typeof sessionId!=='string'||!sessionId)stale();
  const current=attention(db,ids,revision,principal,canUseIntake,sessionId);
  if(!current.unreviewed||current.reviewToken!==token)stale();
  db.prepare('INSERT OR REPLACE INTO task_seen VALUES(?,?,?,?,?)').run(...ids,principal,current.checkpointToken);
  if(current.intake)db.prepare('INSERT OR REPLACE INTO task_intake_seen VALUES(?,?,?,?,?)').run(...ids,principal,current.intake.token);
  return {taskId:ids[2],revision:String(revision)};
}

export function taskContext(db:DatabaseSync,ids:Keys,revision:number,principal:string,head?:Head,canUseIntake=false,sessionId?:string){
  const {active,reviewToken,unreviewed,intake}=attention(db,ids,revision,principal,canUseIntake,sessionId);
  const saved=db.prepare('SELECT checkout,signals FROM checkpoint_context WHERE '+clause+' AND revision=?').get(...ids,revision);
  const lines:string[]=[];
  if(intake?.unreviewed)lines.push('New assignment or observation. Review the incoming evidence.');
  const describe=(h:Head)=>(h.branch??'Detached HEAD')+' @ '+h.revision.slice(0,12);
  if(head){
    const prior:Head|undefined=saved?.checkout?JSON.parse(String(saved.checkout)):undefined;
    if(prior&&prior.generation!==head.generation)lines.push('Checkout relinked since this checkpoint.');
    else if(prior&&(prior.branch!==head.branch||prior.revision!==head.revision))lines.push('Saved on '+describe(prior));
    lines.push('Last observed '+describe(head)+' · '+head.observedAt);
  }else if(saved?.checkout)lines.push('Saved checkout observation unavailable. Read HEAD again with a current grant.');
  if(active.length){
    const before=saved?.signals?JSON.parse(String(saved.signals)):[];
    if(revision&&digest(before)!==digest(active))lines.push('Fixture references changed since this checkpoint.');
    lines.push(...active.map(s=>s.label));
  }
  return {reviewToken,unreviewed,contextSummary:lines.join('\n'),consulted:active};
}
