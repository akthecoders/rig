// Operator boundary. A delivery can prepare a review, never mint an execution
// grant. An independent reviewer supplies the controls and withheld inputs.
// Only supervisor() can produce runtime evidence accepted by this path.
import type {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import {digest,fail,id,stale} from '../contracts.ts';
import {sensitiveModelInput} from '../source-checks.ts';
import {supervisor,supervisorJob,syntheticSupervisor,type Authority,type NodeJob,type Receipt,type Runtime} from '../isolation/supervisor.ts';
import {checkoutPaths,verifyPatch,type PatchTarget} from './patch.ts';
import {portablePatch} from './portable.ts';
import {deliveryManifest} from './manifest.ts';
import {maxNodeEntries,nodeSource} from './verification-profile.ts';

const hash=z.string().regex(/^[a-f0-9]{64}$/);
const uuid=z.string().refine(s=>{try{id(s);return true}catch{return false}});
const revision=z.string().regex(/^[1-9][0-9]{0,17}$/);
const file=z.strictObject({path:z.string().max(96),text:z.string().max(96000)});
const visible=z.enum(['unit','contract']);
const withheld=z.enum(['independent-unit','independent-contract','negative-case']);
const reviewed=z.strictObject({
  deliveryId:uuid,revision,proofId:uuid,reviewDigest:hash,
  exact:z.custom<PatchTarget>(x=>!!x&&typeof x==='object'&&'format' in x&&x.format==='private-text-patch.v1')
});
const schema=z.strictObject({
  version:z.literal(1),attemptId:uuid,epoch:z.number().int().positive().max(1_000_000),
  scope:z.tuple([uuid,uuid,uuid,uuid,uuid]),candidate:reviewed,preparedAt:z.number().int().positive(),
  toolchain:z.literal('node'),checks:z.array(file.extend({checkId:visible})).min(1).max(2),
  independent:z.strictObject({reviewerId:uuid,sourceRevision:revision,
    checks:z.array(file.extend({checkId:withheld})).min(1).max(3)}),
  support:z.array(file).max(8),
  maxSteps:z.number().int().min(3).max(12),maxSeconds:z.number().int().min(1).max(180),
  maxOutputBytes:z.number().int().min(1024).max(65536)
});
export type VerificationInput=z.infer<typeof schema>;
export type ReviewedCandidate=z.infer<typeof reviewed>;
type TestFile=VerificationInput['checks'][number]|VerificationInput['independent']['checks'][number];
type Job=NodeJob&{stage:NodeJob['stage']};
type Runner=ReturnType<typeof supervisor>;
type Options={db:DatabaseSync;authority?:Authority;
  current:(review:VerificationReview)=>boolean;
  repair?:(request:RepairRequest,signal:AbortSignal)=>Promise<ReviewedCandidate|undefined>;
};
function requireValid(condition:unknown):asserts condition{
  if(!condition)fail(409,'Choose an exact current patch, visible checks and a different reviewer’s independent checks.','VERIFICATION_REQUIRED');
}
function parse(value:unknown):VerificationInput{
  const result=schema.safeParse(value);
  requireValid(result.success);
  return structuredClone(result.data);
}
const byPath=(a:{path:string},b:{path:string})=>a.path<b.path?-1:a.path>b.path?1:0;
const unique=<T>(items:T[])=>new Set(items).size===items.length;
const pin=({path,text}:{path:string;text:string})=>({path,contentDigest:digest(text)});
const fileKey=(name:string)=>name.normalize('NFKC').toLowerCase();

// Only the proposed contents and their draft evidence may change. Include
// the delivery's predecessor proof, requirement and design selections even
// though the portable patch deliberately does not interpret these fields.
function repairBasis({files,headDigest:_,bundleDigest:__,...basis}:PatchTarget){
  return digest([basis,files.map(({name,fileId,kind,beforeDigest,revision})=>
    [name,fileId,kind,beforeDigest,revision])]);
}

function plan(input:VerificationInput,repaired?:ReviewedCandidate,rerun?:NodeJob['checkId']){
  const {scope,attemptId,epoch,independent,checks,support,maxSeconds,maxSteps,maxOutputBytes,preparedAt}=input;
  const candidate=repaired??input.candidate;
  const {exact,deliveryId,revision,proofId,reviewDigest}=candidate;
  requireValid(Array.isArray(exact.files)&&exact.files.length>0&&exact.files.length+support.length<=maxNodeEntries&&
    maxOutputBytes>=maxSteps*1024&&independent.reviewerId!==scope[4]);
  verifyPatch(exact,scope);
  const patch=portablePatch(exact,scope,deliveryId,revision,proofId,'forward');
  const all=[...checks,...independent.checks],fixed=[...support,...all];
  requireValid(unique(all.map(c=>c.checkId))&&unique(all.map(c=>digest(c.text.trim())))&&
    fixed.every(f=>!sensitiveModelInput(f.text)&&!!f.text.trim())&&
    exact.files.every(nodeSource)&&
    all.every(c=>/\.[cm]?[jt]s$/.test(c.path)));
  const paths=[...fixed.map(f=>f.path),...exact.files.map(f=>f.name)];
  requireValid(unique(paths.map(fileKey))&&!paths.some(p=>p.split('/').some(s=>s==='node_modules'||s.startsWith('.git'))));
  checkoutPaths(paths.map(name=>({name})));
  const policy={toolchain:'node',checks:checks.map(c=>c.checkId),withheld:independent.checks.map(c=>c.checkId),
    maxSeconds,maxSteps,maxOutputBytes};
  const manifest=deliveryManifest({policy},exact,scope,deliveryId,revision,false);
  if(repaired){
    const original=input.candidate;
    requireValid(rerun&&deliveryId!==original.deliveryId&&proofId!==original.proofId&&reviewDigest!==original.reviewDigest&&
      exact.headDigest!==original.exact.headDigest&&repairBasis(exact)===repairBasis(original.exact));
  }
  const independentDigest=digest(['rig.checks.independent.v1',independent]);
  const spec={version:1 as const,attemptId,epoch,scope,preparedAt,deliveryId,revision,proofId,reviewDigest,
    manifestDigest:manifest.manifestDigest as string,bundleDigest:exact.bundleDigest,patchSha256:patch.sha256,policy,
    baselineDigest:exact.baseDigest,candidateDigest:exact.headDigest,independentDigest,
    entries:checks.map(c=>({checkId:c.checkId,...pin(c)})),support:support.map(pin),
    ...(repaired&&{previous:input.candidate.deliveryId,previousDigest:input.candidate.exact.bundleDigest,rerun})};
  const packetDigest=digest(['delivery.node-verification.v1',spec]);
  const jobs:Job[]=[];
  function add(stage:NodeJob['stage'],check:TestFile){
    const files=[...exact.files.map(f=>({path:f.name,text:stage==='baseline'?f.before:f.after})),
      ...support,{path:check.path,text:check.text}].sort(byPath);
    const job:NodeJob={version:1,projectId:scope[0],packetDigest,attemptId,epoch:epoch+Number(!!repaired),
      stage,checkId:check.checkId,files,testPath:check.path,maxSeconds,maxOutputBytes:Math.floor(maxOutputBytes/maxSteps)};
    supervisorJob(job);jobs.push(job);
  }
  if(!repaired)for(const c of checks)add('baseline',c);
  for(const c of checks)add('candidate',c);
  for(const c of independent.checks)add('withheld',c);
  if(rerun){
    const check=all.find(c=>c.checkId===rerun);requireValid(check);add('retest',check);
  }
  const review={...spec,packetDigest,planned:jobs.map(job=>supervisorJob(job))};
  return {review,patch,jobs};
}
export type VerificationReview=ReturnType<typeof plan>['review'];
export function verificationReview(input:unknown,successor?:ReviewedCandidate,checkId?:NodeJob['checkId']){
  requireValid((successor===undefined)===(checkId===undefined));
  return plan(parse(input),successor&&structuredClone(reviewed.parse(successor)),checkId).review;
}
export type AdmittedVerification={
  version:1;status:'verified';evidence:'admitted';review:VerificationReview;testsDigest:string;patchSha256:string;expiresAt:number;
};
type AdmissionRead=(review:VerificationReview)=>AdmittedVerification|undefined;
const admissions=new WeakSet<AdmissionRead>();
export function isAdmission(value:unknown):value is AdmissionRead{
  return typeof value==='function'&&admissions.has(value as AdmissionRead);
}
export type RepairRequest={
  version:1;failureId:string;stage:'candidate'|'withheld';remainingAttempts:1;
  check:'independent'|'unit'|'contract';diagnostic?:{path:string;line:number;column:number};
  files:{path:string;before:string;after:string}[];
};
type Observation={stage:Job['stage'];checkId:Job['checkId'];result:Receipt;packetDigest:string};
type Verdict='blocked'|'cancelled'|'needs_reconciliation'|'expired'|'budget'|'baseline_passed'|'repair_required'|
  'rejected'|'review_required'|'verified'|'simulated';
const successful=(r:Receipt)=>r.status==='completed'&&r.diagnostic?.class==='passed'&&r.exitCode===0;

// Each check starts with its first observed inventory. Compare the same
// inventory across both epochs, including the extra retest of the failed
// check. A legacy count alone cannot establish a current verification.
export function trackTestCases(){
  const first=new Map<NodeJob['checkId'],{tests:number;cases:string}>();
  return (checkId:NodeJob['checkId'],detail:Receipt['diagnostic'])=>{
    const cases=detail?.caseSetDigest;
    if(!detail||!cases||!hash.safeParse(cases).success||!Number.isSafeInteger(detail.tests)||detail.tests<=0)return false;
    const prior=first.get(checkId);
    if(prior)return prior.tests===detail.tests&&prior.cases===cases;
    first.set(checkId,{tests:detail.tests,cases});
    return true;
  };
}

function workspace(options:Options,runner:Runner,synthetic:boolean){
  const {db}=options;
  const table=synthetic?'verification_fixture_v1':'verification_journal_v1';
  db.exec('CREATE TABLE IF NOT EXISTS '+table+'(attempt TEXT PRIMARY KEY, pin TEXT NOT NULL, begun INTEGER NOT NULL, request TEXT, successor TEXT, cancelled INTEGER NOT NULL, reserved INTEGER NOT NULL DEFAULT 0, final TEXT) STRICT');
  const row=(attempt:string)=>db.prepare('SELECT * FROM '+table+' WHERE attempt=?').get(attempt);
  const pending=new Map<string,AbortController>();
  function inspect(input:unknown){
    const original=parse(input),origin=plan(original);
    const old=row(original.attemptId);
    if(old&&old.pin!==origin.review.packetDigest)stale();
    return {original,origin,old};
  }
  function cancel(input:unknown){
    const {original,old}=inspect(input);
    if(!old)stale();
    db.prepare('UPDATE '+table+' SET cancelled=1 WHERE attempt=?').run(original.attemptId);
    pending.get(original.attemptId)?.abort();
    return {cancelled:true,retryAllowed:false};
  }
  async function run(input:unknown,signal?:AbortSignal,reviewedSuccessor?:ReviewedCandidate){
    const {original,origin,old}=inspect(input);
    const {attemptId,preparedAt,scope,maxSeconds,maxSteps,maxOutputBytes}=original;
    requireValid(!pending.has(attemptId));
    const begun=Number(old?.begun??Date.now());
    requireValid(begun>=preparedAt&&begun-preparedAt<=300000);
    if(!old)requireValid(db.prepare('INSERT OR IGNORE INTO '+table+'(attempt,pin,begun,cancelled) VALUES(?,?,?,0)')
      .run(attemptId,origin.review.packetDigest,begun).changes===1);
    const stop=new AbortController(),end=begun+maxSeconds*1000;
    const deadline=AbortSignal.timeout(Math.max(0,Math.min(maxSeconds*1000,end-Date.now())));
    const cancelSignal=AbortSignal.any([stop.signal,deadline,...(signal?[signal]:[])]);
    const reports:Observation[]=[],ids=new Set<string>(),sameCases=trackTestCases();
    let current=origin,output=0,repaired=false;
    function finish(status:Verdict,coverageMismatch=false){
      const {review,patch}=current;
      const testsDigest=digest(['delivery.node-results.v1',review.packetDigest,status,reports]);
      if(status==='verified'&&!synthetic){
        const sealed=db.prepare('UPDATE '+table+' SET final=? WHERE attempt=? AND pin=? AND cancelled=0 AND (final IS NULL OR final=?)')
          .run(testsDigest,attemptId,origin.review.packetDigest,testsDigest);
        if(sealed.changes!==1)stale();
      }
      return {version:1 as const,status,review,testsDigest,reports:structuredClone(reports),
        ...(coverageMismatch&&{coverageMismatch:true as const}),
        ...(status==='verified'&&{patch}),retryAllowed:false,applicationAllowed:false};
    }
    function active():Verdict|undefined{
      const saved=row(attemptId);
      if(!saved||saved.pin!==origin.review.packetDigest||saved.cancelled||stop.signal.aborted||signal?.aborted)return 'cancelled';
      if(Date.now()<begun||Date.now()>=end||deadline.aborted)return 'expired';
      if(!options.current(structuredClone(current.review)))return 'blocked';
    }
    function receipt(job:Job,result:Receipt){
      const prior=runner.status(job);
      requireValid(prior&&digest(prior)===digest(result)&&result.jobDigest===supervisorJob(job).jobDigest&&
        result.evidence===(synthetic?'synthetic':'admitted')&&!ids.has(id(result.runId))&&
        result.requestedAt>=begun&&result.cleanedAt&&result.cleanedAt<=Date.now()&&result.cleanedAt<=end&&
        result.startedAt&&result.stoppedAt&&result.startedAt>=result.requestedAt&&result.stoppedAt>=result.startedAt&&
        result.cleanedAt>=result.stoppedAt&&result.outputBytes!==undefined&&result.outputBytes>=0);
      ids.add(result.runId);output+=result.outputBytes;
      reports.push({stage:job.stage,checkId:job.checkId,result,packetDigest:job.packetDigest});
    }
    pending.set(attemptId,stop);
    try{
      let baseline=false;
      for(;;){
        let failed:Observation|undefined;
        for(const job of current.jobs){
          const reason=active();if(reason)return finish(reason);
          if(reports.length>=maxSteps||output>=maxOutputBytes)return finish('budget');
          if(job.stage==='candidate'&&!baseline)return finish('baseline_passed');
          // The authority grants each exact job. Charge the entire interval
          // and stop a running job when the overall allowance is used up.
          let result=runner.status(job);
          if(!result){
            // A replacement can resume a recorded failure after the old
            // source has gone stale. Never launch another old-epoch job.
            if(!repaired&&reviewedSuccessor)return finish('blocked');
            try{result=await runner.run(job,cancelSignal,end)}
            catch{return finish('needs_reconciliation')}
          }
          if(result.status==='needs_reconciliation')return finish('needs_reconciliation');
          const after=active();if(after)return finish(after);
          if(result.status==='cancelled')return finish('cancelled');
          if(result.status==='timed_out')return finish('expired');
          if(result.status!=='completed')return finish('blocked');
          receipt(job,result);
          if(!sameCases(job.checkId,result.diagnostic))return finish('blocked',true);
          if(output>maxOutputBytes)return finish('budget');
          if(successful(result))continue;
          if(result.diagnostic?.class!=='failed'||result.exitCode!==1)return finish('blocked');
          if(job.stage==='baseline'){baseline=true;continue}
          failed=reports.at(-1)!;break;
        }
        if(!failed)return finish(synthetic?'simulated':'verified');
        if(repaired||failed.stage==='retest')return finish('rejected');
        if(reports.length+original.checks.length+original.independent.checks.length+1>maxSteps)return finish('budget');
        const hidden=failed.stage==='withheld';
        const request:RepairRequest={version:1,stage:hidden?'withheld':'candidate',remainingAttempts:1,
          check:hidden?'independent':failed.checkId as 'unit'|'contract',
          failureId:digest(['delivery.failure.v1',failed.result.runId,failed.result.jobDigest]),
          ...(!hidden&&failed.result.diagnostic?.location&&{diagnostic:failed.result.diagnostic.location}),
          files:original.candidate.exact.files.map(f=>({path:f.name,before:f.before,after:f.after}))};
        let replacement=reviewedSuccessor;
        if(!replacement){
          if(old?.reserved)return finish('needs_reconciliation');
          if(old?.request)return finish('review_required');
          if(!options.repair)return finish('repair_required');
          const reserved=db.prepare('UPDATE '+table+' SET request=?,reserved=1 WHERE attempt=? AND request IS NULL AND cancelled=0')
            .run(request.failureId,attemptId);
          if(reserved.changes!==1)return finish(row(attemptId)?.successor?'review_required':'needs_reconciliation');
          // Send no independent checks, hidden names, contents or logs.
          try{replacement=await options.repair(structuredClone(request),cancelSignal)}
          catch{return finish('needs_reconciliation')}
          if(db.prepare('UPDATE '+table+' SET reserved=0 WHERE attempt=? AND request=? AND reserved=1 AND cancelled=0')
            .run(attemptId,request.failureId).changes!==1)return finish('cancelled');
          if(!replacement)return finish('review_required');
        }
        const reason=active();if(reason)return finish(reason);
        const next=plan(original,structuredClone(reviewed.parse(replacement)),failed.checkId);
        const nextPin=next.review.packetDigest;
        const change=db.prepare('UPDATE '+table+' SET successor=?,request=? WHERE attempt=? AND cancelled=0 AND reserved=0 AND (request IS NULL OR request=?) AND (successor IS NULL OR successor=?)')
          .run(nextPin,request.failureId,attemptId,request.failureId,nextPin);
        if(change.changes!==1)stale();
        repaired=true;current=next;
      }
    }finally{pending.delete(attemptId)}
  }
  function status(input:unknown,successor?:ReviewedCandidate,checkId?:NodeJob['checkId']){
    const {original,origin,old}=inspect(input);
    const next=successor&&checkId?plan(original,structuredClone(reviewed.parse(successor)),checkId):undefined;
    if(next&&old?.successor!==next.review.packetDigest)stale();
    return {version:1,review:origin.review,started:!!old,cancelled:!!old?.cancelled,repairRequested:!!old?.request,
      repairReserved:!!old?.reserved,
      repairBound:!!old?.successor,retryAllowed:false,
      jobs:[...origin.jobs,...(next?.jobs??[])].map(job=>({stage:job.stage,checkId:job.checkId,receipt:runner.status(job)}))};
  }
  // Fence a late proposer before recovering a completed failure. This
  // transition cannot clear a reservation, run a job or bind a replacement.
  function retainFailure(input:unknown,failureId:string){
    const {original,origin,old}=inspect(input);
    requireValid(!synthetic&&old&&!pending.has(original.attemptId)&&hash.safeParse(failureId).success&&
      options.current(structuredClone(origin.review))&&origin.jobs.some(job=>{
        if(job.stage==='baseline')return false;
        const receipt=runner.evidence(job)?.receipt;
        return receipt?.diagnostic?.class==='failed'&&receipt.exitCode===1&&
          digest(['delivery.failure.v1',receipt.runId,receipt.jobDigest])===failureId;
      }));
    requireValid(db.prepare('UPDATE '+table+' SET request=? WHERE attempt=? AND pin=? AND cancelled=0 AND reserved=0 AND '+
      'successor IS NULL AND final IS NULL AND (request IS NULL OR request=?)')
      .run(failureId,original.attemptId,origin.review.packetDigest,failureId).changes===1);
  }
  // A crash can leave a complete set of spent jobs without the final
  // digest. Inspect it with the same checks as an ordinary proof. Neither
  // inspection nor reconstruction returns a branded admission reader.
  function readPass(input:unknown,successor:ReviewedCandidate|undefined,checkId:NodeJob['checkId']|undefined,
    guard:(()=>boolean)|undefined,mode:'sealed'|'inspect'|'reconcile'):AdmissionRead{
    requireValid(!synthetic&&(successor===undefined)===(checkId===undefined));
    const {original,origin}=inspect(input);
    const next=successor&&checkId?plan(original,structuredClone(reviewed.parse(successor)),checkId):undefined;
    const live=next??origin;
    const proof:AdmissionRead=review=>{
      try{
        const stored=row(original.attemptId);
        if(!stored||stored.pin!==origin.review.packetDigest||stored.reserved!==0||stored.cancelled!==0||
          (mode==='sealed'?!stored.final:stored.final!==null)||(!next&&stored.request!==null)||
          stored.successor!==(next?.review.packetDigest??null)||digest(review)!==digest(live.review)||
          pending.has(original.attemptId)||!options.current(structuredClone(live.review))||guard&&guard()!==true)return;
        const start=Number(stored.begun);
        if(!Number.isSafeInteger(start)||start<original.preparedAt||start>=original.preparedAt+300_000)return;
        let prior=start;
        const reports:Observation[]=[];
        let expiresAt=original.preparedAt+300_000,runtime:string|undefined,baseline=false,output=0;
        const ids=new Set<string>(),sameCases=trackTestCases();
        for(const stage of (next?[origin,next]:[origin])){
          let failure=false;
          for(const [index,job] of stage.jobs.entries()){
            const observed=runner.evidence(job);
            if(!observed||runtime!==undefined&&runtime!==observed.runtimeDigest)return;
            runtime=observed.runtimeDigest;
            expiresAt=Math.min(expiresAt,observed.expiresAt);
            const result=observed.receipt;
            const detail=result.diagnostic;
            if(!detail||!sameCases(job.checkId,detail)||![detail.tests,detail.passed,detail.failed,result.requestedAt,result.launchRequestedAt,
              result.startedAt,result.stoppedAt,result.cleanedAt,result.outputBytes].every(Number.isSafeInteger)||
              detail.tests<=0||detail.passed<0||detail.failed<0||detail.tests!==detail.passed+detail.failed||
              (detail.failed===0)!==successful(result)||!result.cleanedAt||!result.startedAt||!result.stoppedAt||!result.launchRequestedAt||
              result.requestedAt<prior||result.launchRequestedAt<result.requestedAt||result.startedAt<result.launchRequestedAt||
              result.stoppedAt<result.startedAt||result.cleanedAt<result.stoppedAt||
              result.cleanedAt>start+original.maxSeconds*1000||ids.has(result.runId)||
              result.outputBytes===undefined||result.outputBytes<0||result.outputBytes>job.maxOutputBytes)return;
            prior=result.cleanedAt;
            output+=result.outputBytes;ids.add(result.runId);
            reports.push({stage:job.stage,checkId:job.checkId,result,packetDigest:job.packetDigest});
            if(successful(result))continue;
            if(result.diagnostic?.class!=='failed'||result.exitCode!==1)return;
            if(job.stage==='baseline'){baseline=true;continue}
            if(stage!==origin||!next||job.checkId!==checkId||stage.jobs.slice(index+1).some(j=>runner.status(j))||
              stored.request!==digest(['delivery.failure.v1',result.runId,result.jobDigest]))return;
            failure=true;break;
          }
          if(stage===origin&&failure!==!!next)return;
        }
        const testsDigest=digest(['delivery.node-results.v1',live.review.packetDigest,'verified',reports]);
        if(!baseline||reports.length>original.maxSteps||output>original.maxOutputBytes||Date.now()<prior||
          Date.now()>=expiresAt||mode==='sealed'&&testsDigest!==stored.final||
          !options.current(structuredClone(live.review))||guard&&guard()!==true||Date.now()>=expiresAt)return;
        if(digest(row(original.attemptId))!==digest(stored))return;
        if(mode!=='sealed'&&(!guard||Date.now()>=start+original.maxSeconds*1000))return;
        if(mode==='reconcile'){
          const change=db.prepare('UPDATE '+table+' SET final=? WHERE attempt=? AND pin=? AND begun=? AND '+
            'request IS ? AND successor IS ? AND reserved=0 AND cancelled=0 AND final IS NULL')
            .run(testsDigest,original.attemptId,stored.pin,stored.begun,stored.request,stored.successor);
          if(change.changes!==1)return;
        }
        return {version:1,status:'verified',evidence:'admitted',review:structuredClone(live.review),
          testsDigest,patchSha256:live.patch.sha256,expiresAt};
      }catch{return}
    };
    return proof;
  }
  function admission(input:unknown,successor?:ReviewedCandidate,checkId?:NodeJob['checkId'],guard?:()=>boolean):AdmissionRead{
    const proof=readPass(input,successor,checkId,guard,'sealed');
    admissions.add(proof);
    return proof;
  }
  type InterruptedPass={review:VerificationReview;current:()=>boolean};
  function passAvailable(input:unknown,successor:ReviewedCandidate|undefined,checkId:NodeJob['checkId']|undefined,
    pass:InterruptedPass){
    return !!readPass(input,successor,checkId,pass.current,'inspect')(pass.review);
  }
  async function reconcile(input:unknown,successor?:ReviewedCandidate,checkId?:NodeJob['checkId'],pass?:InterruptedPass){
    const {original,origin,old}=inspect(input);
    requireValid(!!old&&!pending.has(original.attemptId)&&(successor===undefined)===(checkId===undefined));
    const next=successor&&checkId?plan(original,structuredClone(reviewed.parse(successor)),checkId):undefined;
    if(old.successor!==(next?.review.packetDigest??null))stale();
    for(const job of [...origin.jobs,...(next?.jobs??[])]){
      if(runner.status(job)?.status==='needs_reconciliation')await runner.reconcile(job);
    }
    if(pass&&!synthetic)readPass(input,successor,checkId,pass.current,'reconcile')(pass.review);
    return status(original,successor,checkId);
  }
  return {run,cancel,status,admission,reconcile,retainFailure,passAvailable};
}
export function nodeVerification(options:Options){
  return workspace(options,supervisor({db:options.db,authority:options.authority}),false);
}
// Separate journals and explicit evidence tags. Synthetic work cannot yield a
// verified patch, authorize a broker, or become a private review proof.
export function simulateVerification(options:Options&{runtime:Runtime}){
  return workspace(options,syntheticSupervisor(options),true);
}
