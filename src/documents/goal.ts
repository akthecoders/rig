import type {DatabaseSync,StatementSync} from 'node:sqlite';
import {digest,id,stale,type Data} from '../contracts.ts';
import {mapAuthority,projectContext} from '../context/index.ts';
import {goals} from '../goals/index.ts';
import {Fault} from '../registry.ts';

// An investigation is the origin of the entire document, including later
// edits, restored revisions and suggestions. Removing a goal must never
// turn its document into an unbound, apparently current design.
export const documentGoalSchema=`
CREATE TABLE document_goals (
  project_id TEXT NOT NULL,work_item_id TEXT NOT NULL,task_id TEXT NOT NULL,document_id TEXT NOT NULL,
  session_id TEXT,goal_id TEXT,basis TEXT,
  PRIMARY KEY(project_id,work_item_id,task_id,document_id),
  FOREIGN KEY(project_id,work_item_id,task_id,document_id) REFERENCES documents ON DELETE CASCADE,
  CHECK((session_id IS NULL AND goal_id IS NULL AND basis IS NULL) OR
    (session_id IS NOT NULL AND goal_id IS NOT NULL AND basis IS NOT NULL AND length(basis)=64))
) STRICT;
-- Old generated reports lack the original evidence basis. Recognize the
-- fixed first revision only. Never infer a current goal from editable prose.
INSERT INTO document_goals(project_id,work_item_id,task_id,document_id)
SELECT project_id,work_item_id,task_id,document_id FROM document_revisions
WHERE revision=1 AND kind='assistant' AND (title GLOB 'Investigation · *' OR title GLOB 'Design · *')
  AND EXISTS (SELECT 1 FROM json_each(blocks) b WHERE b.key BETWEEN 1 AND 3
    AND json_extract(b.value,'$.type')='paragraph'
    AND json_extract(b.value,'$.text') GLOB 'Investigation revision [0-9]* · * · *');`;

type Status={current:boolean;basis?:string};

// Scoped to one synchronous document operation. A history or list can
// contain multiple revisions of the same report. Share that evaluation
// only within this read, never across calls, edits or expiry boundaries.
export function documentGoals(db:DatabaseSync,ctx:Data){
  const {projectId:p,workItemId,taskId,sessionId,principalId}=ctx;
  const scope=[p,workItemId,taskId];
  const evaluated=new Map<string,string>();
  let mapped:Data[]|undefined;
  let lookup:StatementSync|null|undefined;
  function basis(goalId:string,taskRevision:string,prior?:Map<string,string>){
    if(ctx.canReviewGoal&&ctx.canReviewGoal()!==true)stale();
    const cached=evaluated.get(goalId);
    if(!prior&&cached)return cached;
    const model=goals(db,p,{...ctx,taskRevision},()=>mapped??=
      projectContext(db,p,principalId,ctx.contextId).evidence(true).map(row=>({
        id:row.id,name:row.name,kind:row.kind,revision:row.revision,bytes:row.bytes,complete:!row.partial,
        read:stale // A freshness check must never load a passage.
      })));
    const result=model.reportBasis(goalId,prior);
    if(!prior)evaluated.set(goalId,result);
    return result;
  }
  const pin=(value:string)=>digest(['document.goal.v1',mapAuthority(db,p,principalId),value]);
  function bind(documentId:string,preview:Data){
    const goalId=id(preview.goalId);
    if(preview.goalBasis!==basis(goalId,ctx.taskRevision))stale();
    db.prepare('INSERT INTO document_goals VALUES(?,?,?,?,?,?,?)')
      .run(...scope,documentId,sessionId,goalId,pin(preview.goalBasis));
  }
  function status(documentId:string,prior?:Map<string,string>):Status|undefined{
    // Standalone document stores do not install workspace migrations or goals.
    if(lookup===undefined)lookup=db.prepare("SELECT 1 FROM sqlite_schema WHERE name='schema_migrations'").get()
      ?db.prepare(`SELECT g.session_id,g.goal_id,g.basis,CAST(t.revision AS TEXT) AS taskRevision
        FROM document_goals g JOIN tasks t USING(project_id,work_item_id,task_id)
        WHERE project_id=? AND work_item_id=? AND task_id=? AND document_id=?`):null;
    const row=lookup?.get(...scope,documentId);
    if(!row)return;
    if(row.session_id!==sessionId||!row.goal_id||!row.basis)return {current:false};
    try{
      const current=pin(basis(String(row.goal_id),String(row.taskRevision),prior))===row.basis;
      return {current,basis:String(row.basis)};
    }catch(e){
      if(e instanceof Fault)return {current:false};
      throw e;
    }
  }
  return {bind,status};
}
