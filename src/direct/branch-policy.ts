import {decodeIntegerRecord,digest,fail,isRecord,only,stale,textField,type Data} from '../contracts.ts';
import {isGitObjectId} from '../delivery/git-index.ts';
import {preserveConnectorPause} from '../connector-pacing.ts';
import type {PullBasis} from '../delivery/pull-observation.ts';
import {sensitive} from '../retrieval/runtime-rank.ts';
import {sensitiveModelInput} from '../source-checks.ts';

export type BranchPolicyTarget={provider:'github_branch_protection';port:number;project:string;branch:string};
type Relay=(port:number,path:string,signal:AbortSignal)=>Promise<Buffer>;
const invalid=():never=>fail(400,'Choose an eligible GitHub base branch and the reviewed local relay.');
const malformed=():never=>fail(400,'The relay did not supply an unambiguous branch protection response for the reviewed target.');

function safe(part:string){
  return !part.includes('..')&&!part.endsWith('.')&&!sensitive(part)&&!sensitiveModelInput(part)&&
    !/^(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|glpat-|akia|asia[A-Z0-9]{16})/i.test(part);
}
function eligible(project:string,branch:string){
  return typeof project==='string'&&typeof branch==='string'&&project.length<=140&&branch.length<=120&&
    /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[a-z0-9_][a-z0-9_.-]{0,99}$/i.test(project)&&
    project.split('/').every(safe)&&!/(?:^|\/)(?:users|home|private|var|tmp)\//i.test(branch)&&
    branch.split('/').every(part=>
      /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(part)&&!part.endsWith('.lock')&&safe(part));
}
function path(project:string,branch:string){
  if(!eligible(project,branch))return invalid();
  return '/repos/'+project+'/branches/'+encodeURIComponent(branch)+'/protection';
}

// The relay also checks this spelling independently. Only branch separators
// may be escaped, exactly once, in a single URL segment.
export function isBranchPolicyPath(value:string){
  if(typeof value!=='string'||value.length>512)return false;
  const parts=/^\/repos\/([^/]+\/[^/]+)\/branches\/([^/]+)\/protection$/.exec(value);
  if(!parts)return false;
  const project=parts[1],branch=parts[2].replaceAll('%2F','/');
  return eligible(project,branch)&&path(project,branch)===value;
}

function route(target:BranchPolicyTarget){
  only(target,'provider port project branch');
  if(target.provider!=='github_branch_protection'||!Number.isSafeInteger(target.port)||target.port<1024||target.port>65535)
    return invalid();
  return path(target.project,target.branch);
}
export function branchPolicyEndpoint(target:BranchPolicyTarget){
  const suffix=route(target);
  return 'http://127.0.0.1:'+target.port+suffix;
}

function name(value:unknown){
  const label=textField(value,120);
  if(label!==label.trim()||/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(label))return malformed();
  return label;
}
function ambiguous(names:string[]){
  return new Set(names.map(label=>label.normalize('NFKC').toLowerCase().replace(/\s+/gu,' '))).size!==names.length;
}
function reviewedChecks(basis:PullBasis){
  const {target,requiredChecks}=basis;
  if(target.provider!=='github'||!isGitObjectId(target.baseCommit)||
    ![target.repoId,target.accountId].every(key=>typeof key==='string'&&/^[1-9]\d{0,15}$/.test(key)&&Number.isSafeInteger(Number(key)))||
    !Array.isArray(requiredChecks)||!requiredChecks.length||requiredChecks.length>32||ambiguous(requiredChecks.map(name)))
    return invalid();
  return requiredChecks;
}

export function branchPolicyTarget(basis:PullBasis,port:unknown):BranchPolicyTarget{
  reviewedChecks(basis);
  if(typeof port!=='number')return invalid();
  const target:BranchPolicyTarget={provider:'github_branch_protection',port,project:basis.target.repository,branch:basis.target.base};
  route(target);
  return target;
}

function record(value:unknown,keys:string){
  if(!isRecord(value))return malformed();
  only(value,keys);
  return value;
}
const clock=(at:unknown):at is number=>typeof at==='number'&&Number.isSafeInteger(at)&&at>0&&at<=253402300799999;
function identity(value:unknown,expected:string){
  if(typeof value!=='number'||!Number.isSafeInteger(value)||String(value)!==expected)return malformed();
}

// Native protection data identifies a route, not the repository's immutable
// identity or current tip. Require both supplemental relay assertions. They
// are not new branch evidence for a saved CI policy or delivery proof.
function verifyScope(row:Data,basis:PullBasis){
  const {repository,repoId,accountId,base,baseCommit}=basis.target;
  const api='https://api.github.com/repos/'+repository;
  const url='https://api.github.com'+path(repository,base);
  const repo=record(row.repository,'id full_name owner name url');
  const owner=record(repo.owner,'id login');
  identity(repo.id,repoId);
  identity(owner.id,accountId);
  const branch=record(row.branch,'name commit protected');
  const commit=record(branch.commit,'sha url');
  // Other native settings may accompany this field. Never project them,
  // follow linked resources, or accept a second asserted policy here.
  const protection=record(row.protection,'url required_status_checks enforce_admins required_pull_request_reviews '+
    'restrictions required_linear_history required_signatures allow_force_pushes allow_deletions block_creations '+
    'required_conversation_resolution lock_branch allow_fork_sync');
  const [login,project]=repository.split('/');
  if(repo.full_name!==repository||repo.name!==undefined&&repo.name!==project||repo.url!==undefined&&repo.url!==api||
    owner.login!==undefined&&owner.login!==login||branch.name!==base||
    branch.protected!==undefined&&branch.protected!==true||
    !isGitObjectId(commit.sha)||commit.sha.length!==baseCommit.length||
    commit.url!==undefined&&commit.url!==api+'/commits/'+commit.sha||
    protection.url!==url)
    return malformed();
  return {url,baseMoved:commit.sha!==baseCommit};
}

function list(value:unknown){
  if(!Array.isArray(value)||value.length>128)return malformed();
  return value as unknown[];
}

// The retained v3 policy binds names only. A provider app ID cannot prove
// which app ran a job. Legacy contexts lose even the app restriction.
function statusChecks(value:unknown,url:string,expected:string[]){
  if(value==null)return;
  const rule=record(value,'url strict contexts contexts_url checks');
  const expectedURL=url+'/required_status_checks';
  if(rule.url!==undefined&&rule.url!==expectedURL||
    rule.contexts_url!==undefined&&rule.contexts_url!==expectedURL+'/contexts'||
    rule.strict!==undefined&&typeof rule.strict!=='boolean')return malformed();
  const contexts=rule.contexts===undefined?undefined:list(rule.contexts).map(name);
  let unbound=false;
  const checks=rule.checks===undefined?undefined:list(rule.checks).map(item=>{
    const check=record(item,'context app_id');
    const app=check.app_id;
    if(app==null||app===-1)unbound=true;
    else if(!Number.isSafeInteger(app)||app<1)return malformed();
    return name(check.context);
  });
  if(!contexts&&!checks)return;
  const strict:boolean|undefined=rule.strict;
  if(!contexts||!checks||ambiguous(contexts)||ambiguous(checks)||
    contexts.length!==checks.length||!contexts.every(label=>checks.includes(label))){
    return {strict,origins:'ambiguous' as const};
  }
  const missingCount=expected.filter(label=>!checks.includes(label)).length;
  const additionalCount=checks.filter(label=>!expected.includes(label)).length;
  return {strict,origins:unbound||!checks.length?'unspecified' as const:'reported_apps' as const,
    reportedCount:checks.length,missingCount,additionalCount};
}

export function compareBranchPolicy(basis:PullBasis,input:unknown,now=Date.now()){
  const expected=reviewedChecks(basis);
  const row=record(input,'version observedAt repository branch protection');
  const {observedAt}=row;
  if(row.version!==1||!clock(observedAt)||!clock(now)||!clock(basis.evidenceAt))return malformed();
  const {url,baseMoved}=verifyScope(row,basis);
  const common={version:1,origin:'supplied_relay',ciStatus:basis.ciStatus,reviewedCount:expected.length,
    protectionRevisionVerified:false,originsVerified:false,effectiveRulesVerified:false,
    submissionAllowed:false,applicationAllowed:false,executionAllowed:false,retryAllowed:false,effects:[]} as const;
  if(observedAt>now||observedAt<Math.max(now-60_000,basis.evidenceAt))
    return {...common,status:'unknown' as const,reason:'Collect a current observation after the reviewed branch evidence.'};
  const observed={...common,observedAt,baseMoved};
  if(baseMoved)return {...observed,status:'moved' as const,
    reason:'The relay reports a different base commit. Refresh branch and CI evidence together.'};
  const rules=statusChecks(row.protection.required_status_checks,url,expected);
  if(!rules)return {...observed,status:'unknown' as const,
    reason:'The response does not establish a required status check inventory. Effective rules remain unknown.'};
  const result={...observed,...rules};
  if(rules.origins==='ambiguous'||rules.strict===undefined||rules.origins==='unspecified'&&rules.reportedCount)
    return {...result,status:'ambiguous' as const,
      reason:'The check inventories, app restrictions or strict setting are incomplete or ambiguous.'};
  if(rules.missingCount||rules.additionalCount)return {...result,status:'changed' as const,
    reason:'The reported check names differ from the supplied policy. Review the missing or additional requirements.'};
  return {...result,status:'names_match' as const,
    reason:'Only required check names agree. App identity, protection revision and effective rules remain unverified.'};
}
export type BranchPolicyObservation=ReturnType<typeof compareBranchPolicy>;

// The caller owns one-use consent and passes the shared loopback-only reader.
// No provider field, caller URL or error response can select another path.
export async function readBranchPolicyObservation(target:BranchPolicyTarget,basis:PullBasis,abort:AbortSignal,relayBytes:Relay){
  const suffix=route(target);
  if(digest(target)!==digest(branchPolicyTarget(basis,target.port)))stale();
  const signal=AbortSignal.any([abort,AbortSignal.timeout(4000)]),deadline=performance.now()+4000,start=Date.now();
  try{
    signal.throwIfAborted();
    const bytes=await relayBytes(target.port,suffix,signal);
    signal.throwIfAborted();
    if(!bytes.length||bytes.length>64*1024)return malformed();
    const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    const comparison=compareBranchPolicy(basis,decodeIntegerRecord(raw));
    if(Date.now()<start||performance.now()>=deadline)return malformed();
    signal.throwIfAborted();
    return comparison;
  }catch(error){
    preserveConnectorPause(error,signal);
    fail(503,'The reviewed branch protection could not be compared. No conclusion about missing protection is available.');
  }
}
