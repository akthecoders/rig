import type {Data} from './contracts.ts';
import {millisecondsToNs} from './incident-time.ts';
import {signalSelectionNotice,type SignalKind} from './incident-signals.ts';
import {reconcileReading} from './incident-trends.ts';

export type Observation={
  fileId:string;receivedAt:number;reportedAt:string;time:bigint;kind:'pager'|SignalKind;reading:Data;disputes?:string[];
  outsideSelection?:true;
};
type Note={summary:string;fileIds:string[]};
type Row=Note&{
  kind:string;reportedAt?:string;receivedAt:number;late:boolean;conflict:boolean;
  freshness:'recent'|'historical'|'future'|'unknown';state:'latest'|'superseded'|'excluded'|'received';
};
export type Projection={
  status:'recent'|'historical'|'unknown'|'conflict'|'unavailable';summary:string;validUntil?:number;
  changes:Note[];nextChecks:Note[];timeline:Row[];
};
type Point=Observation&{
  row:Row;label:string;series:string;
};
const labels:Record<string,string>={error_rate_bps:'Error rate (basis points)',latency_p95_ms:'p95 latency (ms)',queue_depth:'Queue depth'};
const start=(p:Point)=>p.time-BigInt(p.reading.windowSeconds)*1_000_000_000n;
const recentMs=15*60*1000;
const newer=(a:Point,b:Point)=>a.time>b.time?-1:a.time<b.time?1:0;
const note=(summary:string,...points:Point[]):Note=>({summary,fileIds:[...new Set(points.flatMap(p=>[...p.row.fileIds,...(p.disputes??[])]))]});

function seriesLabel({kind,reading:r}:Observation){
  if(kind==='pager')return 'Provider state';
  if(kind==='release')return 'Deployment '+r.deployment;
  const name=kind==='metrics'?labels[r.metric]:r.pattern+' log count';
  return name+' · '+r.windowSeconds+' s';
}
function describe({row,label,kind,reading:r,disputes,outsideSelection}:Point){
  if(outsideSelection)return label+' · Outside the most recently received monitoring selection. Comparison withheld.';
  if(disputes)return label+' · The supplied baseline conflicts with another report. Comparison withheld.';
  if(row.conflict)return label+' · Same-time reports disagree. Values withheld.';
  if(row.state==='excluded')return label+' · Time ahead of receipt or local clock. Excluded.';
  if(kind==='pager')return 'Provider reported '+r.transition+'.';
  if(kind==='release')return label+' · reported '+r.phase.replaceAll('_',' ')+'.';
  if(kind==='metrics')return label+' · '+r.value+' from '+r.samples+' samples.';
  return label+' · '+r.count+' events.';
}

// Receipt order identifies late arrivals. Only the provider clock orders
// comparable facts. Keep excluded timestamps out of supersession forever
// when they were already ahead of the clock at receipt.
function timelineOf(reports:Observation[],now:number){
  const clock=millisecondsToNs(now);
  const byInstant=new Map<string,Point>(),highWater=new Map<string,bigint>();
  let validUntil:number|undefined;
  for(const report of reports){
    const {kind,reading:r,time,reportedAt,receivedAt,fileId}=report;
    const series=JSON.stringify([kind,r.deployment??r.metric??r.pattern,r.windowSeconds,r.selector]);
    const ahead=time>millisecondsToNs(receivedAt);
    const future=ahead||time>clock,excluded=future||!!report.outsideSelection;
    const key=JSON.stringify([series,reportedAt,future,report.outsideSelection?fileId:undefined]);
    const late=!excluded&&time<(highWater.get(series)??-1n);
    if(!late&&!excluded)highWater.set(series,time);
    const expiry=Number(time/1_000_000n)+recentMs+1;
    const freshness=future?'future':now<expiry?'recent':'historical';
    if(!ahead&&now<expiry){
      const next=future?Number((time+999999n)/1_000_000n):expiry;
      validUntil=Math.min(validUntil??next,next);
    }
    const prior=byInstant.get(key);
    if(prior){
      prior.row.fileIds.push(fileId);
      if(report.disputes)prior.disputes=[...new Set([...(prior.disputes??[]),...report.disputes])];
      const match=reconcileReading(prior.reading,r);
      if(match)prior.reading=match;
      prior.row.conflict||=!match||!!prior.disputes;
      prior.row.late||=late;
      prior.row.receivedAt=receivedAt;
      continue;
    }
    const row:Row={kind,reportedAt,receivedAt,late,conflict:!!report.disputes,freshness,
      state:excluded?'excluded':'latest',fileIds:[fileId],summary:''};
    byInstant.set(key,{...report,series,label:seriesLabel(report),row});
  }
  const points=[...byInstant.values()].sort(newer);
  const histories=new Map<string,Point[]>();
  for(const point of points){
    const {row,series}=point;
    if(row.state!=='excluded'){
      const history=histories.get(series)??[];
      if(history.length)row.state='superseded';
      history.push(point);
      histories.set(series,history);
    }
    row.summary=describe(point);
  }
  return {points,histories,validUntil};
}

function compare(head:Point,prior?:Point):Note{
  const {label,kind,reading:r,reportedAt:at}=head;
  if(head.disputes)return note(head.row.summary,head);
  if(head.row.conflict)return note(label+' · Conflicting reports at '+at+' prevent a comparison.',head);
  if(!prior)return note('First retained observation at '+at+'. '+head.row.summary,head);
  if(prior.row.conflict)return note(head.row.summary+' The previous report time is disputed. No change inferred.',head,prior);
  const earlier=prior.reading,span=' from '+prior.reportedAt+' to '+at;
  if(kind==='pager'||kind==='release'){
    const before=earlier.transition??earlier.phase,after=r.transition??r.phase;
    return note(label+' · '+(before===after?'Reported '+after+' again':'Reported '+before+' → '+after)+span+'.',head,prior);
  }
  const begin=start(head);
  if(begin<prior.time)return note(label+' · Windows ending '+prior.reportedAt+' and '+at+' overlap. No direct comparison between them.',head,prior);
  const a=earlier.value??earlier.count,b=r.value??r.count,delta=b-a;
  return note(label+' · '+a+' → '+b+' ('+(delta>0?'+':'')+delta+')'+span+'.'+
    (begin>prior.time?' The windows have a gap.':''),head,prior);
}

export function investigateReports(reports:Observation[],now:number):Projection{
  const {points,histories,validUntil}=timelineOf(reports,now);
  const heads=points.filter(p=>p.row.state==='latest');
  const disputed=heads.filter(p=>p.row.conflict);
  const excluded=points.filter(p=>p.row.freshness==='future'&&!p.outsideSelection);
  const outside=points.filter(p=>p.outsideSelection);
  const page=heads.find(p=>p.kind==='pager');
  const fresh=(p:Point)=>!p.row.conflict&&p.row.freshness==='recent';
  const metrics=heads.filter(p=>p.kind==='metrics'&&fresh(p));
  const metric=(page&&!page.row.conflict?metrics.find(m=>start(m)>=page.time):undefined)??metrics[0];
  const logs=heads.filter(p=>p.kind==='logs'&&fresh(p));
  const overlaps=metric&&logs.find(p=>start(p)<metric.time&&start(metric)<p.time);
  const release=heads.find(p=>p.kind==='release'&&fresh(p));
  const status=disputed.length?'conflict':!page?'unknown':page.row.freshness==='recent'?'recent':'historical';
  const summary=['Retained evidence only. No live read.',
    page?'Latest provider time '+page.reportedAt+' ('+page.row.freshness+'). '+page.row.summary:'No usable provider event time.',
    ...(outside.length?[signalSelectionNotice]:[]),
    ...(disputed.length?['Conflicting latest reports require review.']:[]),
    'Impact, cause and recovery remain unverified.'].join(' ');
  const changes:Note[]=[],nextChecks:Note[]=[];
  const last=points.find(p=>p.row.fileIds.includes(reports.at(-1)!.fileId))!;
  if(last.outsideSelection)changes.push(note(last.row.summary,last));
  else if(last.row.state==='excluded')changes.push(note('The newest receipt was ahead of the clock and cannot update the sequence.',last));
  else if(last.row.late)changes.push(note('A late receipt describes an earlier '+last.kind+' event. The later report keeps its place.',
    last,histories.get(last.series)![0]));
  else if(last.row.fileIds.length>1&&!last.row.conflict)changes.push(note('More than one receipt describes the same '+last.kind+
    ' observation at '+last.reportedAt+'. Counted once.',last));
  if(disputed.length){
    nextChecks.push(note('Compare the conflicting originals and confirm the state and timestamp with the source before interpreting changes.',...disputed));
  }
  if(excluded.length)nextChecks.push(note('Check the provider clock and receipt times. Request a correctly timed report for the excluded evidence.',...excluded));
  // Keep the page, most relevant comparable heads and the latest arrival in
  // view. The complete timeline retains every series and both conflict sides.
  const selected=new Set([page,...disputed.slice(0,1),metric,overlaps??logs[0],release,last.row.state==='latest'?last:undefined]);
  for(const point of selected)if(point)changes.push(compare(point,histories.get(point.series)?.[1]));
  if(!page||!fresh(page)){
    nextChecks.push(note('Request a current, unambiguous provider state and confirm which service and users are affected.',
      page??excluded.find(p=>p.kind==='pager')??last));
  }
  if(!metric){
    nextChecks.push(note('Obtain a recent service metric with its sample count, window and a comparable earlier baseline.',
      heads.find(p=>p.kind==='metrics')??page??last));
  }else{
    const begin=start(metric),baseline=metric.reading.baseline;
    if(page&&!page.row.conflict){
      const relation=begin>=page.time?'started at or after':metric.time<=page.time?'ended at or before':'straddled';
      changes.push(note(metric.label+' · The measured window '+relation+' the latest provider report.',metric,page));
      if(begin<page.time)nextChecks.push(note('Collect a full metric window starting after the provider report before assessing recovery.',metric,page));
    }
    if(baseline){
      const retained=histories.get(metric.series)?.find(p=>p.reportedAt===baseline.at);
      if(retained&&(retained.row.conflict||retained.reading.value!==baseline.value||retained.reading.samples!==baseline.samples)){
        nextChecks.push(note('The supplied baseline disagrees with retained evidence for that window. Confirm the sample population and value.',metric,retained));
      }else{
        const delta=metric.reading.value-baseline.value;
        changes.push(note(metric.label+' · Supplied baseline '+baseline.value+' ('+baseline.samples+' samples) ended '+baseline.at+
          '. Difference '+(delta>0?'+':'')+delta+'.',metric,...(retained?[retained]:[])));
      }
    }else nextChecks.push(note('Find an earlier non-overlapping '+metric.reading.windowSeconds+' s baseline for the same metric and population.',metric));
    if(overlaps){
      changes.push(note('The '+overlaps.reading.pattern+' log window overlaps the measured '+metric.label+' window.',metric,overlaps));
      nextChecks.push(note('Check the same service, region and request population in both windows before linking log counts to the metric.',metric,overlaps));
    }else nextChecks.push(note('Compare logs covering this metric window and confirm symptoms with affected users.',metric));
    if(release){
      const when=release.time<=begin?'at or before the start of':release.time<=metric.time?'during':'after';
      changes.push(note(release.label+' reported '+release.reading.phase.replaceAll('_',' ')+' '+when+' the metric window.',release,metric));
      nextChecks.push(note('Compare affected and unaffected versions over the same interval. Deployment timing alone cannot establish cause.',release,metric));
    }
  }
  if(page&&fresh(page)){
    const state=page.reading.transition;
    nextChecks.push(note(state.endsWith('.resolved')?'Confirm sustained recovery with independent service telemetry and user symptoms before closing.':
      state.endsWith('.acknowledged')?'Confirm who is investigating and agree on the next measurement time.':
      'Verify the affected service and user impact independently of the alert.',page));
  }
  return {status,summary,changes,nextChecks,timeline:points.map(p=>p.row),...(validUntil!==undefined&&{validUntil})};
}
