// Destructive decisions stay in the same private process as their preview.
// Independently supplied witness digests are additional restrictions. They
// cannot replace verification, exchange signatures or provider conditions.
import {join} from 'node:path';
import {z} from 'zod';
import {canonical,digest,only,type Data} from '../contracts.ts';
import {checkoutRecoveryPermit,inspectCheckoutHistory,inspectCheckoutPosition,inspectCheckoutProvision,openCheckoutBroker,openCheckoutRecovery,
  provisionCheckoutJournal,type RecoveryInput} from '../delivery/checkout-broker.ts';
import {checkoutJournalPermit,recoverCheckoutJournal} from '../delivery/broker/journal-recovery.ts';
import {readRequest,recoverForge,verifiedForge,type GatewayRequest,type GatewayGrant} from '../forge/gateway.ts';
import {actor} from '../provider-relay/service.ts';
import {ensure} from '../isolation/supervisor-policy.ts';
import type {Exchange,Session} from './session.ts';
import {hash,publicKey,signature,witness} from './storage.ts';

function lease(session:Session,q:Data,role:'exchange'|'publication'){
  const {describe,...payload}=q;
  ensure(describe===undefined||describe===true);
  const pin=digest(['rig.operator.lease.v1',role,session.activation,payload]);
  const issued=Date.now(),end=z.number().int().positive().parse(q.expiresAt),until=performance.now()+end-issued;
  ensure(end>issued&&end-issued<=300_000);
  const current=witness(session.store.remote,role,pin);
  let ended=false;
  function live(){
    try{
      if(!ended&&session.live()&&current()&&Date.now()>=issued&&Date.now()<end&&performance.now()<until)return true;
    }catch{}
    ended=true;
    return false;
  }
  const receipt={version:1,status:'requires_witness',role,pin,executionAllowed:false,applicationAllowed:false};
  return {live,receipt};
}

export async function checkoutCommand(session:Session,q:Data,ask:Exchange,signal:AbortSignal){
  const {host,selected,selection,store}=session;
  const {action,operation,genesis,expectedStamp}=q;
  const known='action journalId approvalSpki';
  const history=action==='checkout.history',position=action==='checkout.position',recover=action==='checkout.recover';
  const permit=action==='checkout.permit',created=action==='checkout.created';
  ensure(created||history||position||recover||permit||action==='checkout.create'||action==='checkout.review');
  const fields=created?' original':position?' original genesis':history?' original genesis expectedStamp':' describe expiresAt'+(recover||permit?
    ' original genesis expectedStamp operation appliedOrderDigest'+(permit?'':' permit recoverySignature'):
    ' testsDigest'+(action==='checkout.review'?' operation genesis expectedStamp':''));
  only(q,known+fields);
  const journalId=z.uuidv4().parse(q.journalId),approvalKey=publicKey(q.approvalSpki);
  const {operatorKey,reviewerKey}=store.installation;
  ensure(!approvalKey.equals(operatorKey)&&!approvalKey.equals(reviewerKey)&&store.current()&&!signal.aborted);
  const journalPath=join(store.local,'checkout-'+journalId+'.sqlite');
  const base={version:1 as const,root:selected().checkoutRoot,approvalKey,journalId,journalPath,receiptStore:store.receiptStore};
  if(created){
    const result=await inspectCheckoutProvision({...base,original:q.original,recoveryScope:selected});
    ensure(store.current()&&!signal.aborted);
    return result;
  }
  const audit={...base,original:q.original,genesis,expectedStamp,recoveryScope:selected};
  if(history||position){
    const result=await (position?inspectCheckoutPosition(audit):inspectCheckoutHistory(audit));
    ensure(store.current()&&!signal.aborted);
    return result;
  }
  const {receipt,live}=lease(session,q,'exchange');
  if(q.describe)return receipt;
  ensure(live());
  const options={...base,boundary:'exclusive-disposable-linux' as const,exclusive:live};
  if(action==='checkout.create'){
    ensure(host);
    const {provision,original}=host.checkout(hash.parse(q.testsDigest),options);
    // Retain the original outside the project *before* creating anything.
    // It must fit back through the private input pipe for recovery.
    ensure(Buffer.byteLength(JSON.stringify(original))<=2*1024*1024-4096);
    const pin=digest(['rig.checkout.retain.v1',journalId,q.approvalSpki,original]);
    const response=await ask({kind:'checkout-retain',version:1,journalId,original,pin},signal);
    only(response,'retained');
    if(response.retained===null)return {status:'declined'};
    ensure(response.retained===pin&&!signal.aborted&&live()&&digest(provision.current())===digest(original));
    const receipt=provisionCheckoutJournal(provision);
    return {status:'provisioned',...receipt,original};
  }
  hash.parse(expectedStamp);hash.parse(genesis);
  const fixed:RecoveryInput={...audit,selection,exclusive:live,current:pin=>live()&&pin===digest(q.permit),
    appliedOrder:order=>live()&&digest(order)===q.appliedOrderDigest};
  if(recover||permit)ensure(['reverse','finish','cleanup','inspect','journal'].includes(operation));
  if(permit){
    const result=operation==='journal'?await checkoutJournalPermit(fixed):await checkoutRecoveryPermit(fixed,operation);
    ensure(live()&&!signal.aborted);
    return {status:'review',permit:result,signing:Buffer.from(canonical(result)).toString('base64')};
  }
  if(recover){
    ensure(operation===q.permit?.action);
    if(operation==='journal')
      return recoverCheckoutJournal({...fixed,permit:q.permit,signature:signature(q.recoverySignature)});
  }
  async function open(){
    if(recover){
      return openCheckoutRecovery({...fixed,permit:q.permit,signature:signature(q.recoverySignature)});
    }
    ensure(host&&['apply','reverse','finish','inspect'].includes(operation));
    const {provision,original}=host.checkout(hash.parse(q.testsDigest),options);
    await inspectCheckoutHistory({...audit,original});
    return openCheckoutBroker(provision);
  }
  const broker=await open();
  try{
    const status=broker.reconcile();
    ensure(live()&&!signal.aborted);
    if(status.state==='unavailable')return status;
    ensure(status.stamp===expectedStamp);
    const available=operation==='cleanup'?'canReviewCleanup' in status&&status.canReviewCleanup:
      status.actions.includes(operation);
    if(operation==='inspect'||!available)return status;
    const preview=operation==='cleanup'?broker.previewCleanup():broker.preview(operation);
    ensure(preview.packet.previous===expectedStamp&&live());
    const response=await ask({kind:'checkout-signature',operation,preview,
      signing:Buffer.from(canonical(preview.packet)).toString('base64')},signal);
    only(response,'signature');
    if(response.signature===null)return {status:'declined'};
    ensure(!signal.aborted&&live());
    const signed=signature(response.signature);
    return 'changes' in preview.packet?broker.commit(preview.packet,signed):broker.commitCleanup(preview.packet,signed);
  }finally{broker.close()}
}

export async function publicationCommand(session:Session,q:Data,ask:Exchange,signal:AbortSignal){
  const {store,selected,host}=session;
  const history=q.action==='publication.history',query=q.action==='publication.compare';
  ensure(history||query||q.action==='publication.review');
  const list=history&&q.operationKey===undefined;
  only(q,'action context destination expiresAt describe'+(list?'':' credentialDigest')+
    (history?' operationKey':' testsDigest target requiredChecks'+(query?'':' submissionCredentialDigest')));
  const context=actor(q.context);
  ensure(q.destination?.protocol==='https'&&context.expiresAt>=q.expiresAt&&store.current());
  if(!list)hash.parse(q.credentialDigest);
  if(!history&&!query)ensure(hash.parse(q.submissionCredentialDigest)!==q.credentialDigest);
  const {receipt,live}=lease(session,q,'publication');
  if(q.describe)return receipt;
  ensure(live());
  // The operator provides the short-lived grant only after the exact
  // destination and request scope have been confirmed. It never enters
  // review output, actor state, a job, or the outbox.
  async function acquire(request:GatewayRequest,credentialDigest:string):Promise<GatewayGrant>{
    const secret=await ask({kind:'provider-session',pin:receipt.pin,request},signal);
    only(secret,'bearer grantId requestPin expiresAt');
    const grantId=z.uuidv4().parse(secret.grantId);
    const bearer=z.string().min(24).max(2048).parse(secret.bearer);
    const expiresAt=z.number().int().positive().parse(secret.expiresAt);
    ensure(live()&&!signal.aborted&&secret.requestPin===digest(request)&&expiresAt<=q.expiresAt&&
      expiresAt>Date.now()&&expiresAt<=Date.now()+60000&&digest(['rig.operator.bearer.v1',grantId,bearer])===credentialDigest);
    return {requestPin:secret.requestPin,bearer,expiresAt,grantId};
  }
  const read=list?undefined:await acquire(readRequest(q.destination,context,q.operationKey),q.credentialDigest);
  let post:GatewayGrant|undefined;
  const options={db:store.db,destination:q.destination,context:()=>live()?context:undefined,
    grant(request:GatewayRequest){
      const permit=request.method==='GET'?read:post;
      ensure(permit&&live()&&!signal.aborted&&digest(request)===permit.requestPin);
      return permit;
    }};
  if(history){
    const reader=recoverForge({...options,recoveryScope:selected});
    try{return q.operationKey===undefined?reader.operations():await reader.status(hash.parse(q.operationKey),signal)}
    finally{reader.close()}
  }
  ensure(host);
  const client=verifiedForge({...options,...host.forge(hash.parse(q.testsDigest)),target:q.target,requiredChecks:q.requiredChecks});
  try{
    if(query)return await client.refresh(signal,session.comparisons);
    const review=await client.preview(signal,session.comparisons);
    if(review.status!=='review')return review;
    const response=await ask({kind:'publication-confirm',review},signal);
    only(response,'reviewId reviewDigest confirmed');
    ensure(response.reviewId===review.reviewId&&response.reviewDigest===review.reviewDigest);
    if(response.confirmed===false)return {status:'declined'};
    ensure(response.confirmed===true&&live()&&!signal.aborted);
    post=await acquire(client.submitRequest(review.reviewId,review.reviewDigest),q.submissionCredentialDigest);
    ensure(read&&post.grantId!==read.grantId&&post.bearer!==read.bearer);
    return await client.submit({reviewId:review.reviewId,reviewDigest:review.reviewDigest,confirmed:true},signal);
  }finally{client.close()}
}
