// Operator embedding only. All callbacks, principals, roots, policies and
// public keys come from the installation. No daemon or model dispatch.
import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import {canonical,decodeIntegerRecord,digest,fail,id,only,type Data} from '../contracts.ts';
import {fixedJobAllowed,grantPlan,installAuthority,type GrantPlan,type Installation,type SignedGrant} from '../isolation/approvals.ts';
import type {Receipt} from '../isolation/supervisor.ts';
import {jobSummary} from './job-summary.ts';
import {operatorCandidate as candidate,operatorSourcePin as sourcePin,type RetainedReview} from './operator-reference.ts';
import {checkSource,sensitiveModelInput} from '../source-checks.ts';
import {sourceText} from '../source-files.ts';
import {admittedCheckout,appliedPredecessors,checkoutVerification,type AppliedOrder,type CheckoutTarget,
  type OperatorOptions,type VerificationControls} from './checkout-operator.ts';
import {nodeVerification,trackTestCases,verificationReview,type RepairRequest,type VerificationInput,
  type VerificationReview} from './node-verification.ts';

type Edit={path:string;text:string};
export type LocalRepair={
  pin:string;
  current:(pin:string)=>boolean;
  propose:(input:{version:1;check:RepairRequest['check'];files:Edit[];diagnostic?:RepairRequest['diagnostic']},
    signal:AbortSignal)=>Promise<Edit|undefined>;
};
export type VerificationServiceOptions={
  db:DatabaseSync;installation:Installation;scope:readonly string[];target:CheckoutTarget;deliveryId:string;
  controls:Omit<VerificationControls,'repair'>;
  currentView:(deliveryId:string,retained?:RetainedReview)=>Data|undefined;
  current:(review:VerificationReview)=>boolean;
  appliedOrder?:(order:AppliedOrder)=>boolean;
  proposal?:LocalRepair;
};
type Broker=Pick<OperatorOptions,'version'|'boundary'|'root'|'journalPath'|'journalId'|'approvalKey'|'exclusive'|'receiptStore'>;
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const uuid=z.string().refine(value=>!!id(value));
const instant=z.number().int().positive();
const check=z.enum(['unit','contract','independent-unit','independent-contract','negative-case']);
const phase=z.strictObject({
  deliveryId:uuid,packet:hash,source:hash,grantsDigest:hash,approvalIds:z.array(uuid).min(1).max(12),
  reviewed:z.strictObject({revision:z.string().regex(/^[1-9]\d{0,17}$/),proofId:uuid}).optional(),
  issuedAt:instant,expiresAt:instant,dispatchedAt:instant.optional()
});
const saved=z.strictObject({
  version:z.literal(1),subject:hash,origin:phase,cancelled:z.boolean(),
  failure:z.strictObject({at:instant,check,runId:uuid,proposed:hash.optional(),recovered:z.literal(true).optional()}).optional(),
  successor:phase.optional()
});
type State=z.infer<typeof saved>;
type Phase=z.infer<typeof phase>;
function requireCurrent(ok:unknown):asserts ok{
  if(!ok)fail(409,'Review the current delivery, installation and verification approvals.','VERIFICATION_REQUIRED');
}
const unavailable={version:1 as const,status:'blocked' as const,applicationAllowed:false as const,retryAllowed:false as const};
// The verification packet describes the patch and jobs. Bind the exact
// checkout and controls too, including the independently selected commit.
const forgeAdmissions=new WeakMap<object,string>();
export function isForgeAdmission(value:unknown,checkout:CheckoutTarget,controls:VerificationControls,testsDigest:string):boolean{
  return typeof value==='function'&&forgeAdmissions.get(value)===digest([checkout,controls,testsDigest]);
}

export function verificationService(options:VerificationServiceOptions){
  const {db,currentView,current,appliedOrder}=options;
  const {scope,target,controls,deliveryId}=structuredClone({
    scope:options.scope,target:options.target,controls:options.controls,deliveryId:options.deliveryId
  });
  const installation={...options.installation},proposal=options.proposal&&{...options.proposal};
  const attempt=id(controls.attemptId);
  requireCurrent(id(deliveryId)&&installation.projectId===scope[0]&&!('repair' in controls)&&
    (!proposal||hash.safeParse(proposal.pin).success)&&db.location()&&
    ![installation.journalPath,installation.witnessPath].includes(db.location()!));
  const approvals=installAuthority(installation);
  const allowed=()=>fixedJobAllowed(approvals.authority);
  const subject=digest(['rig.operator-verification.v1',approvals.anchor,scope,target,controls,deliveryId,proposal?.pin??null]);
  let closed=false,busy=false,running=false;
  // Only commitments and stable grant identities survive restart here.
  // The caller must reopen with the exact controls and fresh delivery.get.
  function load(){
    requireCurrent(!closed&&!db.isTransaction);
    const row=db.prepare('SELECT body,seal FROM verification_service_v1 WHERE attempt=?').get(attempt);
    if(!row)return;
    requireCurrent(typeof row.body==='string'&&row.body.length<=8192&&row.seal===digest([subject,row.body]));
    const state=saved.parse(decodeIntegerRecord(row.body));
    requireCurrent(state.subject===subject&&state.origin.deliveryId===deliveryId&&canonical(state)===row.body&&
      (!state.failure||state.origin.dispatchedAt)&&(!state.successor||state.failure));
    return state;
  }
  function save(next:State,prior?:State){
    requireCurrent(!closed&&!db.isTransaction);
    const body=canonical(saved.parse(next)),seal=digest([subject,body]);
    const update=prior?
      db.prepare('UPDATE verification_service_v1 SET body=?,seal=? WHERE attempt=? AND seal=?')
        .run(body,seal,attempt,digest([subject,canonical(prior)])):
      db.prepare('INSERT OR IGNORE INTO verification_service_v1 VALUES(?,?,?)').run(attempt,body,seal);
    requireCurrent(update.changes===1);
  }
  function view(key:string,retained?:RetainedReview){
    const data=currentView(key,retained);
    requireCurrent(data&&data.deliveryId===key&&data.status!=='unavailable');
    return structuredClone(data);
  }
  function signedPlans(stage:Omit<Phase,'grantsDigest'>,review:VerificationReview){
    requireCurrent(stage.packet===review.packetDigest&&stage.approvalIds.length===review.planned.length&&
      new Set(stage.approvalIds).size===stage.approvalIds.length);
    const reviewDigest=digest(['rig.verification.grants.v1',subject,stage.source,review]);
    const {installationId,runtimeDigest,endpoint}=installation;
    return review.planned.map((job,i)=>grantPlan(job,{installationId,runtimeDigest,endpoint,reviewDigest,
      ...(approvals.declarationDigest&&{declarationDigest:approvals.declarationDigest}),
      anchor:approvals.anchor,issuedAt:stage.issuedAt,expiresAt:stage.expiresAt,approvalId:stage.approvalIds[i]},'operator'));
  }
  function plans(stage:Phase,review:VerificationReview){
    const result=signedPlans(stage,review);
    requireCurrent(digest(result)===stage.grantsDigest);
    return result;
  }
  // A later review may prevent current verification. Rebuild spent jobs
  // separately so cleanup never depends on signing a replacement review.
  function history(state:State,spent=false){
    function read(record:Phase){
      // Retained revisions are available only to status, cancellation and
      // cleanup. All live snapshots must still resolve the current review.
      const data=view(record.deliveryId,spent?record.reviewed??{sourcePin:record.source}:undefined);
      requireCurrent(sourcePin(data)===record.source&&(!record.reviewed||
        record.reviewed.revision===data.revision&&record.reviewed.proofId===data.proof.proofId));
      return data;
    }
    const first=read(state.origin);
    const original=candidate(first);
    const input={...controls,scope:[...scope] as VerificationInput['scope'],candidate:original};
    const stage=state.successor??state.origin;
    const selected=state.successor?read(stage):first;
    const checkId=state.successor?state.failure!.check:undefined;
    const successor=state.successor?candidate(selected):undefined;
    return {input,stage,selected,checkId,successor};
  }
  function snapshot(state=load()){
    requireCurrent(state);
    const {input,stage,selected,checkId,successor}=history(state);
    const repair=checkId?{original:input.candidate,checkId}:undefined;
    const fixed=repair?{...controls,repair}:controls;
    const prepared=checkoutVerification(scope,selected,target,fixed);
    const {review}=prepared;
    requireCurrent(review.packetDigest===stage.packet&&current(structuredClone(review))===true);
    const origin=repair?verificationReview(input):review;
    const active=plans(stage,review);
    return {state,stage,review,input,origin,fixed,originPlans:repair?plans(state.origin,origin):active,
      successor,checkId,plans:active,order:appliedPredecessors(selected)};
  }
  type Snapshot=ReturnType<typeof snapshot>;
  function fresh(s:Snapshot){
    const now=Date.now();
    requireCurrent(!s.state.cancelled&&now>=s.stage.issuedAt&&now<s.stage.expiresAt&&
      now>=controls.preparedAt&&now<controls.preparedAt+300000&&
      (!s.state.origin.dispatchedAt||now>=s.state.origin.dispatchedAt&&
        now<s.state.origin.dispatchedAt+controls.maxSeconds*1000)&&
      digest(load())===digest(s.state));
  }
  // A successor invalidates the original draft. Only the signed, spent
  // prefix can be read back from that epoch. Never dispatch another job
  // against it, even if the original has unused signed grants.
  const authority=approvals.restrict({
    allow(request){
      try{
        const s=snapshot();
        fresh(s);
        const plan=s.plans.find(p=>p.job.slot===request.slot);
        return running&&!!s.stage.dispatchedAt&&!!plan&&plan.job.jobDigest===request.jobDigest;
      }catch{return false}
    },
    retain(lease){
      try{
        const s=snapshot();
        const plan=[...s.plans,...s.originPlans].find(p=>p.approvalId===lease.approvalId);
        return !s.state.cancelled&&!!s.stage.dispatchedAt&&plan?.reviewDigest===lease.reviewDigest&&
          plan.job.jobDigest===lease.jobDigest;
      }catch{return false}
    }
  });
  function isCurrent(review:VerificationReview){
    try{
      const s=snapshot();
      return !s.state.cancelled&&!!s.stage.dispatchedAt&&
        [s.review,...(s.successor&&s.state.failure?[s.origin]:[])].some(p=>digest(p)===digest(review));
    }catch{return false}
  }
  let suggestion:Edit|undefined;
  function start(){
    try{
      const runner=nodeVerification({db,authority,current:isCurrent,...(proposal&&{repair})});
      db.exec('CREATE TABLE IF NOT EXISTS verification_service_v1(attempt TEXT PRIMARY KEY,body TEXT NOT NULL,seal TEXT NOT NULL) STRICT');
      load();
      return runner;
    }catch(error){approvals.close();throw error}
  }
  const runner=start();
  function inspect(s:Pick<Snapshot,'input'|'successor'|'checkId'>,base=runner.status(s.input)){
    requireCurrent(!base.repairBound||!!s.successor);
    return base.repairBound?runner.status(s.input,s.successor,s.checkId):base;
  }
  function attested(plan:GrantPlan,result:Receipt){
    return result.jobDigest===plan.job.jobDigest&&result.evidence==='admitted'&&
      result.status==='completed'&&!!result.cleanedAt&&result.cleanedAt<=Date.now()&&!result.cancelRequestedAt&&
      approvals.authority.current({version:1,runId:result.runId,jobDigest:result.jobDigest,approvalId:plan.approvalId,
        reviewDigest:plan.reviewDigest,supervisorDigest:plan.supervisorDigest,
        runtimeDigest:plan.runtimeDigest,endpoint:plan.endpoint,expiresAt:plan.expiresAt});
  }
  function failure(s:Snapshot,inProposal=false){
    const base=runner.status(s.input);
    requireCurrent(base.started&&!base.cancelled&&s.state.origin.dispatchedAt&&base.repairReserved===inProposal);
    const sameCases=trackTestCases();
    let baseline=false;
    let prior=s.state.origin.dispatchedAt;
    for(const [i,{receipt,stage,checkId}] of base.jobs.entries()){
      requireCurrent(receipt&&attested(s.originPlans[i],receipt)&&sameCases(checkId,receipt.diagnostic)&&receipt.requestedAt>=prior&&
        receipt.startedAt&&receipt.startedAt>=receipt.requestedAt&&receipt.stoppedAt&&receipt.stoppedAt>=receipt.startedAt&&
        receipt.cleanedAt&&receipt.cleanedAt>=receipt.stoppedAt&&receipt.outputBytes!==undefined&&
        receipt.outputBytes>=0&&receipt.outputBytes<=s.originPlans[i].job.maxOutputBytes);
      prior=receipt.cleanedAt;
      if(receipt.diagnostic?.class==='passed'&&receipt.exitCode===0)continue;
      requireCurrent(receipt.diagnostic?.class==='failed'&&receipt.exitCode===1);
      if(stage==='baseline'){baseline=true;continue}
      requireCurrent(baseline&&['candidate','withheld'].includes(stage)&&base.jobs.slice(i+1).every(j=>!j.receipt)&&
        i+1+controls.checks.length+controls.independent.checks.length+1<=controls.maxSteps);
      return {check:checkId,runId:receipt.runId,id:digest(['delivery.failure.v1',receipt.runId,receipt.jobDigest])};
    }
    fail(409,'A single admitted failure is required.','VERIFICATION_REQUIRED');
  }
  function interruptedFailure(s:Snapshot){
    if(running||s.state.failure||s.successor||!s.stage.dispatchedAt)return;
    try{
      fresh(s);
      if(!allowed())return;
      return failure(s);
    }catch{return}
  }
  function interruptedPass(s:Snapshot){
    if(running||!s.stage.dispatchedAt||!!s.successor!==!!s.state.failure)return;
    return {review:s.review,current(){
      fresh(s);
      return allowed()&&!running;
    }};
  }
  // One explicit, installation-pinned local proposal. The verifier reserves
  // it durably before calling us. Nothing here can accept the proposal.
  async function repair(request:RepairRequest,signal:AbortSignal):Promise<undefined>{
    const s=snapshot();
    fresh(s);
    requireCurrent(proposal&&!signal.aborted&&!s.successor&&!s.state.failure&&failure(s,true).id===request.failureId&&
      proposal.current(proposal.pin)===true);
    const files=request.files.map(({path,after})=>({path,text:after}));
    const privateCheck=(text:string)=>controls.independent.checks.some(c=>text.includes(c.path)||text.includes(c.text.trim()));
    requireCurrent(files.every(f=>!sensitiveModelInput(f.path)&&!sensitiveModelInput(f.text)&&!privateCheck(f.text)));
    const loc=request.stage==='candidate'?request.diagnostic:undefined;
    const line=loc&&files.find(f=>f.path===loc.path)?.text.split(/\r\n?|\n/)[loc.line-1];
    const diagnostic=loc&&line!==undefined&&Number.isSafeInteger(loc.line)&&Number.isSafeInteger(loc.column)&&
      loc.line>0&&loc.column>0&&loc.column<=line.length+1?{path:loc.path,line:loc.line,column:loc.column}:undefined;
    // Don't forward caller-supplied abort reasons or allow an unresponsive
    // proposer to outlive the bounded review as an accepted result.
    const stop=new AbortController();
    const abort=()=>stop.abort();
    const monitor=setInterval(()=>{
      try{
        fresh(s);
        requireCurrent(proposal.current(proposal.pin)===true&&isCurrent(s.review));
      }catch{abort()}
    },250);
    signal.addEventListener('abort',abort,{once:true});
    let draft:Edit|undefined;
    try{
      signal.throwIfAborted();
      const stopped=new Promise<never>((_,reject)=>stop.signal.addEventListener('abort',()=>reject(Error('Stopped.')),{once:true}));
      draft=await Promise.race([stopped,proposal.propose({version:1,check:request.stage==='withheld'?'independent':request.check,
        files:structuredClone(files),...(diagnostic&&{diagnostic})},stop.signal)]);
    }finally{clearInterval(monitor);signal.removeEventListener('abort',abort)}
    if(!draft)return;
    const latest=snapshot();
    fresh(latest);
    requireCurrent(!signal.aborted&&proposal.current(proposal.pin)===true&&failure(latest,true).id===request.failureId);
    const edit=structuredClone(draft);
    only(edit,'path text');
    const file=files.find(f=>f.path===edit.path);
    requireCurrent(file&&sourceText(edit.text)!==file.text&&!sensitiveModelInput(edit.text)&&
      checkSource(file.path,file.text,edit.text).issues.length===0&&
      !privateCheck(edit.text));
    suggestion={path:file.path,text:edit.text};
    return undefined;
  }
  function phaseFor(selected:Data,review:VerificationReview,
    expiresAt=Math.min(controls.preparedAt+300000,approvals.expiresAt??Infinity)):Phase{
    const issuedAt=Date.now();
    requireCurrent(issuedAt>=controls.preparedAt&&expiresAt>issuedAt&&expiresAt<=controls.preparedAt+300000&&
      expiresAt<=(approvals.expiresAt??Infinity)&&
      current(structuredClone(review))===true);
    const fixed={deliveryId:review.deliveryId,source:sourcePin(selected),packet:review.packetDigest,
      reviewed:{revision:review.revision,proofId:review.proofId},
      approvalIds:review.planned.map(()=>randomUUID()),issuedAt,expiresAt};
    return phase.parse({...fixed,grantsDigest:digest(signedPlans(fixed,review))});
  }
  function grantStates(s:Snapshot){
    return s.plans.map(({approvalId})=>({approvalId,status:approvals.status(approvalId)}));
  }
  function prepared(s:Snapshot,expiresAt?:number){
    fresh(s);
    requireCurrent(!s.stage.dispatchedAt&&(expiresAt===undefined||expiresAt===s.stage.expiresAt));
    // The private operator can lose a reply between two approvals. Read
    // every exact grant again without signing, replacing or spending one.
    const grants=grantStates(s),gateAllowed=allowed();
    requireCurrent(current(structuredClone(s.review))===true);
    fresh(s);
    return {version:1 as const,review:s.review,plans:s.plans,grants,gateAllowed,
      target:structuredClone(target),order:s.order,proposalPin:proposal?.pin,applicationAllowed:false as const};
  }
  function prepare(expiresAt?:number){
    requireCurrent(!busy);
    const prior=load();
    if(!prior){
      const selected=view(deliveryId);
      const {review}=checkoutVerification(scope,selected,target,controls);
      const origin=phaseFor(selected,review,expiresAt);
      const state:State={version:1,subject,origin,cancelled:false};
      const s=snapshot(state);
      requireCurrent(!runner.status(s.input).started);
      save(state);
    }
    return prepared(snapshot(),expiresAt);
  }
  function prepareRepair(nextId:string,expiresAt?:number){
    const prior=load();
    requireCurrent(!busy&&prior?.failure&&!prior.cancelled&&id(nextId)!==deliveryId);
    if(prior.successor){
      requireCurrent(prior.successor.deliveryId===nextId);
      return prepared(snapshot(),expiresAt);
    }
    const original=view(deliveryId),next=view(nextId);
    requireCurrent(sourcePin(original)===prior.origin.source);
    const repair={original:candidate(original),checkId:prior.failure.check};
    const {review,reviewedAt,candidate:change}=checkoutVerification(scope,next,target,{...controls,repair});
    requireCurrent(reviewedAt>=prior.failure.at&&repair.original.exact.head===change.exact.head);
    const successor=phaseFor(next,review,expiresAt);
    const state={...prior,successor};
    const s=snapshot(state),observed=failure(s);
    requireCurrent(allowed()&&observed.runId===prior.failure.runId&&observed.check===prior.failure.check&&
      prior.origin.dispatchedAt&&successor.issuedAt<prior.origin.dispatchedAt+controls.maxSeconds*1000);
    save(state,prior);
    return prepared(snapshot(),expiresAt);
  }
  function approve(input:SignedGrant){
    const s=snapshot();
    fresh(s);
    requireCurrent(!busy&&!s.stage.dispatchedAt&&allowed()&&s.plans.some(p=>digest(p)===digest(input.plan)));
    const recorded=approvals.record(input);
    fresh(s);
    return recorded;
  }
  function admission(s:Snapshot){
    const proof=runner.admission(s.input,s.successor,s.checkId);
    const receipt=proof(s.review);
    return receipt&&{proof,receipt};
  }
  function status(){
    const state=load();
    if(!state)return {...unavailable,status:'unprepared' as const,gateAllowed:allowed()};
    if(state.cancelled)return {...cancellation(state),gateAllowed:allowed()};
    let s:Snapshot;
    try{s=snapshot(state)}catch{
      // A declaration can expire or a live selection can be absent on
      // restart. Require the exact prior review and job commitments again.
      // Report only unresolved work; never rebuild an approval from them.
      const prior=inspect(history(state,true));
      const pending=prior.repairReserved||prior.jobs.some(j=>j.receipt?.status==='needs_reconciliation');
      return {...unavailable,status:pending?'needs_reconciliation' as const:'blocked' as const,
        gateAllowed:false,reconciliationPending:pending,
        ...(prior.repairReserved&&{proposalUncertain:true as const})};
    }
    const details=inspect(s),verified=admission(s);
    const jobs=details.jobs.map(job=>jobSummary(s.input,job));
    const sameCases=trackTestCases();
    const coverageMismatch=details.jobs.some(({checkId,receipt})=>
      receipt?.status==='completed'&&!sameCases(checkId,receipt.diagnostic));
    const grants=grantStates(s);
    const proposalUncertain=!running&&details.repairReserved;
    const unsettled=proposalUncertain||jobs.some(j=>j.status==='needs_reconciliation');
    const pass=!verified&&!unsettled&&!details.cancelled&&interruptedPass(s);
    const passAvailable=!!pass&&runner.passAvailable(s.input,s.successor,s.checkId,pass);
    const recoverable=!verified&&!unsettled&&!passAvailable&&!!interruptedFailure(s);
    const pending=unsettled||recoverable||passAvailable;
    const outcome=details.cancelled?'cancelled':verified?'verified':
      pending?'needs_reconciliation':
      Date.now()>=s.stage.expiresAt||state.origin.dispatchedAt&&
        Date.now()>=state.origin.dispatchedAt+controls.maxSeconds*1000?'expired':
      !s.stage.dispatchedAt?'prepared':!s.successor&&s.state.failure?'review_required':
      running?'running':'blocked';
    return {...unavailable,status:outcome,gateAllowed:allowed(),review:s.review,jobs,grants,
      ...(coverageMismatch&&{coverageMismatch:true as const}),
      ...(pending&&{reconciliationPending:true as const}),
      ...(proposalUncertain&&{proposalUncertain:true as const}),
      ...(passAvailable&&{passAvailable:true as const}),
      ...((outcome==='expired'||outcome==='blocked')&&s.stage.dispatchedAt&&{newAttemptRequired:true as const}),
      ...(recoverable&&{failureAvailable:true as const}),
      ...(state.failure?.recovered&&{failureRecovered:true as const}),
      ...(verified&&{testsDigest:verified.receipt.testsDigest,expiresAt:verified.receipt.expiresAt})};
  }
  async function run(signal?:AbortSignal){
    requireCurrent(!busy);
    if(!allowed()||signal?.aborted)return {...unavailable};
    const s=snapshot();
    fresh(s);
    requireCurrent(!s.stage.dispatchedAt&&s.plans.every(p=>approvals.status(p.approvalId)==='ready'));
    if(s.successor){
      const f=failure(s);
      requireCurrent(f.runId===s.state.failure?.runId&&f.check===s.checkId);
    }
    const state=structuredClone(s.state);
    (state.successor??state.origin).dispatchedAt=Date.now();
    // Never infer a retry from an empty supervisor receipt after an
    // interruption. Recovery is readback and cleanup only.
    save(state,s.state);
    busy=true;running=true;
    try{
      const result=await runner.run(s.input,signal,s.successor);
      if(signal?.aborted)return cancel();
      const savedState=load();
      if(savedState?.cancelled)return cancellation(savedState);
      const latest=snapshot();
      requireCurrent(digest(latest.state)===digest(state)&&digest(latest.review)===digest(s.review));
      if(result.status==='verified'){
        const verified=admission(latest)?.receipt;
        requireCurrent(verified&&verified.testsDigest===result.testsDigest);
        return {...unavailable,status:'verified' as const,testsDigest:verified.testsDigest,expiresAt:verified.expiresAt};
      }
      if(result.status==='repair_required'||result.status==='review_required'){
        fresh(latest);
        const {check,runId}=failure(latest);
        requireCurrent(!s.successor&&(!suggestion||proposal?.current(proposal.pin)===true));
        const failurePin={check,runId,at:Date.now(),...(suggestion&&{proposed:digest(suggestion)})};
        save({...state,failure:failurePin},state);
        return {...unavailable,status:'review_required' as const,...(suggestion&&{proposal:suggestion})};
      }
      if(result.status==='needs_reconciliation'&&runner.status(s.input).repairReserved)
        return {...unavailable,status:result.status,proposalUncertain:true as const,reconciliationPending:true as const};
      return {...unavailable,status:result.status,...(result.coverageMismatch&&{coverageMismatch:true as const})};
    }catch{return {...unavailable,status:'needs_reconciliation' as const}}
    finally{busy=false;running=false;suggestion=undefined}
  }
  function cancel(){
    const state=load();
    requireCurrent(state);
    if(!state.cancelled)save({...state,cancelled:true},state);
    suggestion=undefined;
    return cancellation(state,true);
  }
  // Reconstruct pending work from both journals on every restart. Reading
  // cancelled status never grants, cancels or reconciles anything.
  function cancellation(state:State,revoke=false){
    // Revoke before consulting current delivery data. Interrupted cleanup
    // and unavailable views cannot make a cancelled approval useful again.
    let pending=false,proposalUncertain=false;
    for(const approvalId of [...state.origin.approvalIds,...(state.successor?.approvalIds??[])]){
      try{
        const status=approvals.status(approvalId);
        if(status!=='missing'&&status!=='cancelled'){
          if(revoke)approvals.cancel(approvalId);
          else pending=true;
        }
      }catch{pending=true}
    }
    if(state.origin.dispatchedAt){
      try{
        const s=history(state,true),base=runner.status(s.input);
        if(base.started&&!base.cancelled){
          if(revoke)runner.cancel(s.input);
          else pending=true;
        }
        proposalUncertain=base.repairReserved;
        const jobs=inspect(s,base);
        pending||=jobs.jobs.some(j=>j.receipt?.status==='needs_reconciliation');
      }catch{pending=true}
    }
    return {...unavailable,status:'cancelled' as const,reconciliationPending:pending||proposalUncertain,
      ...(proposalUncertain&&{proposalUncertain:true as const})};
  }
  async function reconcile(){
    requireCurrent(!busy);
    const state=load();
    requireCurrent(state);
    busy=true;
    try{
      // The cancellation marker and each grant revocation have separate
      // durable commits. Resume only outstanding revocations before looking
      // up a potentially unavailable delivery or inspecting spent jobs.
      if(state.cancelled){
        const stopped=cancellation(state,true);
        if(!state.origin.dispatchedAt||!stopped.reconciliationPending)
          return {...stopped,gateAllowed:allowed()};
      }
      const s=history(state,true);
      const report=()=>{
        try{return status()}catch{return unavailable}
      };
      const base=runner.status(s.input);
      if(base.started){
        requireCurrent(!base.repairBound||!!s.successor);
        if(state.cancelled&&!base.cancelled)runner.cancel(s.input);
        // History alone permits cleanup. A missing seal additionally
        // requires the exact live review and every spent grant, rechecked
        // after cleanup. Never seal the original in place of a successor.
        let pass:ReturnType<typeof interruptedPass>;
        if(!state.cancelled&&base.repairBound===!!s.successor){
          try{pass=interruptedPass(snapshot(state))}catch{/* Cleanup only. */}
        }
        const after=base.repairBound?await runner.reconcile(s.input,s.successor,s.checkId,pass):
          await runner.reconcile(s.input,undefined,undefined,pass);
        if(state.cancelled)return {...cancellation(state),gateAllowed:allowed()};
        const pending=after.jobs.some(j=>j.receipt?.status==='needs_reconciliation');
        if(after.repairReserved){
          return {...report(),proposalUncertain:true as const,reconciliationPending:true};
        }
        // No proposal may be replayed. A fully attested prefix with a
        // known failure can still be taken to an explicit manual review.
        if(!pending&&!state.failure&&state.origin.dispatchedAt){
          let current:Snapshot|undefined;
          try{current=snapshot(state)}catch{/* Spent history alone cannot authorize a repair. */}
          const known=current&&interruptedFailure(current);
          if(current&&known){
            runner.retainFailure(current.input,known.id);
            fresh(current);
            save({...state,failure:{at:Date.now(),runId:known.runId,check:known.check,recovered:true}},state);
          }
        }
        const result=report();
        return {...result,reconciliationPending:pending||'reconciliationPending' in result&&result.reconciliationPending};
      }
      return state.cancelled?{...cancellation(state),gateAllowed:allowed()}:{...report(),reconciliationPending:false};
    }catch(error){
      if(!state.cancelled)throw error;
      // A missing historical review or interrupted cleanup cannot clear
      // the stop decision or establish that all resources are gone.
      return {...cancellation(state),gateAllowed:false,reconciliationPending:true};
    }finally{busy=false}
  }
  function orderedView(s:Snapshot){
    const latest=view(s.stage.deliveryId),order=appliedPredecessors(latest);
    requireCurrent(latest.status==='reviewed'&&latest.proof?.current===true&&sourcePin(latest)===s.stage.source&&
      digest(order)===digest(s.order)&&(!order.length||appliedOrder?.(structuredClone(order))===true));
    return latest;
  }
  // Installation only. A later forge review must still prove the exact
  // selected delivery, grants and predecessor order on every use. No key,
  // publisher or destination is supplied here.
  function forge(testsDigest:string){
    requireCurrent(!busy&&allowed());
    const s=snapshot();
    const verification=runner.admission(s.input,s.successor,s.checkId,()=>{
      if(closed||busy||!allowed())return false;
      orderedView(s);
      return true;
    });
    const receipt=verification(s.review);
    requireCurrent(receipt&&receipt.testsDigest===testsDigest);
    forgeAdmissions.set(verification,digest([target,s.fixed,testsDigest]));
    return {verification,testsDigest,controls:structuredClone(s.fixed),checkout:structuredClone(target)};
  }
  function checkout(testsDigest:string,broker:Broker){
    requireCurrent(!busy&&allowed());
    const s=snapshot(),verified=admission(s);
    requireCurrent(verified&&verified.receipt.testsDigest===testsDigest);
    const provision=admittedCheckout({...broker,controls:s.fixed,scope,target,testsDigest,deliveryId:s.stage.deliveryId,
      currentView:()=>orderedView(s),verification:verified.proof});
    provision.current();
    return provision;
  }
  return {prepare,prepareRepair,approve,run,status,cancel,reconcile,checkout,forge,close(){
    requireCurrent(!busy);
    if(!closed){closed=true;approvals.close()}
  }};
}
