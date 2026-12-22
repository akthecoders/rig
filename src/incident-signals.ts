import {digest,fail,isRecord,only,type Data} from './contracts.ts';
import {incidentInstant,millisecondsToNs} from './incident-time.ts';
import {incidentTrends,reconcileWindow} from './incident-trends.ts';

export const signalKinds=['metrics','logs','release'] as const;
export type SignalKind=typeof signalKinds[number];
export type SignalScope={evidence?:SignalKind[]};
export type SignalLink={kind:SignalKind;parentId:string};
type Instant=(value:unknown)=>{ns:bigint;text:string};

export function checkSignalScope(value:unknown,labeled:boolean){
  if(value===undefined)return;
  if(!labeled||!Array.isArray(value)||!value.length||value.length>signalKinds.length||
    new Set(value).size!==value.length||value.some(kind=>!signalKinds.includes(kind)))
    fail(400,'Choose explicit evidence types and one labeled provider bridge.');
}
function invalid():never{return fail(400,'Invalid incident evidence projection.');}
function number(value:unknown,min:number,max:number):number{
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min||value>max)invalid();
  return value;
}
function opaque(value:unknown):string{
  if(typeof value!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/u.test(value))invalid();
  return value;
}
const measures:Record<string,string>={error_rate_bps:'error rate (basis points)',latency_p95_ms:'p95 latency (ms)',queue_depth:'queue depth'};
const patterns=['error','timeout','restart','rejected'];

// Only counters, bounded times, fixed categories and a local opaque deployment
// reference survive projection. No log lines, labels, URLs or source credentials.
export function projectSignal(row:Data,instant:Instant,instance:string,occurrence:string,selector?:string){
  const common='kind id source occurrence at',at=instant(row.at),id=opaque(row.id),kind=row.kind as SignalKind;
  if(selector!==undefined&&(typeof selector!=='string'||!/^[a-f0-9]{64}$/.test(selector)))invalid();
  const value:Data={version:selector===undefined?1:2,kind,at:at.text,...(selector!==undefined&&{selector})};
  if(kind==='metrics'){
    only(row,common+' metric value samples windowSeconds baseline');
    if(typeof row.metric!=='string'||!Object.hasOwn(measures,row.metric))invalid();
    const max=row.metric==='error_rate_bps'?10000:1_000_000_000;
    value.metric=row.metric;value.value=number(row.value,0,max);value.samples=number(row.samples,1,1_000_000_000);
    value.windowSeconds=number(row.windowSeconds,1,3600);
    if(row.baseline!==undefined){
      if(!isRecord(row.baseline))invalid();
      only(row.baseline,'at value samples windowSeconds');
      const end=instant(row.baseline.at),width=BigInt(value.windowSeconds)*1_000_000_000n;
      if(row.baseline.windowSeconds!==value.windowSeconds||end.ns>at.ns-width||at.ns-end.ns>7n*86400n*1_000_000_000n)invalid();
      value.baseline={at:end.text,value:number(row.baseline.value,0,max),samples:number(row.baseline.samples,1,1_000_000_000),
        windowSeconds:value.windowSeconds};
    }
  }else if(kind==='logs'){
    only(row,common+' pattern count windowSeconds');
    if(!patterns.includes(row.pattern))invalid();
    value.pattern=row.pattern;value.count=number(row.count,0,1_000_000_000);value.windowSeconds=number(row.windowSeconds,1,3600);
  }else if(kind==='release'){
    only(row,common+' deploymentId phase');
    if(!['started','completed','rolled_back'].includes(row.phase))invalid();
    value.deployment=digest(['local-deployment.v1',instance,row.source,occurrence,opaque(row.deploymentId)]).slice(0,20);value.phase=row.phase;
  }else invalid();
  return {id,kind,at:at.text,text:JSON.stringify(value)};
}

// Newest receipt first, before ordering readings by their provider clock.
// Preserve standalone legacy history. Once a selector is known, incompatible
// or unbound evidence remains available for inspection, never as a fallback.
export function signalSelection(readings:Data[]) {
  for(const row of readings){
    if(row.version===2){
      if(typeof row.selector!=='string'||!/^[a-f0-9]{64}$/.test(row.selector))invalid();
    }else if(row.version!==undefined&&row.version!==1||'selector' in row)invalid();
  }
  const selector=readings.find(row=>row.version===2)?.selector;
  return (row:Data)=>row.selector===selector;
}

export const signalSelectionNotice='Only the most recently received monitoring selection is compared. Other or unscoped readings are excluded.';

// Compare claims about the same provider interval before display limits or
// freshness filters hide earlier evidence. Referenced windows may be much older
// than the newest reading. Never let a future-dated receipt arbitrate a match.
export function baselineDisputes(reports:{fileId:string;reading:Data}[]){
  type Claim={fileId:string;value:number;samples:number;reference:boolean};
  const windows=new Map<string,Claim[]>();
  for(const {fileId,reading} of reports){
    if(reading.kind!=='metrics')continue;
    for(const row of [reading,reading.baseline]){
      if(!row)continue;
      const key=JSON.stringify([reading.selector,reading.metric,row.windowSeconds,incidentInstant(row.at).text]);
      const claims=windows.get(key)??[];
      claims.push({fileId,value:row.value,samples:row.samples,reference:row!==reading});
      windows.set(key,claims);
    }
  }
  const links=new Map<string,string[]>();
  for(const claims of windows.values())for(const claim of claims){
    // A bad reference invalidates the comparison that used it. Preserve the
    // original observation and its own independently supplied context.
    if(!claim.reference)continue;
    const disputed=claims.filter(c=>c.value!==claim.value||c.samples!==claim.samples);
    if(disputed.length)links.set(claim.fileId,disputed.map(c=>c.fileId).sort());
  }
  return links;
}

type SignalReceipt={fileId:string;transition:string;reportedAt:string;receivedAt:number;body:string};
function describe(s:Data){
  if(s.kind==='metrics'){
    const sample=measures[s.metric]+' '+s.value+' over '+s.windowSeconds+' s ('+s.samples+' samples)';
    if(!s.baseline)return sample+'.';
    const change=s.value-s.baseline.value;
    return sample+'. The supplied baseline was '+s.baseline.value+' over '+s.baseline.windowSeconds+' s ('+
      s.baseline.samples+' samples, ending '+s.baseline.at+'). The difference was '+(change>0?'+':'')+change+'.';
  }
  if(s.kind==='logs')return s.count+' '+s.pattern+' log events in '+s.windowSeconds+' s.';
  return 'Deployment '+s.deployment+' reported '+String(s.phase).replaceAll('_',' ')+'.';
}
export function assessSignals(rows:SignalReceipt[],now:number,pageAt?:string){
  if(!rows.length)return;
  const clock=millisecondsToNs(now);
  const received=rows.map(row=>{
    const s:Data=JSON.parse(row.body);
    const group=s.kind==='metrics'?[s.kind,s.metric,s.windowSeconds]:s.kind==='logs'?[s.kind,s.pattern,s.windowSeconds]:[s.kind,s.deployment];
    const time=incidentInstant(s.at).ns,future=time>millisecondsToNs(row.receivedAt)||time>clock;
    return {s,group:JSON.stringify(group),fileId:row.fileId,time,future,fresh:!future&&clock-time<=millisecondsToNs(15*60000)};
  });
  const selected=signalSelection(received.map(e=>e.s));
  const ordered=received.sort((a,b)=>a.time<b.time?1:a.time>b.time?-1:0);
  const entries=ordered.filter(e=>selected(e.s));
  const links=baselineDisputes(entries.filter(e=>!e.future).map(e=>({fileId:e.fileId,reading:e.s})));
  // Preserve disagreement at older instants in the timeline, even after
  // a newer clean reading takes over the current assessment.
  const windows=new Map<string,typeof entries>(),latest=new Map<string,typeof entries>();
  for(const entry of entries){
    if(entry.future)continue;
    const key=entry.group+'/'+entry.time.toString();
    const group=windows.get(key)??[];
    group.push(entry);
    windows.set(key,group);
    if(entry.fresh&&!latest.has(entry.group))latest.set(entry.group,group);
  }
  const resolved=[...windows.values()].map(group=>({group,...reconcileWindow(group)}));
  const contested=new Set(resolved.filter(row=>row.conflict).flatMap(row=>row.group));
  const current=resolved.filter(row=>latest.get(row.best.group)===row.group);
  const conflict=current.filter(row=>row.conflict);
  const disputed=[...latest.values()].flat().filter(e=>links.has(e.fileId));
  const ambiguous=new Set([...conflict.map(row=>row.best.group),...disputed.map(e=>e.group)]);
  const reliable=current.map(row=>row.best).filter(e=>!ambiguous.has(e.group));
  // A longer, later sample can straddle the transition. Prefer the newest
  // full window after it, considering only each series' unambiguous head.
  const transition=pageAt===undefined?undefined:incidentInstant(pageAt).ns;
  const metrics=reliable.filter(e=>e.s.kind==='metrics');
  const windowStart=(entry:typeof entries[number])=>entry.time-BigInt(entry.s.windowSeconds)*1_000_000_000n;
  const metric=metrics.find(entry=>transition===undefined||windowStart(entry)>=transition)??metrics[0];
  const start=metric&&windowStart(metric);
  const needsLaterMetric=start!==undefined&&transition!==undefined&&start<transition;
  const logs=reliable.find(e=>e.s.kind==='logs');
  const release=reliable.find(e=>e.s.kind==='release');
  const notes:string[]=[];
  if(metric)notes.push(describe(metric.s));
  if(logs)notes.push(describe(logs.s));
  if(release)notes.push(describe(release.s));
  if(metric&&transition!==undefined){
    const relation=metric.time===transition?'at the same time as':metric.time<transition?'before':'after';
    notes.push(needsLaterMetric&&metric.time>transition?
      'The measured window started before and ended after the latest provider transition.':
      'The measured window ended '+relation+' the latest provider transition.');
  }
  if(metric&&start!==undefined&&release){
    notes.push(release.time<=start?'The reported deployment preceded the measured window.':
      release.time<=metric.time?'The reported deployment fell within the measured window.':'The reported deployment followed the measured window.');
  }
  const gaps:string[]=[];
  if(ordered.length!==entries.length)gaps.push(signalSelectionNotice);
  if(conflict.length)gaps.push('Same-time reports disagree for the same evidence series. Reconcile their cited snapshots.');
  if(disputed.length)gaps.push('A supplied baseline disagrees with another report for that same window. Confirm the value and sample count.');
  if(entries.some(e=>e.future))gaps.push('A report was dated after receipt or after the local clock. Verify its timestamp.');
  if(!latest.size)gaps.push('No supplied evidence falls within the last 15 minutes.');
  if(!metric)gaps.push('A current unambiguous metric reading is needed to assess service impact.');
  else{
    if(needsLaterMetric)gaps.push(metric.time>transition?
      'The measured window overlaps the latest provider transition. A full window after it is needed to assess recovery.':
      'No recent unambiguous metric reading covers time after the latest provider transition.');
    if(!metric.s.baseline)gaps.push('A comparable earlier baseline is missing for the current metric.');
  }
  const handoff=ambiguous.size?'Reconcile the conflicting evidence before interpreting the trend.':
    !metric?'Request a current service metric and a comparable baseline.':
    needsLaterMetric?'Request a metric window after the latest provider transition and compare it with the earlier reading.':
    !metric.s.baseline?'Compare the measured window with an earlier baseline of the same duration.':
    metric.s.value>metric.s.baseline.value?'Check whether the reported increase also appears in a second service measure and affects users.':
    'Check current user symptoms and corroborate the measured window before declaring recovery.';
  const timeline=ordered.slice(0,12).map(e=>({fileId:e.fileId,kind:e.s.kind,at:e.s.at,
    freshness:e.future?'future':e.fresh?'recent':'historical',
    summary:!selected(e.s)?'Outside the most recently received monitoring selection. Comparison withheld.':
      e.future?'Future-dated report. Comparison withheld.':
      links.has(e.fileId)?'The supplied baseline is disputed. Comparison withheld.':
      contested.has(e)?'Same-time reports disagree. Values withheld.':describe(e.s)}));
  const conflictFiles=conflict.flatMap(row=>[row.best.fileId,row.conflict?.fileId]);
  const pairs=disputed.flatMap(e=>[e.fileId,links.get(e.fileId)![0]]);
  const ids=new Set([...pairs,...conflictFiles,metric?.fileId,logs?.fileId,release?.fileId,entries[0].fileId]
    .filter((id):id is string=>!!id));
  return {version:1,status:ambiguous.size?'conflict':!latest.size?'historical':'reported',summary:notes.join(' ')||
    'Review the supplied evidence timestamps and cited snapshots.',gaps,handoff,timeline,evidenceFileIds:[...ids].slice(0,16),
    ...incidentTrends(entries,measures,links,metric?.group)};
}
