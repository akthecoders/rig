import {digest,fail,id,missing,stale,type Data} from '../contracts.ts';
import {ConnectorRateLimit} from '../connector-pacing.ts';
import {incidentInstant} from '../incident-time.ts';
import type {ResearchTurn} from '../research.ts';
import {canReadResearchResources,researchResourcePassages} from '../research-resources.ts';
import {directEndpoint,directReviewFields,directTarget,readDirect,recordIdentity,type DirectTarget} from './index.ts';

import {directDrift,directSources,rankDirectSources,reviewedRecordReference,type DirectRevision} from './catalog.ts';

type Access={
  settings:()=>{revision:string;connectors:unknown[];directSources?:unknown[]}|undefined;
  resolve:(key:string,type:string,ctx:string)=>Data;
  issue:(type:string,ctx:string,value:Data,ttl:number)=>string;
  drop:(key:string)=>void;
  verify:(turn:ResearchTurn,ctx:string,project?:string)=>void;
};
type Review={target:DirectTarget;pin:string;token:string;started:number;deadline:number};
type SeenRevision=DirectRevision&{conflict?:{at:bigint;version?:number}};
const lifetime=60_000;
const driftNotes={
  first:'First observation of this record in this search.',
  unchanged:'This version matches the previous observation in this search.',
  updated:'The relay reports a newer version than the last observation in this search.',
  older:'Excerpts withheld. The relay reports an older version than a previous read.',
  conflict:'Conflicting reports for this revision. Excerpts and state are withheld until a newer revision of the same record is reported.',
  replaced:'The project or record identity changed or could not be confirmed. Excerpts and state are withheld.'
};

function compareRevision(previous:SeenRevision|undefined,current:DirectRevision){
  const drift=directDrift(previous,current);
  if(!previous?.conflict||drift!=='updated'&&drift!=='unchanged')return drift;
  // Advancing only one of two disputed clocks cannot clear a conflict.
  if(incidentInstant(current.updatedAt).ns<=previous.conflict.at||
     previous.conflict.version!==undefined&&(!current.pageVersion||current.pageVersion<=previous.conflict.version))
    return 'conflict';
  return drift;
}

function quarantine(previous:SeenRevision,current:DirectRevision){
  const before=previous.conflict?.at??incidentInstant(previous.updatedAt).ns;
  const after=incidentInstant(current.updatedAt).ns;
  const version=Math.max(previous.conflict?.version??previous.pageVersion??0,current.pageVersion??0);
  previous.conflict={at:before>after?before:after,...(version>0&&{version})};
}

// Direct reads have their own short, one-use scope. No authority is derived
// from discovery, a model route, a goal or another connector's review.
export function directResearch({settings,resolve,issue,drop,verify}:Access){
  // Only store fingerprints for the same search. Never retain the response,
  // excerpts or the search text in a cross-turn record history.
  const catalogs=new WeakMap<ResearchTurn,{basis:string;seen:Map<string,SeenRevision>}>();
  function configured(){
    const policy=settings();
    const sources=directSources(policy?.directSources??[],policy?.connectors);
    return {sources,basis:digest(['research.direct.sources.v1',policy?.revision??null,sources])};
  }
  function suggestions(turn:ResearchTurn){
    const {sources,basis}=configured();
    const existing=catalogs.get(turn);
    if(existing&&existing.basis!==basis)stale();
    if(!existing)catalogs.set(turn,{basis,seen:new Map()});
    return rankDirectSources(sources,turn.question);
  }
  function current(turn:ResearchTurn){
    const state=catalogs.get(turn);
    if(!state)return [];
    const {basis,sources}=configured();
    if(state.basis!==basis)stale();
    return sources;
  }
  const offered=new WeakMap<ResearchTurn,Review>();
  const active=new Map<string,{turn:ResearchTurn;stop:AbortController}>();
  const available=(turn:ResearchTurn)=>Array.isArray(turn.basis)&&canReadResearchResources(turn);

  function end(turnId:string,turn:ResearchTurn){
    const prior=offered.get(turn);
    if(prior){drop(prior.token);offered.delete(turn)}
    const reading=active.get(turnId);
    if(reading?.turn===turn){active.delete(turnId);reading.stop.abort()}
  }
  function interrupt(project?:string){
    for(const [key,{turn}] of active){
      if(project===undefined||turn.basis.some(row=>row.id===project))end(key,turn);
    }
  }
  async function request(read:boolean,p:string|undefined,input:Data,signal?:AbortSignal){
    const {contextId,turnId}=input;
    const turn=resolve(turnId,'research',contextId) as ResearchTurn;
    const state=catalogs.get(turn);
    if(turn.filter!==p||!available(turn)||!state)missing();
    const check=()=>{
      signal?.throwIfAborted();
      resolve(contextId,'context','');
      if(resolve(turnId,'research',contextId)!==turn)stale();
      const sources=current(turn);
      verify(turn,contextId,p);
      return sources;
    };
    check();
    if(!read){
      const target=directTarget(input.target),endpoint=directEndpoint(target);
      end(turnId,turn);
      if(state.seen.size>=24&&!state.seen.has(digest(recordIdentity(target))))
        fail(409,'Begin another search to review more records.');
      const started=Date.now(),deadline=performance.now()+lifetime;
      const fields=directReviewFields(target);
      const pin=digest(['direct.review.v2',turnId,p??null,target,endpoint,state.basis,fields]);
      const token=issue('direct-record',contextId,{pin},lifetime);
      offered.set(turn,{target,pin,token,started,deadline});
      return {version:1,turnId,target:{...target},endpoint,fields,expiresAt:started+lifetime,directToken:token};
    }
    const token=id(input.directToken),review=offered.get(turn);
    if(!review||review.token!==token||resolve(token,'direct-record',contextId).pin!==review.pin)stale();
    // Consume before any network attempt, including an abort or timeout.
    offered.delete(turn);drop(token);
    const {target,started,deadline}=review;
    const endpoint=directEndpoint(target),expiresAt=started+lifetime;
    const withinLease=()=>performance.now()<deadline&&Date.now()>=started&&Date.now()<expiresAt;
    if(!withinLease())stale();
    const stop=new AbortController(),flight={turn,stop};
    const abort=AbortSignal.any([stop.signal,AbortSignal.timeout(Math.max(1,Math.ceil(deadline-performance.now()))),
      ...(signal?[signal]:[])]);
    active.set(turnId,flight);
    try{
      const {text,recordId,updatedAt,stamp,recordState,projectPin,pageVersion}=await readDirect(target,abort);
      abort.throwIfAborted();
      const sources=check();
      const key=digest(recordIdentity(target)),revision={recordId,updatedAt,stamp,projectPin,pageVersion};
      const previous=state.seen.get(key);
      const drift=compareRevision(previous,revision);
      const blocked=drift==='older'||drift==='conflict'||drift==='replaced';
      const result=blocked?{status:'limited',limited:true,passages:[]}:
        researchResourcePassages(turn,text,reviewedRecordReference(sources,turn.question,target));
      if(active.get(turnId)!==flight||!withinLease())stale();
      if(!blocked)state.seen.set(key,revision);
      else if(previous&&drift==='conflict')quarantine(previous,revision);
      return {version:1,turnId,target,endpoint,expiresAt,observedAt:Date.now(),recordId,updatedAt,stamp,
        ...(!blocked&&recordState!==undefined&&{recordState}),...(!blocked&&pageVersion!==undefined&&{pageVersion}),
        drift,changeNote:driftNotes[drift],...result};
    }catch(error){
      if(error instanceof ConnectorRateLimit){
        abort.throwIfAborted();
        check();
        if(active.get(turnId)!==flight||!withinLease())stale();
      }
      throw error;
    }finally{
      if(active.get(turnId)===flight)active.delete(turnId);
    }
  }
  return {available,suggestions,current,request,end,interrupt};
}
