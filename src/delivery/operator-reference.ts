import {digest,fail,id,isRecord,type Data} from '../contracts.ts';
import type {ReviewedCandidate} from './node-verification.ts';
import {digestText} from './patch.ts';

// Recovery only. Prior attempts recorded the complete source commitment
// without an index into the delivery's append-only review history.
export type RetainedReview={revision:string;proofId:string}|{sourcePin:string};
export function operatorCandidate(view:Data):ReviewedCandidate{
  const {deliveryId,revision,proof,bundle}=view;
  if(!proof||!bundle)fail(409,'Review the current delivery, installation and verification approvals.','VERIFICATION_REQUIRED');
  return {deliveryId,revision,proofId:proof.proofId,reviewDigest:proof.reviewDigest,exact:bundle};
}
export function operatorSourcePin(view:Data){
  const candidate=operatorCandidate(view);
  const {current:_,...proof}=view.proof;
  return digest([candidate,proof]);
}

// Shared with the installation's live selection. A display reference by
// itself is never an authenticated selection or a source of approved input.
export function matchesOperatorReview(view:Data,actor:string,proofId:string){
  return view.status==='reviewed'&&view.proof?.proofId===proofId&&view.proof.current===true&&
    view.proof.reviewedBy===actor&&!view.evidenceBlock&&view.links?.requirementCurrent===true&&
    view.links.priorCurrent===true&&(!view.bundle?.designs||view.links.designCurrent===true);
}

export function operatorProofReady(view:Data,actor:string){
  const {proof,revision}=view;
  return isRecord(proof)&&matchesOperatorReview(view,actor,proof.proofId)&&view.schemaVersion===1&&
    view.actionMode==='local_review_only'&&view.verification==='supplied_snapshots_only'&&
    view.canPreviewReversal===true&&(!view.reversal||view.reversal.status==='expired')&&
    proof.type==='private_review'&&Array.isArray(proof.effects)&&!proof.effects.length&&
    Number.isSafeInteger(proof.reviewedAt)&&proof.reviewedAt>0&&proof.reviewedAt<=Date.now()&&
    proof.bundleDigest===view.bundle?.bundleDigest&&digestText(proof.assessmentDigest)&&
    Number(revision)>=2&&Number(revision)<=32&&proof.reviewedRevision===String(Number(revision)-1);
}

export function operatorEvidenceReady(view:Data){
  const {ci,release,plan,pr,critique,reviewedChecks}=view;
  return ['missing','reported_pass'].includes(ci?.status)&&['missing','reported_healthy'].includes(release?.status)&&
    isRecord(plan)&&isRecord(pr)&&isRecord(critique)&&Array.isArray(critique.openQuestions)&&!critique.openQuestions.length&&
    (reviewedChecks===undefined||reviewedChecks?.version===1&&Number.isSafeInteger(reviewedChecks.expiresAt)&&
      reviewedChecks.expiresAt>Date.now()&&['reported_comparison_for_review','reported_repair_for_review'].includes(reviewedChecks.status));
}

// Only use an authenticated, private delivery.get projection. The operator
// independently binds the current checkout and revalidates all evidence.
export function operatorReference(ctx:Data,view:Data){
  const {projectId,workItemId,taskId,sessionId,profileId,taskRevision}=ctx;
  const {deliveryId,revision,bundle,proof,sourceChecks}=view;
  if(ctx.target!=='checkout'||!operatorProofReady(view,ctx.principalId)||!operatorEvidenceReady(view)||
     !bundle||bundle.snapshotRoot!==undefined||bundle.checkoutComparisonAllowed===false||bundle.taskRevision!==taskRevision||
     !Array.isArray(sourceChecks)||!sourceChecks.length||sourceChecks.length!==bundle.files?.length||
     sourceChecks.some(c=>!Array.isArray(c?.issues)||c.issues.length)||
     ![revision,taskRevision].every(v=>typeof v==='string'&&/^[1-9][0-9]{0,17}$/.test(v)))return;
  return {profileId:id(profileId),scope:{projectId:id(projectId),workItemId:id(workItemId),taskId:id(taskId),
      sessionId:id(sessionId),deliveryId:id(deliveryId)},
    review:{proofId:id(proof.proofId),expectedTaskRevision:taskRevision,expectedRevision:revision}};
}
