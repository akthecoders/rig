// Independent checkout recovery authority. No worker lease is refreshed.
// A future installation pins this key separately from both the verification
// installation and the checkout review key. No runtime key enrolment.
import {createPublicKey,randomUUID,verify} from 'node:crypto';
import {canonical,digest,id,only} from '../../contracts.ts';
import {requireCheckoutPackage} from '../../isolation/review-build.ts';
import type {newWorkspace} from '../../rpc.ts';
import {appliedPredecessors,checkoutCandidate,type AppliedOrder} from '../checkout-operator.ts';
import {approved,binding,requireBroker,type ApprovedCheckout} from './plan.ts';
import type {JournalIdentity,Provision} from './journal.ts';
import {isQualification} from './qualification.ts';
import {receiptPosition,type ReceiptStore} from './receipt-witness.ts';

type Dispatcher=ReturnType<typeof newWorkspace>;
type Scope=ReturnType<Dispatcher['bindOperatorRecovery']>;
type Selection=ReturnType<Dispatcher['bindOperatorDelivery']>;
type Root=Readonly<{project:string;spki:string}>;
const roots:readonly Root[]=Object.freeze([]);
type Action='reverse'|'finish'|'cleanup'|'inspect';
export type RecoveryInput={version:1;expectedStamp:string;genesis:string}&(
  {qualification:Provision}|
  {root:string;journalPath:string;journalId:string;approvalKey:Provision['approvalKey'];
   original:ApprovedCheckout;recoveryScope:Scope;exclusive:()=>boolean;receiptStore:ReceiptStore;
   current:(permitDigest:string)=>boolean;selection?:Selection;appliedOrder?:(order:AppliedOrder)=>boolean});
const hash=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
function subject(config:JournalIdentity,value:ApprovedCheckout,genesis:string,expectedStamp:string,authority:string,action:Action,
  witnessDigest?:string){
  requireBroker(hash(genesis)&&hash(expectedStamp)&&hash(authority)&&['reverse','finish','cleanup','inspect'].includes(action));
  requireBroker(witnessDigest===undefined||hash(witnessDigest));
  return {version:1 as const,purpose:config.boundary==='exclusive-qualification-linux'?
    'rig.qualification-recovery.v1' as const:'rig.checkout-recovery.v1' as const,
    journalId:config.journalId,genesis,expectedStamp,authority,subject:binding(value),action,
    ...(witnessDigest&&{witnessDigest})};
}
export type RecoveryPermit=ReturnType<typeof subject>&{requestId:string;issuedAt:number;expiresAt:number};
export type RecoveryAuthorization={permit:RecoveryPermit;signature:string};
export type RecoveryRequest=RecoveryInput&{permit:RecoveryPermit;signature:Buffer};

export function recoveryKey(config:JournalIdentity,value:ApprovedCheckout,action:Action|'journal',issuedAt:number){
  if(config.boundary==='exclusive-disposable-linux'){
    const root=roots.find(r=>r.project===value.scope[0]);
    requireBroker(root&&value.admission&&(action==='cleanup'||issuedAt>=value.admission.expiresAt));
    const key=createPublicKey({format:'der',type:'spki',key:Buffer.from(root.spki,'base64')});
    requireBroker(key.asymmetricKeyType==='ed25519'&&!key.equals(config.approvalKey));
    return key;
  }
  requireBroker(config.boundary==='exclusive-qualification-linux'&&!value.admission);
  return config.approvalKey;
}

// Also used when replaying an older recovery review. The witnessed journal
// head and original journal identity must be the signed predecessor.
export function verifyRecovery(config:JournalIdentity,value:ApprovedCheckout,genesis:string,stamp:string,
  action:Action,authorization:RecoveryAuthorization){
  only(authorization,'permit signature');
  const {permit,signature}=authorization,{authority,issuedAt,expiresAt,requestId}=permit;
  const expected={...subject(config,value,genesis,stamp,authority,action,permit.witnessDigest),issuedAt,expiresAt,requestId};
  requireBroker(canonical(expected)===canonical(permit)&&id(requestId)&&Number.isSafeInteger(issuedAt)&&issuedAt>0&&
    Number.isSafeInteger(expiresAt)&&expiresAt===issuedAt+60000&&typeof signature==='string'&&/^[A-Za-z0-9+/]{86}==$/.test(signature));
  const key=recoveryKey(config,value,action,issuedAt);
  const bytes=Buffer.from(signature,'base64');
  requireBroker(bytes.toString('base64')===signature&&verify(null,Buffer.from(canonical(expected)),key,bytes));
}

export async function recoveryAccess(input:RecoveryInput,action:Action|'journal'){
  const {version,genesis,expectedStamp}=input;
  requireBroker(version===1&&hash(genesis)&&hash(expectedStamp));
  if('qualification' in input){
    only(input,'version genesis expectedStamp qualification');
    const config=input.qualification;
    requireBroker(isQualification(config)&&config.exclusive()===true);
    const value=approved(structuredClone(config.current()));
    const authority=digest(['rig.qualification-recovery.v1',genesis]);
    return {config,value,authority,
      current:(_pin:string)=>config.exclusive()===true&&binding(approved(structuredClone(config.current())))===binding(value)};
  }
  only(input,'version genesis expectedStamp root journalPath journalId approvalKey original recoveryScope exclusive current selection appliedOrder receiptStore');
  const {root,journalPath,journalId,approvalKey,recoveryScope,exclusive,current,selection,appliedOrder}=input;
  const value=approved(structuredClone(input.original));
  requireBroker(input.receiptStore&&roots.some(r=>r.project===value.scope[0])&&value.admission&&value.admission.nativeDigest===requireCheckoutPackage()&&
    (action==='cleanup'||Date.now()>=value.admission.expiresAt)&&exclusive()===true);
  const {isOperatorDelivery,isOperatorRecovery}=await import('../../rpc.ts');
  requireBroker(isOperatorRecovery(recoveryScope));
  const {authority}=recoveryScope();
  function authorized(){
    requireBroker(value.admission?.nativeDigest===requireCheckoutPackage());
    // An amended PR description can supersede a spent review. Recover
    // the exact witnessed predecessor for rollback or inspection only.
    // Finishing forward still requires the latest, live delivery below.
    const live=recoveryScope(),prior=recoveryScope.priorReview(action==='finish'?undefined:
      {revision:value.revision,proofId:value.proofId});
    requireBroker(exclusive()===true&&hash(authority)&&live.authority===authority&&live.checkoutRoot===root&&
      live.deliveryId===value.deliveryId&&digest(live.scope)===digest(value.scope)&&
      live.checkoutGeneration===value.target.checkoutGeneration&&live.checkoutIdentity===value.target.rootIdentity&&
      live.gitIdentity===value.target.gitIdentity&&
      prior.deliveryId===value.deliveryId&&prior.revision===value.revision&&prior.proof.proofId===value.proofId&&
      prior.proof.reviewDigest===value.reviewDigest&&digest(prior.bundle)===digest(value.exact));
    if(action==='finish'){
      requireBroker(selection&&isOperatorDelivery(selection)&&selection.authority===authority);
      const view=selection.currentView();
      const prepared=checkoutCandidate(value.scope,view,value.target);
      const order=appliedPredecessors(view);
      requireBroker(prepared.candidate.deliveryId===value.deliveryId&&prepared.candidate.proofId===value.proofId&&
        prepared.candidate.reviewDigest===value.reviewDigest&&digest(prepared.candidate.exact)===digest(value.exact)&&
        (!order.length||appliedOrder?.(order)===true));
    }
  }
  authorized();
  const config:Provision=Object.freeze({version,boundary:'exclusive-disposable-linux',root,journalPath,journalId,
    approvalKey,exclusive,receiptStore:Object.freeze({...input.receiptStore}),current(){authorized();return structuredClone(value)}});
  return {config,value,authority,
    current:(pin:string)=>{authorized();return current(pin)===true}};
}

async function check(input:RecoveryInput,action:Action){
  const {inspectCheckoutHistory}=await import('./history.ts');
  const {config,value,authority,current}=await recoveryAccess(input,action);
  const {version,expectedStamp,genesis}=input;
  const {root,journalPath,journalId,approvalKey,receiptStore}=config;
  const position=receiptStore&&receiptPosition(config,genesis),pin=position?.read().witnessDigest;
  const history=await inspectCheckoutHistory('qualification' in input?{version,qualification:config,expectedStamp,genesis}:
    {version,expectedStamp,genesis,root,journalPath,journalId,approvalKey,receiptStore,recoveryScope:input.recoveryScope,original:value});
  requireBroker(history.sequence>0&&(action!=='cleanup'||history.staged)&&config.exclusive()===true&&
    binding(approved(structuredClone(config.current())))===binding(value));
  position?.match(history,pin);
  return {config,value,subject:subject(config,value,genesis,expectedStamp,authority,action,pin),current};
}

export async function checkoutRecoveryPermit(input:RecoveryInput,action:Action){
  const checked=await check(input,action);
  const issuedAt=Date.now();
  return {...checked.subject,requestId:randomUUID(),issuedAt,expiresAt:issuedAt+60000};
}

export async function authorizeRecovery(request:RecoveryRequest){
  const {permit:raw,signature,...input}=request;
  const permit=structuredClone(raw);
  requireBroker(Buffer.isBuffer(signature)&&signature.length===64);
  const authorization={permit,signature:signature.toString('base64')};
  const {config,value,subject:fixed,current}=await check(input,permit.action);
  const {issuedAt,expiresAt,requestId,...pinned}=permit;
  requireBroker(digest(fixed)===digest(pinned));
  verifyRecovery(config,value,fixed.genesis,fixed.expectedStamp,permit.action,authorization);
  const pin=digest(permit),deadline=performance.now()+expiresAt-Date.now();
  let withdrawn=false;
  function guard(){
    try{
      requireBroker(!withdrawn&&Date.now()>=issuedAt&&Date.now()<expiresAt&&performance.now()<deadline&&current(pin)&&
        Date.now()>=issuedAt&&Date.now()<expiresAt&&performance.now()<deadline);
    }catch{withdrawn=true;requireBroker(false)}
  }
  guard();
  return {config,authorization,guard};
}
