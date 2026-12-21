// Operator-side entry only. This is not registered on Rig's daemon, agent,
// voice or tool surfaces. There is no host fallback or command runner.
import {KeyObject,randomUUID} from 'node:crypto';
import {isMainThread} from 'node:worker_threads';
import {canonical,digest,id} from '../contracts.ts';
import {cleanupProposal,journal,proposal,type CheckoutPacket,type CleanupPacket,type Provision} from './broker/journal.ts';
import {authorizeRecovery,type RecoveryRequest} from './broker/recovery.ts';
import {pinVolume} from './broker/observation.ts';
import {approved,binding,blocked,reconcileCheckout,requireBroker,type CheckoutAction} from './broker/plan.ts';
import {portablePatch} from './portable.ts';
import {isOperatorProvision} from './checkout-operator.ts';
import {isQualification} from './broker/qualification.ts';

export {classifyCheckout,matchesExchange,planCheckout,reconcileCheckout,
  type ApprovedCheckout,type CheckoutObservation,type CheckoutPlan,type CheckoutAction,
  type CheckoutProof,type CheckoutCheckpoint} from './broker/plan.ts';
export type {CheckoutPacket,Provision as CheckoutProvision} from './broker/journal.ts';
export {inspectCheckoutHistory,inspectCheckoutPosition,inspectCheckoutProvision,type CheckoutHistoryInput} from './broker/history.ts';
export {checkoutRecoveryPermit,type RecoveryInput,type RecoveryPermit,type RecoveryRequest} from './broker/recovery.ts';
export type {CleanupPacket} from './broker/journal.ts';

type Recovery=Awaited<ReturnType<typeof authorizeRecovery>>;
const recoveries=new WeakSet<Provision>();
export function isRecoveryProvision(config:Provision){return recoveries.has(config)}

function connect(options?:Provision,create=false,recovery?:Recovery){
  try{
    requireBroker(isMainThread&&process.platform==='linux'&&process.geteuid?.()&&options?.version===1&&
      (recovery?!create&&options===recovery.config:isOperatorProvision(options)||isQualification(options)));
    recovery?.guard();
    const config=options,{approvalKey,current,exclusive}=config;
    const evidence=isQualification(config)?'qualification' as const:'admitted' as const;
    requireBroker(approvalKey instanceof KeyObject&&approvalKey.type==='public'&&approvalKey.asymmetricKeyType==='ed25519'&&
      config.root.isWellFormed()&&config.root.startsWith('/')&&config.root!=='/'&&!/[\p{Cc}\p{Cf}]/u.test(config.root)&&
      id(config.journalId)&&exclusive()===true);
    // Never keep a mutable reference to an operator's current delivery.
    const value=approved(structuredClone(current()));
    requireBroker(evidence==='qualification'?value.admission===undefined:!!value.admission);
    const subject=binding(value);
    requireBroker(!recovery||recovery.authorization.permit.subject===subject);
    portablePatch(value.exact,value.scope,value.deliveryId,value.revision,value.proofId,'forward');
    function authorized(){
      if(recovery)return recovery.guard();
      requireBroker(exclusive()===true&&binding(approved(structuredClone(current())))===subject);
    }
    authorized();
    if(recovery)recoveries.add(config);
    let volume:ReturnType<typeof pinVolume>;
    try{volume=pinVolume(config,value)}finally{recoveries.delete(config)}
    try{
      authorized();
      if(create)requireBroker(reconcileCheckout(value,volume.observe()).actions.includes('apply'));
      authorized();
      const ledger=journal(config,value,create);
      try{
        const cursor=ledger.current(),permit=recovery?.authorization.permit;
        requireBroker(!permit||cursor.genesis===permit.genesis&&cursor.stamp===permit.expectedStamp&&
          ledger.positionPin()===permit.witnessDigest);
        authorized();
      }catch(error){ledger.close();throw error}
      return {value,config,authorized,volume,ledger,evidence,close(){
        try{ledger.close()}finally{volume.close()}
      }};
    }catch(error){volume.close();throw error}
  }catch{return blocked()}
}

// Separate provisioning, never implicit on start or after loss of a receipt.
export function provisionCheckoutJournal(options:Provision){
  const session=connect(options,true);
  try{return {journalId:session.config.journalId,genesis:session.ledger.current().stamp,evidence:session.evidence}}
  finally{session.close()}
}

export function openCheckoutBroker(options?:Provision){
  return broker(connect(options));
}

export async function openCheckoutRecovery(request:RecoveryRequest){
  try{
    const recovery=await authorizeRecovery(request);
    return broker(connect(recovery.config,false,recovery),recovery);
  }catch{return blocked()}
}

function broker(session:ReturnType<typeof connect>,recovery?:Recovery){
  const {value,config,authorized,volume,ledger,close,evidence}=session;
  const authorization=recovery?.authorization,permit=authorization?.permit;
  let active=true,busy=false;
  let pending:{packet:CheckoutPacket|CleanupPacket;started:bigint}|undefined;
  function once<T>(fn:()=>T){
    requireBroker(active&&!busy);
    busy=true;
    try{return fn()}catch{return blocked()}finally{busy=false}
  }
  function reconcile(){
    return once(()=>{
      pending=undefined;
      authorized();
      try{
        if(permit?.action==='cleanup'&&ledger.current().stamp===permit.expectedStamp){
          const {observed}=inspectOrphan(),{stamp,requestId,last}=ledger.current();
          const result=reconcileCheckout(value,observed,last);
          return {...result,actions:[] as CheckoutAction[],canReviewCleanup:true,
            stamp,requestId,action:last?.action,evidence};
        }
        const observed=volume.observe(),{stamp,requestId,last}=ledger.current();
        const result=reconcileCheckout(value,observed,last);
        authorized();
        const actions=result.actions.filter(a=>!permit||stamp===permit.expectedStamp&&a===permit.action);
        return {...result,actions,stamp,requestId,action:last?.action,evidence};
      }catch{
        authorized();
        return {state:'unavailable' as const,actions:[] as CheckoutAction[],manual:true,interrupted:undefined,
          stamp:undefined,requestId:undefined,action:undefined,evidence};
      }
    });
  }
  function preview(action:CheckoutAction){
    return once(()=>{
      pending=undefined;
      authorized();
      requireBroker(!permit||action===permit.action);
      const observed=volume.observe(),cursor=ledger.current();
      const issuedAt=Date.now(),started=process.hrtime.bigint();
      const expiresAt=Math.min(issuedAt+60000,permit?.expiresAt??value.admission?.expiresAt??Infinity);
      requireBroker(expiresAt>issuedAt);
      const result=proposal(config,value,cursor,observed,action,{requestId:randomUUID(),issuedAt,expiresAt},authorization);
      authorized();
      pending={packet:result.packet,started};
      return {...structuredClone(result),evidence};
    });
  }
  function commit(input:CheckoutPacket,signature:Buffer){
    return once(()=>{
      const review=pending;
      pending=undefined;
      requireBroker(review&&'changes' in review.packet&&Buffer.isBuffer(signature)&&signature.length===64);
      const {packet,started}=review;
      requireBroker(canonical(input)===canonical(packet));
      const deadline=started+BigInt(packet.expiresAt-packet.issuedAt)*1000000n;
      function live(){
        authorized();
        const now=Date.now(),mono=process.hrtime.bigint();
        requireBroker(now>=packet.issuedAt&&now<packet.expiresAt&&mono>=started&&mono<deadline);
      }
      live();
      let observed=volume.observe();
      requireBroker(digest(observed)===digest(packet.observed));
      live();
      // Reconstruct the exact reviewed subset at the durable predecessor,
      // verify its signature and commit intent before creating a stage.
      ledger.append({tag:'review',packet,signature:signature.toString('base64')});
      try{
        for(const {index} of packet.changes){
          live();
          requireBroker(digest(volume.observe())===digest(observed));
          volume.exchange(observed,index,packet.action==='reverse',packet.requestId,(identity,stage)=>{
            live();
            ledger.append({tag:'stage',identity,stage});
          },live,deadline,BigInt(packet.expiresAt));
          live();
          observed=volume.observe();
          ledger.append({tag:'observed',observation:observed});
        }
        live();
        const {last,stamp}=ledger.current();
        requireBroker(last&&!last.remaining.length&&digest(volume.observe())===digest(observed));
        const result=reconcileCheckout(value,observed,last);
        requireBroker(!result.manual&&result.state===(packet.action==='reverse'?'unchanged':'applied'));
        live();
        return {status:'verified' as const,state:result.state,requestId:packet.requestId,stamp,evidence};
      }catch{
        // No compensating action, retry or authority to resume from here.
        return {status:'uncertain' as const,state:undefined,requestId:packet.requestId,stamp:undefined,evidence};
      }
    });
  }
  function inspectOrphan(){
    requireBroker(authorization&&permit?.action==='cleanup');
    authorized();
    const cursor=ledger.current();
    requireBroker(cursor.stamp===permit.expectedStamp);
    const {observed,orphan}=volume.orphan(cursor.last);
    const packet=cleanupProposal(config,value,cursor,observed,orphan,authorization);
    authorized();
    return packet;
  }
  function previewCleanup(){
    return once(()=>{
      pending=undefined;
      const started=process.hrtime.bigint(),packet=inspectOrphan();
      pending={packet,started};
      return {packet:structuredClone(packet),evidence};
    });
  }
  function commitCleanup(input:CleanupPacket,signature:Buffer){
    return once(()=>{
      const review=pending;
      pending=undefined;
      requireBroker(permit?.action==='cleanup'&&review&&'orphan' in review.packet&&
        Buffer.isBuffer(signature)&&signature.length===64&&canonical(input)===canonical(review.packet));
      const packet=review.packet;
      requireBroker(canonical(inspectOrphan())===canonical(packet));
      const deadline=review.started+BigInt(permit.expiresAt-permit.issuedAt)*1000000n;
      ledger.append({tag:'cleanup',packet,signature:signature.toString('base64')});
      try{
        authorized();
        const fresh=volume.orphan(ledger.current().last);
        requireBroker(digest(fresh)===digest({observed:packet.observed,orphan:packet.orphan}));
        volume.discard(packet,authorized,deadline);
        authorized();
        requireBroker(digest(volume.observe())===digest(packet.observed));
        const {stamp}=ledger.append({tag:'cleaned'});
        authorized();
        return {status:'cleaned' as const,stamp,evidence};
      }catch{return {status:'uncertain' as const,stamp:undefined,evidence}}
    });
  }
  return {reconcile,preview,commit,previewCleanup,commitCleanup,close(){
    if(active)once(()=>{active=false;pending=undefined;close()});
  }};
}
