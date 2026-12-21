import type {DatabaseSync} from 'node:sqlite';
import {digest,type Data} from '../contracts.ts';
import {assessSignals,signalSelection,signalSelectionNotice,type SignalKind} from '../incident-signals.ts';
import {incidentInstant,millisecondsToNs} from '../incident-time.ts';
import {criteria,maximum,type Criterion} from './planner.ts';

type Kind='pager'|SignalKind;
type Receipt={
  fileId:string;kind:Kind;transition:string;reportedAt:string;receivedAt:number;
  caseKey:string;eventKey:string;bodyHash:string;generation:number;baseDigest:string;
  revision:number;draftRevision:number;hasDraft:number;body:string;
};
type Input=Pick<Receipt,'fileId'|'kind'|'transition'|'reportedAt'|'receivedAt'>&{
  origin:'provider';freshness:'recent'|'historical';
};
export type Intake={
  version:1;basis:string;inputs:Input[];gaps:string[];omitted:number;validUntil?:number;
};
export type IntakePlan=Intake&{outcome:string;criteria:Criterion[]};
const queries:Record<Kind,string>={
  pager:'What was reported?',metrics:'Check metric value and samples',
  logs:'Check logs for pattern and count',release:'Review deployment phase'
};
const recentMs=15*60000;

// The first incident receipt and its device event commit together. A
// history-only intake records incident.observed and creates no goal, even
// if the original trigger is delivered later. Match the initial event by
// task and receipt time, breaking ties with the durable insertion sequence.
function firstGoal(db:DatabaseSync,p:string,ctx:Data){
  const args=[p,ctx.workItemId,ctx.taskId,ctx.sessionId];
  const goal=db.prepare(`SELECT goal_id,json_type(body,'$.brief') AS basis FROM adaptive_goal_heads
    WHERE project_id=? AND work_item_id=? AND task_id=? AND session_id=? AND principal_id=? ORDER BY rowid LIMIT 1`)
    .get(...args,ctx.principalId);
  if(!goal)return;
  const receipt=db.prepare(`SELECT r.created,o.file_id
    FROM incoming_receipts r LEFT JOIN provider_incident_observations o USING(project_id,event_key)
    WHERE r.project_id=? AND r.work_item_id=? AND r.task_id=? AND r.session_id=?
    ORDER BY r.rowid LIMIT 1`).get(...args);
  if(!receipt)return;
  const origin=receipt.file_id?db.prepare(`SELECT kind FROM device_events WHERE project_id=? AND subject=?
    AND created=? AND kind IN ('incident.diagnosed','incident.observed') ORDER BY seq LIMIT 1`)
    .get(p,ctx.taskId,receipt.created)?.kind:undefined;
  return {goal_id:goal.goal_id,basis:goal.basis,file_id:receipt.file_id,origin};
}

export function originalIntakeGoal(db:DatabaseSync,p:string,ctx:Data){
  const first=firstGoal(db,p,ctx);
  if(first&&(!first.file_id||first.origin==='incident.diagnosed'))return first;
}

export function originalProviderFile(db:DatabaseSync,p:string,ctx:Data,goalId:string){
  const first=firstGoal(db,p,ctx);
  // An unknown origin cannot relax the original report restriction.
  if(first?.goal_id===goalId&&first.origin!=='incident.observed')return first.file_id??undefined;
}

// Only the normalized provider projections have a durable occurrence and
// an event clock. Arbitrary inbox events never join by title or reference.
export function intakePlan(db:DatabaseSync,p:string,ctx:Data,now:number):IntakePlan|undefined{
  if(!Number.isSafeInteger(now)||now<0)return;
  const scope=[p,ctx.workItemId,ctx.taskId,ctx.sessionId,ctx.principalId];
  const rows=db.prepare(`SELECT o.file_id AS fileId,f.kind,o.transition,o.reported_at AS reportedAt,
      r.created AS receivedAt,o.case_key AS caseKey,o.event_key AS eventKey,r.body_hash AS bodyHash,
      f.generation,f.base_digest AS baseDigest,f.revision,COALESCE(d.revision,0) AS draftRevision,
      d.content IS NOT NULL AS hasDraft,CASE WHEN f.kind='pager' THEN '' ELSE f.content END AS body
    FROM incoming_receipts r JOIN provider_incident_observations o USING(project_id,event_key)
    JOIN incoming_inputs i ON i.project_id=o.project_id AND i.file_id=o.file_id
      AND i.work_item_id=r.work_item_id AND i.task_id=r.task_id
    JOIN source_entries f ON f.project_id=i.project_id AND f.file_id=i.file_id
    JOIN root_identity root ON root.project_id=f.project_id AND root.generation=f.generation
    LEFT JOIN source_drafts d ON d.project_id=f.project_id AND d.file_id=f.file_id
      AND d.work_item_id=r.work_item_id AND d.task_id=r.task_id AND d.session_id=r.session_id
    WHERE r.project_id=? AND r.work_item_id=? AND r.task_id=? AND r.session_id=? AND f.principal_id=?
    ORDER BY r.rowid DESC LIMIT 129`).all(...scope) as Receipt[];
  const original=rows.at(-1);
  if(rows.length<2||rows.length>128||original?.kind!=='pager'||rows.some(r=>
    r.caseKey!==original.caseKey||r.revision!==1||!Number.isSafeInteger(r.receivedAt)||r.receivedAt<0||
    r.receivedAt>now||!Object.hasOwn(queries,r.kind)||r.kind!=='pager'&&r.transition!=='evidence.'+r.kind))return;
  // A missing or inaccessible receipt must not reveal an older selector
  // as the newest measurement through the remaining inner joins.
  if(db.prepare(`SELECT count(*) AS n FROM incoming_receipts
    WHERE project_id=? AND work_item_id=? AND task_id=? AND session_id=?`)
    .get(p,ctx.workItemId,ctx.taskId,ctx.sessionId)?.n!==rows.length)return;
  // Choose the population in durable receipt order. Sorting by provider
  // clock first can resurrect a superseded selector after a late delivery.
  // Apply it to historical and simultaneous heads as well as the assessment.
  const signalsById=rows.filter(row=>row.kind!=='pager').map(row=>({id:row.fileId,reading:JSON.parse(row.body)}));
  const matches=signalSelection(signalsById.map(row=>row.reading));
  const eligible=new Set(signalsById.filter(row=>matches(row.reading)).map(row=>row.id));
  const timed=rows.map(row=>({...row,time:incidentInstant(row.reportedAt).ns}))
    .filter(row=>row.time<=millisecondsToNs(row.receivedAt));
  const valid=timed.filter(row=>row.kind==='pager'||eligible.has(row.fileId))
    .sort((a,b)=>a.time>b.time?-1:a.time<b.time?1:0);
  const pages=valid.filter(row=>row.kind==='pager');
  const latest=pages[0];
  if(!latest)return;
  const gaps=['Confirm impact, cause and recovery independently.'];
  if(timed.length!==rows.length)gaps.push('Future-dated reports were excluded. Verify the provider clock.');
  if(eligible.size!==signalsById.length)gaps.push(signalSelectionNotice);
  // Retain each distinct state at the latest two instants, including both
  // sides of a disagreement. Receipt order cannot override provider time.
  const times=[...new Set(pages.map(page=>page.time))].slice(0,2);
  const selected=new Set<string>();
  for(const time of times){
    const transitions=new Set<string>();
    for(const page of pages){
      if(page.time!==time||transitions.has(page.transition))continue;
      transitions.add(page.transition);
      selected.add(page.fileId);
    }
    if(transitions.size>1)gaps.push('Provider states disagree at '+pages.find(page=>page.time===time)!.reportedAt+'.');
  }
  const signals=valid.filter(row=>row.kind!=='pager');
  const assessment=assessSignals(signals,now,latest.reportedAt);
  if(assessment){
    gaps.push(...assessment.gaps);
    // Use the same post-transition preference and same-series conflict
    // rules as the incident view. Never trim a conflict pair to fit a run.
    for(const id of assessment.evidenceFileIds)selected.add(id);
    for(const kind of ['metrics','logs','release']){
      const head=signals.find(row=>row.kind===kind);
      if(!head)continue;
      // Include the latest historical context if there is no recent
      // reading, and preserve simultaneous readings as a group.
      for(const row of signals)if(row.kind===kind&&row.time===head.time)selected.add(row.fileId);
    }
  }else gaps.push(signalsById.length?'No comparable telemetry is available for this review.':'No telemetry was supplied.');
  if(selected.size>maximum.calls||!Array.from(selected).some(id=>id!==original.fileId))return;
  const chosen=valid.filter(row=>selected.has(row.fileId));
  // The goal reader sees session drafts. An annotation cannot stand in for
  // the immutable provider record, even when its base revision still agrees.
  if(chosen.some(row=>row.hasDraft))return;
  let validUntil:number|undefined;
  const inputs=chosen.map(({fileId,kind,reportedAt,receivedAt,transition,time}):Input=>{
    const expiry=Number(time/1_000_000n)+recentMs+1;
    const recent=now<expiry;
    if(recent)validUntil=Math.min(validUntil??expiry,expiry);
    return {fileId,kind,origin:'provider',reportedAt,receivedAt,transition,freshness:recent?'recent':'historical'};
  });
  const historical=inputs.some(row=>row.freshness==='historical');
  if(historical)gaps.push('Historical reports describe earlier conditions only.');
  const outcome=validUntil===undefined?'Compare historical incident reports and identify missing evidence for current impact.':
    'Compare the latest reported incident state and available observations. Separate historical context from recent evidence.';
  const checks=criteria([...new Set(inputs.map(row=>row.kind))].map(kind=>({
    type:'research',sourceKind:kind,query:queries[kind],sourceIds:inputs.filter(row=>row.kind===kind).map(row=>row.fileId)
  })),outcome);
  const plan={outcome,criteria:checks,inputs,gaps,omitted:rows.length-inputs.length,...(validUntil!==undefined&&{validUntil})};
  const basis=digest(['goal.intake.v1',scope,rows.map(({body,...receipt})=>receipt),plan]);
  return {version:1,basis,...plan};
}
