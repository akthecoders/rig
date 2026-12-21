import type {Assignment,ProviderIdentity} from './routes.ts';
import type {Role} from './route-policy.ts';

type Outcome='succeeded'|'failed'|'timed_out';
type Details={identity:ProviderIdentity;usedFallback:boolean;validated:boolean;rejected:boolean;pinFailure:boolean;requestStarted:number};
type Sample=Omit<Details,'requestStarted'>&{outcome:Outcome;elapsedMs:number;requestMs:number;at:number;monotonic:number};
type Series={role:Role;via:Role;assignment:Assignment;samples:Sample[]};
const age=24*60*60*1000;
const identity=(role:Role,via:Role,a:Assignment)=>JSON.stringify([role,via,a.provider,a.model,a.voice??null,
  a.pin?.reportedModel??null,a.pin?.deploymentRevision??null]);

function identityChanges(recent:Sample[]){
  let changes=0,model:string|null=null,revision:string|null=null;
  for(const {identity} of recent){
    const {reportedModel,deploymentRevision}=identity;
    if(model&&reportedModel&&model!==reportedModel||revision&&deploymentRevision&&revision!==deploymentRevision)changes++;
    model=reportedModel??model;
    revision=deploymentRevision??revision;
  }
  return changes;
}

// Session memory only. This module never receives a prompt, result, error,
// header, endpoint, credential or workspace identifier.
export function routeHistory(){
  const series=new Map<string,Series>();
  function record(role:Role,via:Role,assignment:Assignment,outcome:Outcome,started:number,details?:Details){
    const key=identity(role,via,assignment);
    const row:Series=series.get(key)??{role,via,assignment:structuredClone(assignment),samples:[]};
    series.delete(key);
    if(series.size>=128)series.delete(series.keys().next().value!);
    const monotonic=performance.now();
    if(row.samples.length>=32)row.samples.shift();
    row.samples.push({outcome,elapsedMs:Math.max(0,Math.ceil(monotonic-started)),at:Date.now(),monotonic,
      identity:details?{...details.identity}:{reportedModel:null,deploymentRevision:null},
      requestMs:Math.max(0,Math.ceil(monotonic-(details?.requestStarted??started))),
      usedFallback:!!details?.usedFallback,validated:!!details?.validated&&outcome==='succeeded',
      rejected:!!details?.rejected,pinFailure:!!details?.pinFailure});
    series.set(key,row);
  }
  function observations(){
    const oldest=performance.now()-age;
    return [...series.entries()].flatMap(([key,{role,via,assignment,samples}])=>{
      const recent=samples.filter(s=>s.monotonic>=oldest),last=recent.at(-1);
      if(!last){series.delete(key);return []}
      const elapsed=recent.filter(s=>s.outcome==='succeeded').map(s=>s.elapsedMs).sort((a,b)=>a-b);
      const n=elapsed.length;
      const middle=Math.floor(n/2);
      const medianSuccessMs=!n?null:n%2?elapsed[middle]:Math.round((elapsed[middle-1]+elapsed[middle])/2);
      // Only a caller that validated the final output can contribute this
      // timing. Include time spent on the primary before a successful backup.
      const validated=recent.filter(s=>s.validated).map(s=>s.requestMs).sort((a,b)=>a-b);
      const percentile=(fraction:number)=>validated[Math.ceil(validated.length*fraction)-1]??null;
      return [{role,via,assignment:structuredClone(assignment),count:recent.length,succeeded:n,failed:recent.length-n,
        timedOut:recent.filter(s=>s.outcome==='timed_out').length,medianSuccessMs,lastAt:last.at,
        identity:{...last.identity},identityChanges:identityChanges(recent),pinFailures:recent.filter(s=>s.pinFailure).length,
        validated:validated.length,rejected:recent.filter(s=>s.rejected).length,lastValidated:last.validated,
        fallbackAttempts:recent.filter(s=>s.usedFallback).length,lastUsedFallback:last.usedFallback,
        p50ValidatedMs:percentile(.5),p95ValidatedMs:percentile(.95),
        lastOutcome:last.outcome,lastElapsedMs:last.elapsedMs}];
    });
  }
  function forget(provider:string){for(const [key,row] of series)if(row.assignment.provider===provider)series.delete(key)}
  return {record,observations,forget,clear:()=>series.clear()};
}
export type Observation=ReturnType<ReturnType<typeof routeHistory>['observations']>[number];
