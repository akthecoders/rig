import type {DatabaseSync} from 'node:sqlite';
import type {Data} from './contracts.ts';
import type {JourneyApprovals} from './journey.ts';

export const evidenceChoiceSchema=`CREATE TABLE private_evidence_reviews(
 project_id TEXT NOT NULL,principal TEXT NOT NULL,work_item_id TEXT NOT NULL,task_id TEXT NOT NULL,session_id TEXT NOT NULL,
 stage TEXT NOT NULL CHECK(stage IN ('diagnosis','evidence','design','testing','critique','handover')),
 journey_revision INTEGER NOT NULL,task_revision TEXT NOT NULL,observed INTEGER NOT NULL,
 PRIMARY KEY(project_id,principal,task_id,stage),
 FOREIGN KEY(project_id,principal) REFERENCES private_preferences ON DELETE CASCADE,
 FOREIGN KEY(project_id,work_item_id,task_id,session_id,principal,journey_revision)
   REFERENCES engineering_journey_events(project_id,work_item_id,task_id,session_id,principal_id,revision) ON DELETE CASCADE
) STRICT;`;

// Workflow counts and evidence choices have independent consent and erasure.
// Do not backfill historical counters by guessing a session from a timestamp.
export const patternReviewSchema=`CREATE TABLE private_pattern_reviews(
 project_id TEXT NOT NULL,principal TEXT NOT NULL,pattern TEXT NOT NULL,task_id TEXT NOT NULL,
 work_item_id TEXT NOT NULL,session_id TEXT NOT NULL,stage TEXT NOT NULL,
 journey_revision INTEGER NOT NULL,task_revision TEXT NOT NULL,observed INTEGER NOT NULL,
 PRIMARY KEY(project_id,principal,pattern,task_id,session_id),
 FOREIGN KEY(project_id,principal,pattern,task_id) REFERENCES private_patterns ON DELETE CASCADE,
 FOREIGN KEY(project_id,work_item_id,task_id,session_id,principal,journey_revision)
   REFERENCES engineering_journey_events(project_id,work_item_id,task_id,session_id,principal_id,revision) ON DELETE CASCADE
) STRICT;`;

const horizon=30*86400000;
const labels:Record<string,string>={source:'source code',test:'tests',contract:'contracts',ci:'CI results',
  release:'release records',metrics:'metrics',logs:'logs',decision:'decision records'};
const stages=['diagnosis','evidence','design','testing','critique','handover'];
const stageNames:Record<string,string>={diagnosis:'diagnosis',evidence:'evidence review',design:'design review',
  testing:'test review',critique:'critique',handover:'handover'};
const allowed:Record<string,string>={feature:'feature',incident:'incident',design:'design',local:'local'};
const workflows=new Map([
  ['diagnosis',{kind:'metrics',pattern:'incident.compare-signals'}],
  ['evidence',{kind:'contract',pattern:'design.compare-contract'}],
  ['critique',{kind:'source',pattern:'review.check-callers'}]
]);

export function rememberAcceptedEvidence(db:DatabaseSync,ctx:Data,stage:string,selected:Data|undefined,now=Date.now()){
  if(!stages.includes(stage)||!Object.hasOwn(allowed,ctx.kind)||selected?.status!=='accepted'||selected.stage!==stage||
    !Array.isArray(selected.files)||!selected.files.some((file:Data)=>Object.hasOwn(labels,file.kind)))return;
  const key=[ctx.projectId,ctx.principalId];
  const learnsEvidence=db.prepare('SELECT 1 FROM private_preferences WHERE project_id=? AND principal=? AND learning=1').get(...key);
  const workflow=workflows.get(stage);
  const learnsWorkflow=workflow&&selected.files.some((file:Data)=>file.kind===workflow.kind)&&
    db.prepare('SELECT 1 FROM pattern_consent WHERE project_id=? AND principal=?').get(...key);
  if(!learnsEvidence&&!learnsWorkflow)return;
  const scope=[ctx.projectId,ctx.workItemId,ctx.taskId,ctx.sessionId,ctx.principalId];
  const record=db.prepare(`SELECT revision,stage,action,created_at,json_extract(body,'$.steps.'||stage||'.approvalDigest') AS proof
    FROM engineering_journey_events WHERE project_id=? AND work_item_id=? AND task_id=? AND session_id=? AND principal_id=?
    ORDER BY revision DESC LIMIT 1`).get(...scope);
  if(!record||record.stage!==stage||record.action!=='accepted'||typeof record.proof!=='string'||
    record.proof!==selected.approvalDigest||Number(record.created_at)>now||Number(record.created_at)<=now-horizon)return;
  if(workflow&&learnsWorkflow){
    db.prepare('DELETE FROM private_patterns WHERE project_id=? AND principal=? AND (observed<=? OR observed>?)')
      .run(...key,now-horizon,now);
    db.prepare(`INSERT INTO private_patterns VALUES(?,?,?,?,?)
      ON CONFLICT(project_id,principal,pattern,task_id) DO UPDATE SET observed=excluded.observed`)
      .run(...key,workflow.pattern,ctx.taskId,record.created_at);
    db.prepare(`INSERT INTO private_pattern_reviews VALUES(?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(project_id,principal,pattern,task_id,session_id) DO UPDATE SET
      journey_revision=excluded.journey_revision,task_revision=excluded.task_revision,observed=excluded.observed`)
      .run(...key,workflow.pattern,ctx.taskId,ctx.workItemId,ctx.sessionId,stage,record.revision,String(ctx.taskRevision),record.created_at);
    db.prepare(`DELETE FROM private_pattern_reviews WHERE project_id=? AND principal=? AND (observed<=? OR observed>?
      OR rowid IN (SELECT rowid FROM private_pattern_reviews WHERE project_id=? AND principal=?
      ORDER BY observed DESC,rowid DESC LIMIT -1 OFFSET 256))`).run(...key,now-horizon,now,...key);
  }
  if(!learnsEvidence)return;
  // Only a reference to an explicit acceptance is retained here. Source labels
  // and access are checked against the saved work again when a task opens.
  db.prepare(`INSERT INTO private_evidence_reviews VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(project_id,principal,task_id,stage) DO UPDATE SET
    session_id=excluded.session_id,journey_revision=excluded.journey_revision,
    task_revision=excluded.task_revision,observed=excluded.observed`)
    .run(...key,ctx.workItemId,ctx.taskId,ctx.sessionId,stage,record.revision,String(ctx.taskRevision),record.created_at);
  db.prepare(`DELETE FROM private_evidence_reviews WHERE project_id=? AND principal=? AND (observed<=? OR observed>?
    OR rowid IN (SELECT rowid FROM private_evidence_reviews WHERE project_id=? AND principal=?
    ORDER BY observed DESC,rowid DESC LIMIT -1 OFFSET 256))`).run(...key,now-horizon,now,...key);
}

type Scope={workItemId:string;taskId:string;sessionId:string};
export type ReviewLookup=(scope:Scope,stages:ReadonlySet<string>)=>JourneyApprovals;
type Review=Scope&{stage:string;pattern:string|null;proof:string;observed:number};
type Current=Review&{kinds:Set<string>};

// Group by exact session for this read only. Nothing from a previous
// checkpoint, task or preference query can stand in for a live approval.
function currentReviews(db:DatabaseSync,p:string,actor:string,now:number,lookup:ReviewLookup,
  target?:{taskId:string;kind:string}):Current[]{
  const records=db.prepare(`SELECT r.work_item_id AS workItemId,r.task_id AS taskId,r.session_id AS sessionId,
      r.stage,r.observed,${target?'NULL':'r.pattern'} AS pattern,
      json_extract(e.body,'$.steps.'||r.stage||'.approvalDigest') AS proof
    FROM ${target?'private_evidence_reviews':'private_pattern_reviews'} r
    JOIN tasks t USING(project_id,work_item_id,task_id)
    JOIN work_items w USING(project_id,work_item_id)
    JOIN sessions s USING(project_id,work_item_id,task_id,session_id)
    JOIN engineering_journey_events e ON e.project_id=r.project_id AND e.work_item_id=r.work_item_id
      AND e.task_id=r.task_id AND e.session_id=r.session_id AND e.principal_id=r.principal AND e.revision=r.journey_revision
    WHERE r.project_id=? AND r.principal=? AND r.observed>? AND r.observed<=?
      AND s.principal_id=r.principal AND e.stage=r.stage AND e.action='accepted' AND e.created_at=r.observed
      AND CAST(t.revision AS TEXT)=r.task_revision
      ${target?'AND r.task_id<>? AND w.kind=?':''} LIMIT 257`)
    .all(p,actor,now-horizon,now,...(target?[target.taskId,target.kind]:[])) as Review[];
  if(records.length>256||records.length<3)return [];
  // Skip stages below the distinct-task floor before opening any journey.
  const possible=new Set<string>();
  for(const [stage,rows] of Map.groupBy(records,row=>row.stage)){
    if(new Set(rows.map(row=>row.taskId)).size>=3)possible.add(stage);
  }
  const eligible=records.filter(row=>possible.has(row.stage)&&typeof row.proof==='string');
  const result:Current[]=[];
  for(const group of Map.groupBy(eligible,r=>[r.workItemId,r.taskId,r.sessionId].join('/')).values()){
    const {workItemId,taskId,sessionId}=group[0];
    const current=lookup({workItemId,taskId,sessionId},new Set(group.map(row=>row.stage)));
    for(const record of group){
      const approval=current.get(record.stage);
      if(approval&&approval.proof===record.proof)result.push({...record,kinds:approval.kinds});
    }
  }
  return result;
}

export function currentWorkflowCounts(db:DatabaseSync,p:string,actor:string,now:number,lookup:ReviewLookup){
  const tasks=new Map<string,Set<string>>();
  for(const row of currentReviews(db,p,actor,now,lookup)){
    const workflow=workflows.get(row.stage);
    if(!workflow||workflow.pattern!==row.pattern||!row.kinds.has(workflow.kind))continue;
    if(!tasks.has(row.pattern))tasks.set(row.pattern,new Set());
    tasks.get(row.pattern)!.add(row.taskId);
  }
  return [...tasks].filter(([,ids])=>ids.size>=3).map(([patternId,ids])=>({patternId,tasks:ids.size}));
}

export function privateEvidenceSuggestion(db:DatabaseSync,p:string,actor:string,workItemId:string,taskId:string,
  now=Date.now(),lookup?:ReviewLookup){
  if(!lookup)return;
  const setting=db.prepare('SELECT revision FROM private_preferences WHERE project_id=? AND principal=? AND learning=1').get(p,actor);
  if(!setting)return;
  const task=db.prepare(`SELECT w.kind,t.revision FROM tasks t JOIN work_items w USING(project_id,work_item_id)
    WHERE t.project_id=? AND t.work_item_id=? AND t.task_id=?`).get(p,workItemId,taskId);
  if(!task||!Object.hasOwn(allowed,String(task.kind)))return;
  const rows=currentReviews(db,p,actor,now,lookup,{taskId,kind:String(task.kind)});
  const candidates=[];
  // The evidence table has one selected acceptance per task and stage.
  for(const [stage,reviews] of Map.groupBy(rows,row=>row.stage)){
    if(!stages.includes(stage)||reviews.length<3)continue;
    for(const kind of Object.keys(labels)){
      const times=reviews.filter(row=>row.kinds.has(kind)).map(row=>row.observed);
      if(times.length>=3&&times.length*2>=reviews.length)candidates.push({stage,kind,tasks:times.length,
        reviewed:reviews.length,oldest:Math.min(...times),newest:Math.max(...times)});
    }
  }
  if(!candidates.length)return;
  candidates.sort((a,b)=>b.tasks-a.tasks||b.newest-a.newest||a.stage.localeCompare(b.stage)||a.kind.localeCompare(b.kind));
  // A completed stage suppresses a suggestion only while the acceptance
  // still holds in at least one of this engineer's sessions on this task.
  const sessions=db.prepare(`SELECT DISTINCT session_id FROM engineering_journey_events
    JOIN sessions USING(project_id,work_item_id,task_id,session_id,principal_id)
    WHERE project_id=? AND work_item_id=? AND task_id=? AND principal_id=? LIMIT 257`).all(p,workItemId,taskId,actor);
  if(sessions.length>256)return;
  const needed=new Set(candidates.map(r=>r.stage));
  for(const session of sessions){
    const current=lookup({workItemId,taskId,sessionId:String(session.session_id)},needed);
    for(const stage of current.keys())needed.delete(stage);
    if(!needed.size)return;
  }
  const best=candidates.find(r=>needed.has(r.stage));
  if(!best)return;
  const {stage,kind:sourceKind,tasks,reviewed,oldest}=best;
  return {version:1,preferenceRevision:String(setting.revision),taskRevision:String(task.revision),stage,sourceKind,tasks,
    expiresAt:oldest+horizon,suggestion:'Consider reviewing '+labels[sourceKind]+' during '+stageNames[stage]+'.',
    reason:'You selected this evidence in '+tasks+' of '+reviewed+' other '+String(task.kind)+
      ' tasks where you accepted the '+stageNames[stage]+' stage in this project.'};
}
