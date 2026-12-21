import {digest,fail,id,missing,stale,type Data} from '../contracts.ts';
import type {ResearchTurn} from '../research.ts';
import {canReadResearchResources,researchResourcePassages} from '../research-resources.ts';
import {directEndpoint,directTarget,readDirect,type DirectTarget} from './index.ts';

import {directDrift,directSources,rankDirectSources,type DirectRevision} from './catalog.ts';

type Access={
  settings:()=>{revision:string;connectors:unknown[];directSources?:unknown[]}|undefined;
  resolve:(key:string,type:string,ctx:string)=>Data;
  issue:(type:string,ctx:string,value:Data,ttl:number)=>string;
  drop:(key:string)=>void;
  verify:(turn:ResearchTurn,ctx:string,project?:string)=>void;
};
type Review={target:DirectTarget;pin:string;token:string;started:number;deadline:number};
type SeenRevision=DirectRevision&{conflicted?:true};
const lifetime=60_000;
const fields=['title','description','record_state'] as const;
const driftNotes={
  first:'First observation of this record in this search.',
  unchanged:'This version matches the previous observation in this search.',
  updated:'The relay reports a newer version than the last observation in this search.',
  older:'Excerpts withheld. The relay reports an older version than a previous read.',
  conflict:'Conflicting reports for this revision. Excerpts and state are withheld until a newer revision of the same record is reported.',
  replaced:'The project or record identity changed or could not be confirmed. Excerpts and state are withheld.'
};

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
    if(state&&state.basis!==configured().basis)stale();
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
      current(turn);
      verify(turn,contextId,p);
    };
    check();
    if(!read){
      const target=directTarget(input.target),endpoint=directEndpoint(target);
      end(turnId,turn);
      if(state.seen.size>=24&&!state.seen.has(digest(target)))
        fail(409,'Begin another search to review more records.');
      const started=Date.now(),deadline=performance.now()+lifetime;
      const pin=digest(['direct.review.v2',turnId,p??null,target,endpoint,state.basis,fields]);
      const token=issue('direct-record',contextId,{pin},lifetime);
      offered.set(turn,{target,pin,token,started,deadline});
      return {version:1,turnId,target:{...target},endpoint,fields:[...fields],expiresAt:started+lifetime,directToken:token};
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
      const {text,recordId,updatedAt,stamp,recordState,projectPin}=await readDirect(target,abort);
      abort.throwIfAborted();
      check();
      const key=digest(target),revision={recordId,updatedAt,stamp,projectPin};
      const previous=state.seen.get(key);
      const comparison=directDrift(previous,revision);
      // Repeating the first version cannot resolve contradictory evidence.
      // Only a strictly later update to that identity can replace the pin.
      const drift=previous?.conflicted&&comparison==='unchanged'?'conflict':comparison;
      const blocked=drift==='older'||drift==='conflict'||drift==='replaced';
      const result=blocked?{status:'limited',limited:true,passages:[]}:researchResourcePassages(turn,text);
      if(active.get(turnId)!==flight||!withinLease())stale();
      if(!blocked)state.seen.set(key,revision);
      else if(previous&&drift==='conflict')previous.conflicted=true;
      return {version:1,turnId,target,endpoint,expiresAt,observedAt:Date.now(),recordId,updatedAt,stamp,
        ...(!blocked&&recordState!==undefined&&{recordState}),drift,changeNote:driftNotes[drift],...result};
    }finally{
      if(active.get(turnId)===flight)active.delete(turnId);
    }
  }
  return {available,suggestions,current,request,end,interrupt};
}
