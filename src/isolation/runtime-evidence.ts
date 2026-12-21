import {digest,fail,id,isRecord,only,stale,type Data} from '../contracts.ts';
import {WORKER_SPEC} from '../isolation.ts';

const counters=['steps','outputBytes','peakMemoryBytes','peakProcesses'] as const;
const stops=['completed','cancelled','timed_out','terminated'] as const;
type Usage=Record<typeof counters[number],number>;
type Runtime={
  version:1; runId:string; requestedAt:number; startedAt:number; cancelRequestedAt?:number;
  stoppedAt?:number; stopReason?:typeof stops[number]; cleanedAt?:number; usage?:Usage;
};
type Report={
  version:1;status:'unreported'|'incomplete'|'conflict'|'over_limit'|'reported';
  issues:string[];message:string;elapsedMs?:number;
}&Partial<Runtime>;

function invalid():never{
  fail(400,'Supply one bounded runtime observation with exact start, stop and cleanup times when known.');
}

// An optional manually supplied snapshot, never a worker control. A later
// observation can add previously unknown facts under a new receipt ID.
export function runtimeClaim(input:unknown,attempt:Data,observedAt:number):Runtime{
  if(!isRecord(input))invalid();
  only(input,'version runId requestedAt startedAt cancelRequestedAt stoppedAt stopReason cleanedAt usage');
  const {version,requestedAt,startedAt,cancelRequestedAt,stoppedAt,stopReason,cleanedAt,usage}=input;
  const runId=id(input.runId);
  if(version!==1||!Number.isSafeInteger(requestedAt)||requestedAt<1||!Number.isSafeInteger(observedAt))invalid();
  if(requestedAt!==attempt.requestedAt)stale();
  const between=(value:unknown,min:number)=>typeof value==='number'&&Number.isSafeInteger(value)&&
    value>=min&&value<=observedAt;
  if(!between(startedAt,requestedAt)||cancelRequestedAt!==undefined&&!between(cancelRequestedAt,requestedAt))invalid();
  if(stoppedAt===undefined){
    if(stopReason!==undefined||cleanedAt!==undefined||usage!==undefined)invalid();
  }else{
    if(!between(stoppedAt,startedAt)||!stops.includes(stopReason)||
        cleanedAt!==undefined&&!between(cleanedAt,stoppedAt))invalid();
    if(usage!==undefined){
      only(usage,counters.join(' '));
      if(counters.some(key=>!Number.isSafeInteger(usage[key])||usage[key]<0))invalid();
    }
  }
  return {version,runId,requestedAt,startedAt,...(cancelRequestedAt!==undefined&&{cancelRequestedAt}),
    ...(stoppedAt!==undefined&&{stoppedAt,stopReason}),...(cleanedAt!==undefined&&{cleanedAt}),
    ...(usage!==undefined&&{usage})};
}

// Caller supplies already authorized records for the same scoped attempt.
// Never interpret observation delay, time in a queue, or the absence of a
// receipt as a measured resource limit, a completed cancellation or cleanup.
export function assessRuntimeEvidence(records:readonly Data[]):Report{
  const claims:Runtime[]=[];
  let cancellation=false,denial=false,firstCommit=Infinity;
  for(const {attempt,observations} of records){
    if(attempt.state==='cancelled')cancellation=true;
    if(attempt.state==='denied')denial=true;
    for(const row of observations){
      if(row.kind==='runtime')claims.push(runtimeClaim(row.runtime,attempt,row.observedAt));
      if(row.kind==='admissionDenied')denial=true;
      if(row.kind==='effectCommitted')firstCommit=Math.min(firstCommit,row.observedAt);
    }
  }
  if(!claims.length)return {version:1,status:'unreported',issues:cancellation?['cancellation_unconfirmed']:[],
    message:cancellation?'The attempt is marked cancelled. Stop and cleanup are unconfirmed. Do not retry.':
      'No runtime, resource or cleanup evidence was supplied.'};

  const first=claims[0],issues:string[]=[];
  const stopped=claims.find(row=>row.stoppedAt!==undefined);
  const usage=claims.find(row=>row.usage)?.usage;
  const cleanedAt=claims.find(row=>row.cleanedAt!==undefined)?.cleanedAt;
  // Multiple cancellation requests are possible. Preserve the earliest
  // supplied request without ascribing a later stop to it.
  const cancel=Math.min(...claims.map(row=>row.cancelRequestedAt??Infinity));
  const {startedAt,runId,requestedAt}=first,stoppedAt=stopped?.stoppedAt,stopReason=stopped?.stopReason;
  if(claims.some(row=>row.runId!==runId||row.startedAt!==startedAt||row.requestedAt!==requestedAt))
    issues.push('different_runtime');
  if(claims.some(row=>row.stoppedAt!==undefined&&(row.stoppedAt!==stoppedAt||row.stopReason!==stopReason)))
    issues.push('different_stop');
  if(usage&&claims.some(({usage:other})=>other&&counters.some(key=>other[key]!==usage[key])))issues.push('different_usage');
  if(claims.some(row=>row.cleanedAt!==undefined&&row.cleanedAt!==cleanedAt))issues.push('different_cleanup');
  if(stoppedAt!==undefined&&stopReason==='cancelled'&&cancel!==Infinity&&cancel>stoppedAt)issues.push('cancellation_after_stop');
  if(denial)issues.push('started_after_denial');
  if(firstCommit<startedAt)issues.push('commit_before_start');
  if(issues.length)return {version:1,status:'conflict',issues,
    message:'The supplied runtime records disagree. Compare the original receipts before continuing. Do not retry.'};

  const elapsedMs=stoppedAt===undefined?undefined:stoppedAt-startedAt;
  const details={version:1 as const,runId,startedAt,requestedAt,...(cancel!==Infinity&&{cancelRequestedAt:cancel}),
    ...(stoppedAt!==undefined&&{stoppedAt,stopReason,elapsedMs}),...(cleanedAt!==undefined&&{cleanedAt}),...(usage&&{usage})};
  const limits=records[0].recipe?.ceilings??records[0].policy;
  if(elapsedMs!==undefined&&elapsedMs>limits.maxSeconds*1000)issues.push('time_limit');
  if(usage){
    if(usage.steps>limits.maxSteps)issues.push('step_limit');
    if(usage.outputBytes>limits.maxOutputBytes)issues.push('output_limit');
    if(usage.peakMemoryBytes>WORKER_SPEC.memoryBytes)issues.push('memory_limit');
    if(usage.peakProcesses>WORKER_SPEC.pidsLimit)issues.push('process_limit');
  }
  const exceeded=issues.length>0;
  if(stoppedAt===undefined)issues.push('stop_unconfirmed');
  if(cleanedAt===undefined)issues.push('cleanup_unconfirmed');
  if(!usage)issues.push('usage_unreported');
  if((cancellation||stopReason==='cancelled')&&cancel===Infinity)issues.push('cancellation_unconfirmed');
  if(exceeded)return {...details,status:'over_limit',issues,
    message:'Reported usage exceeds the reviewed limits. Inspect the runtime and cleanup records. Do not retry.'};
  if(issues.length)return {...details,status:'incomplete',issues,
    message:'Recover the missing runtime facts for this same attempt. Do not assume cancellation or cleanup. Do not retry.'};
  return {...details,status:'reported',issues,
    message:'Stop, usage and cleanup were reported. Worker isolation, enforcement and the reported outcome remain unverified.'};
}

export const runnerAttemptKey=({attemptId,epoch}:Data)=>digest(['delivery.runner-attempt.v1',attemptId,epoch]);

export type RunnerIdentity={reason:'runtime_reused'|'observation_reused'|'check_receipt_reused';hash:string};

function claim(reason:RunnerIdentity['reason'],...identity:string[]):RunnerIdentity{
  return {reason,hash:digest(['delivery.runner-identity.v1',reason,...identity])};
}
function order(a:RunnerIdentity,b:RunnerIdentity){return a.hash<b.hash?-1:a.hash===b.hash?0:1}

// A rehearsal may supply the check receipts and the result commitment in
// separate checkpoints. Keep only hashes until the same attempt commits.
// A repair deliberately includes the original trial's reports.
export function runnerCheckIdentities(deliveryId:string,reports:readonly Data[]):RunnerIdentity[]{
  const identities:RunnerIdentity[]=[];
  for(const report of reports)if(report.deliveryId===deliveryId){
    for(const check of report.checks)identities.push(claim('check_receipt_reused',report.observer,check.receiptId));
  }
  return identities.sort(order);
}

// Only opaque identities enter a private provenance index. Scope the index
// to a single caller and delivery revision, even if an input is withdrawn.
export function runnerIdentities(record:Data,reports:readonly Data[]=[]):RunnerIdentity[]{
  const identities:RunnerIdentity[]=[];
  let committed=false;
  for(const row of record.observations){
    if(row.kind==='runtime')identities.push(claim('runtime_reused',row.runtime.runId));
    identities.push(claim('observation_reused',row.observerId,row.receiptId));
    if(row.kind==='effectCommitted')committed=true;
  }
  if(committed)identities.push(...runnerCheckIdentities(record.deliveryId,reports));
  return identities.sort(order);
}
type Entry={record:Data;reports?:readonly Data[]}|{attemptKey:string;identities:readonly RunnerIdentity[]};
export function reusedRunnerIdentities(entries:readonly Entry[]){
  const owners=new Map<string,string>(),conflicts=new Map<string,string[]>();
  function add(key:string,reason:string){
    const list=conflicts.get(key)??[];
    if(!list.includes(reason))list.push(reason);
    conflicts.set(key,list);
  }
  for(const entry of entries){
    const key='record' in entry?runnerAttemptKey(entry.record.attempt):entry.attemptKey;
    const identities='record' in entry?runnerIdentities(entry.record,entry.reports):entry.identities;
    for(const {reason,hash} of identities){
      const prior=owners.get(hash);
      if(!prior)owners.set(hash,key);
      else if(prior!==key){add(prior,reason);add(key,reason)}
    }
  }
  for(const issues of conflicts.values())issues.sort();
  return conflicts;
}
