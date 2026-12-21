// Creation has no pull request number yet. Keep this intent distinct
// from a read of an existing pull request and its mutable provider fields.
import {digest,fail,id,only,revisionText,textField,type Data} from '../contracts.ts';
import {isBranchPolicyPath} from '../direct/branch-policy.ts';
import {forgeIntent} from '../delivery/forge.ts';
import {isGitObjectId} from '../delivery/git-index.ts';
import {checkoutPaths,type PatchTarget} from '../delivery/patch.ts';
import {portablePatch} from '../delivery/portable.ts';
import {sensitiveModelInput} from '../source-checks.ts';

export type ForgeTarget={
  provider:'github';accountId:string;repoId:string;repository:string;base:string;head:string;
  baseCommit:string;headCommit:string;baseDigest:string;headDigest:string;protectionRevision:string;
};
export type ForgeFile={path:string;beforeDigest:string;afterDigest:string};
export type Conditions={
  revision:string;observedAt:number;requiredChecks:string[];
  checks:{name:string;baseCommit:string;headCommit:string;outcome:'passed'|'failed'|'pending'}[];
};
export type ForgeSource=Conditions&{target:ForgeTarget;files:ForgeFile[]};
export type ForgeBasis={
  scope:string[];authority:string;deliveryId:string;revision:string;proofId:string;
  patch:PatchTarget;pr:{title:string;body:string;rollback:string};target:ForgeTarget;requiredChecks:string[];
  verification?:{digest:string;expiresAt:number};
};
export function requireForge(value:unknown):asserts value{
  if(!value)fail(409,'Review the current repository, change, approval and check evidence again.','FORGE_BLOCKED');
}
export const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export const instant=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0;
export function destination(repository:string,accountId:string,repoId:string,base:string,head:string){
  requireForge([accountId,repoId].every(k=>typeof k==='string'&&/^[1-9][0-9]{0,15}$/.test(k)&&Number.isSafeInteger(Number(k)))&&
    typeof repository==='string'&&base!==head&&[base,head].every(ref=>typeof ref==='string'&&
      isBranchPolicyPath('/repos/'+repository+'/branches/'+encodeURIComponent(ref)+'/protection')));
  return digest(['rig.forge-pair.v1',accountId,repoId,base,head]);
}
function target(t:ForgeTarget){
  only(t,'provider accountId repoId repository base head baseCommit headCommit baseDigest headDigest protectionRevision');
  requireForge(t.provider==='github'&&isGitObjectId(t.baseCommit)&&isGitObjectId(t.headCommit)&&
    t.baseCommit.length===t.headCommit.length&&t.baseCommit!==t.headCommit&&hex(t.baseDigest)&&hex(t.headDigest)&&
    t.baseDigest!==t.headDigest&&/^[a-zA-Z0-9_][a-zA-Z0-9_.:@/-]*$/.test(textField(t.protectionRevision,120)));
  return destination(t.repository,t.accountId,t.repoId,t.base,t.head);
}
function checks(names:string[]){
  requireForge(Array.isArray(names)&&names.length>0&&names.length<=32);
  const keys=names.map(name=>{
    requireForge(textField(name,120)===name.trim()&&!/[\p{Cc}\p{Cf}]/u.test(name)&&!sensitiveModelInput(name));
    return name.normalize('NFKC').toLowerCase().replace(/\s+/gu,' ');
  });
  requireForge(new Set(keys).size===keys.length);
}
export function publicationText(title:string,body:string){
  textField(title,160);textField(body,10000);
  requireForge(!/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(title)&&title===title.trim()&&
    [title,body].every(s=>!sensitiveModelInput(s)&&!/[\x00-\x08\x0b-\x1f\x7f\p{Cf}]|\b(?:cookie|authorization|password|secret)\s*[:=]|\/(?:Users|home|private|var|tmp)\//iu.test(s)));
  return {title,body};
}
export function fileCommitments(files:ForgeFile[]){
  return {baseDigest:digest(files.map(f=>[f.path,f.beforeDigest])),headDigest:digest(files.map(f=>[f.path,f.afterDigest]))};
}
export function inspectSource(input:ForgeSource){
  only(input,'target revision observedAt requiredChecks checks files');
  const {target:t,files,observedAt,revision,requiredChecks,checks:rows}=input;
  const pair=target(t);
  requireForge(instant(observedAt)&&revisionText(revision)&&Array.isArray(files)&&files.length>0&&files.length<=10);
  checkoutPaths(files.map(f=>{
    only(f,'path beforeDigest afterDigest');
    requireForge(hex(f.beforeDigest)&&hex(f.afterDigest)&&f.beforeDigest!==f.afterDigest);
    return {name:f.path};
  }));
  const commitments=fileCommitments(files);
  requireForge(t.baseDigest===commitments.baseDigest&&t.headDigest===commitments.headDigest);
  checks(requiredChecks);
  requireForge(Array.isArray(rows)&&rows.length<=32);
  if(rows.length)checks(rows.map(c=>c.name));
  for(const row of rows){
    only(row,'name baseCommit headCommit outcome');
    requireForge(isGitObjectId(row.baseCommit)&&isGitObjectId(row.headCommit)&&
      ['passed','failed','pending'].includes(row.outcome));
  }
  const passed=requiredChecks.length===rows.length&&requiredChecks.every(name=>
    rows.some(c=>c.name===name&&c.outcome==='passed'&&c.baseCommit===t.baseCommit&&c.headCommit===t.headCommit));
  const stamp=digest(['rig.controlled-forge.v1',revision,t,files,requiredChecks,rows]);
  return {pair,stamp,passed};
}
export function forgeOwner(scope:readonly string[],deliveryId:string,authority:string){
  requireForge(Array.isArray(scope)&&scope.length===5&&scope.slice(0,4).every(id)&&textField(scope[4],160)&&
    hex(authority)&&id(deliveryId));
  return digest(['rig.forge-owner.v2',scope,deliveryId,authority]);
}
export function pinBasis(b:ForgeBasis){
  only(b,'scope authority deliveryId revision proofId patch pr target requiredChecks verification');
  const {scope,authority,deliveryId,revision,proofId,patch,pr,target:t,requiredChecks}=b;
  const owner=forgeOwner(scope,deliveryId,authority);
  requireForge(revisionText(revision)&&id(proofId));
  if(b.verification!==undefined){
    only(b.verification,'digest expiresAt');
    requireForge(hex(b.verification.digest)&&instant(b.verification.expiresAt)&&b.verification.expiresAt>Date.now());
  }
  const pair=target(t);
  requireForge(patch.repository===t.repository&&patch.base===t.base&&patch.head===t.head&&
    patch.baseDigest===t.baseDigest&&patch.headDigest===t.headDigest);
  checks(requiredChecks);
  only(pr,'title body rollback');
  textField(pr.rollback,2000);
  const text=publicationText(pr.title,pr.body);
  const {sha256:patchSha256,previewDigest}=portablePatch(patch,scope,deliveryId,revision,proofId,'forward');
  const {bundleDigest}=patch;
  const intent=forgeIntent(scope,deliveryId,revision,bundleDigest,t,text);
  const pin=digest([owner,revision,proofId,pr,previewDigest,requiredChecks,intent,b.verification??null]);
  return {owner,pair,pin,intent,text,patchSha256,bundleDigest};
}

// Call from a trusted selector on every recheck with a fresh delivery.get.
// A private review is necessary, but not the operator's approval to post.
export function forgeBasis(scope:string[],authority:string,view:Data,target:ForgeTarget,requiredChecks:string[]):ForgeBasis{
  requireForge(view.status==='reviewed'&&view.proof?.current===true&&view.proof.type==='private_review'&&
    view.proof.bundleDigest===view.bundle?.bundleDigest&&view.proof.reviewedBy===scope[4]&&
    !view.evidenceBlock&&view.ci?.status!=='reported_fail'&&!view.critique?.openQuestions?.length);
  const basis:ForgeBasis={scope,authority,deliveryId:view.deliveryId,revision:view.revision,proofId:view.proof.proofId,
    patch:view.bundle,pr:view.pr,target,requiredChecks};
  pinBasis(basis);
  return structuredClone(basis);
}
