// Private installation API. This translates an authenticated delivery.get
// result into a proposed verification. It never reads a checkout, launches
// work, approves tests or turns a private review into application consent.
import {digest,id,isRecord,type Data} from '../contracts.ts';
import type {NodeJob} from '../isolation/supervisor.ts';
import {snapshotEvidenceId,snapshotRoute} from '../snapshot-evidence.ts';
import {checkSource} from '../source-checks.ts';
import {isAdmission,verificationReview,type AdmittedVerification,type ReviewedCandidate,
  type VerificationInput,type VerificationReview} from './node-verification.ts';
import {portablePatch} from './portable.ts';
import {operatorProofReady,operatorEvidenceReady} from './operator-reference.ts';
import type {PriorReview} from './continuity.ts';
import {candidateBasis,requireBroker,type ApprovedCheckout,type CheckoutTarget} from './broker/plan.ts';
import type {Provision} from './broker/journal.ts';
import {requireCheckoutPackage} from '../isolation/review-build.ts';
export type {CheckoutTarget} from './broker/plan.ts';

const hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export type VerificationControls=Omit<VerificationInput,'scope'|'candidate'>&{
  repair?:{original:ReviewedCandidate;checkId:NodeJob['checkId']};
};
export type AppliedOrder=Pick<PriorReview,'deliveryId'|'repository'|'revision'|'proofId'>[];
// Both initial application and a later, separately permitted finish use
// the proof-bearing order returned by the authenticated delivery reader.
// The ID list in the patch alone cannot identify a reviewed predecessor.
export function appliedPredecessors(view:Data):AppliedOrder{
  const order:AppliedOrder=view.links?.order??[];
  requireBroker(Array.isArray(order)&&order.length<=7);
  const after=view.bundle?.after,last=order.at(-1);
  requireBroker(!after?!order.length:
    view.links?.priorCurrent===true&&last&&last.deliveryId===after.deliveryId&&last.proofId===after.proofId&&
    last.repository===after.repository&&last.revision===after.revision&&
    digest(order.map(r=>id(r.deliveryId)))===digest(after.order)&&new Set(order.map(r=>r.deliveryId)).size===order.length);
  return order.map(({deliveryId,repository,revision,proofId})=>{
    requireBroker(typeof repository==='string'&&!!repository&&typeof revision==='string'&&/^[1-9]\d{0,17}$/.test(revision));
    return {deliveryId,repository,revision,proofId:id(proofId)};
  });
}
export function checkoutCandidate(scope:readonly string[],input:unknown,target:CheckoutTarget){
  const view=structuredClone(input);
  requireBroker(isRecord(view)&&scope.length===5&&scope.every(key=>!!id(key))&&operatorProofReady(view,scope[4]));
  const {proof,revision,plan,pr,critique,ci,release,sourceChecks,reviewedChecks}=view;
  const deliveryId=id(view.deliveryId),proofId=id(proof.proofId);
  const basis=candidateBasis({version:1,scope,target,deliveryId,revision,proofId,reviewDigest:proof.reviewDigest,exact:view.bundle});
  const {exact}=basis;
  const patch=portablePatch(exact,basis.scope,deliveryId,revision,proofId,'forward');
  const [project,work,task,session,principal]=basis.scope;
  const grantId=['snapshot',project,principal,work,task].join(':');
  const checks=exact.files.map(file=>{
    const {fileId,name,before,after,revision,draftRevision}=file;
    const source=(file as Data).source;
    const baseDigest=digest([fileId,Number(revision),before]);
    requireBroker(isRecord(source)&&source.routeId===snapshotRoute&&source.revision===revision&&
      source.grantId===grantId&&typeof source.grantRevision==='string'&&
      source.grantRevision.split(':')[0]===basis.target.checkoutGeneration&&
      /^(?:0|[1-9]\d{0,18}):(?:0|[1-9]\d{0,18})$/.test(source.grantRevision)&&
      source.evidenceId===snapshotEvidenceId({fileId,baseDigest,draftRevision},session));
    return {fileId,name,...checkSource(name,before,after)};
  });
  // Only delivery.get can recheck retained citations and the journal.
  // A successful supplied comparison never substitutes for admission.
  requireBroker(digest(checks)===digest(sourceChecks)&&checks.every(c=>!c.issues.length)&&operatorEvidenceReady(view));
  if(reviewedChecks===undefined){
    const assessment=digest({current:true,sourceChecks,ci,release});
    const authored={findings:critique.findings,openQuestions:critique.openQuestions};
    requireBroker(proof.assessmentDigest===assessment&&proof.reviewDigest===digest(['delivery.review.v1',basis.scope,
      deliveryId,proof.reviewedRevision,exact.bundleDigest,exact.taskRevision,plan,authored,pr,assessment,
      ...(view.repair?[view.repair]:[])]));
  }
  const candidate:ReviewedCandidate={deliveryId,revision,proofId,reviewDigest:basis.reviewDigest,exact};
  return {version:1 as const,scope:basis.scope,target:basis.target,candidate,patchSha256:patch.sha256,
    reviewedAt:proof.reviewedAt as number,executionAllowed:false as const,applicationAllowed:false as const};
}
export function checkoutVerification(scope:readonly string[],view:unknown,target:CheckoutTarget,controls:VerificationControls){
  const prepared=checkoutCandidate(scope,view,target);
  const {repair,...fixed}=structuredClone(controls);
  const input={...fixed,scope:prepared.scope,candidate:repair?.original??prepared.candidate};
  const review=verificationReview(input,repair?prepared.candidate:undefined,repair?.checkId);
  requireBroker(review.patchSha256===prepared.patchSha256&&review.deliveryId===prepared.candidate.deliveryId&&
    review.revision===prepared.candidate.revision&&review.proofId===prepared.candidate.proofId&&
    review.reviewDigest===prepared.candidate.reviewDigest&&review.bundleDigest===prepared.candidate.exact.bundleDigest&&
    (repair!==undefined||review.preparedAt>=prepared.reviewedAt));
  return {...prepared,review};
}

export type OperatorOptions=Omit<Provision,'current'|'boundary'>&{
  boundary:'exclusive-disposable-linux';scope:readonly string[];deliveryId:string;testsDigest:string;
  target:CheckoutTarget;controls:VerificationControls;
  currentView:()=>Data|undefined;
  verification:(review:VerificationReview)=>AdmittedVerification|undefined;
};
const admitted=new WeakSet<Provision>();
export function isOperatorProvision(options:Provision){return admitted.has(options)}
export function admittedCheckout(options:OperatorOptions):Provision{
  const {version,boundary,root,journalPath,journalId,approvalKey,exclusive,currentView,verification,testsDigest,deliveryId}=options;
  const receiptStore=options.receiptStore&&Object.freeze({...options.receiptStore});
  requireBroker(version===1&&boundary==='exclusive-disposable-linux'&&hash(testsDigest)&&id(deliveryId)&&isAdmission(verification));
  const scope=structuredClone(options.scope),target=structuredClone(options.target),controls=structuredClone(options.controls);
  function current():ApprovedCheckout{
    requireBroker(exclusive()===true);
    const prepared=checkoutVerification(scope,currentView(),target,controls);
    const {review,candidate,patchSha256}=prepared;
    requireBroker(deliveryId===candidate.deliveryId&&isAdmission(verification));
    const receipt=verification(structuredClone(review));
    requireBroker(receipt&&receipt.version===1&&receipt.status==='verified'&&receipt.evidence==='admitted'&&
      digest(receipt.review)===digest(review)&&receipt.patchSha256===patchSha256&&receipt.testsDigest===testsDigest&&
      Number.isSafeInteger(receipt.expiresAt)&&receipt.expiresAt>Date.now()&&exclusive()===true);
    return {version,scope:prepared.scope,target:prepared.target,...candidate,testsDigest,
      admission:{policyDigest:digest(review.policy),packetDigest:review.packetDigest,expiresAt:receipt.expiresAt,
        nativeDigest:requireCheckoutPackage()}};
  }
  const provision=Object.freeze({version,boundary,root,journalPath,journalId,approvalKey,exclusive,current,receiptStore});
  admitted.add(provision);
  return provision;
}
