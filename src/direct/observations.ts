import {randomUUID} from 'node:crypto';
import {digest,fail,id,stale,type Data} from '../contracts.ts';
import type {PullBasis} from '../delivery/pull-observation.ts';
import {directEndpoint,directTarget,readPullObservation,type DirectTarget} from './index.ts';
import {prometheusQuery,readPrometheus,type PrometheusQuery} from './prometheus.ts';

type Evidence = {authority:string;metric:string;validUntil?:number} | {authority:string;pull:PullBasis};
type Selection = {query:PrometheusQuery} | {target:DirectTarget};
type Offer = {
  project:string;token:string;pin:string;started:number;expiresAt:number;deadline:number;
  selection:Selection;request?:AbortController;
};
const lifetime=60_000,limit=64;

// A consent belongs to one local context and one exact session. The server
// retains the request selector, never the supplied response or a model turn.
// Both the original task authority and its evidence are rebuilt on each read.
export function observationReviews(select:(p:string,a:Data,rid:string,metric:boolean)=>Evidence){
  const offers=new Map<string,Offer>();
  function discard(key:string,entry:Offer){
    if(offers.get(key)===entry)offers.delete(key);
    entry.request?.abort();
  }
  function interrupt(project?:string){
    for(const [key,entry] of offers)if(project===undefined||entry.project===project)discard(key,entry);
  }
  const valid=({started,expiresAt,deadline}:Offer,now=Date.now())=>now>=started&&now<expiresAt&&performance.now()<deadline;
  async function request(op:string,p:string,a:Data,rid:string,signal?:AbortSignal):Promise<Data>{
    const metric=op==='incident.metricReview'||op==='incident.metricRead';
    const reading=op==='incident.metricRead'||op==='delivery.pullRead';
    const {contextId,workItemId,taskId,sessionId,deliveryId,expectedRevision:revision,proofId,
      branchPolicyFileId,pipelineFileId,expectedTaskRevision,basis}=a;
    const key=digest(['observation.v1',metric,id(contextId),p,id(workItemId),id(taskId),id(sessionId)]);
    const start=Date.now(),tick=performance.now();
    for(const [k,entry] of offers)if(!valid(entry,start))discard(k,entry);
    const old=offers.get(key);
    if(reading&&(!old||old.request||old.token!==id(metric?a.metricToken:a.pullToken)))stale();
    // A read spends its own consent even when a later check fails. A new
    // review invalidates any in-flight comparison from that panel.
    if(old&&!reading)discard(key,old);
    if(old&&reading)old.request=new AbortController();
    const read=reading?old:undefined;
    try{
      signal?.throwIfAborted();
      const verify=()=>{
        const current=select(p,a,rid,metric);
        if(metric!==('metric' in current)||'metric' in current&&current.metric!==basis)stale();
        return current;
      };
      const evidence=verify();
      const selection:Selection=read?.selection??('metric' in evidence?{query:prometheusQuery(a.target,start)}:
        {target:directTarget({provider:'github_pull',project:evidence.pull.target.repository,
          number:Number(evidence.pull.target.pullRequestId),port:a.port})});
      const fingerprint=(current:Evidence)=>digest([key,current.authority,selection,
        'metric' in current?[basis,current.metric]:[deliveryId,revision,proofId,expectedTaskRevision,
          branchPolicyFileId,pipelineFileId,current.pull.pin]]);
      const pin=fingerprint(evidence);
      const expiresAt=read?.expiresAt??Math.min(
        ('query' in selection?selection.query.to:start)+lifetime,
        'metric' in evidence?evidence.validUntil??Infinity:Infinity);
      const entry=read??{project:p,selection,token:randomUUID(),pin,started:start,expiresAt,deadline:tick+(expiresAt-start)};
      function check(){
        signal?.throwIfAborted();
        if(!valid(entry)||entry.pin!==pin||read&&(offers.get(key)!==read||read.request?.signal.aborted))stale();
      }
      check();
      const pull='pull' in evidence&&'target' in selection?
        {version:1,deliveryId,revision,proofId,branchPolicyFileId,pipelineFileId,citations:evidence.pull.citations,
         target:selection.target,endpoint:directEndpoint(selection.target),expiresAt}:undefined;
      if(!read){
        if(offers.size>=limit)fail(429,'Wait for earlier monitoring and delivery reviews to expire.');
        offers.set(key,entry);
        return 'query' in selection?{...selection.query,basis,metricToken:entry.token,expiresAt}:{...pull,pullToken:entry.token};
      }
      const cancel=AbortSignal.any([read.request!.signal,AbortSignal.timeout(Math.max(1,expiresAt-Date.now())),...(signal?[signal]:[])]);
      let result:Data;
      if('query' in selection&&'metric' in evidence){
        const reading=await readPrometheus(selection.query,cancel);
        result={version:1,query:selection.query,basis,expiresAt,reading};
      }else if('target' in selection&&'pull' in evidence&&pull){
        const observation=await readPullObservation(selection.target,evidence.pull,cancel);
        result={...pull,observation};
      }else return stale();
      check();
      if(fingerprint(verify())!==pin)stale();
      check();
      return result;
    }finally{
      if(read)discard(key,read);
    }
  }
  return {request,interrupt};
}
