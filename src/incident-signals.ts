import {digest,fail,isRecord,only,type Data} from './contracts.ts';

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
export function projectSignal(row:Data,instant:Instant,instance:string,occurrence:string){
  const common='kind id source occurrence at',at=instant(row.at),id=opaque(row.id),kind=row.kind as SignalKind;
  const value:Data={version:1,kind,at:at.text};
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
  const key=(r:Data)=>r.at.slice(0,-1);
  const entries=rows.map(row=>{
    const s:Data=JSON.parse(row.body);
    const group=s.kind==='metrics'?[s.kind,s.metric,s.windowSeconds]:s.kind==='logs'?[s.kind,s.pattern,s.windowSeconds]:[s.kind,s.deployment];
    const time=Date.parse(s.at),future=time>row.receivedAt||time>now;
    return {s,group:JSON.stringify(group),fileId:row.fileId,time,future,fresh:!future&&now-time<=15*60000};
  }).sort((a,b)=>key(a.s)<key(b.s)?1:key(a.s)>key(b.s)?-1:0);
  const latest=new Map<string,typeof entries>();
  for(const entry of entries){
    if(!entry.fresh)continue;
    const group=latest.get(entry.group);
    if(!group)latest.set(entry.group,[entry]);
    else if(entry.s.at===group[0].s.at)group.push(entry);
  }
  const conflict=[...latest.values()].filter(group=>new Set(group.map(e=>JSON.stringify(e.s))).size>1);
  const ambiguous=new Set(conflict.map(group=>group[0].group));
  const reliable=[...latest.values()].filter(group=>!ambiguous.has(group[0].group)).map(group=>group[0]);
  const metric=reliable.find(e=>e.s.kind==='metrics');
  // The latest unambiguous metric can still describe only the period before
  // an acknowledgement or resolution, even inside the 15-minute local window.
  const transition=pageAt?.slice(0,-1);
  const needsLaterMetric=metric!==undefined&&transition!==undefined&&key(metric.s)<=transition;
  const logs=reliable.find(e=>e.s.kind==='logs');
  const release=reliable.find(e=>e.s.kind==='release');
  const notes:string[]=[];
  if(metric)notes.push(describe(metric.s));
  if(logs)notes.push(describe(logs.s));
  if(release)notes.push(describe(release.s));
  if(metric&&transition!==undefined){
    const relation=key(metric.s)===transition?'at the same time as':key(metric.s)<transition?'before':'after';
    notes.push('The measured window ended '+relation+' the latest provider transition.');
  }
  if(metric&&release){
    const start=metric.time-metric.s.windowSeconds*1000;
    notes.push(release.time<=start?'The reported deployment preceded the measured window.':
      release.time<=metric.time?'The reported deployment fell within the measured window.':'The reported deployment followed the measured window.');
  }
  const gaps:string[]=[];
  if(conflict.length)gaps.push('Same-time reports disagree for the same evidence series. Reconcile their cited snapshots.');
  if(entries.some(e=>e.future))gaps.push('A report was dated after receipt or after the local clock. Verify its timestamp.');
  if(!latest.size)gaps.push('No supplied evidence falls within the last 15 minutes.');
  if(!metric)gaps.push('A current unambiguous metric reading is needed to assess service impact.');
  else{
    if(needsLaterMetric)gaps.push('No recent unambiguous metric reading covers time after the latest provider transition.');
    if(!metric.s.baseline)gaps.push('A comparable earlier baseline is missing for the current metric.');
  }
  const handoff=conflict.length?'Reconcile the conflicting evidence before interpreting the trend.':
    !metric?'Request a current service metric and a comparable baseline.':
    needsLaterMetric?'Request a metric window after the latest provider transition and compare it with the earlier reading.':
    !metric.s.baseline?'Compare the measured window with an earlier baseline of the same duration.':
    metric.s.value>metric.s.baseline.value?'Check whether the reported increase also appears in a second service measure and affects users.':
    'Check current user symptoms and corroborate the measured window before declaring recovery.';
  const timeline=entries.slice(0,12).map(e=>({fileId:e.fileId,kind:e.s.kind,at:e.s.at,
    freshness:e.future?'future':e.fresh?'recent':'historical',summary:describe(e.s)}));
  const conflictFiles=conflict.flatMap(group=>{
    const first=group[0],different=group.find(e=>JSON.stringify(e.s)!==JSON.stringify(first.s));
    return [first.fileId,different?.fileId];
  });
  const ids=new Set([metric?.fileId,logs?.fileId,release?.fileId,...conflictFiles,entries[0].fileId]
    .filter((id):id is string=>!!id));
  return {version:1,status:conflict.length?'conflict':!latest.size?'historical':'reported',summary:notes.join(' ')||
    'Review the supplied evidence timestamps and cited snapshots.',gaps,handoff,timeline,evidenceFileIds:[...ids].slice(0,16)};
}
