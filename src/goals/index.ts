import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {digest,expected,fail,id,missing,stale,textField,type Data} from '../contracts.ts';
import {sourceWorkspace} from '../source-files.ts';
import {assess,criteria,researchCriteria,criterionId,maximum,newBudget,observe,plan,proposal,
  type Budget,type Criterion,type Observation,type Source} from './planner.ts';

// The caller wraps mutation, receipt, and invalidation in one writer transaction.
// No RPC to a provider, checkout read, or process launch is admitted here.
export const goalSchema=`
CREATE TABLE adaptive_goal_heads(
  project_id TEXT NOT NULL,work_item_id TEXT NOT NULL,task_id TEXT NOT NULL,session_id TEXT NOT NULL,
  principal_id TEXT NOT NULL,goal_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),
  body TEXT NOT NULL CHECK(json_valid(body)),PRIMARY KEY(project_id,goal_id),
  FOREIGN KEY(project_id,work_item_id,task_id,session_id) REFERENCES sessions ON DELETE CASCADE
) STRICT;
CREATE INDEX adaptive_goal_session ON adaptive_goal_heads(project_id,work_item_id,task_id,session_id,principal_id);
CREATE TABLE adaptive_goal_events(
  project_id TEXT NOT NULL,goal_id TEXT NOT NULL,revision INTEGER NOT NULL,
  operation TEXT NOT NULL,created_at INTEGER NOT NULL,details TEXT NOT NULL CHECK(json_valid(details)),
  PRIMARY KEY(project_id,goal_id,revision),
  FOREIGN KEY(project_id,goal_id) REFERENCES adaptive_goal_heads(project_id,goal_id) ON DELETE CASCADE
) STRICT;`;

type Preview={id:string;basis:string;expires:number;priority:string[];nodes:string[]};
type Decision={key:string;basis:string;verdict:'satisfied'|'disproved';reason:string;principalId:string};
type Head={
  goalId:string;revision:number;outcome:string;criteria:Criterion[];budget:Budget;observations:Observation[];
  phase:'open'|'paused'|'cancelled';generation:number;decisions:Decision[];previousNodes:string[];
  preview?:Preview;lastStop?:string;
};
const scoped='project_id=? AND work_item_id=? AND task_id=? AND session_id=? AND principal_id=?';
const boot=randomUUID();

export function goals(db:DatabaseSync,p:string,ctx:Data,extras:()=>Data[]){
  const scope=[p,ctx.workItemId,ctx.taskId,ctx.sessionId,ctx.principalId];

  function catalog():Source[]{
    const workspace=sourceWorkspace(db,p,ctx);
    const sizes=db.prepare(`SELECT f.file_id AS id,length(CAST(COALESCE(d.content,f.content) AS BLOB)) AS bytes
      FROM source_entries f LEFT JOIN source_drafts d ON f.project_id=d.project_id AND f.file_id=d.file_id
      AND d.work_item_id=? AND d.task_id=? AND d.session_id=?
      WHERE f.project_id=? AND f.principal_id=? AND f.generation=COALESCE((SELECT generation FROM root_identity WHERE project_id=?),0)
      AND NOT EXISTS(SELECT 1 FROM incoming_inputs i WHERE i.project_id=f.project_id AND i.file_id=f.file_id
        AND (i.work_item_id<>? OR i.task_id<>?))`).all(ctx.workItemId,ctx.taskId,ctx.sessionId,p,ctx.principalId,p,ctx.workItemId,ctx.taskId);
    const bytes=new Map(sizes.map(r=>[String(r.id),Number(r.bytes)]));
    const entries:Source[]=workspace.list().filter(s=>!s.conflict&&bytes.has(s.fileId)).map(s=>({
      id:s.fileId,name:s.name,kind:s.kind,revision:s.revision+'@'+s.draftRevision,bytes:bytes.get(s.fileId)!,
      read:()=>workspace.open(s.fileId).text
    }));
    for(const e of extras()){
      const lazy=typeof e.read==='function'&&Number.isSafeInteger(e.bytes)&&e.bytes>=0;
      if(typeof e.id!=='string'||typeof e.name!=='string'||typeof e.kind!=='string'||typeof e.revision!=='string'||
        !e.id||!e.revision||(!lazy&&typeof e.text!=='string'))fail(503,'The mapped evidence manifest is unavailable.');
      entries.push({id:e.id,name:e.name,kind:e.kind,revision:e.revision,
        complete:e.complete===true,bytes:lazy?e.bytes:Buffer.byteLength(e.text),read:lazy?e.read:()=>e.text});
    }
    if(new Set(entries.map(s=>s.id)).size!==entries.length)fail(503,'Ambiguous source identity.');
    return entries;
  }
  function head(goalId:unknown):Head{
    const row=db.prepare('SELECT body FROM adaptive_goal_heads WHERE '+scoped+' AND goal_id=?').get(...scope,id(goalId));
    if(!row)missing();
    return JSON.parse(String(row.body));
  }
  function history(goalId:string){
    return db.prepare('SELECT revision,operation,created_at AS at,details FROM adaptive_goal_events WHERE project_id=? AND goal_id=? ORDER BY revision DESC LIMIT 24')
      .all(p,goalId).reverse().map(r=>({revision:String(r.revision),operation:r.operation,at:r.at,...JSON.parse(String(r.details))}));
  }
  function save(h:Head,operation:string,details:Data={}){
    const prev=h.revision;
    h.revision++;
    if(prev===0)db.prepare('INSERT INTO adaptive_goal_heads VALUES(?,?,?,?,?,?,?,?)').run(...scope,h.goalId,1,JSON.stringify(h));
    else if(db.prepare('UPDATE adaptive_goal_heads SET revision=?,body=? WHERE '+scoped+' AND goal_id=? AND revision=?')
      .run(h.revision,JSON.stringify(h),...scope,h.goalId,prev).changes!==1)stale();
    db.prepare('INSERT INTO adaptive_goal_events VALUES(?,?,?,?,?,?)').run(p,h.goalId,h.revision,operation,Date.now(),JSON.stringify(details));
  }
  function evaluation(h:Head,all:Source[],now:number){
    const sources=all.filter(s=>h.criteria.some(c=>(!c.sourceIds||c.sourceIds.includes(s.id))&&(!c.sourceKind||c.sourceKind===s.kind)));
    const rows=assess(h.criteria,sources,h.observations,now);
    const bases=new Map<string,string>();
    for(const r of rows){
      const eligible=sources.filter(s=>(!r.criterion.sourceIds||r.criterion.sourceIds.includes(s.id))&&(!r.criterion.sourceKind||r.criterion.sourceKind===s.kind));
      const proof=eligible.map(s=>[s.id,s.revision]).sort((a,b)=>a[0].localeCompare(b[0],'en'));
      const basis=digest([h.outcome,ctx.taskRevision,r.key,proof,r.evidence]);
      bases.set(r.key,basis);
      const decision=h.decisions.find(d=>d.key===r.key&&d.basis===basis);
      if(decision){r.status=decision.verdict;r.reason='Engineer decision: '+decision.reason;}
    }
    return {rows,bases};
  }
  function basis(h:Head,e:ReturnType<typeof evaluation>,nodeIds:string[]){
    return digest([boot,ctx.contextId,scope,h.goalId,h.generation,h.outcome,h.budget,[...e.bases],nodeIds]);
  }
  function previewValid(h:Head,e:ReturnType<typeof evaluation>,now:number){
    const v=h.preview;
    if(!v||v.expires<=now||v.basis!==basis(h,e,v.nodes))return false;
    const current=plan(e.rows,h.budget,v.priority).map(n=>n.nodeId);
    return digest(current)===digest(v.nodes);
  }
  function present(h:Head,sources:Source[],now=Date.now(),showExcerpts=false):Data{
    const e=evaluation(h,sources,now);
    const valid=previewValid(h,e,now);
    const active=h.phase==='open';
    const nodes=active?plan(e.rows,h.budget,valid?h.preview!.priority:[]):[];
    // Reconstruct a cited passage from the currently permitted immutable local
    // snapshot on explicit display. Revision history contains no raw passages.
    const lines=new Map<string,string[]>();
    const results=e.rows.map(r=>({criterionId:r.key,status:r.status,reason:r.reason,evidence:r.evidence.map(cite=>{
      if(!showExcerpts||!cite.line)return cite;
      if(!lines.has(cite.sourceId)){
        const source=sources.find(s=>s.id===cite.sourceId&&s.revision===cite.revision)!;
        lines.set(source.id,source.read().split(/\r\n|\r|\n/));
      }
      const text=lines.get(cite.sourceId)![cite.line-1]??'';
      return {...cite,excerpt:text.slice(Math.max(0,cite.column-50),cite.column+270).toWellFormed()};
    })}));
    let status:string=h.phase,reason='Review the proposed reads.';
    if(!active)reason=h.phase==='paused'?'The engineer paused the goal.':'The engineer stopped the goal.';
    else if(results.some(r=>r.status==='disproved')){status='disproved';reason='Evidence disproves a required criterion.';}
    else if(results.every(r=>r.status==='satisfied')){status='verified';reason='Every criterion has current supporting evidence or a recorded decision.';}
    else if(valid){status='preview';reason='Confirm this bounded set of local snapshot reads.';}
    else if(nodes.length){status=h.observations.length?'partial':'open';reason=h.preview?'The preview expired or its evidence changed. Preview the current plan.':'Preview the next unresolved evidence checks.';}
    else {
      status=results.some(r=>r.evidence.length||r.status==='satisfied')?'partial':'blocked';
      reason=h.budget.spentCalls>=h.budget.calls?'The goal exhausted its read budget.':
        h.lastStop??(e.rows.some(r=>r.pending.length&&r.criterion.type!=='human'&&!r.matched)?'Available reads exceed the remaining byte budget or observation limit.':
          results.find(r=>r.status==='unknown')?.reason??'More evidence is required.');
    }
    return {version:1,goalId:h.goalId,outcome:h.outcome,revision:String(h.revision),status,reason,criteria:h.criteria,
      results,nodes,budget:{...h.budget},history:history(h.goalId),generation:h.generation,reviewToken:digest([boot,scope,h.goalId,h.revision,[...e.bases]]),
      ...(valid?{previewId:h.preview!.id,expiresAt:h.preview!.expires}:{})};
  }
  function handle(op:string,a:Data):Data{
    if(op==='goal.list'){
      const rows=db.prepare('SELECT body FROM adaptive_goal_heads WHERE '+scoped+' ORDER BY rowid DESC').all(...scope);
      const all=rows.length?catalog():[];
      return {goals:rows.map(row=>{
        const {goalId,outcome,revision,status}=present(JSON.parse(String(row.body)),all);
        return {goalId,outcome,revision,status};
      })};
    }
    if(op==='goal.open'){
      expected(a.expectedTaskRevision,ctx.taskRevision);
      if(Number(db.prepare('SELECT count(*) AS n FROM adaptive_goal_heads WHERE '+scoped).get(...scope)?.n)>=64)fail(413,'Session goal limit reached.');
      const outcome=textField(a.outcome,2000);
      const h:Head={goalId:randomUUID(),revision:0,phase:'open',generation:0,outcome,criteria:criteria(a.criteria,outcome),budget:newBudget(a.budget),
        observations:[],decisions:[],previousNodes:[]};
      save(h,op,{criteria:h.criteria.map(criterionId)});
      return present(h,catalog());
    }
    const h=head(a.goalId);
    const sources=catalog();
    if(op==='goal.get')return present(h,sources,Date.now(),true);
    expected(a.expectedRevision,h.revision);
    if(h.phase==='cancelled')fail(409,'This goal was stopped.');
    if(op==='goal.pause'||op==='goal.stop'||op==='goal.resume'){
      if(op==='goal.resume'?h.phase!=='paused':op==='goal.pause'&&h.phase!=='open')fail(409,'The goal state changed.');
      h.generation++;
      h.phase=op==='goal.pause'?'paused':op==='goal.stop'?'cancelled':'open';
      delete h.preview;
      save(h,op,{generation:h.generation});
      return present(h,sources);
    }
    if(h.phase!=='open')fail(409,'Resume the paused goal first.');
    if(op==='goal.revise'){
      if(a.outcome===undefined&&a.criteria===undefined)fail(400,'Provide a corrected outcome or criteria.');
      if(a.outcome!==undefined){
        const previous=h.outcome;
        h.outcome=textField(a.outcome,2000);
        if(a.criteria===undefined&&digest(h.criteria)===digest(researchCriteria(previous)))h.criteria=researchCriteria(h.outcome);
      }
      if(a.criteria!==undefined)h.criteria=criteria(a.criteria,h.outcome);
      const keys=new Set(h.criteria.map(criterionId));
      h.observations=h.observations.filter(o=>keys.has(o.criterionId));
      h.decisions=h.decisions.filter(d=>keys.has(d.key));
      h.generation++;
      delete h.preview;delete h.lastStop;
      save(h,op,{criteria:[...keys]});
      return present(h,sources);
    }
    const now=Date.now(),e=evaluation(h,sources,now);
    if(op==='goal.decide'){
      const r=e.rows.find(r=>r.key===a.criterionId);
      if(!r||!['human','research'].includes(r.criterion.type)||!['satisfied','disproved'].includes(a.verdict))fail(400,'Choose a human-reviewed criterion and verdict.');
      if(a.reviewToken!==present(h,sources,now).reviewToken)stale();
      const decision:Decision={key:r.key,basis:e.bases.get(r.key)!,verdict:a.verdict,reason:textField(a.reason,600),principalId:ctx.principalId};
      h.decisions=h.decisions.filter(d=>d.key!==r.key).concat(decision);
      delete h.preview;
      save(h,op,{criterionId:r.key,verdict:decision.verdict});
      return present(h,sources);
    }
    if(op==='goal.preview'){
      const priority=proposal(a.proposal),nodes=plan(e.rows,h.budget,priority).map(n=>n.nodeId);
      delete h.preview;delete h.lastStop;
      if(nodes.length)h.preview={id:randomUUID(),basis:basis(h,e,nodes),priority,nodes,expires:now+60000};
      const added=nodes.filter(n=>!h.previousNodes.includes(n)),kept=nodes.filter(n=>h.previousNodes.includes(n));
      const superseded=h.previousNodes.filter(n=>!nodes.includes(n));
      h.previousNodes=nodes;
      save(h,op,{added,kept,superseded});
      return present(h,sources);
    }
    if(op!=='goal.start')missing();
    if(!h.preview||a.previewId!==h.preview.id||!previewValid(h,e,now))stale();
    const admitted=plan(e.rows,h.budget,h.preview.priority),deadline=performance.now()+20000;
    const completed:string[]=[],skipped:string[]=[];
    delete h.preview;
    for(const node of admitted){
      if(performance.now()>=deadline){h.lastStop='The read window expired.';break;}
      const current=evaluation(h,sources,Date.now()).rows;
      const applicable=current.filter(r=>r.status==='unknown'&&node.criteria.includes(r.key)&&r.pending.some(s=>s.id===node.sourceId)&&!(r.criterion.type==='research'&&r.matched));
      if(current.some(r=>r.status==='disproved')||!applicable.length){skipped.push(node.nodeId);continue;}
      const s=sources.find(s=>s.id===node.sourceId)!;
      if(s.bytes>maximum.observation||s.bytes>h.budget.bytes-h.budget.spentBytes||h.budget.spentCalls>=h.budget.calls)break;
      h.budget.spentCalls++;
      h.budget.spentBytes+=s.bytes;
      const body=s.read();
      if(Buffer.byteLength(body)!==s.bytes)stale();
      const observed=applicable.map(r=>observe(r.criterion,s,body,Date.now()));
      if(performance.now()>=deadline){h.lastStop='The read window expired.';break;}
      for(const o of observed){
        h.observations=h.observations.filter(p=>p.sourceId!==o.sourceId||p.criterionId!==o.criterionId);
        h.observations.push(o);
      }
      completed.push(node.nodeId);
    }
    save(h,op,{runId:randomUUID(),generation:h.generation,completed,skipped,spentCalls:h.budget.spentCalls,spentBytes:h.budget.spentBytes});
    return present(h,sources,Date.now(),true);
  }
  // Reserve the whole reviewed window durably before yielding. A process
  // crash consumes this budget and requires a fresh preview. There is no
  // executor retry or lock held across an event-loop turn.
  function admit(a:Data){
    const h=head(a.goalId),now=Date.now();
    expected(a.expectedRevision,h.revision);
    const e=evaluation(h,catalog(),now);
    if(h.phase!=='open'||!h.preview||h.preview.id!==a.previewId||!previewValid(h,e,now))stale();
    const nodes=plan(e.rows,h.budget,h.preview.priority);
    const runId=randomUUID(),limit=performance.now()+20000;
    h.budget.spentCalls+=nodes.length;
    h.budget.spentBytes+=nodes.reduce((sum,n)=>sum+n.bytes,0);
    delete h.preview;
    h.lastStop='The last read window has no completed result. Review the remaining budget before continuing.';
    save(h,'goal.admit',{runId,requestId:ctx.requestId,reserved:nodes.length,bytes:h.budget.spentBytes});
    const revision=h.revision,completed:string[]=[],skipped:string[]=[],observations:Observation[]=[];
    const basisAtAdmission=digest([...e.bases]);
    function current(){
      if(performance.now()>=limit)fail(409,'This read window expired.');
      const state=head(h.goalId);
      if(state.revision!==revision||state.phase!=='open'||state.generation!==h.generation)stale();
      const sources=catalog();
      if(basisAtAdmission!==digest([...evaluation(state,sources,Date.now()).bases]))stale();
      return {state,sources};
    }
    async function read(check:()=>void){
      for(let i=0;i<nodes.length;i+=2){
        const batch=nodes.slice(i,i+2);
        const outputs=await Promise.all(batch.map(async node=>{
          await new Promise<void>(resolve=>setImmediate(resolve));
          check();
          const {state,sources}=current();
          state.observations.push(...observations);
          const rows=evaluation(state,sources,Date.now()).rows;
          const applicable=rows.filter(r=>r.status==='unknown'&&node.criteria.includes(r.key)&&
            r.pending.some(s=>s.id===node.sourceId)&&!(r.criterion.type==='research'&&r.matched));
          if(rows.some(r=>r.status==='disproved')||!applicable.length){skipped.push(node.nodeId);return []}
          const source=sources.find(s=>s.id===node.sourceId);
          if(!source||source.revision!==node.revision||source.bytes!==node.bytes)stale();
          const body=source.read();
          if(Buffer.byteLength(body)!==node.bytes)stale();
          completed.push(node.nodeId);
          return applicable.map(r=>observe(r.criterion,source,body,Date.now()));
        }));
        observations.push(...outputs.flat());
      }
    }
    function finish(){
      const {state,sources}=current();
      for(const o of observations)state.observations=state.observations
        .filter(p=>p.sourceId!==o.sourceId||p.criterionId!==o.criterionId).concat(o);
      delete state.lastStop;
      save(state,'goal.start',{runId,generation:state.generation,completed,skipped,
        spentCalls:state.budget.spentCalls,spentBytes:state.budget.spentBytes});
      return present(state,sources,Date.now(),true);
    }
    return {read,finish};
  }
  return {handle,admit};
}
