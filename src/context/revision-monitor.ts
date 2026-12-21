import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {digest,fail,id,missing,only,stale,textField,type Data} from '../contracts.ts';
import {transaction} from '../workspace.ts';
import {projectContext} from './index.ts';
import {numberField,record,type Binding} from './model.ts';
import {readRevisions,type Observations,type RevisionTarget} from './revision-bridge.ts';

type Scope={p:string;contextId:string;authority:string;target:RevisionTarget;generation:number;basis:string;expiresAt:number};
type Watch={interval:number;seconds:number};
type Preview={scope:Scope;observations:Observations;watch?:Watch;created:number;expiresAt:number;until:number};
type Run={scope:Scope;watchId:string;requestId:string;state:'watching'|'expired'|'failed'|'stopped';
  error?:string;start:number;deadline:number;until:number;interval:number;polls:number;changes:number;lastCheckedAt:number;
  timer?:NodeJS.Timeout;abort:AbortController};
const fresh=7*86400_000;

function label(input:unknown){
  const value=textField(input,120);
  if(!/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/.test(value)||value.includes('..')||
    value.split('/').some(part=>!part||part.startsWith('.')||part.endsWith('.')||part.endsWith('.lock')))
    fail(400,'Choose an exact branch, service and environment label.');
  return value;
}
function settings(value:unknown):Watch|undefined{
  if(value===undefined)return;
  const config=record(value,'interval seconds'),interval=numberField(config.interval,5,300);
  return {interval,seconds:numberField(config.seconds,interval+1,900)};
}
function validObservations(source:Binding,observations:Observations){
  const now=Date.now();
  for(const kind of ['remote','deployment'] as const){
    const next=observations[kind],prior=source[kind];
    if(!next)continue;
    if(next.observedAt>now||next.observedAt<now-fresh)
      fail(409,'Choose current revision observations from the last seven days.');
    if(prior&&next.observedAt<=prior.observedAt&&digest(next)!==digest(prior))stale();
  }
}

// The bridge is an explicitly selected supplier of observations. Updating
// the service slot neither checks out a branch nor attests to a deployment.
export function createRevisionMonitor(db:DatabaseSync,actor:string,authority:(p:string,contextId:string)=>string){
  const pending=new Map<string,Preview>(),reading=new Map<string,AbortController>();
  let current:Run|undefined,closed=false;

  function pair(p:string,contextId:string,generation:number,sourceId:string,repositorySourceId:string){
    const map=projectContext(db,p,actor,contextId);
    const sources:Binding[]=map.handle('context.list',{generation}).sources;
    const source=sources.find(row=>row.id===sourceId),repository=sources.find(row=>row.id===repositorySourceId);
    if(!source||source.kind!=='service'||source.mode!=='reference'||!repository||repository.kind!=='repo')
      fail(409,'Select a service reference and a reviewed repository in this project.');
    const now=Date.now();
    if([source,repository].some(row=>row.expiresAt!==null&&row.expiresAt<=now))stale();
    if(!/^[\p{L}\p{N}_][\p{L}\p{N} _./-]{0,119}$/u.test(repository.name)||
      sources.some(row=>row.kind==='repo'&&row.id!==repository.id&&row.name===repository.name))
      fail(409,'Use a unique repository name that the local bridge can report.');
    return {map,source,repository};
  }
  function verify(scope:Scope){
    const {p,contextId,generation,target}=scope;
    if(closed||authority(p,contextId)!==scope.authority)stale();
    const state=pair(p,contextId,generation,target.sourceId,target.repositorySourceId);
    if(scope.basis!==digest([state.source,state.repository]))stale();
    return state;
  }
  function publish(scope:Scope,observations:Observations){
    const {source,repository,map}=verify(scope);
    validObservations(source,observations);
    const result=map.handle('context.refresh',{sourceId:source.id,version:source.version,generation:scope.generation,
      revision:source.revision??'local-revisions-v1',...observations});
    const next={...scope,generation:result.generation,basis:digest([result.source,repository])};
    verify(next);
    return {next,result};
  }
  function expired(preview:Preview){
    return Date.now()<preview.created||Date.now()>=preview.expiresAt||performance.now()>=preview.until;
  }
  function discard(p:string){
    for(const [key,preview] of pending)if(preview.scope.p===p||expired(preview))pending.delete(key);
    reading.get(p)?.abort();
  }

  async function preview(p:string,contextId:string,args:Data,signal?:AbortSignal){
    only(args,'sourceId version generation repositorySourceId port ref service environment watch');
    const authorityKey=authority(p,contextId);
    if(closed||signal?.aborted)stale();
    const sourceId=id(args.sourceId),repositorySourceId=id(args.repositorySourceId);
    const generation=numberField(args.generation,0,Number.MAX_SAFE_INTEGER);
    const {source,repository}=pair(p,contextId,generation,sourceId,repositorySourceId);
    if(source.version!==numberField(args.version,1,Number.MAX_SAFE_INTEGER))stale();
    const deployment=args.service!==undefined||args.environment!==undefined;
    const target:RevisionTarget={sourceId,repositorySourceId,repository:repository.name,
      port:numberField(args.port,1,65535),ref:label(args.ref),
      ...(deployment?{service:label(args.service),environment:label(args.environment)}:{})};
    if(source.remote&&(source.remote.repositorySourceId!==repositorySourceId||source.remote.ref!==target.ref)||
      source.deployment&&(source.deployment.repositorySourceId!==repositorySourceId||
        deployment&&(source.deployment.environment!==target.environment||source.deployment.service!==target.service)))
      fail(409,'Clear the earlier observations before selecting a different revision stream.');
    const scope={p,contextId,authority:authorityKey,target,generation,basis:digest([source,repository]),
      expiresAt:Math.min(source.expiresAt??Infinity,repository.expiresAt??Infinity)};
    const watch=settings(args.watch);
    if(watch){
      available();
      if(Date.now()+watch.interval*1000>=scope.expiresAt)
        fail(409,'The sources expire before the first watch check. Choose a single read.');
    }
    if(reading.has(p)||reading.size>=8)fail(409,'Wait for the current revision preview to finish.');
    discard(p);
    if(pending.size+reading.size>=16)fail(409,'Too many pending revision previews.');
    const abort=new AbortController();
    reading.set(p,abort);
    try{
      const request=signal?AbortSignal.any([signal,abort.signal]):abort.signal;
      const observations=await readRevisions(target,request);
      if(request.aborted)stale();
      validObservations(verify(scope).source,observations);
      if(watch)available();
      const created=Date.now(),previewId=randomUUID();
      const expiresAt=Math.min(created+60000,scope.expiresAt-(watch?.interval??0)*1000);
      if(created>=expiresAt)stale();
      pending.set(previewId,{scope,observations,watch,created,expiresAt,until:performance.now()+expiresAt-created});
      return structuredClone({previewId,expiresAt,generation,target,...observations,...(watch?{watch}:{}),
        verification:'supplied_observation'});
    }finally{reading.delete(p)}
  }

  function finish(run:Run,state:'expired'|'failed'|'stopped',error?:string){
    run.state=state;
    run.error=error;
    clearTimeout(run.timer);
    run.abort.abort();
  }
  function elapsed(run:Run){
    const now=Date.now();
    return now<Math.max(run.start,run.lastCheckedAt)||now>=run.deadline||performance.now()>=run.until;
  }
  function active(run:Run){
    if(current!==run||run.state!=='watching')return false;
    if(elapsed(run)){finish(run,'expired');return false}
    try{
      // apply() participates in the normal RPC transaction. A rollback must
      // never leave an authorized timer, even for identical map contents.
      const receipt=db.prepare("SELECT result FROM local_receipts WHERE principal=? AND project_id=? AND request_id=? AND operation='context.revisionApply'")
        .get(actor,run.scope.p,run.requestId);
      if(!receipt||JSON.parse(String(receipt.result)).watchId!==run.watchId)stale();
      verify(run.scope);
      return true;
    }catch{
      finish(run,'failed','scope_changed');
      return false;
    }
  }
  function available(){
    if(current&&active(current))fail(409,'Stop the active revision watch before starting another.');
  }
  function schedule(run:Run){
    const ms=Math.min(run.interval*1000,run.deadline-Date.now(),run.until-performance.now());
    if(ms<=0){finish(run,'expired');return}
    run.timer=setTimeout(()=>void poll(run),Math.ceil(ms)).unref();
  }
  async function poll(run:Run){
    if(!active(run))return;
    run.polls++;
    try{
      const timeout=Math.max(1,Math.ceil(Math.min(run.deadline-Date.now(),run.until-performance.now())));
      const observations=await readRevisions(run.scope.target,AbortSignal.any([run.abort.signal,AbortSignal.timeout(timeout)]));
      if(!active(run))return;
      const next=transaction(db,()=>{
        if(!active(run))stale();
        const {source}=verify(run.scope);
        validObservations(source,observations);
        if(source.remote&&digest(source.remote)===digest(observations.remote)&&
          (!observations.deployment||source.deployment&&digest(source.deployment)===digest(observations.deployment)))return;
        const {next}=publish(run.scope,observations);
        if(elapsed(run))stale();
        return next;
      });
      if(next){run.scope=next;run.changes++}
      run.lastCheckedAt=Date.now();
      schedule(run);
    }catch{
      if(current!==run||run.state!=='watching')return;
      if(elapsed(run))finish(run,'expired');
      else finish(run,'failed','refresh_failed');
    }
  }
  function describe(run:Run){
    const {state,watchId,deadline,interval,polls,changes,lastCheckedAt,error}=run;
    return {running:state==='watching',state,watchId,deadline,interval,polls,changes,lastCheckedAt,
      ...(error?{error}:{}),...(state==='watching'?{target:{...run.scope.target}}:{})};
  }
  function apply(p:string,contextId:string,args:Data,requestId:string){
    only(args,'previewId');
    const previewId=id(args.previewId),item=pending.get(previewId);
    if(!item||item.scope.p!==p||item.scope.contextId!==contextId)stale();
    pending.delete(previewId);
    if(expired(item))stale();
    const {scope,observations,watch}=item;
    if(watch){id(requestId);available()}
    const {next,result}=publish(scope,observations);
    if(expired(item))stale();
    if(!watch)return result;
    const start=Date.now(),deadline=Math.min(start+watch.seconds*1000,scope.expiresAt);
    current={scope:next,watchId:randomUUID(),requestId,state:'watching',start,deadline,until:performance.now()+(deadline-start),
      interval:watch.interval,polls:0,changes:0,lastCheckedAt:item.created,abort:new AbortController()};
    schedule(current);
    return {...result,watchId:current.watchId,watch:describe(current)};
  }
  function status(p:string,contextId:string){
    const key=authority(p,contextId);
    if(!current||current.scope.p!==p)return {running:false,state:'idle'};
    if(current.scope.authority!==key){clear(p);return {running:false,state:'idle'}}
    active(current);
    return describe(current);
  }
  function stop(p:string,contextId:string,args:Data){
    only(args,'watchId');
    const watchId=id(args.watchId);
    status(p,contextId);
    if(!current||current.scope.p!==p||current.watchId!==watchId)missing();
    if(current.state!=='watching')return describe(current);
    discard(p);
    finish(current,'stopped');
    return describe(current);
  }
  function clear(p:string){
    discard(p);
    if(current?.scope.p===p){finish(current,'stopped');current=undefined}
  }
  function close(){
    closed=true;
    for(const read of reading.values())read.abort();
    pending.clear();
    if(current)finish(current,'stopped');
    current=undefined;
  }
  return {preview,apply,status,stop,clear,close};
}
