import {randomUUID} from 'node:crypto';
import {digest,fail,id,stale,type Data} from '../contracts.ts';
import {ConnectorRateLimit} from '../connector-pacing.ts';
import type {PullBasis} from '../delivery/pull-observation.ts';
import {branchPolicyEndpoint,branchPolicyTarget,readBranchPolicyObservation,type BranchPolicyTarget} from './branch-policy.ts';
import {relayBinding,relayBytes,relayExpiry} from './relay.ts';
import {pagerEndpoint,readPagerObservation,type PagerBasis,type PagerTarget} from './pager.ts';
import {lokiQuery,readLoki,type LokiQuery} from './loki.ts';
import {actionsTarget,actionsEndpoint,readActionsObservation,type ActionsBasis,type ActionsTarget} from './actions.ts';
import {directEndpoint,directTarget,readPullObservation,type DirectTarget} from './index.ts';
import {prometheusQuery,readPrometheus,type PrometheusQuery} from './prometheus.ts';

type Kind='metric'|'log'|'pager'|'pull'|'branch'|'actions';
type Evidence = {authority:string;metric:string;validUntil?:number;pager?:PagerBasis} | {authority:string;pull:PullBasis|ActionsBasis};
type Selection = {kind:'metric';query:PrometheusQuery} | {kind:'log';query:LokiQuery} |
  {kind:'pager';target:PagerTarget} | {kind:'pull';target:DirectTarget} | {kind:'branch';target:BranchPolicyTarget} | {kind:'actions';target:ActionsTarget};
function choose(kind:Kind,evidence:Evidence,a:Data,start:number):Selection{
  if('metric' in evidence){
    if(kind==='pager'&&evidence.pager)return {kind,target:evidence.pager.target};
    if(kind==='log')return {kind,query:lokiQuery(a.target,start)};
    if(kind==='metric')return {kind,query:prometheusQuery(a.target,start,a.compareWindows)};
  }else{
    if(kind==='branch'&&!('snapshot' in evidence.pull))return {kind,target:branchPolicyTarget(evidence.pull,a.port)};
    if(kind==='actions'&&'snapshot' in evidence.pull)return {kind,target:actionsTarget(evidence.pull,a.port)};
    if(kind==='pull'&&!('snapshot' in evidence.pull))return {kind,target:directTarget({provider:'github_pull',
      project:evidence.pull.target.repository,number:Number(evidence.pull.target.pullRequestId),port:a.port})};
  }
  return stale();
}
type Offer = {
  project:string;token:string;pin:string;started:number;expiresAt:number;deadline:number;
  selection:Selection;request?:AbortController;
};
const lifetime=60_000,limit=64;

// A consent belongs to one local context and one exact session. The server
// retains the request selector, never the supplied response or a model turn.
// Both the original task authority and its evidence are rebuilt on each read.
export function observationReviews(select:(p:string,a:Data,rid:string,kind:Kind,pagerTarget?:PagerTarget)=>Evidence){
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
    const kind:Kind=op==='incident.metricReview'||op==='incident.metricRead'?'metric':
      op==='incident.pagerReview'||op==='incident.pagerRead'?'pager':
      op==='incident.logReview'||op==='incident.logRead'?'log':
      op==='delivery.actionsReview'||op==='delivery.actionsRead'?'actions':
      op==='delivery.branchReview'||op==='delivery.branchRead'?'branch':
      op==='delivery.pullReview'||op==='delivery.pullRead'?'pull':stale();
    const metric=kind==='metric'||kind==='log'||kind==='pager',reading=op.endsWith('Read');
    const tokenKey=kind+'Token';
    const {contextId,workItemId,taskId,sessionId,deliveryId,expectedRevision:revision,proofId,
      branchPolicyFileId,pipelineFileId,expectedTaskRevision,basis}=a;
    const key=digest(['observation.v1',metric,id(contextId),p,id(workItemId),id(taskId),id(sessionId)]);
    const start=Date.now(),tick=performance.now();
    for(const [k,entry] of offers)if(!valid(entry,start))discard(k,entry);
    const old=offers.get(key);
    if(reading&&(!old||old.request||old.selection.kind!==kind||old.token!==id(a[tokenKey])))stale();
    // A read spends its own consent even when a later check fails. A new
    // review invalidates any in-flight comparison from that panel.
    if(old&&!reading)discard(key,old);
    if(old&&reading)old.request=new AbortController();
    const read=reading?old:undefined;
    try{
      signal?.throwIfAborted();
      const verify=()=>{
        const current=select(p,a,rid,kind,read?.selection.kind==='pager'?read.selection.target:undefined);
        if(metric!==('metric' in current)||'metric' in current&&current.metric!==basis)stale();
        return current;
      };
      const evidence=verify();
      const selection=read?.selection??choose(kind,evidence,a,start);
      const port=('query' in selection?selection.query.target:selection.target).port;
      const fingerprint=(current:Evidence)=>digest([key,current.authority,selection,relayBinding(port,p),
        'metric' in current?[basis,current.metric,current.pager?.pin]:[deliveryId,revision,proofId,expectedTaskRevision,
          branchPolicyFileId,pipelineFileId,current.pull.pin]]);
      const pin=fingerprint(evidence);
      const expiresAt=read?.expiresAt??Math.min(
        relayExpiry(port,p),
        ('query' in selection?selection.query.to:start)+lifetime,
        'metric' in evidence?evidence.validUntil??Infinity:Infinity);
      const entry=read??{project:p,selection,token:randomUUID(),pin,started:start,expiresAt,deadline:tick+(expiresAt-start)};
      function check(){
        signal?.throwIfAborted();
        if(!valid(entry)||entry.pin!==pin||read&&(offers.get(key)!==read||read.request?.signal.aborted))stale();
      }
      check();
      const pager='metric' in evidence?evidence.pager:undefined;
      const incident=selection.kind==='pager'&&pager?{
        version:1,basis,target:selection.target,endpoint:pagerEndpoint(selection.target),expiresAt,
        firstReportedAt:pager.firstReportedAt,reportedAt:pager.reportedAt,
        reportedStatus:pager.reportedStatus,receivedAt:pager.receivedAt
      }:undefined;
      if(kind==='pager'&&!incident)stale();
      const pull='pull' in evidence&&'target' in selection&&selection.kind!=='pager'?
        {version:1,deliveryId,revision,proofId,branchPolicyFileId,pipelineFileId,citations:evidence.pull.citations,
         target:selection.target,endpoint:selection.kind==='actions'?actionsEndpoint(selection.target):
           selection.kind==='branch'?branchPolicyEndpoint(selection.target):directEndpoint(selection.target),expiresAt}:undefined;
      if(!read){
        if(offers.size>=limit)fail(429,'Wait for earlier monitoring and delivery reviews to expire.');
        offers.set(key,entry);
        return 'query' in selection?{...selection.query,basis,[tokenKey]:entry.token,expiresAt}:{...(incident??pull),[tokenKey]:entry.token};
      }
      const cancel=AbortSignal.any([read.request!.signal,AbortSignal.timeout(Math.max(1,expiresAt-Date.now())),...(signal?[signal]:[])]);
      const revalidate=()=>{
        check();
        if(fingerprint(verify())!==pin)stale();
        check();
      };
      let result:Data;
      try{
        if('query' in selection&&'metric' in evidence){
          const reading=selection.kind==='log'?await readLoki(selection.query,cancel,p):await readPrometheus(selection.query,cancel,p);
          result={version:1,query:selection.query,basis,expiresAt,reading};
        }else if(selection.kind==='pager'){
          if(!pager||!incident)stale();
          result={...incident,observation:await readPagerObservation(selection.target,pager,cancel,p)};
        }else if('target' in selection&&'pull' in evidence&&pull){
          const observation=selection.kind==='actions'?
            ('snapshot' in evidence.pull?await readActionsObservation(selection.target,evidence.pull,cancel,p):stale()):
            selection.kind==='branch'?await readBranchPolicyObservation(selection.target,evidence.pull,cancel,
              (selected,path,signal)=>relayBytes(selected,path,signal,p)):
            await readPullObservation(selection.target,evidence.pull,cancel,p);
          result={...pull,observation};
        }else return stale();
      }catch(error){
        if(error instanceof ConnectorRateLimit||!cancel.aborted){
          revalidate();
          cancel.throwIfAborted();
        }
        throw error;
      }
      revalidate();
      return result;
    }finally{
      if(read)discard(key,read);
    }
  }
  return {request,interrupt};
}
