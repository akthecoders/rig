// In-memory operator selection only. A snapshot or a supplied test report
// cannot instantiate the verification reader. Neither independent tests
// nor private delivery files are part of the gateway publication.
import {digest,id,revisionText,type Data} from '../contracts.ts';
import {isOperatorDelivery} from '../rpc.ts';
import {checkoutVerification,type CheckoutTarget,type VerificationControls} from '../delivery/checkout-operator.ts';
import {isAdmission,type AdmittedVerification,type VerificationReview} from '../delivery/node-verification.ts';
import {isForgeAdmission} from '../delivery/verification-service.ts';
import {forgeBasis,forgeOwner,hex,instant,requireForge,type ForgeBasis,type ForgeTarget} from './basis.ts';
import type {Inputs,RecoveryScope} from './client.ts';

export type OperatorDeliverySelection=RecoveryScope&{
  checkoutGeneration:string;checkoutIdentity:string;gitIdentity:string;
  currentView:()=>Data|undefined;
  recoveryScope:()=>RecoveryScope;
};
export type VerificationSelection={
  selection:OperatorDeliverySelection;target:ForgeTarget;requiredChecks:string[];checkout:CheckoutTarget;
  controls:VerificationControls;testsDigest:string;
  verification:(review:VerificationReview)=>AdmittedVerification|undefined;
};

export function verifiedInputs(options:VerificationSelection):Pick<Inputs,'basis'|'recoveryScope'>{
  const {selection,verification,testsDigest}=options;
  requireForge(isOperatorDelivery(selection));
  const {authority,deliveryId,checkoutIdentity,gitIdentity,checkoutGeneration,currentView,recoveryScope}=selection;
  const scope=[...selection.scope],owner=forgeOwner(scope,deliveryId,authority);
  const checkout=structuredClone(options.checkout),target=structuredClone(options.target);
  const controls=structuredClone(options.controls),checks=structuredClone(options.requiredChecks);
  requireForge(isAdmission(verification)&&hex(testsDigest)&&isForgeAdmission(verification,checkout,controls,testsDigest)&&id(scope[4])&&
    typeof currentView==='function'&&typeof recoveryScope==='function'&&
    checkout.checkoutGeneration===revisionText(checkoutGeneration)&&checkout.rootIdentity===checkoutIdentity&&
    checkout.gitIdentity===gitIdentity&&checkout.repository===target.repository&&
    checkout.branch===target.base&&checkout.commit===target.baseCommit);

  function authorized(){
    const current=recoveryScope();
    requireForge(isOperatorDelivery(selection)&&forgeOwner(current.scope,current.deliveryId,current.authority)===owner);
    return {scope:[...scope],deliveryId,authority};
  }
  function basis():ForgeBasis{
    authorized();
    const view=currentView();
    requireForge(view&&view.deliveryId===deliveryId&&isAdmission(verification)&&
      isForgeAdmission(verification,checkout,controls,testsDigest));
    const {review,patchSha256}=checkoutVerification(scope,view,checkout,controls);
    const receipt=verification(structuredClone(review));
    requireForge(receipt&&receipt.version===1&&receipt.status==='verified'&&receipt.evidence==='admitted'&&
      receipt.testsDigest===testsDigest&&receipt.patchSha256===patchSha256&&
      digest(receipt.review)===digest(review)&&instant(receipt.expiresAt)&&receipt.expiresAt>Date.now());
    const result=forgeBasis(scope,authority,view,target,checks);
    authorized();
    requireForge(receipt.expiresAt>Date.now());
    return {...result,verification:{expiresAt:receipt.expiresAt,
      digest:digest(['rig.forge-verification.v1',owner,checkout,receipt])}};
  }
  // Do not open a publishing client on an expired or superseded selection.
  // Historical receipt lookup has its own read-only entry point.
  basis();
  return {basis,recoveryScope:authorized};
}
