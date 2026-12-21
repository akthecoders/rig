import {randomUUID} from 'node:crypto';
import {digest,fail,missing,stale,type Data} from './contracts.ts';
import {preserveConnectorPause} from './connector-pacing.ts';
import {connectorManifest,discoverGoalNames,readGoalResource} from './lab/manifest.ts';
import {gatewayLease} from './lab/manifest-gateway.ts';
import {goalResourceFilter,type ListingPreferences} from './goals/options.ts';
import {canReadResearchResources,rankedResearchResources,researchResourcePassages} from './research-resources.ts';
import type {ResearchTurn} from './research.ts';

type Deps={
  listed?:(context:string,sources:readonly unknown[],listing:Awaited<ReturnType<typeof discoverGoalNames>>)=>ListingPreferences|void;
  settings:()=>{revision:string;connectors:unknown[]}|undefined;
  resolve:(key:string,type:string,context:string)=>Data;
  issue:(type:string,context:string,fields:Data,ttl:number)=>string;
  drop:(key:string)=>void;
  verify:(turn:ResearchTurn,context:string,projectId?:string)=>void;
};
type Review={version:string;keys:string[];basis:string;until:number;started:number;expiresAt:number};
const ttl=60_000;

// Separate from model approvals and task copies. A resource cannot become
// model input, a permanent file or a remembered fact through this channel.
export function privateConnectors({settings,resolve,issue,drop,verify,listed}:Deps){
  const live=new WeakMap<ResearchTurn,Review>();
  function configured(){
    const policy=settings();
    if(!policy?.connectors.length)return;
    const endpoints=connectorManifest({version:1,sources:policy.connectors}).sources.filter(row=>'url' in row);
    if(!endpoints.length)return;
    const lease=gatewayLease(endpoints);
    if(!lease)return;
    return {endpoints,basis:digest(['research.connectors.v1',policy.revision,endpoints,...lease.pins]),
      expiresAt:lease.expiresAt};
  }
  function available(turn:ResearchTurn){
    return canReadResearchResources(turn)&&!!configured();
  }
  function consume(review:Review){
    for(const key of review.keys)drop(key);
    review.keys.length=0;
  }
  function current(turn:ResearchTurn){
    const state=live.get(turn);
    if(!state)return;
    // Once clients have dropped expired excerpts, their private local
    // search may continue. A stale route invalidates any current display.
    if(performance.now()>=state.until){consume(state);live.delete(turn);return}
    if(Date.now()<state.started||configured()?.basis!==state.basis)stale();
  }
  async function request(operation:string,p:string|undefined,input:Data,signal?:AbortSignal){
    const {contextId,turnId,connectorToken,resourceToken}=input;
    const turn=resolve(turnId,'research',contextId) as ResearchTurn;
    if(!Array.isArray(turn.basis)||turn.filter!==p||!canReadResearchResources(turn))missing();
    const reading=operation==='research.resourceRead';
    const filter=goalResourceFilter(input.resourceFilter);
    const pin=digest([turnId,p??null,filter??null]);
    const existing=live.get(turn);
    const initial=!reading&&connectorToken===undefined;
    const token=initial?undefined:resolve(reading?resourceToken:connectorToken,reading?'research-resource':'research-discovery',contextId);
    if(!initial&&(!existing||!token||token.version!==existing.version||token.pin!==pin))stale();
    if(existing)consume(existing);
    const catalog=configured();
    if(!catalog)stale();
    const {endpoints,basis}=catalog;
    const now=Date.now();
    // Separate the discovery grant, the single read and the resulting
    // display lease. No operation can extend an earlier consent.
    const expiresAt=initial?Math.min(now+ttl,catalog.expiresAt):existing!.expiresAt;
    const state:Review={version:randomUUID(),keys:[],basis,expiresAt,started:initial?now:existing!.started,
      until:initial?performance.now()+ttl:existing!.until};
    if(!initial&&existing!.basis!==basis)stale();
    live.set(turn,state);
    const check=()=>{
      signal?.throwIfAborted();
      resolve(contextId,'context','');
      if(resolve(turnId,'research',contextId)!==turn||live.get(turn)!==state||
         performance.now()>=state.until||Date.now()<state.started||Date.now()>=expiresAt)stale();
      verify(turn,contextId,p);
      if(configured()?.basis!==basis||performance.now()>=state.until||Date.now()<state.started||Date.now()>=expiresAt)stale();
    };
    const grant=(type:string,values:Data={})=>{
      const key=issue(type,contextId,{...values,version:state.version,pin},
        Math.min(state.until-performance.now(),expiresAt-Date.now()));
      state.keys.push(key);
      return key;
    };
    check();
    const sources=endpoints.map(({id:source,protocol,url:endpoint})=>({source,protocol,endpoint}));
    const common={version:1,turnId,expiresAt};
    if(initial)return {...common,sources,connectorToken:grant('research-discovery')};
    if(!reading){
      const discovery=await discoverGoalNames(endpoints,async request=>{request.throwIfAborted();check()},signal)
        .catch(error=>{check();preserveConnectorPause(error);fail(503,'Resource discovery was incomplete. Review the endpoints again.')});
      check();
      const preferences=listed?.(contextId,endpoints,discovery);
      const candidates=rankedResearchResources(turn,discovery.entries,filter,preferences||undefined);
      const resources=candidates.slice(0,32).map(({name,mimeType,source,stamp,readMethod})=>{
        const endpoint=sources.find(row=>row.source===source);
        if(!endpoint||!mimeType)stale();
        const descriptor={...endpoint,name,mimeType,...(readMethod&&{readMethod})};
        return {...descriptor,resourceToken:grant('research-resource',{descriptor,stamp})};
      });
      check();
      return {...common,sources,resources,omittedResources:candidates.length-resources.length};
    }
    const {descriptor,stamp}=token!;
    if(input.readMethod!==descriptor.readMethod)stale();
    const endpoint=endpoints.find(row=>row.id===descriptor.source&&row.url===descriptor.endpoint);
    if(!endpoint)stale();
    const text=await readGoalResource(endpoint,stamp,check,signal,descriptor.readMethod)
      .catch(error=>{check();preserveConnectorPause(error);fail(503,'The reviewed text resource is no longer available. List the sources again.')});
    const result=researchResourcePassages(turn,text);
    check();
    return {...common,...descriptor,...result,observedAt:Date.now(),stamp};
  }
  return {available,request,current};
}
