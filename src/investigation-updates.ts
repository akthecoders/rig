import type {DatabaseSync} from 'node:sqlite';
import {digest,id,missing,type Data} from './contracts.ts';
import {unreadIntakeFiles} from './task-context.ts';
import {inspectIncident} from './investigation-intake.ts';
import type {Observation,Projection} from './investigation-timeline.ts';

type Scope={workItemId:string;taskId:string;sessionId:string};
type Note=Projection['changes'][number];
type Row=Projection['timeline'][number];
type Change=Note&{
  kind:string;freshness:Row['freshness'];reportedAt?:string;
  change:'received'|'compared'|'conflict'|'excluded'|'corroborated'|'late'|'superseded';
};
export type IncidentUpdate=Scope&{
  basis:string;receivedAt:number;unread:number;total:number;status:Projection['status'];validUntil?:number;
  changes:Change[];omittedChanges:number;nextChecks:Note[];
};
const maxIncidents=8,maxChanges=4,maxChecks=2;

// The order, reviewed membership, verified evidence and relative time states
// matter. Reading the same inventory a moment later must not create an alert.
export function incidentInventoryDigest(projectId:string,updates:readonly IncidentUpdate[],omitted=0,unavailable=0){
  return digest(['incident.updates.v1',projectId,updates,omitted,unavailable]);
}

type Point={row:Row;report:Observation;disputes:string[]};
function series({kind,reading:r}:Observation){
  return JSON.stringify([kind,r.metric??r.pattern??r.deployment,r.windowSeconds,r.selector]);
}
function label({kind,reading:r}:Observation){
  if(kind==='pager')return 'Provider state';
  if(kind==='release')return 'Linked deployment';
  if(kind==='logs')return r.pattern+' log count · '+r.windowSeconds+' s';
  const metric=r.metric==='error_rate_bps'?'Error rate (basis points)':r.metric==='latency_p95_ms'?'p95 latency (ms)':'Queue depth';
  return metric+' · '+r.windowSeconds+' s';
}
function value({kind,reading:r}:Observation){
  if(kind==='pager')return r.transition;
  if(kind==='release')return r.phase.replaceAll('_',' ');
  if(kind==='metrics')return r.value+' ('+r.samples+' samples)';
  return String(r.count);
}

// Compare only the same series against a reviewed head. Another unreviewed
// receipt, even one earlier on the provider clock, cannot stand in for it.
function difference({row,report,disputes}:Point,seen:boolean,latest?:Point,prior?:Point):Change{
  const name=label(report),{kind,reportedAt,reading:r}=report;
  const note=(change:Change['change'],summary:string,other?:Point):Change=>({
    kind,change,reportedAt,freshness:row.freshness,
    summary:(row.freshness==='historical'?'Historical · ':'')+name+' · '+summary,
    fileIds:[...new Set([...row.fileIds,...disputes,...(other?.row.fileIds??[]),...(other?.disputes??[])])]
  });
  if(report.outsideSelection)return note('excluded','Report at '+reportedAt+' was outside the most recently received monitoring selection. Comparison withheld.');
  if(row.state==='excluded')return note('excluded','Report at '+reportedAt+' was ahead of receipt or the local clock. Excluded.');
  if(disputes.length)return note('conflict','The supplied baseline for the report at '+reportedAt+' conflicts with another report. Comparison withheld.');
  if(row.conflict)return note('conflict','Reports disagree at '+reportedAt+'. Values withheld.'+
    (row.state==='superseded'?' A later report exists.':''));
  if(seen)return note('corroborated','Another receipt repeats the reviewed report at '+reportedAt+'. Counted once.'+
    (row.state==='superseded'?' A later report exists.':''));
  if(row.state==='superseded'&&latest)return note(row.late?'late':'superseded',
    (row.late?'Late receipt · ':'Earlier report · ')+value(report)+' at '+reportedAt+
    '. The latest report remains at '+latest.report.reportedAt+'.',latest);
  const current=value(report)+' at '+reportedAt+'.';
  if(!prior)return note('received','Reported '+current);
  if(prior.row.conflict)return note('received','Reported '+current+' The earlier reviewed time is disputed. No comparison.',prior);
  let gap=false;
  if(kind==='metrics'||kind==='logs'){
    const start=report.time-BigInt(r.windowSeconds)*1_000_000_000n;
    if(start<prior.report.time)return note('received','Reported '+current+' Windows overlap. No direct comparison.',prior);
    gap=start>prior.report.time;
  }
  return note('compared','Reviewed '+value(prior.report)+' at '+prior.report.reportedAt+' → reported '+current+
    (gap?' The windows have a gap.':''),prior);
}

function facts(view:Projection,reports:Observation[]|undefined,unread:Set<string>){
  if(!reports)return view.timeline.map((row):Change=>({
    kind:row.kind,change:'received',freshness:'unknown',fileIds:row.fileIds,summary:row.summary
  })).sort((a,b)=>Number(b.kind==='pager')-Number(a.kind==='pager'));
  const byFile=new Map(reports.map((r,i)=>[r.fileId,{report:r,index:i}]));
  const latest=new Map<string,Point>(),reviewed=new Map<string,Point>();
  const points=view.timeline.map(row=>{
    const disputes=[...new Set(row.fileIds.flatMap(file=>byFile.get(file)!.report.disputes??[]))];
    const point={row,report:byFile.get(row.fileIds[0])!.report,disputes};
    const key=series(point.report),seen=row.fileIds.some(file=>!unread.has(file));
    // The verified timeline is newest provider time first. Never use a
    // future-dated report as the baseline, even after it has been reviewed.
    if(row.state==='latest')latest.set(key,point);
    if(row.state!=='excluded'&&seen&&!reviewed.has(key))reviewed.set(key,point);
    const arrival=Math.max(...[...row.fileIds,...disputes].map(file=>unread.has(file)?byFile.get(file)!.index:-1));
    return {key,point,seen,arrival};
  });
  return points.filter(item=>item.arrival>=0).sort((a,b)=>b.arrival-a.arrival)
    .map(({key,point,seen})=>difference(point,seen,latest.get(key),reviewed.get(key)));
}

function checks(view:Projection,changes:Change[],unread:Set<string>){
  const result:Note[]=[];
  const conflict=changes.find(c=>c.change==='conflict');
  if(conflict)result.push({summary:'Compare the conflicting originals and confirm the timestamp and reported state with the source.',
    fileIds:conflict.fileIds});
  const excluded=changes.find(c=>c.change==='excluded'&&c.freshness==='future');
  if(excluded)result.push({summary:'Check provider and receipt clocks before interpreting any excluded report.',fileIds:excluded.fileIds});
  const late=changes.find(c=>c.change==='late');
  if(late)result.push({summary:'Compare report and receipt times. Confirm the latest state before acting on a late arrival.',
    fileIds:late.fileIds});
  const related=(note:Note)=>note.fileIds.some(id=>unread.has(id));
  const options=view.nextChecks.filter(note=>!result.some(check=>note.fileIds.some(id=>check.fileIds.includes(id))));
  return [...result,...options.filter(related),...options.filter(n=>!related(n))].slice(0,maxChecks);
}

// Run synchronously in the caller's private project read transaction. The
// session callback is the ordinary work.get authority check, repeated for
// every intake. No stored projection, prior client scope or checkpoint token
// grants access. A task may have many user sessions but one intake session.
export function incidentUpdates(db:DatabaseSync,p:string,principal:string,context:(scope:Scope)=>Data,
  asOf=Date.now(),onlyTaskId?:string){
  if(!Number.isSafeInteger(asOf)||asOf<0)missing();
  const candidates=db.prepare(`SELECT r.work_item_id AS workItemId,r.task_id AS taskId,r.session_id AS sessionId
    FROM incoming_receipts r JOIN tasks t USING(project_id,work_item_id,task_id)
    JOIN work_items w USING(project_id,work_item_id)
    JOIN sessions s USING(project_id,work_item_id,task_id,session_id)
    JOIN store_identity owner ON owner.principal_id=s.principal_id
    JOIN projects p ON p.id=r.project_id AND p.archived=0
    WHERE r.project_id=? AND s.principal_id=? AND w.kind='incident' AND t.target='checkout'
      AND NOT EXISTS(SELECT 1 FROM lab_projects l WHERE l.project_id=r.project_id)
      ${onlyTaskId===undefined?'':'AND r.task_id=?'}
    GROUP BY r.work_item_id,r.task_id,r.session_id ORDER BY max(r.rowid) DESC`);
  const updates:IncidentUpdate[]=[];
  let remaining=maxIncidents,omitted=0,unavailable=0,validUntil:number|undefined;
  for(const row of candidates.iterate(p,principal,...(onlyTaskId===undefined?[]:[id(onlyTaskId)]))){
    const scope={workItemId:id(row.workItemId),taskId:id(row.taskId),sessionId:id(row.sessionId)};
    const {workItemId,taskId,sessionId}=scope;
    const pending=unreadIntakeFiles(db,[p,workItemId,taskId],principal,sessionId);
    if(!pending)continue;
    const ctx=context(scope);
    if(ctx.projectId!==p||ctx.workItemId!==workItemId||ctx.taskId!==taskId||ctx.sessionId!==sessionId||
      ctx.principalId!==principal||ctx.kind!=='incident'||ctx.target!=='checkout')missing();
    // Beyond this bound count only authorized inbox candidates. Don't read
    // their evidence, infer status or let reviewed work consume a slot.
    if(!remaining){omitted++;continue}
    remaining--;
    const inspected=inspectIncident(db,p,ctx,asOf);
    if(!inspected||inspected.view.status==='unavailable'){unavailable++;continue}
    const {view,reports}=inspected;
    const {unread,proof}=pending;
    const changes=facts(view,reports,unread);
    if(!changes.length){unavailable++;continue}
    const receivedAt=reports?.at(-1)?.receivedAt??view.timeline[0].receivedAt;
    const basis=digest(['incident.update.v1',view.basis,proof,[...unread].sort()]);
    if(view.validUntil!==undefined)validUntil=Math.min(validUntil??view.validUntil,view.validUntil);
    updates.push({workItemId,taskId,sessionId,basis,receivedAt,unread:unread.size,total:view.total,status:view.status,
      ...(view.validUntil!==undefined&&{validUntil:view.validUntil}),
      changes:changes.slice(0,maxChanges),omittedChanges:Math.max(0,changes.length-maxChanges),
      nextChecks:checks(view,changes,unread)});
  }
  const validForMs=Math.min(5000,(validUntil??Infinity)-asOf);
  if(validForMs<=0||Date.now()<asOf)missing();
  return {version:1 as const,projectId:p,asOf,validForMs,unavailable,basis:incidentInventoryDigest(p,updates,omitted,unavailable),
    ...(validUntil!==undefined&&{validUntil}),updates,omitted};
}
