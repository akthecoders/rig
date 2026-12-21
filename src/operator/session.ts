// Only called by the exclusive, private operator process. Resolve references
// against a new workspace context. Never deserialize an authenticated view.
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {digest,only,type Data} from '../contracts.ts';
import {operatorHandoff,type OperatorHandoffOptions} from '../delivery/operator-handoff.ts';
import {forgeComparisons} from '../forge/client.ts';
import {signatureBytes} from '../isolation/approvals.ts';
import {ensure} from '../isolation/supervisor-policy.ts';
import type {newWorkspace} from '../rpc.ts';
import {hash,operatorStore,signature,witness} from './storage.ts';

export type Workspace=ReturnType<typeof newWorkspace>;
export type DeliveryHost=ReturnType<typeof operatorHandoff>;
export type Recovery=ReturnType<Workspace['bindOperatorRecovery']>;
export type Selection=ReturnType<Workspace['bindOperatorDelivery']>;
export type Exchange=(prompt:Data,signal:AbortSignal)=>Promise<Data>;
type Device={home:string;profileId:string;profile:string;live:()=>boolean;connected:()=>boolean};
const scope=z.strictObject({projectId:z.uuidv4(),workItemId:z.uuidv4(),taskId:z.uuidv4(),sessionId:z.uuidv4(),deliveryId:z.uuidv4()});
const revision=z.string().regex(/^[1-9][0-9]{0,17}$/);
const review=z.strictObject({proofId:z.uuidv4(),expectedTaskRevision:revision,expectedRevision:revision});
const common=z.strictObject({version:z.literal(1),action:z.enum(['provision','provision.receipt','identify','open']),profileId:z.uuidv4(),
  scope,installation:z.record(z.string(),z.unknown()),successorId:z.uuidv4().optional(),review:review.optional(),
  job:z.strictObject({repository:z.string(),branch:z.string(),commit:z.string(),controls:z.record(z.string(),z.unknown()),
    proposalPin:hash.optional(),appliedOrderDigest:hash.optional()}).optional()});
export async function deliverySession(dispatch:Workspace,device:Device,request:unknown,exchange:Exchange){
  const input=common.parse(request),{profileId,scope,successorId,job,review}=input;
  const setup=input.action==='provision'||input.action==='provision.receipt';
  ensure(device.profileId===profileId&&device.connected()&&device.live()&&(!setup||!successorId&&!job)&&successorId!==scope.deliveryId);
  const account=await dispatch({version:2,operation:'project.list',requestId:randomUUID(),input:{}});
  ensure(account.profileId===profileId&&device.connected()&&device.live());
  const ref={version:1,contextId:account.contextId,...scope};
  const recovery=dispatch.bindOperatorRecovery(ref);
  const next=successorId?dispatch.bindOperatorRecovery({...ref,deliveryId:successorId}):undefined;
  const selected=next??recovery;
  const selection=review?dispatch.bindOperatorDelivery({...ref,...review,deliveryId:successorId??scope.deliveryId}):undefined;
  const bound=selected(),{authority,checkoutRoot,checkoutIdentity,gitIdentity,checkoutGeneration}=bound;
  const store=operatorStore(input.installation,{home:device.home,profile:device.profile,
    projectId:scope.projectId,checkoutRoot},input.action,device.live);
  const comparisons=forgeComparisons();
  let host:DeliveryHost|undefined;
  function close(){comparisons.close();try{host?.close()}finally{store.close()}}
  try{
    const {anchor,installation,db}=store;
    const base={version:1 as const,anchor,installationId:installation.installationId,
      executionAllowed:false,applicationAllowed:false,retryAllowed:false};
    if(setup)return {receipt:{...base,status:'provisioned'},close};
    // Digest for the independent, removable activation file. The signed
    // installation declaration and signatures on every exact job are still
    // checked separately. A new selection needs a new activation.
    const activation=digest(['rig.operator.activate.v1',store.binding,authority,scope,successorId??null,review??null,
      job??null,installation.declaration??null,installation.reviewEvidence??null]);
    const ack={...base,activation,status:'identified'};
    if(input.action==='identify')return {receipt:ack,close};
    const current=witness(store.remote,'activation',activation);
    // The closing operator must still be able to clean up its witnessed
    // guest. Never authorize a new grant or command after IPC disconnect.
    const owns=()=>store.current()&&current()&&selected().authority===authority&&recovery().authority===authority;
    const live=()=>device.connected()&&owns();
    const target=job&&{repository:job.repository,branch:job.branch,commit:job.commit,
      rootIdentity:checkoutIdentity,gitIdentity,checkoutGeneration};
    if(job&&target){
      const declaration=installation.declaration;
      if(declaration){
        ensure(live());
        installation.declarationCurrent=pin=>owns()&&pin===digest(JSON.parse(declaration));
        installation.authorized=plan=>live()&&plan.anchor===anchor&&plan.installationId===installation.installationId;
      }
      const proposalPin=job.proposalPin;
      const proposal:OperatorHandoffOptions['proposal']=proposalPin?{
        pin:proposalPin,
        current:pin=>pin===proposalPin&&live(),
        async propose(files,signal){
          ensure(live()&&!signal.aborted);
          const response=await exchange({kind:'reviewed-repair',proposalPin,files},signal);
          only(response,'proposalPin suggestion');
          ensure(response.proposalPin===proposalPin&&live()&&!signal.aborted);
          return response.suggestion===null?undefined:z.strictObject({path:z.string(),text:z.string()}).parse(response.suggestion);
        }
      }:undefined;
      const pinned=selection&&selection.currentView();
      host=operatorHandoff({version:1,db,selection,recoveryScope:recovery,successorRecovery:next,proposal,
        installation,target,controls:job.controls as OperatorHandoffOptions['controls'],
        current:review=>!!pinned&&store.current()&&review.deliveryId===bound.deliveryId&&
          review.proofId===pinned.proof.proofId&&review.reviewDigest===pinned.proof.reviewDigest&&
          (!declaration||live()),
        appliedOrder:order=>!!job.appliedOrderDigest&&digest(order)===job.appliedOrderDigest&&live()});
    }
    return {receipt:{...ack,status:'opened'},close,session:{store,host,live,activation,selection,selected,comparisons,successor:!!next}};
  }catch(error){close();throw error}
}
export type Session=NonNullable<Awaited<ReturnType<typeof deliverySession>>['session']>;
export async function verificationCommand(session:Session,q:Data,signal:AbortSignal){
  const {host,store,live,successor}=session;
  ensure(host&&store.current()&&!signal.aborted);
  switch(q.action){
    case 'prepare':{
      only(q,'action expiresAt');
      const result=successor?host.prepareRepair(q.expiresAt):host.prepare(q.expiresAt);
      // Readiness is not authority. Only missing grants need detached
      // signatures, and a terminal entry blocks the entire set.
      const unsigned=result.grants.every(g=>g.status==='missing'||g.status==='ready')?
        result.plans.filter((plan,i)=>result.grants[i].approvalId===plan.approvalId&&result.grants[i].status==='missing'):[];
      return {...result,signing:unsigned.map(plan=>({approvalId:plan.approvalId,
        operator:signatureBytes(plan,'operator').toString('base64'),reviewer:signatureBytes(plan,'reviewer').toString('base64')}))};
    }
    case 'approve':{
      only(q,'action plan operatorSignature reviewerSignature');
      ensure(live());
      const grant=host.approve({plan:q.plan,operatorSignature:signature(q.operatorSignature),reviewerSignature:signature(q.reviewerSignature)});
      return {status:'recorded',grant};
    }
    case 'run':only(q,'action');ensure(live());return host.run(signal);
    case 'cancel':only(q,'action');return host.cancel();
    case 'reconcile':only(q,'action');return host.reconcile();
    case 'status':only(q,'action');return host.status();
    default:throw Error();
  }
}
