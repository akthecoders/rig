import {digest,id,missing,stale,type Data} from '../contracts.ts';
import type {ResearchTurn} from '../research.ts';
import {canReadResearchResources,researchResourcePassages} from '../research-resources.ts';
import {directEndpoint,directTarget,readDirect,type DirectTarget} from './index.ts';

type Access={
  resolve:(key:string,type:string,ctx:string)=>Data;
  issue:(type:string,ctx:string,value:Data,ttl:number)=>string;
  drop:(key:string)=>void;
  verify:(turn:ResearchTurn,ctx:string,project?:string)=>void;
};
type Review={target:DirectTarget;pin:string;token:string;started:number;deadline:number};
const lifetime=60_000;

// Direct reads have their own short, one-use scope. No authority is derived
// from discovery, a model route, a goal or another connector's review.
export function directResearch({resolve,issue,drop,verify}:Access){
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
    if(turn.filter!==p||!available(turn))missing();
    const check=()=>{
      signal?.throwIfAborted();
      resolve(contextId,'context','');
      if(resolve(turnId,'research',contextId)!==turn)stale();
      verify(turn,contextId,p);
    };
    check();
    if(!read){
      const target=directTarget(input.target),endpoint=directEndpoint(target);
      end(turnId,turn);
      const started=Date.now(),deadline=performance.now()+lifetime;
      const pin=digest(['direct.review.v1',turnId,p??null,target,endpoint]);
      const token=issue('direct-record',contextId,{pin},lifetime);
      offered.set(turn,{target,pin,token,started,deadline});
      return {version:1,turnId,target,endpoint,expiresAt:started+lifetime,directToken:token};
    }
    const token=id(input.directToken),review=offered.get(turn);
    if(!review||review.token!==token||resolve(token,'direct-record',contextId).pin!==review.pin)stale();
    // Consume before any network attempt, including an abort or timeout.
    offered.delete(turn);drop(token);
    const {target,started,deadline}=review;
    const endpoint=directEndpoint(target),expiresAt=started+lifetime;
    const current=()=>performance.now()<deadline&&Date.now()>=started&&Date.now()<expiresAt;
    if(!current())stale();
    const stop=new AbortController(),flight={turn,stop};
    const abort=AbortSignal.any([stop.signal,AbortSignal.timeout(Math.max(1,Math.ceil(deadline-performance.now()))),
      ...(signal?[signal]:[])]);
    active.set(turnId,flight);
    try{
      const {text,recordId,updatedAt,stamp}=await readDirect(target,abort);
      abort.throwIfAborted();
      check();
      const result=researchResourcePassages(turn,text);
      if(active.get(turnId)!==flight||!current())stale();
      return {version:1,turnId,target,endpoint,expiresAt,observedAt:Date.now(),recordId,updatedAt,stamp,...result};
    }finally{
      if(active.get(turnId)===flight)active.delete(turnId);
    }
  }
  return {available,request,end,interrupt};
}
