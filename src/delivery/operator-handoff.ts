// Trusted installation embedding only. Select a current review explicitly.
// Restart with the same private controls and a fresh dispatcher selection.
// No project bytes or credentials are retained here between invocations.
import {realpathSync} from 'node:fs';
import {dirname,normalize} from 'node:path';
import {digest,only,stale,type Data} from '../contracts.ts';
import {isOperatorDelivery,isOperatorRecovery,type newWorkspace} from '../rpc.ts';
import {verificationService,type VerificationServiceOptions} from './verification-service.ts';
import type {RetainedReview} from './operator-reference.ts';
import type {ReceiptStore} from './broker/receipt-witness.ts';

type Dispatcher=ReturnType<typeof newWorkspace>;
type Selection=ReturnType<Dispatcher['bindOperatorDelivery']>;
type Recovery=ReturnType<Dispatcher['bindOperatorRecovery']>;
type Service=ReturnType<typeof verificationService>;
export type OperatorHandoffOptions=Omit<VerificationServiceOptions,'scope'|'deliveryId'|'currentView'>&{
  version:1;
  // The first selection is the original. A repair replaces the selection
  // and adds a second recovery handle. Cleanup can omit the selection.
  recoveryScope:Recovery;successorRecovery?:Recovery;selection?:Selection;
};

function requireMatch(condition:unknown):asserts condition{if(!condition)stale()}

// Suitable for a private status display. Keep independent test identities,
// installation approvals and local paths in operator review only.
function summary(data:ReturnType<Service['status']>|Awaited<ReturnType<Service['reconcile']>>){
  const detail='review' in data?data:undefined;
  const review=detail?.review;
  return {version:1 as const,status:data.status,
    ...('gateAllowed' in data&&{gateAllowed:data.gateAllowed}),
    ...('reconciliationPending' in data&&{reconciliationPending:data.reconciliationPending}),
    ...('proposalUncertain' in data&&data.proposalUncertain&&{proposalUncertain:true}),
    ...('coverageMismatch' in data&&data.coverageMismatch&&{coverageMismatch:true}),
    ...('failureAvailable' in data&&data.failureAvailable&&{failureAvailable:true}),
    ...('failureRecovered' in data&&data.failureRecovered&&{failureRecovered:true}),
    ...('passAvailable' in data&&data.passAvailable&&{passAvailable:true}),
    ...('newAttemptRequired' in data&&data.newAttemptRequired&&{newAttemptRequired:true}),
    ...(detail&&review&&{deliveryId:review.deliveryId,revision:review.revision,proofId:review.proofId,
      reviewDigest:review.reviewDigest,patchSha256:review.patchSha256,packetDigest:review.packetDigest,
      jobs:detail.jobs,
      ...(detail.status==='verified'&&{testsDigest:detail.testsDigest,expiresAt:detail.expiresAt})}),
    retryAllowed:false as const,executionAllowed:false as const,applicationAllowed:false as const};
}

export function operatorHandoff(options:OperatorHandoffOptions){
  only(options,'version selection recoveryScope successorRecovery db installation target controls current appliedOrder proposal');
  const {version,selection,recoveryScope,successorRecovery,db,current,appliedOrder,proposal}=options;
  requireMatch(version===1&&isOperatorRecovery(recoveryScope)&&
    (successorRecovery===undefined||isOperatorRecovery(successorRecovery))&&
    (selection===undefined||isOperatorDelivery(selection)));
  const initial=recoveryScope(),{scope,authority,checkoutRoot,deliveryId}=initial;
  const active=successorRecovery??recoveryScope,selected=active();
  const target=structuredClone(options.target),installation={...options.installation};
  function match(record:ReturnType<Recovery>,key:string){
    requireMatch(record.deliveryId===key&&record.authority===authority&&digest(record.scope)===digest(scope)&&
      record.checkoutRoot===checkoutRoot&&record.checkoutIdentity===target.rootIdentity&&
      record.gitIdentity===target.gitIdentity&&record.checkoutGeneration===target.checkoutGeneration);
  }
  function authorized(){
    match(recoveryScope(),deliveryId);
    if(successorRecovery)match(successorRecovery(),selected.deliveryId);
  }
  function live(){
    authorized();
    requireMatch(selection&&selection.deliveryId===selected.deliveryId&&selection.authority===authority&&
      digest(selection.scope)===digest(scope)&&selection.checkoutIdentity===target.rootIdentity&&
      selection.gitIdentity===target.gitIdentity&&selection.checkoutGeneration===target.checkoutGeneration);
    return selection;
  }
  authorized();
  requireMatch(!successorRecovery||selected.deliveryId!==deliveryId);
  if(selection)live().currentView();
  // No operator journal in the selected checkout. The approval store
  // separately checks private ownership, modes and independent volumes.
  function outside(path:string){
    return path.startsWith('/')&&normalize(path)===path&&path!==checkoutRoot&&!path.startsWith(checkoutRoot+'/');
  }
  const location=db.location();
  requireMatch(location&&outside(location)&&realpathSync(location)===location&&
    outside(installation.journalPath)&&outside(installation.witnessPath));
  function currentView(key:string,retained?:RetainedReview):Data{
    authorized();
    const source=key===deliveryId?recoveryScope:key===selected.deliveryId?successorRecovery:undefined;
    requireMatch(source);
    if(!retained&&selection&&key===selected.deliveryId){
      try{return live().currentView()}catch{/* A stale review can still identify a spent attempt. */}
    }
    // The service compares this exact proof and bundle with the stored
    // source commitment. Neither checkoutCandidate nor current accepts it.
    const prior=source.priorReview(retained);
    requireMatch(prior.deliveryId===key&&prior.proof.current===false);
    authorized();
    return prior;
  }
  const service=verificationService({db,installation,scope,target,deliveryId,controls:options.controls,
    currentView,appliedOrder,proposal,current(review){
      if(!selection||review.deliveryId!==selected.deliveryId||current(review)!==true)return false;
      const view=live().currentView();
      return view.revision===review.revision&&view.proof?.proofId===review.proofId&&
        view.proof.reviewDigest===review.reviewDigest&&view.bundle?.bundleDigest===review.bundleDigest;
    }});
  function checkout(testsDigest:string,broker:Parameters<Service['checkout']>[1]&{receiptStore:ReceiptStore}){
    live();
    const fixed={...broker};
    requireMatch(fixed.root===checkoutRoot&&outside(fixed.journalPath)&&fixed.receiptStore&&
      fixed.receiptStore.directory===dirname(installation.witnessPath)&&
      ![location,installation.journalPath,installation.witnessPath].includes(fixed.journalPath));
    const provision=service.checkout(testsDigest,fixed),original=provision.current();
    requireMatch(original?.deliveryId===selected.deliveryId&&original.testsDigest===testsDigest);
    authorized();
    // Provisioning the private journal, saving its genesis and approving
    // an exchange remain separate, deliberate operator decisions.
    return {provision,original};
  }
  return {
    prepare(expiresAt?:number){
      requireMatch(!successorRecovery);
      live();
      return service.prepare(expiresAt);
    },
    prepareRepair(expiresAt?:number){
      requireMatch(successorRecovery);
      return service.prepareRepair(live().deliveryId,expiresAt);
    },
    approve(input:Parameters<Service['approve']>[0]){live();return service.approve(input)},
    async run(signal?:AbortSignal){
      live();
      const result=await service.run(signal);
      authorized();
      if('proposal' in result&&result.proposal)live().currentView();
      return result;
    },
    status(){authorized();return summary(service.status())},
    cancel(){authorized();return service.cancel()},
    async reconcile(){
      authorized();
      const result=await service.reconcile();
      authorized();
      return summary(result);
    },
    // The following contain private operator-only controls and must never
    // be sent to the project, a model, a provider or the display client.
    forge(testsDigest:string){return {selection:live(),...service.forge(testsDigest)}},
    checkout,close:service.close
  };
}
