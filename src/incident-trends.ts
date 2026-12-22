import {digest,type Data} from './contracts.ts';
import {incidentInstant} from './incident-time.ts';

type Entry={s:Data;group:string;fileId:string;time:bigint;future:boolean;fresh:boolean};
type Baseline={at:string;value:number;samples:number;windowSeconds:number};
type Point={
  at:string;epochMs:number;fileIds:string[];readingId?:string;
  freshness:'recent'|'historical'|'future'|'conflict';
  value?:number;samples?:number;baseline?:Baseline;interval?:'overlap'|'gap'|'adjacent';
};
const maxSeries=6,maxPoints=24;

// Projected readings already have canonical instants. A missing baseline is
// not a claim about its value. Keep a complete original receipt only when
// every other field matches, then compare later baselines against that one.
export function reconcileReading(first:Data,next:Data):Data|undefined{
  if(first.kind==='metrics'&&next.kind==='metrics'&&!!first.baseline!==!!next.baseline){
    const complete=first.baseline?first:next,partial=first.baseline?next:first;
    const {baseline,...measurement}=complete;
    return digest(measurement)===digest(partial)?complete:undefined;
  }
  return digest(first)===digest(next)?first:undefined;
}
export function reconcileWindow<T extends {s:Data}>(rows:T[]){
  let best=rows[0];
  for(let i=1;i<rows.length;i++){
    const match=reconcileReading(best.s,rows[i].s);
    if(!match)return {best,conflict:rows[i]};
    if(match===rows[i].s)best=rows[i];
  }
  return {best};
}

function reading(s:Data){
  const {value,samples,baseline}=s;
  if(!baseline)return {value,samples};
  return {value,samples,baseline:{at:incidentInstant(baseline.at).text,value:baseline.value,
    samples:baseline.samples,windowSeconds:baseline.windowSeconds}};
}
function point(window:Entry[],links:Map<string,string[]>):Point{
  // A provider can repeat the same window after its clock catches up. A
  // receipt dated too early to support that window cannot dispute or
  // corroborate a later valid reading, even if both report the same value.
  const timely=window.filter(row=>!row.future);
  const rows=timely.length?timely:window,first=rows[0];
  const common={at:incidentInstant(first.s.at).text,epochMs:Number(first.time/1_000_000n),
    fileIds:[...new Set(rows.map(r=>r.fileId))].sort()};
  if(first.future)return {...common,freshness:'future'};
  const conflicts=rows.flatMap(row=>links.get(row.fileId)??[]);
  if(conflicts.length)return {...common,fileIds:[...new Set([...common.fileIds,...conflicts])].sort(),freshness:'conflict'};
  const {best,conflict}=reconcileWindow(rows);
  if(conflict)return {...common,freshness:'conflict'};
  return {...common,freshness:first.fresh?'recent':'historical',...reading(best.s)};
}

function summary(points:Point[],omitted:number){
  const latest=points.at(-1)!,prior=points.at(-2);
  const lines:string[]=[];
  if(latest.freshness==='conflict')lines.push('Reports disagree for the newest window ending '+latest.at+'.');
  else if(latest.freshness==='future')lines.push('The newest window ending '+latest.at+' is future-dated. Verify its clock.');
  else if(latest.value!==undefined){
    lines.push('Newest reading was '+latest.value+' at '+latest.at+' ('+latest.freshness+').');
    // Never skip a disputed window to find a more convenient comparison.
    if(prior?.value!==undefined){
      if(latest.interval==='overlap')lines.push('The two newest windows overlap. No difference is shown.');
      else{
        const delta=latest.value-prior.value;
        lines.push('Prior reading was '+prior.value+' at '+prior.at+' ('+prior.freshness+').',
          'The difference was '+(delta>0?'+':'')+delta+'.');
        if(latest.interval==='gap')lines.push('The windows have a gap between them.');
      }
    }else if(prior)lines.push(prior.freshness==='conflict'?'Reports disagree for the prior window.':'The prior window is future-dated.');
  }
  if(omitted)lines.push(omitted+' earlier '+(omitted===1?'window omitted.':'windows omitted.'));
  return lines.join(' ');
}

// Entries are the same authorized projections and receipt-clock decisions
// used by the assessment, sorted newest first at nanosecond precision.
// Integer epochMs is a display coordinate only. Never group by it.
export function incidentTrends(entries:Entry[],measures:Record<string,string>,links:Map<string,string[]>,preferred?:string){
  const series=new Map<string,Map<bigint,Entry[]>>();
  for(const entry of entries){
    if(entry.s.kind!=='metrics')continue;
    const windows=series.get(entry.group)??new Map<bigint,Entry[]>();
    const rows=windows.get(entry.time)??[];
    rows.push(entry);
    windows.set(entry.time,rows);
    series.set(entry.group,windows);
  }
  // Keep the assessment's chosen series visible, then prioritize the newest
  // non-future evidence. Clock skew in another series cannot crowd it out.
  const ranked=[...series].map(([key,windows])=>{
    const ordered=[...windows.values()];
    const newest=ordered.find(rows=>rows.some(row=>!row.future))?.[0].time;
    return {key,ordered,newest};
  }).sort((a,b)=>{
    if(a.key===b.key)return 0;
    if(a.key===preferred)return -1;
    if(b.key===preferred)return 1;
    const left=a.newest??-1n,right=b.newest??-1n;
    return left!==right?(left>right?-1:1):a.key<b.key?-1:1;
  });
  const trends=ranked.slice(0,maxSeries).map(({ordered})=>{
    const {metric,windowSeconds}=ordered[0][0].s;
    const retained=ordered.slice(0,maxPoints).reverse();
    const points=retained.map(rows=>point(rows,links));
    const width=BigInt(windowSeconds)*1_000_000_000n;
    for(let i=1;i<retained.length;i++){
      const delta=retained[i][0].time-retained[i-1][0].time;
      points[i].interval=delta===width?'adjacent':delta<width?'overlap':'gap';
    }
    for(const point of points)point.readingId=digest(['reported-window.v1',metric,windowSeconds,point]);
    const omitted=ordered.length-points.length;
    return {metric,label:measures[metric],windowSeconds,points,omitted,summary:summary(points,omitted)};
  });
  return {trends,omittedTrends:ranked.length-trends.length};
}

const metricNames = new Map([['latency','latency_p95_ms'],['queue','queue_depth'],['errors','error_rate_bps']]);
export function trendRows(telemetry:Data|undefined,choice?:string,duration?:string){
  const metric=choice&&metricNames.get(choice);
  const all:Data[]=telemetry?.trends??[];
  const selected=all.filter(row=>(!choice||row.metric===metric)&&(!duration||row.windowSeconds===Number(duration)));
  const hint=all.map(row=>row.label+' · '+row.windowSeconds+' s').join(', ');
  const more=telemetry?.omittedTrends?' '+telemetry.omittedTrends+' other series omitted.':'';
  return {selected,options:hint+more,more};
}

export function trendDetail(point:Point){
  const row=point.at+' · '+point.freshness+(point.interval?' · '+point.interval:'');
  if(point.value===undefined)return row+' · reading withheld';
  const baseline=point.baseline;
  return row+' · '+point.value+' from '+point.samples+' samples'+(!baseline?'':' · baseline '+baseline.value+
    ' from '+baseline.samples+' samples at '+baseline.at);
}

export function trendShape(points:Point[]){
  const ceiling=Math.max(1,...points.map(p=>p.value??0));
  return points.map(p=>p.value===undefined?p.freshness==='conflict'?'!':'?':
    '▁▂▃▄▅▆▇█'[Math.round(p.value*7/ceiling)]).join('');
}
