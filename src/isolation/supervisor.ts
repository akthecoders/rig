// No operation registration. A job cannot carry a broker, an authority
// or an approval. The installed worker gate remains independently required.
import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {fixedJobAllowed,spentHere} from './approvals.ts';
import {fixedRuntime} from './supervisor-control.ts';
import {journal,type Entry,type Outcome,type Receipt,type Resource,type Resources} from './supervisor-journal.ts';
import {diagnostic,ensure,hash,integer,sha,supervisorDigest,supervisorJob,validateLease,
  type Admission,type Authority,type NodeJob,type Review} from './supervisor-policy.ts';
export {supervisorJob,supervisorDigest,type Admission,type Authority,type NodeJob,type Review,type Receipt};

export type Cleanup={
  review:Review;lease:Admission;resources:Resources;signal:AbortSignal;deadline?:number;
};
export type Context=Cleanup&{
  job:NodeJob;current:()=>void;reserve:(resource:Resource)=>void;
  own:(resource:Resource,value:string)=>void;inspected:()=>void;beforeLaunch:()=>void;
};
export type Runtime={
  prepare:(ctx:Context)=>Promise<void>;
  execute:(ctx:Context)=>Promise<{startedAt:number;stoppedAt:number;exitCode:number;output:Uint8Array}>;
  recover?:(ctx:Cleanup&{job:NodeJob},resource:Resource)=>Promise<string|undefined>;
  cleanup:(ctx:Cleanup)=>Promise<boolean>;
};
type Options={db:DatabaseSync;authority?:Authority};

// Object identity is local to the serving process. Even a caller with an
// exact copy of a simulated review cannot pass it to the Docker adapter.
const installed=new WeakMap<Cleanup,Authority>();
export function installedContext(ctx:Cleanup){
  const authority=installed.get(ctx);
  return 'current' in ctx?fixedJobAllowed(authority):spentHere(authority,ctx.lease);
}

async function bounded<T>(signal:AbortSignal,invoke:()=>Promise<T>):Promise<T>{
  signal.throwIfAborted();
  let stop:()=>void;
  const abort=new Promise<never>((_,reject)=>{
    stop=()=>reject(Error('Stopped.'));
    signal.addEventListener('abort',stop,{once:true});
  });
  try{return await Promise.race([abort,invoke()])}
  finally{signal.removeEventListener('abort',stop!)}
}

function controller({db,authority}:Options,synthetic:boolean,runtime:Runtime|undefined){
  const records=journal(db,synthetic);
  const active=new Map<string,AbortController>();
  const closing=new Map<string,Promise<Receipt>>();
  function permitted(){
    if(synthetic)return true;
    return fixedJobAllowed(authority);
  }
  function status(job:NodeJob){
    const {slot,jobDigest}=supervisorJob(job);
    return records.get(slot,jobDigest)?.receipt;
  }
  // A frozen receipt alone is not authority. The operator can withdraw
  // the grant before a checkout decision, or the runtime may have changed.
  function evidence(job:NodeJob){
    if(synthetic||!authority)return;
    const pin=supervisorJob(job),entry=records.get(pin.slot,pin.jobDigest);
    if(!entry||!entry.lease||entry.decision!=='completed'||entry.receipt.status!=='completed'||
       entry.receipt.evidence!=='admitted'||entry.receipt.cancelRequestedAt||!entry.receipt.cleanedAt||
       entry.pending||entry.lease.expiresAt<=Date.now()||entry.receipt.cleanedAt>Date.now()||
       !permitted()||supervisorDigest()!==entry.review.supervisorDigest||
       authority.current(structuredClone(entry.lease))!==true)return;
    return {receipt:entry.receipt,expiresAt:entry.lease.expiresAt,runtimeDigest:entry.lease.runtimeDigest};
  }
  function load(review:Review){
    const entry=records.get(review.slot,review.jobDigest);
    ensure(entry&&entry.review.runId===review.runId);
    return entry;
  }
  // A durable decision closes all future dispatch transitions, including
  // late completions of a suspended broker call. An uncertain create never
  // authorizes removal by name or a second create.
  function finish(r:Review){
    let pending=closing.get(r.runId);
    if(!pending){
      pending=cleanup(r).finally(()=>closing.delete(r.runId));
      closing.set(r.runId,pending);
    }
    return pending;
  }
  async function cleanup(r:Review){
    const entry=load(r);
    const {lease,resources,decision,receipt}=entry;
    if(receipt.status!=='needs_reconciliation'||entry.pending||!decision)return receipt;
    let cleanedAt:number|undefined;
    if(Object.keys(resources).length){
      if(!runtime||!lease||!synthetic&&!spentHere(authority,lease))return receipt;
      const signal=AbortSignal.timeout(15000);
      const ctx={...structuredClone({review:r,lease,resources}),signal};
      if(!synthetic)installed.set(ctx,authority!);
      try{
        if(await bounded(signal,()=>runtime.cleanup(ctx))!==true)return receipt;
        cleanedAt=Date.now();
        ensure(cleanedAt>=(receipt.stoppedAt??receipt.requestedAt));
      }catch{return receipt}
    }
    if(load(r).receipt.status==='needs_reconciliation'){
      records.change(r,e=>{
        ensure(e.decision===decision&&!e.pending);
        if(cleanedAt!==undefined)e.receipt.cleanedAt=cleanedAt;
        if(e.pendingExit){
          ensure(cleanedAt!==undefined&&cleanedAt>=e.pendingExit.stoppedAt);
          Object.assign(e.receipt,e.pendingExit);
          delete e.pendingExit;
        }
        e.receipt.status=decision;
      });
    }
    return load(r).receipt;
  }
  function decide(r:Review,reason:Outcome){
    const current=load(r);
    if(!current.decision)records.change(r,e=>{
      ensure(!e.decision);
      e.decision=reason;
      if(reason==='cancelled')e.receipt.cancelRequestedAt=Date.now();
    });
  }
  function own(r:Review,resource:Resource,value:string){
    // Even after cancellation, an exact returned immutable handle is
    // retained for cleanup. It conveys no right to resume preparation.
    records.change(r,e=>{
      ensure(e.pending===resource&&(resource==='volume'?value==='rig-node-'+r.runId:
        hash(value)&&value!==e.resources.stageId));
      e.resources[resource]=value;
      delete e.pending;
    });
  }
  async function interrupt(job:NodeJob,cancel:boolean){
    const {slot,jobDigest}=supervisorJob(job);
    const row=records.get(slot,jobDigest);
    if(!row||row.receipt.status!=='needs_reconciliation')return row?.receipt;
    decide(row.review,cancel?'cancelled':'blocked');
    active.get(slot)?.abort();
    // Reconcile may inspect only the unique run already reserved. Finding
    // nothing is not proof a delayed create was permanently prevented.
    if(!cancel&&row.pending&&row.lease&&runtime?.recover&&(synthetic||spentHere(authority,row.lease))){
      const {review,lease,resources,pending}=row;
      const signal=AbortSignal.timeout(10000);
      const ctx={...structuredClone({job,review,lease,resources,deadline:row.deadline}),signal};
      if(!synthetic)installed.set(ctx,authority!);
      try{
        const value=await bounded(signal,()=>runtime.recover!(ctx,pending));
        if(value!==undefined)own(review,pending,value);
      }catch{/* Leave an unresolved reservation blocked. */}
    }
    return finish(row.review);
  }
  async function run(input:NodeJob,signal?:AbortSignal,overallDeadline?:number){
    const pin=supervisorJob(input),job=structuredClone(input);
    ensure(pin.jobDigest===supervisorJob(job).jobDigest);
    const existing=records.get(pin.slot,pin.jobDigest);
    if(existing)return existing.receipt;
    const r:Review={...pin,supervisorDigest:supervisorDigest(),runId:randomUUID(),requestedAt:Date.now()};
    if(!records.reserve(r))return records.get(pin.slot,pin.jobDigest)!.receipt;
    const controller=new AbortController(),base=performance.now();
    active.set(pin.slot,controller);
    let reason:Outcome='denied',timer:NodeJS.Timeout|undefined,timeout:NodeJS.Timeout|undefined;
    const abort=()=>{reason='cancelled';controller.abort()};
    signal?.addEventListener('abort',abort,{once:true});
    try{
      if(signal?.aborted)abort();
      ensure(!controller.signal.aborted&&runtime&&authority&&permitted());
      if(overallDeadline!==undefined)ensure(integer(overallDeadline,r.requestedAt+1));
      const lease=structuredClone(authority.consume(structuredClone(r)));
      ensure(lease);
      validateLease(lease,r);
      // The last job in a verification gets only the time left for the
      // entire attempt. The guest enforces this even if the broker dies.
      const deadline=Math.min(lease.expiresAt,r.requestedAt+pin.maxSeconds*1000,overallDeadline??Infinity);
      timeout=setTimeout(()=>{reason='timed_out';controller.abort()},Math.max(0,deadline-Date.now()));
      function live(){
        const now=Date.now();
        if(now<r.requestedAt||now>=deadline||performance.now()-base>=deadline-r.requestedAt){
          reason='timed_out';controller.abort();
        }
        ensure(!controller.signal.aborted&&authority!.current(structuredClone(lease!))===true);
      }
      live();
      records.change(r,e=>{
        ensure(!e.decision);
        e.lease=lease;
        e.deadline=deadline;
        if(!synthetic)e.receipt.evidence='admitted';
      });
      function current(){
        live();
        ensure(!load(r).decision&&permitted()&&supervisorDigest()===r.supervisorDigest);
      }
      function next(edit:(e:Entry)=>void){
        current();
        return records.change(r,e=>{
          ensure(!e.decision&&!e.receipt.launchRequestedAt);
          edit(e);
        });
      }
      timer=setInterval(()=>{
        try{live();ensure(!load(r).decision)}catch{controller.abort()}
      },100);
      const resources:Resources={};
      const ctx:Context={review:structuredClone(r),lease:structuredClone(lease),job,resources,deadline,
        signal:controller.signal,current,
        reserve(resource){
          next(e=>{
            ensure(!e.pending&&!e.inspected&&resource===(!e.resources.volume?'volume':
              !e.resources.stageId?'stageId':!e.resources.guestId?'guestId':undefined));
            e.pending=resource;
          });
        },
        own(resource,value){
          own(r,resource,value);
          resources[resource]=value;
          current();
        },
        inspected(){
          next(e=>{
            ensure(!e.pending&&!e.inspected&&e.resources.guestId);
            e.inspected=true;
          });
        },
        beforeLaunch(){
          next(e=>{
            ensure(e.inspected&&!e.pending&&e.resources.guestId);
            e.receipt.launchRequestedAt=Date.now();
          });
          current();
          reason='blocked';
        }
      };
      if(!synthetic)installed.set(ctx,authority);
      await bounded(ctx.signal,()=>runtime.prepare(ctx));
      ensure(load(r).inspected);
      current();
      const result=await bounded(ctx.signal,()=>runtime.execute(ctx));
      current();
      const {startedAt,stoppedAt,exitCode,output}=result;
      const launch=load(r).receipt.launchRequestedAt;
      ensure(launch&&integer(startedAt,launch)&&integer(stoppedAt,startedAt,Date.now())&&stoppedAt<=deadline&&
        integer(exitCode,0,255)&&output instanceof Uint8Array&&output.byteLength<=pin.maxOutputBytes);
      const summary=diagnostic(job,output,exitCode);
      records.change(r,e=>{
        ensure(!e.decision);
        e.decision=summary.class==='incomplete'?'blocked':'completed';
        e.pendingExit={startedAt,stoppedAt,exitCode,diagnostic:summary,outputBytes:output.byteLength,
          ...(['unit','contract'].includes(job.checkId)&&{outputDigest:sha(output)})};
      });
    }catch{
      controller.abort();
      decide(r,reason);
    }finally{
      clearInterval(timer);
      clearTimeout(timeout);
      signal?.removeEventListener('abort',abort);
      active.delete(pin.slot);
    }
    return finish(r);
  }
  return {run,status,evidence,cancel:(job:NodeJob)=>interrupt(job,true),reconcile:(job:NodeJob)=>interrupt(job,false)};
}

export function supervisor(options:Options){
  return controller(options,false,fixedRuntime());
}
// Operator terminal only. Historical handles are for investigation, never
// proof of present ownership or authority to remove a resource. This does
// not consult the daemon, start a job or contact an Engine.
export function pendingSupervisorRuns(db:DatabaseSync,after=0){
  return journal(db,false,true).pending(after);
}
// Injected brokers have no route into the serving journal or its receipts.
export function syntheticSupervisor(options:Options&{runtime?:Runtime}){
  return controller(options,true,options.runtime);
}
