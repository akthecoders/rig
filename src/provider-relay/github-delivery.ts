// A delivery observation and a narrative record use distinct grants even
// when GitHub spells their PR routes identically. Never follow a vendor URL.
import {z} from 'zod';
import {decodeIntegerRecord,digest,isRecord,textField,type Data} from '../contracts.ts';
import {readGitHubRunFields} from '../delivery/github-actions.ts';
import {isGitObjectId} from '../delivery/git-index.ts';
import {isBranchPolicyPath} from '../direct/branch-policy.ts';
import {directTarget,type DirectTarget} from '../direct/index.ts';
import {sensitiveModelInput} from '../source-checks.ts';
import type {Read} from './records.ts';
import {AccessLost,ensure,ProviderRateLimit} from './service.ts';

const identifier=z.string().regex(/^[1-9][0-9]{0,15}$/).refine(x=>Number.isSafeInteger(Number(x)));
const ref=z.string().min(1).max(120).regex(/^[A-Za-z0-9]/);
const rule=z.strictObject({
  repository:ref,accountId:identifier,repoId:identifier,base:ref,head:ref,
  pullRequestId:identifier,recordId:identifier,
  run:z.strictObject({runId:identifier,workflowId:identifier}).optional()
});
export type GitHubDelivery=z.infer<typeof rule>;

function checks(input:unknown){
  ensure(isRecord(input)&&typeof input.strict==='boolean'&&Array.isArray(input.contexts)&&Array.isArray(input.checks)&&
    input.checks.length>0&&input.checks.length<=32&&input.contexts.length===input.checks.length);
  const keys=new Set<string>();
  const checks=input.checks.map(item=>{
    ensure(isRecord(item)&&Number.isSafeInteger(item.app_id)&&item.app_id>0);
    const context=textField(item.context,120),key=context.normalize('NFKC').toLowerCase().replace(/\s+/gu,' ');
    ensure(context===context.trim()&&!/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(context)&&!sensitiveModelInput(context)&&
      !/:\/\/|\/(?:Users|home|private|var|tmp)\/|\b(?:authorization|cookie|secret|token)\s*[:=]/i.test(context)&&
      !keys.has(key)&&input.contexts.includes(context));
    keys.add(key);
    return {context,app_id:item.app_id as number};
  }).sort((a,b)=>a.context<b.context?-1:a.context>b.context?1:0);
  return {strict:input.strict,contexts:checks.map(c=>c.context),checks};
}

// GitHub does not supply a monotonic protection revision here. The same
// fingerprint must be used by the independently reviewed policy snapshot.
// It covers this check inventory and strictness only, never effective rules.
export function githubProtectionRevision(requiredStatusChecks:unknown){
  return 'rig-gh-'+digest(['rig.github.required-checks.v1',checks(requiredStatusChecks)]);
}

function timestamp(value:unknown){
  ensure(typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value));
  const at=Date.parse(value);
  ensure(at>0&&new Date(at).toISOString()===value.replace(/(\d\d:\d\d:\d\d)Z$/,'$1.000Z'));
  return at;
}

export function githubDelivery(input:unknown,records:Iterable<DirectTarget>){
  if(input===undefined)return;
  const {repository,accountId,repoId,base,head,pullRequestId,recordId,run}=rule.parse(input);
  directTarget({provider:'github_pull',port:1024,project:repository,number:Number(pullRequestId)});
  const root='/repos/'+repository,api='https://api.github.com'+root;
  const branch=(name:string)=>root+'/branches/'+encodeURIComponent(name)+'/protection';
  ensure(base!==head&&isBranchPolicyPath(branch(base))&&isBranchPolicyPath(branch(head)));
  for(const target of records)ensure(target.provider!=='github_pull'||target.project.toLowerCase()!==repository.toLowerCase()||
    String(target.number)!==pullRequestId);
  const prPath=root+'/pulls/'+pullRequestId,policyPath=branch(base);
  const runPath=run&&root+'/actions/runs/'+run.runId;
  const tip=(name:string)=>root+'/git/ref/heads/'+name;
  const paths=new Set([prPath,policyPath,...(runPath?[runPath]:[])]);
  const upstream=new Set([...paths,root,tip(base),tip(head)]);
  const [login,name]=repository.split('/');
  const repo=Object.freeze({id:Number(repoId),full_name:repository,owner:Object.freeze({id:Number(accountId),login})});
  function sameRepo(row:unknown){
    if(!isRecord(row)||row.id!==repo.id||row.full_name!==repository||row.owner?.id!==repo.owner.id||
       row.owner.login!==login||row.name!==undefined&&row.name!==name||row.url!==undefined&&row.url!==api||
       row.disabled!==undefined&&row.disabled!==false||row.permissions!==undefined&&row.permissions?.pull!==true||
       row.private!==undefined&&typeof row.private!=='boolean'||
       row.visibility!==undefined&&(!['public','internal','private'].includes(row.visibility)||
         row.private!==undefined&&row.private!==(row.visibility!=='public')))
      throw new AccessLost();
    return repo;
  }
  function sameSide(row:unknown,ref:string){
    ensure(isRecord(row)&&row.ref===ref&&isGitObjectId(row.sha)&&(row.label===undefined||row.label===login+':'+ref));
    return {ref,sha:row.sha,repo:sameRepo(row.repo)};
  }
  function pull(row:Data){
    const {id,number,url,state,draft,merged,closed_at,merged_at,created_at,updated_at}=row;
    ensure(id===Number(recordId)&&number===Number(pullRequestId)&&url==='https://api.github.com'+prPath&&
      (row.html_url===undefined||row.html_url==='https://github.com/'+repository+'/pull/'+pullRequestId)&&
      (row.issue_url===undefined||row.issue_url===api+'/issues/'+pullRequestId)&&
      typeof draft==='boolean'&&typeof merged==='boolean'&&(state==='open'||state==='closed'));
    const created=timestamp(created_at),updated=timestamp(updated_at);
    const closed=closed_at===null?undefined:timestamp(closed_at),joined=merged_at===null?undefined:timestamp(merged_at);
    ensure(created<=updated&&updated<=Date.now()&&(state==='closed')===!!closed&&merged===!!joined&&
      (!closed||closed>=created&&closed<=updated)&&(!joined||!draft&&closed&&joined>=created&&joined<=closed));
    const left=sameSide(row.base,base),right=sameSide(row.head,head);
    ensure(left.sha.length===right.sha.length);
    return {id,number,url,state,draft,merged,closed_at,merged_at,created_at,updated_at,
      titleDigest:digest(textField(row.title,256)),bodyDigest:digest(row.body===null?null:textField(row.body,32768,true)),
      base:left,head:right};
  }
  function workflow(row:Data){
    ensure(run&&row.id===Number(run.runId)&&row.workflow_id===Number(run.workflowId)&&
      (row.html_url===undefined||row.html_url==='https://github.com/'+repository+'/actions/runs/'+run.runId)&&
      Array.isArray(row.pull_requests)&&row.pull_requests.length===1);
    const pr=row.pull_requests[0];
    ensure(isRecord(pr)&&pr.id===Number(recordId)&&isGitObjectId(pr.base?.sha)&&
      isGitObjectId(pr.head?.sha)&&pr.base.sha.length===pr.head.sha.length);
    const data=readGitHubRunFields(row,{provider:'github',accountId,repoId,repository,base,head,pullRequestId,
      baseCommit:pr.base.sha,headCommit:pr.head.sha},Date.now());
    if(row.path!==undefined){
      const path=textField(row.path,512);
      ensure(/^\.github\/workflows\/[A-Za-z0-9_. -]+\.ya?ml$/.test(path)&&!sensitiveModelInput(path));
    }
    ensure(row.run_number===undefined||Number.isSafeInteger(row.run_number)&&row.run_number>0);
    const side=(ref:string,sha:string)=>({ref,sha,repo:{id:repo.id}});
    return {id:row.id,workflow_id:row.workflow_id,run_attempt:data.attempt,url:data.url,event:'pull_request',
      ...(row.path!==undefined&&{path:row.path}),...(row.run_number!==undefined&&{run_number:row.run_number}),
      created_at:row.created_at,run_started_at:row.run_started_at,updated_at:row.updated_at,
      status:data.status,conclusion:data.conclusion,head_branch:head,head_sha:pr.head.sha,
      repository:sameRepo(row.repository),head_repository:sameRepo(row.head_repository),
      pull_requests:[{id:pr.id,number:pr.number,base:side(base,pr.base.sha),head:side(head,pr.head.sha)}]};
  }
  function protection(row:Data){
    const url='https://api.github.com'+policyPath;
    const exact=(value:unknown,suffix='')=>value===url+suffix||value===api+'/branches/'+base+'/protection'+suffix;
    const required=row.required_status_checks;
    ensure(exact(row.url)&&isRecord(required)&&
      (required.url===undefined||exact(required.url,'/required_status_checks'))&&
      (required.contexts_url===undefined||exact(required.contexts_url,'/required_status_checks/contexts')));
    return {url,required_status_checks:checks(required)};
  }

  async function query(path:string,read:Read,signal:AbortSignal):Promise<Data>{
    ensure(path===prPath||path===policyPath||runPath&&path===runPath);
    // These are the upper bounds shown at consent. Each includes two
    // repository access checks bracketing two independent samples.
    const maxReads=path===prPath?10:path===policyPath?6:4;
    const until=performance.now()+3200;
    signal=AbortSignal.any([signal,AbortSignal.timeout(3200)]);
    let count=0,wall=Date.now();
    function check(){
      signal.throwIfAborted();
      const now=Date.now();
      ensure(now>=wall&&performance.now()<until);
      wall=now;
    }
    async function get(route:string){
      check();
      ensure(++count<=maxReads&&upstream.has(route));
      let abort:()=>void;
      const cancelled=new Promise<never>((_,reject)=>{
        abort=()=>reject(Error('GitHub comparison unavailable.'));
        signal.addEventListener('abort',abort,{once:true});
      });
      let text:string;
      try{text=await Promise.race([cancelled,read('github_delivery',route)])}
      finally{signal.removeEventListener('abort',abort!)}
      check();
      ensure(Buffer.byteLength(text)<=512*1024);
      const row=decodeIntegerRecord(text);
      ensure(!('error' in row||'errors' in row||'message' in row||'warnings' in row));
      return row;
    }
    async function scope(){
      const row=await get(root);
      sameRepo(row);
      if(row.url!==api||row.name!==name||row.permissions===undefined&&row.private!==false)throw new AccessLost();
      return digest([row.permissions,row.role_name,row.visibility,row.private,row.archived]);
    }
    async function ref(name:string){
      const row=await get(tip(name)),object=row.object;
      ensure(row.ref==='refs/heads/'+name&&row.url===api+'/git/refs/heads/'+name&&isRecord(object)&&
        object.type==='commit'&&isGitObjectId(object.sha)&&object.url===api+'/git/commits/'+object.sha);
      return object.sha;
    }
    // Do not let an early malformed sibling hide a withdrawal or provider
    // pause on the other request. No new pair starts after either failure.
    async function both<A,B>(one:Promise<A>,two:Promise<B>):Promise<[A,B]>{
      const [a,b]=await Promise.allSettled([one,two]);
      const failed=[a,b].filter(item=>item.status==='rejected');
      for(const item of failed)if(item.reason instanceof AccessLost)throw item.reason;
      for(const item of failed)if(item.reason instanceof ProviderRateLimit)throw item.reason;
      if(a.status==='rejected')throw a.reason;
      if(b.status==='rejected')throw b.reason;
      return [a.value,b.value];
    }
    // Compare two independent samples of the selected fields, bracketed
    // by identity and permission checks. This is not an atomic snapshot.
    async function sample(){
      if(runPath&&path===runPath)return {kind:'run' as const,run:workflow(await get(runPath))};
      if(path===policyPath){
        const [left,policy]=await both(ref(base),get(policyPath));
        return {kind:'branch' as const,left,policy:protection(policy)};
      }
      const [left,right]=await both(ref(base),ref(head));
      const [pr,policy]=await both(get(prPath),get(policyPath));
      const request=pull(pr);
      ensure(left.length===right.length&&left.length===request.base.sha.length);
      return {kind:'pull' as const,left,right,request,policy:protection(policy)};
    }
    const first=await scope(),snapshot=await sample();
    ensure(digest(snapshot)===digest(await sample()));
    if(await scope()!==first)throw new AccessLost();
    check();
    const observedAt=wall;
    if(snapshot.kind==='run')return {version:1,observedAt,run:snapshot.run};
    if(snapshot.kind==='branch')return {version:1,observedAt,repository:repo,
      branch:{name:base,commit:{sha:snapshot.left}},protection:snapshot.policy};
    const source={provider:'github',accountId,repoId,repository,observedAt};
    const observed=(ref:string,commit:string)=>({...source,source:'branch_ref',ref,commit});
    const required=snapshot.policy.required_status_checks;
    return {version:2,observedAt,pull:snapshot.request,branchTips:{base:observed(base,snapshot.left),head:observed(head,snapshot.right)},
      protection:{...source,ref:base,requiredChecks:required.contexts,protectionRevision:githubProtectionRevision(required)}};
  }
  return {paths,upstream,query};
}
