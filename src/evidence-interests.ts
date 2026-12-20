import type {DatabaseSync} from 'node:sqlite';
import type {Data} from './contracts.ts';

export const evidenceChoiceSchema=`CREATE TABLE private_evidence_reviews(
 project_id TEXT NOT NULL,principal TEXT NOT NULL,work_item_id TEXT NOT NULL,task_id TEXT NOT NULL,session_id TEXT NOT NULL,
 stage TEXT NOT NULL CHECK(stage IN ('diagnosis','evidence','design','testing','critique','handover')),
 journey_revision INTEGER NOT NULL,task_revision TEXT NOT NULL,observed INTEGER NOT NULL,
 PRIMARY KEY(project_id,principal,task_id,stage),
 FOREIGN KEY(project_id,principal) REFERENCES private_preferences ON DELETE CASCADE,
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

export function rememberAcceptedEvidence(db:DatabaseSync,ctx:Data,stage:string,selected:Data|undefined,now=Date.now()){
  if(!stages.includes(stage)||!Object.hasOwn(allowed,ctx.kind)||selected?.status!=='accepted'||selected.stage!==stage||
    !Array.isArray(selected.files)||!selected.files.some((file:Data)=>Object.hasOwn(labels,file.kind)))return;
  const key=[ctx.projectId,ctx.principalId];
  if(!db.prepare('SELECT 1 FROM private_preferences WHERE project_id=? AND principal=? AND learning=1').get(...key))return;
  const scope=[ctx.projectId,ctx.workItemId,ctx.taskId,ctx.sessionId,ctx.principalId];
  const record=db.prepare(`SELECT revision,stage,action,created_at,json_extract(body,'$.steps.'||stage||'.approvalDigest') AS proof
    FROM engineering_journey_events WHERE project_id=? AND work_item_id=? AND task_id=? AND session_id=? AND principal_id=?
    ORDER BY revision DESC LIMIT 1`).get(...scope);
  if(!record||record.stage!==stage||record.action!=='accepted'||typeof record.proof!=='string'||
    record.proof!==selected.approvalDigest||Number(record.created_at)>now||Number(record.created_at)<=now-horizon)return;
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

export function privateEvidenceSuggestion(db:DatabaseSync,p:string,actor:string,workItemId:string,taskId:string,now=Date.now()){
  const setting=db.prepare('SELECT revision FROM private_preferences WHERE project_id=? AND principal=? AND learning=1').get(p,actor);
  if(!setting)return;
  const task=db.prepare(`SELECT w.kind,t.revision FROM tasks t JOIN work_items w USING(project_id,work_item_id)
    WHERE t.project_id=? AND t.work_item_id=? AND t.task_id=?`).get(p,workItemId,taskId);
  if(!task||!Object.hasOwn(allowed,String(task.kind)))return;
  // The latest journey must retain the same acceptance. The selected file
  // must still be visible at its original base in the same checkout epoch.
  const rows=db.prepare(`WITH visible AS (
    SELECT r.stage,f.kind,r.task_id,r.observed
    FROM private_evidence_reviews r JOIN tasks t ON t.project_id=r.project_id AND t.work_item_id=r.work_item_id
      AND t.task_id=r.task_id AND CAST(t.revision AS TEXT)=r.task_revision
    JOIN work_items w ON w.project_id=r.project_id AND w.work_item_id=r.work_item_id AND w.kind=?
    JOIN engineering_journey_events original ON original.project_id=r.project_id AND original.work_item_id=r.work_item_id
      AND original.task_id=r.task_id AND original.session_id=r.session_id AND original.principal_id=r.principal AND original.revision=r.journey_revision
    JOIN engineering_journey_events latest ON latest.rowid=(
      SELECT e.rowid FROM engineering_journey_events e WHERE e.project_id=r.project_id AND e.work_item_id=r.work_item_id
        AND e.task_id=r.task_id AND e.session_id=r.session_id AND e.principal_id=r.principal ORDER BY e.revision DESC LIMIT 1)
    JOIN json_each(original.body,'$.steps.'||r.stage||'.files') choice
    JOIN source_entries f ON f.project_id=r.project_id AND f.principal_id=r.principal AND f.file_id=json_extract(choice.value,'$.fileId')
      AND f.kind=json_extract(choice.value,'$.kind') AND f.base_digest=json_extract(choice.value,'$.baseDigest')
      AND CAST(f.revision AS TEXT)=json_extract(choice.value,'$.revision')
      AND f.generation=COALESCE((SELECT generation FROM root_identity WHERE project_id=r.project_id),0)
    LEFT JOIN source_drafts draft ON draft.project_id=r.project_id AND draft.work_item_id=r.work_item_id
      AND draft.task_id=r.task_id AND draft.session_id=r.session_id AND draft.file_id=f.file_id
    WHERE r.project_id=? AND r.principal=? AND r.task_id<>? AND r.observed>? AND r.observed<=?
      AND json_extract(original.body,'$.steps.'||r.stage||'.approvalDigest')=json_extract(latest.body,'$.steps.'||r.stage||'.approvalDigest')
      AND (r.stage IN ('diagnosis','evidence') AND json_extract(choice.value,'$.baseOnly')=1 OR
        CAST(COALESCE(draft.revision,0) AS TEXT)=json_extract(choice.value,'$.draftRevision') AND
        (draft.content IS NULL OR draft.base_digest=f.base_digest))
      AND NOT EXISTS(SELECT 1 FROM incoming_inputs i WHERE i.project_id=f.project_id AND i.file_id=f.file_id
        AND (i.work_item_id<>r.work_item_id OR i.task_id<>r.task_id))
    ), coverage AS (SELECT stage,count(DISTINCT task_id) AS reviewed FROM visible GROUP BY stage)
    SELECT stage,kind,reviewed,count(DISTINCT task_id) AS tasks,min(observed) AS oldest,max(observed) AS newest
    FROM visible JOIN coverage USING(stage)
    GROUP BY stage,kind,reviewed HAVING count(DISTINCT task_id)>=3 AND count(DISTINCT task_id)*2>=reviewed
    ORDER BY tasks DESC,newest DESC,stage,kind`)
    .all(task.kind,p,actor,taskId,now-horizon,now);
  if(!rows.length)return;
  // A task can have multiple private sessions. Avoid suggesting a review that
  // this engineer has already accepted in any current session of this task.
  const completed=db.prepare(`SELECT DISTINCT j.key AS stage FROM engineering_journey_events e,json_each(e.body,'$.steps') j
    WHERE e.project_id=? AND e.work_item_id=? AND e.task_id=? AND e.principal_id=? AND
    e.revision=(SELECT max(x.revision) FROM engineering_journey_events x WHERE x.project_id=e.project_id
      AND x.work_item_id=e.work_item_id AND x.task_id=e.task_id AND x.session_id=e.session_id AND x.principal_id=e.principal_id)
    AND json_extract(j.value,'$.decision')='accept'`).all(p,workItemId,taskId,actor);
  const accepted=new Set(completed.map(r=>r.stage));
  const best=rows.find(r=>Object.hasOwn(labels,String(r.kind))&&!accepted.has(r.stage));
  if(!best)return;
  const stage=String(best.stage),sourceKind=String(best.kind),tasks=Number(best.tasks);
  return {version:1,preferenceRevision:String(setting.revision),taskRevision:String(task.revision),stage,sourceKind,tasks,
    expiresAt:Number(best.oldest)+horizon,suggestion:'Consider reviewing '+labels[sourceKind]+' during '+stageNames[stage]+'.',
    reason:'You selected this evidence in '+tasks+' of '+Number(best.reviewed)+' other '+String(task.kind)+
      ' tasks where you accepted the '+stageNames[stage]+' stage in this project.'};
}
