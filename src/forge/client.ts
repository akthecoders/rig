import type {DatabaseSync} from 'node:sqlite';
import {digest,fail,id,only,stale} from '../contracts.ts';
import {forgeOwner,hex,instant,inspectSource,pinBasis,requireForge,type ForgeBasis,type ForgeSource} from './basis.ts';
import {loopback,type ForgeServer} from './loopback.ts';
import {atomic,durable,reviewPin,validatePublication,verifyReceipt,type History,type Offer,type Publication} from './protocol.ts';

export type RecoveryScope={scope:readonly string[];deliveryId:string;authority:string};
export type Inputs={db:DatabaseSync;basis:()=>ForgeBasis;
  // For authenticated recovery when the old draft is no longer current.
  recoveryScope?:()=>RecoveryScope};
type Transport={
  read:(signal:AbortSignal|undefined,current:()=>boolean)=>Promise<Offer&{source:ForgeSource}>;
  history:(key:string,signal:AbortSignal|undefined,current:()=>boolean)=>Promise<History>;
  prepareSubmit:(row:Publication,current:()=>boolean,signal?:AbortSignal)=>{
    reserve?:()=>void;send:()=>Promise<History>;
  };
};
type Pending={request:Publication;pin:string;started:number;until:number};
type Confirmation={reviewId:string;reviewDigest:string;confirmed:true};

function items(source:ForgeSource){
  const {baseCommit,headCommit,baseDigest,headDigest,protectionRevision}=source.target;
  return {base:digest([baseCommit,baseDigest]),head:digest([headCommit,headDigest]),
    policy:digest([protectionRevision,source.requiredChecks]),checks:digest(source.checks),
    files:digest(source.files),revision:digest(source.revision)};
}
type Observation={observedAt:number;values:ReturnType<typeof items>};
type ComparisonScope=Readonly<{close:()=>void}>;
const observations=new WeakMap<ComparisonScope,Map<string,Observation>>();
// The exclusive operator opens a new gateway client for each authorization.
// Carry only observation times and field commitments across those clients.
export function forgeComparisons():ComparisonScope{
  const scope:ComparisonScope=Object.freeze({close(){observations.delete(scope)}});
  observations.set(scope,new Map());
  return scope;
}
export function controlledForge(input:Inputs&{server:ForgeServer}){
  const endpoint='http://127.0.0.1:'+input.server.port+'/rig/v1/forge/pulls';
  const local=loopback(input.server,durable(input.db));
  return forgeClient(input,input.server,{...local,
    prepareSubmit:(post,current,signal)=>({send:()=>local.submit(post,current,signal)})
  },'controlled_loopback',endpoint);
}
export function forgeClient({db,basis,recoveryScope}:Inputs,server:Pick<ForgeServer,'providerId'|'expiresAt'>,
  transport:Transport,origin:'controlled_loopback'|'operator_gateway',endpoint:string,
  channel=server.providerId,active:()=>void=()=>{},recoveryOnly=false){
  // Reader identity is channel-bound. Duplicate prevention is wider:
  // changes of operator, endpoint or credential cannot reopen a pair.
  const reader=(actor:string)=>digest(['rig.forge-reader.v1',origin,channel,actor]);
  const result=(operationKey:string,status:'needs_reconciliation'|'conflict'|'recorded_once')=>
    ({version:1 as const,origin,status,operationKey,retryAllowed:false as const,submissionAllowed:false as const});
  const journal=durable(db);
  function intact(){requireForge(durable(db)===journal)}
  if(!recoveryOnly)db.exec(`CREATE TABLE IF NOT EXISTS forge_outbox_v1(
    provider TEXT NOT NULL,owner TEXT NOT NULL,operation TEXT NOT NULL PRIMARY KEY,
    pair TEXT NOT NULL,request TEXT NOT NULL,review TEXT NOT NULL,target TEXT NOT NULL,proof TEXT NOT NULL,
    approval_deadline INTEGER NOT NULL,reserved INTEGER NOT NULL,response TEXT,
    UNIQUE(provider,pair)) STRICT`);
  let sequence=0,pending:Pending|undefined;
  let prior:Observation&{key:string}|undefined;
  function choose(){
    intact();
    requireForge(!recoveryOnly);
    active();
    const b=structuredClone(basis());
    const pinned=pinBasis(b);
    if(recoveryScope&&owner()!==pinned.owner)stale();
    return {basis:b,...pinned};
  }
  async function compare(preview:boolean,signal?:AbortSignal,scope?:ComparisonScope){
    const token=++sequence;
    pending=undefined;
    const history=scope&&observations.get(scope);
    requireForge(!scope||history);
    const saved=choose();
    const before=Date.now(),tick=performance.now();
    const {source,...offer}=await transport.read(signal,()=>sequence===token&&saved.pin===choose().pin).catch(()=>{
      fail(503,'The selected controlled source is unavailable. No submission was made.','FORGE_SOURCE_UNAVAILABLE');
    });
    only(offer,'providerId sourceStamp reviewId expiresAt');
    signal?.throwIfAborted();
    if(sequence!==token||saved.pin!==choose().pin)stale();
    const {target,requiredChecks}=saved.basis;
    const {stamp,passed,pair}=inspectSource(source);
    const now=Date.now();
    requireForge(pair===saved.pair&&source.target.repository===target.repository&&
      offer.providerId===server.providerId&&offer.sourceStamp===stamp&&id(offer.reviewId)&&
      instant(offer.expiresAt)&&offer.expiresAt<=Math.min(server.expiresAt,source.observedAt+60000)&&
      now>=before&&source.observedAt<=now&&now<offer.expiresAt&&performance.now()<tick+60000);
    const key=digest([reader(saved.owner),server.providerId,target.repository,saved.pair]);
    // One session accepts at most 64 commands. Never evict an earlier
    // comparison to make a regressed observation look like an initial read.
    requireForge(!history||scope&&observations.get(scope)===history&&(history.has(key)||history.size<64));
    const values=items(source),local=prior?.key===key?prior:undefined,shared=history?.get(key);
    for(const seen of [local,shared]){
      if(seen&&(seen.observedAt>source.observedAt||
        seen.observedAt===source.observedAt&&digest(values)!==digest(seen.values)))stale();
    }
    const previous=local&&(!shared||local.observedAt>=shared.observedAt)?local:shared;
    const changed=Object.keys(values).filter(k=>!previous||
      previous.values[k as keyof typeof values]!==values[k as keyof typeof values]);
    prior={key,observedAt:source.observedAt,values};
    history?.set(key,{observedAt:source.observedAt,values});
    const {operationKey}=saved.intent;
    const blocked:string[]=[];
    if(source.target.baseCommit!==target.baseCommit)blocked.push('base_moved');
    if(source.target.headCommit!==target.headCommit)blocked.push('head_moved');
    if(source.target.baseDigest!==target.baseDigest||source.target.headDigest!==target.headDigest)blocked.push('patch_changed');
    if(source.target.protectionRevision!==target.protectionRevision||
      digest([...source.requiredChecks].sort())!==digest([...requiredChecks].sort()))blocked.push('protection_changed');
    if(!passed)blocked.push('checks_incomplete');
    if(saved.basis.verification&&offer.expiresAt>saved.basis.verification.expiresAt)blocked.push('verification_expires');
    if(db.prepare('SELECT 1 FROM forge_outbox_v1 WHERE provider=? AND pair=?').get(server.providerId,pair))
      blocked.push('already_reserved');
    const common={version:1,origin,endpoint,providerId:server.providerId,operationKey,target:source.target,
      revision:source.revision,observedAt:source.observedAt,changed,blocked,checks:source.checks,
      requiredChecks:source.requiredChecks,submissionAllowed:false,retryAllowed:false};
    if(!preview||blocked.length)return {...common,status:blocked.length?'blocked' as const:'compared' as const};
    const fields={version:1 as const,...offer,...saved.intent,...saved.text,bundleDigest:saved.bundleDigest,
      patchSha256:saved.patchSha256,proofDigest:digest(['rig.forge-proof.v1',saved.pin,origin,endpoint,channel])};
    const request={...fields,reviewDigest:reviewPin(fields)};
    validatePublication(request);
    pending={request,pin:saved.pin,started:now,until:Math.min(tick+60000,performance.now()+offer.expiresAt-now)};
    return {...common,status:'review' as const,...request};
  }
  function owner():string{
    intact();
    active();
    if(!recoveryScope)return choose().owner;
    const {scope,deliveryId,authority}=recoveryScope();
    return forgeOwner(scope,deliveryId,authority);
  }
  function reserved(key:string,actor:string){
    intact();
    const row=db.prepare('SELECT * FROM forge_outbox_v1 WHERE operation=? AND owner=? AND provider=?')
      .get(key,reader(actor),server.providerId);
    requireForge(row&&[row.pair,row.request,row.review,row.target,row.proof].every(hex)&&
      (row.response===null||hex(row.response))&&instant(row.reserved)&&instant(row.approval_deadline)&&
      row.reserved<row.approval_deadline&&row.reserved<=Date.now());
    if(origin==='operator_gateway'){
      const spent=db.prepare('SELECT grant_id,pin,expires FROM forge_grant_v1 WHERE operation=?').get(key);
      requireForge(spent&&id(spent.grant_id)&&hex(spent.pin)&&instant(spent.expires)&&spent.expires>=row.approval_deadline);
    }
    return row;
  }
  function accept(key:string,actor:string,history?:History){
    const row=reserved(key,actor);
    if(!history)return result(key,'needs_reconciliation');
    only(history,'version providerId operationKey provider witness');
    const {provider,witness}=history;
    if(history.version!==1||history.providerId!==server.providerId||history.operationKey!==key)
      return result(key,'conflict');
    if(!provider)return result(key,row.response||witness?'conflict':'needs_reconciliation');
    const receipt=verifyReceipt(provider);
    if(receipt.operationKey!==key||
      receipt.requestDigest!==row.request||receipt.reviewDigest!==row.review||receipt.targetDigest!==row.target||
      receipt.providerId!==server.providerId||typeof row.reserved!=='number'||typeof row.approval_deadline!=='number'||
      receipt.createdAt<row.reserved||receipt.createdAt>=row.approval_deadline||receipt.createdAt>Date.now()||
      row.response!==null&&row.response!==receipt.responseDigest)return result(key,'conflict');
    if(!witness)return result(key,row.response?'conflict':'needs_reconciliation');
    if(digest(verifyReceipt(witness))!==digest(receipt))return result(key,'conflict');
    if(row.response===null&&!recoveryOnly)atomic(db,()=>{
      requireForge(db.prepare('UPDATE forge_outbox_v1 SET response=? WHERE operation=? AND (response IS NULL OR response=?)')
        .run(receipt.responseDigest,key,receipt.responseDigest).changes===1);
    });
    return {...result(key,'recorded_once'),receipt};
  }
  // Reconstruct the request to be authorized from the in-memory offer,
  // never from the larger presentation result or a caller-supplied body.
  function publication(reviewId:string,reviewDigest:string){
    const value=pending;
    if(!value||value.request.reviewId!==reviewId||value.request.reviewDigest!==reviewDigest||
       value.pin!==choose().pin||Date.now()<value.started||Date.now()>=value.request.expiresAt||
       performance.now()>=value.until)stale();
    return structuredClone(value.request);
  }
  async function submit(input:Confirmation,signal?:AbortSignal){
    const selected=pending,token=++sequence;
    pending=undefined;
    only(input,'reviewId reviewDigest confirmed');
    if(!selected||input.confirmed!==true||input.reviewId!==selected.request.reviewId||
      input.reviewDigest!==selected.request.reviewDigest)stale();
    const {request:r}=selected,key=r.operationKey;
    function valid(){
      return token===sequence&&!signal?.aborted&&selected!.pin===choose().pin&&
        Date.now()>=selected!.started&&Date.now()<r.expiresAt&&performance.now()<selected!.until;
    }
    const saved=choose(),{pair,owner:actor}=saved;
    if(saved.pin!==selected.pin||!valid())stale();
    // No network I/O before the local permission check. A missing permit
    // consumes only this preview. A spent permit and intent commit together.
    const post=transport.prepareSubmit(r,valid,signal);
    // Persist the exact intent before any POST, even if the caller loses
    // the response. A future review cannot issue a second create.
    atomic(db,()=>{
      requireForge(!db.prepare('SELECT 1 FROM forge_outbox_v1 WHERE operation=? OR (provider=? AND pair=?)')
        .get(key,server.providerId,pair));
      db.prepare('INSERT INTO forge_outbox_v1 VALUES(?,?,?,?,?,?,?,?,?,?,NULL)')
        .run(server.providerId,reader(actor),key,pair,r.requestDigest,r.reviewDigest,r.targetDigest,r.proofDigest,r.expiresAt,Date.now());
      post.reserve?.();
    });
    const history=await post.send().catch(()=>undefined);
    // Once reserved, losing authorization during transport is ambiguous.
    // Never return an out-of-scope receipt or allow another submission.
    try{if(!valid())return result(key,'needs_reconciliation')}
    catch{return result(key,'needs_reconciliation')}
    try{return accept(key,actor,history)}
    catch{return result(key,'needs_reconciliation')}
  }
  async function status(operationKey:string,signal?:AbortSignal){
    requireForge(hex(operationKey));
    const actor=owner();
    reserved(operationKey,actor);
    const history=await transport.history(operationKey,signal,()=>actor===owner()).catch(()=>undefined);
    signal?.throwIfAborted();
    if(actor!==owner())stale();
    try{return accept(operationKey,actor,history)}
    catch{return result(operationKey,'needs_reconciliation')}
  }
  function operations(){
    const actor=owner();
    const rows=db.prepare(`SELECT operation,reserved,response FROM forge_outbox_v1
      WHERE provider=? AND owner=? ORDER BY reserved DESC LIMIT 33`).all(server.providerId,reader(actor));
    const entries=rows.slice(0,32).map(({operation,reserved,response})=>{
      requireForge(hex(operation)&&instant(reserved)&&(response===null||hex(response)));
      return {operationKey:operation,reservedAt:reserved,previouslyObserved:response!==null,retryAllowed:false};
    });
    return {origin,entries,more:rows.length>32};
  }
  return {refresh:(signal?:AbortSignal,scope?:ComparisonScope)=>compare(false,signal,scope),
    preview:(signal?:AbortSignal,scope?:ComparisonScope)=>compare(true,signal,scope),
    publication,submit,status,operations,discard(){sequence++;pending=undefined;prior=undefined}};
}
