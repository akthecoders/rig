// Operator enrollment is private and ephemeral. The client can review an
// exact selection, request those GETs, then approve a dated local update.
// No file contents, checkout identifiers or workspace paths go upstream.
import {randomUUID} from 'node:crypto';
import {isIPv4} from 'node:net';
import type {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import {decodeIntegerRecord,digest,fail,id,only,stale,type Data} from '../contracts.ts';
import {mapAuthority,projectContext} from '../context/index.ts';
import {numberField,type Binding,type RemoteRef} from '../context/model.ts';
import {isGitObjectId} from '../delivery/git-index.ts';
import {AccessLost,authorizedProvider,contextSchema,loopbackProvider,ProviderRateLimit,type ProviderService} from '../provider-relay/service.ts';
import {sensitiveModelInput} from '../source-checks.ts';
import {destination,hex,instant} from './basis.ts';
import {trackedGitHub,type TrackedSource} from './tracked.ts';

const uuid=z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
const enrollment=z.strictObject({
  version:z.literal(1),context:contextSchema,
  origin:z.union([z.strictObject({port:z.number().int().min(1024).max(65535)}),z.strictObject({
    address:z.string().refine(s=>isIPv4(s)&&!/^(?:0|127|169\.254|22[4-9]|23\d|24\d|25[0-5])\./.test(s)),
    serverName:z.literal('api.github.com'),authorization:z.string().regex(/^Bearer [A-Za-z0-9_.~+/=-]{1,2048}$/)
  })]),
  sources:z.array(z.strictObject({
    projectId:uuid,sourceId:uuid,checkoutInstance:z.string().refine(hex),
    checkoutGeneration:z.string().regex(/^[1-9]\d{0,17}$/),
    accountId:z.string(),repoId:z.string(),repository:z.string(),base:z.string(),head:z.string(),
    baseCommit:z.string().refine(isGitObjectId),headCommit:z.string().refine(isGitObjectId),
    baseServiceId:uuid.optional(),headServiceId:uuid.optional()
  })).min(1).max(8)
});
type Source=z.infer<typeof enrollment>['sources'][number];
function tracked({checkoutInstance,baseServiceId,headServiceId,...source}:Source):TrackedSource{return source}
function paths(s:Source){
  const repo='/repos/'+s.repository;
  return [repo,repo+'/git/ref/heads/'+s.base,repo+'/git/ref/heads/'+s.head];
}
function unavailable():never{throw Error('The approved repository pairing is unavailable.')}
function validate(sources:Source[]){
  const first=sources[0],seen=new Set<string>(),repos=new Set<string>(),names=new Set<string>();
  for(const s of sources){
    destination(s.repository,s.accountId,s.repoId,s.base,s.head);
    if(s.projectId!==first.projectId||s.checkoutGeneration!==first.checkoutGeneration||
      s.baseCommit.length!==s.headCommit.length||!s.baseServiceId&&!s.headServiceId||
      names.has(s.repository.toLowerCase())||repos.has(s.repoId))unavailable();
    for(const key of [s.sourceId,s.baseServiceId,s.headServiceId])if(key){
      if(seen.has(key))unavailable();
      seen.add(key);
    }
    names.add(s.repository.toLowerCase());repos.add(s.repoId);
  }
}
function grant(input:unknown,authorized:()=>boolean){
  const parsed=enrollment.safeParse(input);
  if(!parsed.success)unavailable();
  const {context,origin,sources}=parsed.data,started=Date.now(),life=context.expiresAt-started;
  if(life<=0||life>900000||sensitiveModelInput(context.organization)||sensitiveModelInput(context.subject)||
    authorized()!==true)unavailable();
  validate(sources);
  const until=performance.now()+life,end=new AbortController(),allowed=new Set(sources.flatMap(paths));
  const timer=setTimeout(stop,life).unref();
  function stop(){
    clearTimeout(timer);
    if('authorization' in origin)origin.authorization='';
    end.abort();
  }
  function valid(){
    try{
      if(!end.signal.aborted&&Date.now()>=started&&Date.now()<context.expiresAt&&performance.now()<until&&
        authorized()===true)return true;
    }catch{/* Expired or withdrawn startup session. */}
    stop();return false;
  }
  const get='port' in origin?loopbackProvider(origin.port):authorizedProvider((subject,provider,path)=>
    provider==='github_refs'&&allowed.has(path)&&digest(subject)===digest(context)&&valid()?origin:undefined);
  let paused=0;
  const service:ProviderService=async(request,signal,current)=>{
    if(!valid()||request.provider!=='github_refs'||!allowed.has(request.path)||digest(request.context)!==digest(context))
      throw new AccessLost();
    const wait=paused-performance.now();
    if(wait>0)throw new ProviderRateLimit(Math.ceil(wait/1000));
    // A reviewed map can be replaced while a socket is connecting.
    // Carry its authority all the way to the relay's last pre-send check.
    let detached=false;
    const scoped=()=>{
      try{
        if(!detached&&!signal.aborted&&valid()&&current?.()===true)return true;
      }catch{/* Discard this selection. */}
      detached=true;
      return false;
    };
    try{return await get(request,signal,scoped)}
    catch(error){
      if(error instanceof AccessLost&&!detached)stop();
      if(error instanceof ProviderRateLimit){
        // Reviewed calls in separate contexts can finish out of order.
        // Keep the longest deadline without extending it on early retries.
        const now=performance.now(),remaining=Math.ceil((paused-now)/1000);
        paused=Math.max(paused,now+error.seconds*1000);
        if(remaining>error.seconds)throw new ProviderRateLimit(remaining);
      }
      throw error;
    }
  };
  return {context,sources,service,stop,valid,signal:end.signal,
    origin:'port' in origin?'http://127.0.0.1:'+origin.port:'https://api.github.com'};
}
type Grant=ReturnType<typeof grant>;
let paired:Grant|undefined;
export function pairForgeMap(input:unknown,authorized:()=>boolean){
  if(paired)unavailable();
  const approved=grant(input,authorized);
  paired=approved;
  approved.signal.addEventListener('abort',()=>{if(paired===approved)paired=undefined},{once:true});
  return approved.stop;
}

type Slot={binding:Binding;ref:string;side:'base'|'head'};
type Selection={source:Source;slots:Slot[];local:{commit:string;branch:string|null;checkedAt:number}};
type Proposal=RemoteRef&{sourceId:string;previousCommit?:string};
const week=7*86400_000;
function selection(s:Source,bindings:Map<string,Binding>,now:number):Selection|undefined{
  const repo=bindings.get(s.sourceId),checkout=repo?.checkout;
  const live=(row:Binding)=>row.expiresAt===null||row.expiresAt>now;
  if(!repo||repo.kind!=='repo'||repo.mode!=='snapshot'||!live(repo)||!checkout||checkout.instance!==s.checkoutInstance||
    !isGitObjectId(checkout.commit)||checkout.commit.length!==s.baseCommit.length||!hex(checkout.selectionDigest)||
    !instant(repo.checkedAt)||repo.checkedAt>now)return;
  const slots:Slot[]=[];
  for(const side of ['base','head'] as const){
    const key=side==='base'?s.baseServiceId:s.headServiceId;
    if(!key)continue;
    const binding=bindings.get(key),name=s[side],qualified='refs/heads/'+name;
    if(!binding||binding.kind!=='service'||binding.mode!=='reference'||!live(binding)||
      binding.deployment&&binding.deployment.repositorySourceId!==repo.id)continue;
    const old=binding.remote;
    const full=/^(?:refs|heads|remotes|tags|origin)\//.test(name)||/_HEAD$/.test(name)||isGitObjectId(name);
    const ref=old?.ref??(full?qualified:name);
    if(ref.length>120||ref!==qualified&&(ref!==name||full)||old&&(
      old.repositorySourceId!==repo.id||old.observedAt>now||!isGitObjectId(old.commit)||
      old.commit.length!==s.baseCommit.length))continue;
    slots.push({binding,side,ref});
  }
  if(!slots.length)return;
  const {commit,branch}=checkout;
  return {source:s,slots,local:{commit,branch,checkedAt:repo.checkedAt}};
}

type Reading=Awaited<ReturnType<ReturnType<typeof trackedGitHub>['refresh']>>;
type Preview={rows:Reading['rows'];proposals:Proposal[];visibility:Map<string,string>};
type Review={p:string;contextId:string;generation:number;subject:string;basis:string;grant:Grant;selected:Selection[];
  token:string;start:number;expiresAt:number;until:number;end:AbortController;preview?:Preview};

export function createForgeMap(db:DatabaseSync,actor:string,authority:(project:string,contextId:string)=>string){
  const reviews=new Map<string,Review>();
  let closed=false;
  function discard(row:Review){
    if(reviews.get(row.contextId)===row)reviews.delete(row.contextId);
    row.end.abort();
  }
  function clear(p:string){
    for(const row of reviews.values())if(row.p===p)discard(row);
    if(paired?.sources[0].projectId===p)paired.stop();
  }
  function close(){
    closed=true;
    for(const row of reviews.values())discard(row);
    paired?.stop();
  }
  // A tracking stop does not necessarily advance the graph generation.
  // Include the exact prior source and grant identity, but no paths or
  // transient poll timers. Recheck this selection ahead of every GET.
  function checkoutRoots(p:string,principal:string){
    return db.prepare(`SELECT r.source_id,r.identity,t.grant_id,t.status
      FROM adaptive_map_roots r LEFT JOIN adaptive_map_tracking t
      ON t.project_id=r.project_id AND t.principal=r.principal AND t.source_id=r.source_id
      WHERE r.project_id=? AND r.principal=? ORDER BY r.source_id`).all(p,principal);
  }
  // A manual operator reference is valid only for this checkout generation.
  // Do not include source names, labels, branches, session grants or paths.
  function pairing(p:string,current:string,candidate:unknown){
    const generation=numberField(candidate,0,Number.MAX_SAFE_INTEGER);
    const principal=mapAuthority(db,p,actor);
    if(closed||principal!==actor+'@'+current)stale();
    const list=projectContext(db,p,actor).handle('context.list',{generation});
    const roots=checkoutRoots(p,principal),now=Date.now();
    let until=now+60_000;
    const sources:Array<{sourceId:string;kind:'repo'|'service';checkoutInstance?:string}>=[];
    for(const row of list.sources as Binding[]){
      if(row.expiresAt!==null&&row.expiresAt<=now)continue;
      if(row.kind==='service'&&row.mode==='reference'){
        sources.push({kind:'service',sourceId:id(row.id)});
      }else if(row.kind==='repo'&&row.mode==='snapshot'&&row.checkout&&hex(row.checkout.instance)&&
        isGitObjectId(row.checkout.commit)&&hex(row.checkout.selectionDigest)&&row.checkedAt!==null&&
        instant(row.checkedAt)&&row.checkedAt<=now&&roots.some(r=>r.source_id===row.id&&r.status!=='waiting')){
        sources.push({kind:'repo',sourceId:id(row.id),checkoutInstance:row.checkout.instance});
      }else continue;
      if(row.expiresAt!==null)until=Math.min(until,row.expiresAt);
    }
    const validForMs=until-Date.now();
    if(validForMs<=0||validForMs>60_000)stale();
    return {generation,sources,validForMs};
  }
  function inventory(p:string,generation:number,approved:Grant){
    const principal=mapAuthority(db,p,actor);
    if(principal!==actor+'@'+approved.sources[0].checkoutGeneration)return;
    const list=projectContext(db,p,actor).handle('context.list',{generation});
    const bindings=new Map<string,Binding>(list.sources.map((b:Binding)=>[b.id,b]));
    const roots=checkoutRoots(p,principal),now=Date.now();
    const selected=approved.sources.flatMap(s=>{
      if(!roots.some(r=>r.source_id===s.sourceId&&r.status!=='waiting'))return [];
      const item=selection(s,bindings,now);
      return item?[item]:[];
    });
    if(!selected.length)return;
    const inputs=selected.flatMap(s=>[bindings.get(s.source.sourceId)!,...s.slots.map(slot=>slot.binding)]);
    const basis=digest([principal,generation,inputs,roots.filter(r=>selected.some(s=>s.source.sourceId===r.source_id))]);
    const expiresAt=Math.min(approved.context.expiresAt,...inputs.map(b=>b.expiresAt??Infinity));
    return {selected,basis,expiresAt};
  }
  function valid(row:Review){
    return !closed&&reviews.get(row.contextId)===row&&paired===row.grant&&row.grant.valid()&&
      !row.end.signal.aborted&&Date.now()>=row.start&&Date.now()<row.expiresAt&&performance.now()<row.until&&
      authority(row.p,row.contextId)===row.subject;
  }
  function verify(row:Review){
    if(!valid(row)||inventory(row.p,row.generation,row.grant)?.basis!==row.basis)stale();
  }
  function review(p:string,contextId:string,args:Data){
    only(args,'generation');
    const approved=paired,subject=authority(p,contextId);
    const generation=numberField(args.generation,0,Number.MAX_SAFE_INTEGER);
    for(const row of reviews.values())if(row.contextId===contextId||Date.now()>=row.expiresAt||
      performance.now()>=row.until)discard(row);
    if(closed||!approved||approved.sources[0].projectId!==p||!approved.valid())return {available:false as const};
    const state=inventory(p,generation,approved);
    if(!state)return {available:false as const};
    if(reviews.size>=16)fail(409,'Finish the earlier repository reviews first.');
    const {selected,basis}=state,start=Date.now(),expiresAt=Math.min(start+60000,state.expiresAt);
    if(expiresAt<=start)stale();
    const token=randomUUID(),end=new AbortController();
    const row:Review={p,contextId,subject,generation,selected,basis,grant:approved,token,
      start,expiresAt,until:performance.now()+expiresAt-start,end};
    reviews.set(contextId,row);
    const timer=setTimeout(()=>discard(row),expiresAt-start).unref();
    const revoke=()=>discard(row);
    approved.signal.addEventListener('abort',revoke,{once:true});
    end.signal.addEventListener('abort',()=>{
      clearTimeout(timer);
      approved.signal.removeEventListener('abort',revoke);
    },{once:true});
    const sources=selected.map(({source:s,slots,local})=>{
      const {sourceId,repository,accountId,repoId,base,head,baseCommit,headCommit}=s;
      return {sourceId,repository,accountId,repoId,base,head,baseCommit,headCommit,local,paths:paths(s),
        ...slots.some(b=>b.side==='base')&&{baseServiceId:s.baseServiceId},
        ...slots.some(b=>b.side==='head')&&{headServiceId:s.headServiceId}};
    });
    const {organization,subject:account}=approved.context;
    return structuredClone({available:true as const,version:1,reviewId:token,expiresAt,generation,
      origin:approved.origin,organization,subject:account,sources});
  }
  function consume(p:string,contextId:string,key:unknown,applying:boolean){
    const row=reviews.get(contextId);
    if(!row||row.p!==p||row.token!==id(key)||!!row.preview!==applying)stale();
    row.token='';
    return row;
  }
  async function sample(row:Review,selected:Selection[],cancel?:AbortSignal){
    verify(row);
    const signal=AbortSignal.any([row.end.signal,row.grant.signal,...(cancel?[cancel]:[])]);
    const visibility=new Map<string,string>();
    const service:ProviderService=async(request,signal,current)=>{
      verify(row);
      const bytes=await row.grant.service(request,signal,()=>{
        verify(row);
        return current?.()===true;
      });
      if(/^\/repos\/[^/]+\/[^/]+$/.test(request.path)){
        // Pin the access projection across both sampling intervals. Other
        // attributes (e.g. stars) have no bearing on the observation.
        const repo=decodeIntegerRecord(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
        visibility.set(request.path,digest({private:repo.private,visibility:repo.visibility,
          pull:repo.permissions?.pull,archived:repo.archived,disabled:repo.disabled}));
      }
      return bytes;
    };
    const probe=trackedGitHub({sources:selected.map(s=>tracked(s.source)),service,
      context:()=>valid(row)?row.grant.context:undefined,current:()=>!signal.aborted});
    try{
      const result=await probe.refresh(signal);
      signal.throwIfAborted();
      verify(row);
      return {result,visibility};
    }catch(error){
      cancel?.throwIfAborted();
      if(error instanceof AccessLost)stale();
      throw error;
    }finally{probe.close()}
  }
  async function read(p:string,contextId:string,args:Data,signal?:AbortSignal){
    only(args,'reviewId');
    const row=consume(p,contextId,args.reviewId,false);
    try{
      const {result,visibility}=await sample(row,row.selected,signal);
      verify(row);
      signal?.throwIfAborted();
      const {rows,retryAfterSeconds}=result,proposals:Proposal[]=[];
      for(const entry of rows){
        if(!('revision' in entry)||retryAfterSeconds)continue;
        const {slots}=row.selected.find(s=>s.source.sourceId===entry.sourceId)!;
        for(const {binding,side,ref} of slots){
          const commit=side==='base'?entry.revision.baseCommit:entry.revision.headCommit;
          const previous=binding.remote;
          if(previous&&previous.commit===commit&&previous.observedAt>=entry.observedAt-week)continue;
          if(previous&&previous.observedAt>=entry.observedAt)stale();
          proposals.push({sourceId:binding.id,repositorySourceId:entry.sourceId,ref,commit,
            observedAt:entry.observedAt,...(previous&&{previousCommit:previous.commit})});
        }
      }
      if(proposals.length){
        row.preview={rows,proposals,visibility};
        row.token=randomUUID();
      }
      return structuredClone({version:1,generation:row.generation,expiresAt:row.expiresAt,rows,proposals,
        ...(row.token&&{previewId:row.token}),...(retryAfterSeconds&&{retryAfterSeconds})});
    }finally{if(!row.preview)discard(row)}
  }
  // An approval explicitly includes the second GET series for affected
  // repositories only. Finish synchronously inside the caller's normal
  // receipt transaction. Persist exactly the reviewed observation times.
  async function apply(p:string,contextId:string,args:Data,signal?:AbortSignal){
    only(args,'previewId');
    const row=consume(p,contextId,args.previewId,true),preview=row.preview!;
    const affected=row.selected.filter(s=>preview.proposals.some(b=>b.repositorySourceId===s.source.sourceId));
    try{
      const {result,visibility}=await sample(row,affected,signal);
      if(result.invalidated.length||!affected.length||result.rows.length!==affected.length)stale();
      for(const actual of result.rows){
        const prior=preview.rows.find(item=>item.sourceId===actual.sourceId);
        const key=paths(affected.find(s=>s.source.sourceId===actual.sourceId)!.source)[0];
        if(!prior||!('revision' in prior)||!('revision' in actual)||actual.observedAt<prior.observedAt||
          digest(actual.revision)!==digest(prior.revision)||!visibility.has(key)||
          visibility.get(key)!==preview.visibility.get(key))stale();
      }
      verify(row);
      signal?.throwIfAborted();
    }catch(error){discard(row);throw error}
    return (rid:string)=>{
      try{
        if(!db.isTransaction)stale();
        id(rid);
        verify(row);
        signal?.throwIfAborted();
        const map=projectContext(db,p,actor,contextId);
        const updated:string[]=[];
        let generation=row.generation;
        for(const proposal of preview.proposals){
          const {sourceId,previousCommit,...remote}=proposal;
          const {binding}=affected.flatMap(s=>s.slots).find(slot=>slot.binding.id===sourceId)!;
          const next=map.handle('context.refresh',{generation,sourceId,version:binding.version,
            revision:binding.revision??'github-refs-v1',remote});
          generation=next.generation;
          updated.push(sourceId);
        }
        if(!valid(row))stale();
        signal?.throwIfAborted();
        return {version:1,generation,updated};
      }finally{discard(row)}
    };
  }
  return {review,read,apply,pairing,clear,close};
}
