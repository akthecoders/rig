import {z} from 'zod';
import {digest,id,isRecord} from '../../contracts.ts';
import {sourceText} from '../../source-files.ts';
import {isGitObjectId} from '../git-index.ts';
import {checkoutPaths,requireCheckoutMapping,verifyPatch,type PatchTarget} from '../patch.ts';
import {rehearsedSubset} from '../patch-rehearsal.ts';
import {portablePatch} from '../portable.ts';

export function blocked():never{throw Error('The disposable checkout requires a new independent review.')}
export function requireBroker(condition:unknown):asserts condition{if(!condition)blocked()}
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const uuid=z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
const revision=z.string().regex(/^[1-9][0-9]{0,17}$/);
const gitId=z.string().refine(isGitObjectId);
const identity=z.string().regex(/^\d{1,20}:\d{1,20}:\d{1,24}$/);
const branch=z.string().max(240).refine(s=>s.split('/').every(p=>/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}$/.test(p)&&
  !p.includes('..')&&!p.endsWith('.')&&!p.endsWith('.lock')));
const target=z.strictObject({
  repository:z.string().max(140).regex(/^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/),
  rootIdentity:identity,gitIdentity:identity,checkoutGeneration:z.string().regex(/^(?:0|[1-9]\d{0,17})$/),branch,commit:gitId
});
const candidate=z.strictObject({
  version:z.literal(1),scope:z.tuple([uuid,uuid,uuid,uuid,z.string().min(1).max(128)
    .refine(s=>s.isWellFormed()&&!/[\p{Cc}\p{Cf}]/u.test(s))]),
  deliveryId:uuid,revision,proofId:uuid,reviewDigest:hash,target,
  exact:z.custom<PatchTarget>(value=>isRecord(value)&&value.format==='private-text-patch.v1')
});
const approval=candidate.extend({testsDigest:hash,admission:z.strictObject({
  // Older receipts can be inspected but cannot open a native broker.
  policyDigest:hash,packetDigest:hash,expiresAt:z.number().int().positive(),nativeDigest:hash.optional()
}).optional()});
const observation=z.strictObject({
  head:gitId,branch,tree:gitId,headVersion:hash,indexDigest:hash,unaffectedDigest:hash,
  files:z.array(z.strictObject({path:z.string(),identity:hash,version:hash,headDigest:hash,contentDigest:hash,
    mode:z.union([z.literal(0o644),z.literal(0o755)])})).min(1).max(10)
});
export type ApprovedCheckout=z.infer<typeof approval>;
export type CheckoutTarget=z.infer<typeof target>;
export type CheckoutObservation=z.infer<typeof observation>;
export type CheckoutAction='apply'|'finish'|'reverse';
export type CheckoutProof={subject:string;observed:CheckoutObservation};

export function candidateBasis(input:unknown){
  const result=candidate.safeParse(input);
  if(!result.success)blocked();
  const value=result.data,{exact,target}=value;
  requireCheckoutMapping(exact);
  requireBroker(exact.repository===target.repository&&(exact.base===target.commit||exact.base===target.branch)&&
    typeof exact.head==='string'&&exact.head!==exact.base&&exact.head.length>0&&
    Array.isArray(exact.files)&&exact.files.length>=1&&exact.files.length<=10&&
    new Set(exact.files.map(f=>f.fileId)).size===exact.files.length&&Buffer.byteLength(JSON.stringify(exact))<=256000);
  for(const [i,file] of exact.files.entries()){
    id(file.fileId);
    requireBroker(['source','test','ci','contract'].includes(file.kind)&&(!i||exact.files[i-1].name<file.name));
    sourceText(file.before);sourceText(file.after);
  }
  checkoutPaths(exact.files);
  verifyPatch(exact,value.scope);
  return value;
}
export function approved(input:unknown){
  const result=approval.safeParse(input);
  if(!result.success)blocked();
  const {testsDigest,admission,...basis}=result.data;
  candidateBasis(basis);
  return result.data;
}

export function binding(value:ApprovedCheckout){
  const {exact,...scope}=value;
  return digest(['rig.checkout-broker.v1',scope,exact.bundleDigest]);
}

// This is an observation, never an attribution. Recovery additionally
// checks the exact file instances recorded around the pending exchange.
export function classifyCheckout(authority:ApprovedCheckout,input:CheckoutObservation){
  const parsed=observation.safeParse(input);
  if(!parsed.success)blocked();
  const actual=parsed.data,{exact,target}=approved(authority);
  requireBroker(actual.head===target.commit&&actual.branch===target.branch&&actual.tree.length===actual.head.length&&
    actual.files.length===exact.files.length&&new Set(actual.files.map(file=>file.identity)).size===actual.files.length);
  const states=actual.files.map((row,i)=>{
    const file=exact.files[i];
    requireBroker(row.path===file.name&&row.headDigest===file.beforeDigest);
    return row.contentDigest===file.beforeDigest?'base':row.contentDigest===file.afterDigest?'proposed':'other';
  });
  const state=states.includes('other')?'conflict':states.every(s=>s==='base')?'unchanged':
    states.every(s=>s==='proposed')?'applied':'mixed';
  return {state,states,observed:actual} as const;
}

// A pure preview is useful for offline review. The live broker rebuilds it
// under lock from its own observation and its own durable predecessor.
export function reviewCheckout(input:ApprovedCheckout,observed:CheckoutObservation,action:CheckoutAction,prior?:CheckoutProof){
  const value=approved(input),{exact,scope,deliveryId,revision,proofId}=value;
  const patch=portablePatch(exact,scope,deliveryId,revision,proofId,action==='reverse'?'reverse':'forward');
  const subject=binding(value);
  const {state,states,observed:current}=classifyCheckout(value,observed);
  requireBroker(state!=='conflict');
  if(action==='apply')requireBroker(!prior&&state==='unchanged');
  else{
    requireBroker(prior&&prior.subject===subject&&
      (action==='finish'?state==='mixed':action==='reverse'&&(state==='mixed'||state==='applied')));
    const {unaffectedDigest:oldOther,...old}=prior.observed;
    const {unaffectedDigest:newOther,...now}=current;
    // A new approval may preserve newer edits elsewhere. It cannot
    // authorize overwriting a selected file that has since been touched.
    requireBroker(digest(now)===digest(old));
  }
  const changes=states.flatMap((state,index)=>state===(action==='reverse'?'proposed':'base')?
    [{index,...patch.files[index]}]:[]);
  requireBroker(changes.length>0);
  const selected=changes.length===exact.files.length?patch:rehearsedSubset(patch,changes.map(change=>change.index));
  return {plan:{version:1 as const,subject,action,observed:current,state,changes,patchSha256:selected.rehearsal.patchSha256},
    patchText:selected.text};
}
export function planCheckout(input:ApprovedCheckout,observed:CheckoutObservation,action:CheckoutAction,prior?:CheckoutProof){
  return reviewCheckout(input,observed,action,prior).plan;
}
export type CheckoutPlan=ReturnType<typeof planCheckout>;

// Only the one journaled rename can differ. In particular, observing
// matching proposed bytes at an unrelated inode is never sufficient.
export function matchesExchange(before:CheckoutObservation,after:CheckoutObservation,index:number,
  newIdentity:string,newContent:string){
  const previous=before.files[index],next=after.files[index];
  if(!previous||!next||next.identity!==newIdentity||previous.identity===newIdentity||
     next.contentDigest!==newContent||previous.version===next.version)return false;
  const files=before.files.slice();
  files[index]={...previous,identity:newIdentity,contentDigest:newContent,version:next.version};
  return digest({...before,files})===digest(after);
}

export type CheckoutCheckpoint=CheckoutProof&{
  action:CheckoutAction;
  remaining:number[];
  stagedIdentity?:string;
  stage?:SealedStage;
};
export type SealedStage={leaf:string;parent:string;version:string};
export type Orphan={identity:string;version:string;contentDigest:string};
export function expectedContent(value:ApprovedCheckout,checkpoint:CheckoutCheckpoint){
  const file=value.exact.files[checkpoint.remaining[0]];
  requireBroker(file);
  return checkpoint.action==='reverse'?file.beforeDigest:file.afterDigest;
}

// A lost reply does not answer whether the rename occurred. The only
// acceptable interruption states are the last readback and the one
// conditional exchange whose replacement identity was sealed beforehand.
export function reconcileCheckout(value:ApprovedCheckout,actual:CheckoutObservation,last?:CheckoutCheckpoint){
  const {state,observed}=classifyCheckout(value,actual);
  const actions:CheckoutAction[]=[];
  const result={state,actions,manual:true,interrupted:Boolean(last?.remaining.length)};
  if(state==='conflict')return result;
  if(!last){
    if(state!=='unchanged')return result;
  }else{
    if(last.subject!==binding(value))return result;
    const prior=classifyCheckout(value,last.observed);
    const remaining=prior.states.flatMap((s,i)=>s===(last.action==='reverse'?'proposed':'base')?[i]:[]);
    if(prior.state==='conflict'||digest(remaining)!==digest(last.remaining))return result;
    if(!remaining.length){
      if(last.stagedIdentity!==undefined||
        digest({...observed,unaffectedDigest:last.observed.unaffectedDigest})!==digest(last.observed))return result;
    }else{
      // A new approval covers the latest unrelated edits. The selected
      // bytes, versions, index and refs still need an exact explanation.
      const selected={...observed,unaffectedDigest:last.observed.unaffectedDigest};
      if(digest(selected)!==digest(last.observed)&&
        (!last.stagedIdentity||!matchesExchange(last.observed,selected,remaining[0],last.stagedIdentity,
        expectedContent(value,last))))return result;
    }
  }
  if(state==='unchanged')actions.push('apply');
  if(state==='mixed'&&last?.action!=='reverse')actions.push('finish');
  if(state==='mixed'||state==='applied')actions.push('reverse');
  return {...result,manual:false};
}
