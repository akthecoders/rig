// Explicit, issuer-bound reads. Only repository and git/ref GET selectors
// are constructed here. Local project IDs and baselines stay in the map.
import {decodeIntegerRecord,digest,id,isRecord,revisionText,only} from '../contracts.ts';
import {isGitObjectId} from '../delivery/git-index.ts';
import {AccessLost,actor,ProviderRateLimit,type ProviderContext,type ProviderService} from '../provider-relay/service.ts';
import {destination,requireForge} from './basis.ts';

export type TrackedSource={
  projectId:string;sourceId:string;checkoutGeneration:string;repository:string;accountId:string;repoId:string;
  base:string;head:string;baseCommit:string;headCommit:string;
};
type Config={
  sources:TrackedSource[];current:(source:TrackedSource)=>boolean;
  context:()=>ProviderContext|undefined;service:ProviderService;
};
type Revision={baseCommit:string;headCommit:string};
type Result={
  sourceId:string;status:'unavailable'|'rate_limited';
}|{
  sourceId:string;status:'matched'|'moved';observedAt:number;revision:Revision;
  changed:('base'|'head')[];baseMoved:boolean;headMoved:boolean;
};
export function trackedGitHub(options:Config){
  const {context,current,service}=options;
  const sources=structuredClone(options.sources),subject=actor(context());
  const start=Date.now(),remaining=subject.expiresAt-start,until=performance.now()+remaining;
  requireForge(remaining>0&&remaining<=900000&&Array.isArray(sources)&&sources.length>0&&sources.length<=8);
  const names=new Map<string,string>(),ids=new Map<string,string>();
  const revisions=new Map<string,Revision>(),blocked=new Set<string>();
  for(const src of sources){
    only(src,'projectId sourceId checkoutGeneration repository accountId repoId base head baseCommit headCommit');
    const {projectId,sourceId,checkoutGeneration,repository,accountId,repoId,base,head,baseCommit,headCommit}=src;
    destination(repository,accountId,repoId,base,head);
    requireForge(id(projectId)&&id(sourceId)&&revisionText(checkoutGeneration)&&
      isGitObjectId(baseCommit)&&isGitObjectId(headCommit)&&baseCommit.length===headCommit.length&&
      !revisions.has(sourceId)&&(!ids.has(repoId)||ids.get(repoId)===accountId+'/'+repository)&&
      (!names.has(repository.toLowerCase())||names.get(repository.toLowerCase())===repoId));
    names.set(repository.toLowerCase(),repoId);
    ids.set(repoId,accountId+'/'+repository);
    revisions.set(sourceId,{baseCommit,headCommit});
  }
  const ended=new AbortController();
  let busy=false,paused=0;
  function close(){ended.abort();revisions.clear();blocked.clear();clearTimeout(timer)}
  const timer=setTimeout(close,remaining).unref();
  function valid(){
    try{
      if(!ended.signal.aborted&&Date.now()>=start&&Date.now()<subject.expiresAt&&performance.now()<until&&
        digest(actor(context()))===digest(subject)&&sources.every(s=>current(structuredClone(s))===true))return;
    }catch{/* A changed scope invalidates the entire selection. */}
    close();throw new AccessLost();
  }
  async function readPair(s:TrackedSource,signal:AbortSignal){
    const route='/repos/'+s.repository,api='https://api.github.com'+route;
    async function read(path:string){
      valid();
      signal.throwIfAborted();
      const bytes=await service({provider:'github_refs',context:structuredClone(subject),path:route+path},signal,()=>{
        valid();
        return !signal.aborted;
      });
      valid();
      signal.throwIfAborted();
      requireForge(Buffer.isBuffer(bytes)&&bytes.length<=524288);
      const body=decodeIntegerRecord(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
      requireForge(!('message' in body||'error' in body||'errors' in body));
      return body;
    }
    async function repository(){
      const row=await read('');
      const [login,name]=s.repository.split('/');
      requireForge(row.id===Number(s.repoId)&&row.owner?.id===Number(s.accountId)&&row.owner.login===login&&
        row.name===name&&row.full_name===s.repository&&row.url===api&&
        (row.disabled===undefined||row.disabled===false)&&
        (row.permissions===undefined?row.private===false:row.permissions?.pull===true));
      return digest([row.id,row.owner.id,row.full_name,row.private,row.visibility,row.permissions?.pull,row.archived]);
    }
    async function ref(name:string){
      const key='heads/'+name;
      const row=await read('/git/ref/'+key),object=row.object;
      requireForge(row.ref==='refs/'+key&&row.url===api+'/git/refs/'+key&&isRecord(object)&&
        object.type==='commit'&&isGitObjectId(object.sha)&&object.sha.length===s.baseCommit.length&&
        object.url===api+'/git/commits/'+object.sha);
      return object.sha;
    }
    const repo=await repository();
    const baseCommit=await ref(s.base),headCommit=await ref(s.head);
    // Both refs and the immutable repository identity must agree across
    // the sampling interval. This does not offer transaction isolation.
    requireForge(baseCommit===await ref(s.base)&&headCommit===await ref(s.head)&&repo===await repository());
    return {baseCommit,headCommit};
  }
  async function refresh(cancel?:AbortSignal){
    valid();
    requireForge(!busy);
    busy=true;
    const signal=AbortSignal.any([ended.signal,AbortSignal.timeout(15000),...(cancel?[cancel]:[])]);
    const rows:Result[]=[],affected:string[]=[],invalidated:string[]=[];
    try{
      for(const source of sources){
        const {sourceId}=source;
        try{
          if(performance.now()<paused)throw new ProviderRateLimit(Math.ceil((paused-performance.now())/1000));
          const revision=await readPair(source,signal);
          const old=revisions.get(sourceId)!;
          const changed:('base'|'head')[]=[];
          if(revision.baseCommit!==old.baseCommit||blocked.has(sourceId))changed.push('base');
          if(revision.headCommit!==old.headCommit||blocked.has(sourceId))changed.push('head');
          if(changed.length)affected.push(sourceId);
          const baseMoved=revision.baseCommit!==source.baseCommit,headMoved=revision.headCommit!==source.headCommit;
          rows.push({sourceId,status:baseMoved||headMoved?'moved':'matched',observedAt:Date.now(),
            revision,baseMoved,headMoved,changed});
        }catch(error){
          if(error instanceof AccessLost){close();throw error}
          valid();cancel?.throwIfAborted();
          if(error instanceof ProviderRateLimit)paused=Math.max(paused,performance.now()+error.seconds*1000);
          invalidated.push(sourceId);
          rows.push({sourceId,status:error instanceof ProviderRateLimit?'rate_limited':'unavailable'});
        }
      }
      valid();cancel?.throwIfAborted();
      for(const row of rows){
        if('revision' in row){
          revisions.set(row.sourceId,{...row.revision});
          blocked.delete(row.sourceId);
        }else blocked.add(row.sourceId);
      }
      return {version:1 as const,rows,affected,invalidated,expiresAt:subject.expiresAt,
        ...(paused>performance.now()&&{retryAfterSeconds:Math.ceil((paused-performance.now())/1000)})};
    }finally{busy=false}
  }
  return {refresh,close};
}
