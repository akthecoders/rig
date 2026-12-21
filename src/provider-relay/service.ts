import {constants} from 'node:crypto';
import {request as localRequest} from 'node:http';
import {request as secureRequest} from 'node:https';
import {isIPv4} from 'node:net';
import {checkServerIdentity,rootCertificates,TLSSocket} from 'node:tls';
import {z} from 'zod';
import {contextSchema,type GatewayContext} from '../gateway/service.ts';
import {canonical,decodeIntegerRecord,digest,isRecord,only} from '../contracts.ts';
import {directEndpoint,directTarget,type DirectTarget} from '../direct/index.ts';
import {lokiQuery,type LokiTarget} from '../direct/loki.ts';
import {prometheusQuery,type PrometheusTarget} from '../direct/prometheus.ts';
import {pagerTarget,validPagerService} from '../direct/pager.ts';
import {claimPagerRead} from './pager.ts';
import {githubDelivery,type GitHubDelivery} from './github-delivery.ts';

export {contextSchema};
export type ProviderContext=GatewayContext;
type Provider=DirectTarget['provider']|'pagerduty'|'prometheus'|'loki'|'github_refs'|'github_delivery';
export type ProviderRead={context:ProviderContext;provider:Provider;path:string};
// The embedding owns the current user session. Reads never receive a
// client-supplied URL, bearer, headers, arbitrary expression or account.
export type ProviderService=(request:ProviderRead,signal:AbortSignal,current?:()=>boolean)=>Promise<Buffer>;
export function ensure(condition:unknown):asserts condition{
  if(!condition)throw Error('Provider access unavailable.');
}
export const hex=/^[a-f0-9]{64}$/;
export class ProviderRateLimit extends Error {
  readonly seconds:number;
  constructor(seconds=60){
    super('Provider temporarily limited.');
    this.seconds=Number.isSafeInteger(seconds)&&seconds>0?Math.min(900,seconds):60;
  }
}
export function actor(value:unknown){
  const parsed=contextSchema.safeParse(value);
  ensure(parsed.success);
  return parsed.data;
}
const slug=z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
const assignee=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,79}$/);
const number=z.number().int().positive();
const release=z.strictObject({repository:z.string().regex(/^[\w-]{1,39}\/[\w.-]{1,100}$/).refine(s=>!s.includes('..')),
  repositoryId:number,deploymentId:number,commit:z.string().regex(/^[a-f0-9]{40}$/).refine(s=>!/^0+$/.test(s))});
const pager=z.strictObject({kind:z.literal('pagerduty'),instance:slug,serviceId:z.string(),incidentId:z.string().optional(),
  maxIncidents:z.number().int().min(1).max(8).optional(),assignee,
  evidence:z.array(z.enum(['metrics','logs','release'])).min(1).max(3).optional(),
  labels:z.strictObject({service:z.string(),environment:z.string(),job:z.string().optional(),instance:z.string().optional(),
    region:z.string().optional(),namespace:z.string().optional(),cluster:z.string().optional()}).optional(),release:release.optional()});
const assignment=z.strictObject({kind:z.literal('assignment'),instance:slug,task:slug,requirement:slug,assignee});
export type PagerFeed=z.infer<typeof pager>;
export type PagerScope=Readonly<Pick<PagerFeed,'instance'|'serviceId'|'assignee'>&{maxIncidents:number}>;
export type AssignmentFeed=z.infer<typeof assignment>;
export type RecordRule={key:string;provider:DirectTarget['provider'];project:string;number:number;tenant?:string};
export type ProviderPolicy={version:1;records?:RecordRule[];metrics?:Omit<PrometheusTarget,'port'>[];
  logs?:Omit<LokiTarget,'port'>[];feed?:PagerFeed|AssignmentFeed;delivery?:GitHubDelivery};
export function policy(value:ProviderPolicy){
  const input=structuredClone(value);
  only(input,'version records metrics logs feed delivery');
  ensure(input.version===1);
  const {records=[],metrics=[],logs=[]}=input,port=1024;
  ensure([records,metrics,logs].every(rows=>Array.isArray(rows)&&rows.length<=32));
  const selected=new Map<string,DirectTarget>(),paths=new Set<string>();
  for(const {key,...record} of records){
    only(record,'provider tenant project number');
    const target=directTarget({...record,port});
    const path=directEndpoint(target).toLowerCase();
    ensure(slug.safeParse(key).success&&!selected.has(key)&&!paths.has(path));
    selected.set(key,target);paths.add(path);
  }
  const windows=metrics.map(row=>{
    only(row,'metric labels rangeSeconds');
    return prometheusQuery({...row,port}).target;
  });
  const searches=logs.map(row=>{
    only(row,'category labels rangeSeconds');
    return lokiQuery({...row,port}).target;
  });
  const selectors=[...windows,...searches].map(canonical);
  ensure(new Set(selectors).size===selectors.length);
  const feed=input.feed===undefined?undefined:z.discriminatedUnion('kind',[pager,assignment]).parse(input.feed);
  // projectSignal accepts only these bounded aggregate units. An arbitrary
  // raw Prometheus selector remains direct-read only.
  const aggregates=feed?.kind==='pagerduty'&&feed.labels?
    windows.filter(w=>['error_rate_bps','latency_p95_ms','queue_depth'].includes(w.metric)&&digest(w.labels)===digest(feed.labels)):[];
  if(feed?.kind==='assignment'){
    const task=selected.get(feed.task),doc=selected.get(feed.requirement);
    ensure(task&&task.provider!=='confluence_page'&&doc?.provider==='confluence_page');
    if(task.provider!=='jira_issue')ensure(/^[1-9]\d{0,15}$/.test(feed.assignee)&&Number.isSafeInteger(Number(feed.assignee)));
  }else if(feed){
    const {serviceId,incidentId,instance,evidence=[],labels}=feed;
    ensure((incidentId===undefined)!==(feed.maxIncidents===undefined)&&validPagerService(serviceId,instance));
    if(incidentId!==undefined)pagerTarget({serviceId,incidentId,instance,port});
    ensure(/^[A-Z0-9]{1,32}$/.test(feed.assignee)&&evidence.length===new Set(evidence).size&&Boolean(labels)===Boolean(evidence.length)&&
      evidence.includes('release')===Boolean(feed.release));
    if(labels)prometheusQuery({port,metric:'queue_depth',labels,rangeSeconds:300});
    if(evidence.includes('logs'))ensure(searches.some(s=>digest(s.labels)===digest(labels)));
    if(evidence.includes('metrics'))ensure(aggregates.length);
  }
  const delivery=githubDelivery(input.delivery,selected.values());
  ensure(selected.size+windows.length+searches.length||feed||delivery);
  return {selected,windows,aggregates,searches,feed,delivery};
}
export type Policy=ReturnType<typeof policy>;

// A private operator can instead supply its own authorized service. This
// transport requires a fixed IP, verified TLS server name and an explicit
// grant for the exact user and provider. No proxy, ambient auth, redirect,
// DNS, cookie storage, writable verb, pagination or automatic retry.
export type ProviderOrigin={serverName:string;address:string;authorization:string;publicPage?:true};
export function endpoint(origin:ProviderOrigin){
  const {serverName,address,authorization}=origin;
  ensure(typeof serverName==='string'&&serverName.length<=253&&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(serverName)&&
    isIPv4(address)&&!/^(?:0|127|169\.254|22[4-9]|23\d|24\d|25[0-5])\./.test(address)&&
    typeof authorization==='string'&&/^(?:Bearer |Token token=|Basic )[A-Za-z0-9_.~+/=-]{1,2048}$/.test(authorization));
  return {serverName,address,authorization,publicPage:origin.publicPage===true};
}
async function read(path:string,connection:number|ReturnType<typeof endpoint>,signal:AbortSignal,valid:()=>boolean){
  ensure(path.startsWith('/')&&!path.startsWith('//')&&!path.includes('..')&&!/[^\x21-\x7e]|[#\\]/.test(path)&&path.length<=2300);
  const end=performance.now()+5000;
  signal=AbortSignal.any([signal,AbortSignal.timeout(5000)]);
  function check(){
    signal.throwIfAborted();
    ensure(performance.now()<end);
    if(!valid())throw new AccessLost();
    signal.throwIfAborted();
    ensure(performance.now()<end);
  }
  check();
  const request=typeof connection==='number'?localRequest:secureRequest;
  const fallback=()=>{throw Error('Expected a fixed address.')};
  const route=typeof connection==='number'?{host:'127.0.0.1',port:connection,headers:{accept:'application/json'}}:
    {host:connection.address,port:443,servername:connection.serverName,rejectUnauthorized:true,
      ca:[...rootCertificates],minVersion:'TLSv1.2' as const,ALPNProtocols:['http/1.1'],
      secureOptions:constants.SSL_OP_NO_RENEGOTIATION|constants.SSL_OP_NO_COMPRESSION,
      checkServerIdentity:(host:string,cert:Parameters<typeof checkServerIdentity>[1])=>
        host===connection.serverName?checkServerIdentity(host,cert):Error('Unexpected provider identity.'),
      headers:{host:connection.serverName,accept:'application/json','user-agent':'Rig-Provider-Relay/1'}};
  return new Promise<Buffer>((resolve,reject)=>{
    const max=512*1024;
    const refuse=()=>reject(Error('Provider response unavailable.'));
    let sent=false;
    const outgoing=request({...route,path,method:'GET',agent:false,maxHeaderSize:16384,
      insecureHTTPParser:false,lookup:fallback,signal},response=>{
      const stop=()=>{refuse();response.destroy()};
      response.on('error',stop);response.on('aborted',stop);
      try{check()}catch(error){reject(error);response.destroy();return}
      if(!sent||response.socket.remoteAddress!==route.host||response.socket.remotePort!==route.port)return stop();
      const headers=response.headersDistinct,len=headers['content-length'],te=headers['transfer-encoding'];
      if(response.statusCode===429){
        const retry=headers['retry-after'],raw=retry?.length===1?retry[0]:'';
        const date=Date.parse(raw);
        const delay=/^\d+$/.test(raw)?Math.min(900,Number(raw)):
          Number.isFinite(date)&&new Date(date).toUTCString()===raw?Math.ceil((date-Date.now())/1000):60;
        reject(new ProviderRateLimit(delay));response.destroy();return;
      }
      if(response.statusCode===401||response.statusCode===403){
        reject(new AccessLost());response.destroy();return;
      }
      if(response.statusCode!==200||headers.location||headers.trailer||headers['content-range']||headers.link||
         headers['content-encoding']||headers['content-type']?.length!==1||
         !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(headers['content-type'][0])||
         (len?te||len.length!==1||!/^[1-9]\d{0,5}$/.test(len[0])||Number(len[0])>max:
           te?.length!==1||te[0].toLowerCase()!=='chunked'))return stop();
      const chunks:Buffer[]=[];
      let size=0;
      response.on('data',(data:Buffer)=>{if((size+=data.length)>max)return stop();chunks.push(data)});
      response.on('end',()=>{
        if(!response.complete||signal.aborted||response.rawTrailers.length||!size||len&&size!==Number(len[0]))return stop();
        try{check()}catch(error){reject(error);return}
        resolve(Buffer.concat(chunks,size));
      });
    });
    outgoing.maxHeadersCount=0;
    outgoing.on('error',refuse);
    outgoing.on('upgrade',(_,socket)=>{socket.destroy();refuse()});
    outgoing.on('information',()=>{outgoing.destroy();refuse()});
    // Never queue a path or an Authorization field for an unconnected
    // socket. An issuer may revoke or rotate while TLS is negotiating.
    outgoing.once('socket',socket=>{
      socket.once(typeof connection==='number'?'connect':'secureConnect',()=>{
        try{
          ensure(!sent&&socket.remoteAddress===route.host&&socket.remotePort===route.port);
          if(typeof connection!=='number')ensure(socket instanceof TLSSocket&&socket.authorized&&!socket.isSessionReused());
          check();
          if(typeof connection!=='number')outgoing.setHeader('Authorization',connection.authorization);
          sent=true;
          outgoing.end();
        }catch(error){
          reject(error instanceof AccessLost?error:Error('Provider request unavailable.'));
          outgoing.destroy();
        }
      });
    });
  });
}
export class AccessLost extends Error {}
function permission(value:ProviderContext,current?:()=>boolean){
  const context=actor(value),start=Date.now(),remaining=context.expiresAt-start,until=performance.now()+remaining;
  return ()=>{
    try{
      return remaining>0&&remaining<=900000&&(!current||current()===true)&&
        Date.now()>=start&&Date.now()<context.expiresAt&&performance.now()<until;
    }catch{return false}
  };
}
export function loopbackProvider(port:number):ProviderService{
  ensure(Number.isSafeInteger(port)&&port>=1024&&port<=65535);
  return ({context,path},signal,current)=>read(path,port,signal,permission(context,current));
}
// Keep controlled loopback and injected services out of the HTTPS
// enrollment namespace, even with identical disposable account labels.
const secureProviders=new WeakSet<ProviderService>();
export function httpsProvider(service:ProviderService){return secureProviders.has(service)}
export function authorizedProvider(grant:(context:ProviderContext,provider:Provider,path:string,scope?:PagerScope)=>ProviderOrigin|undefined):ProviderService{
  async function service(request:ProviderRead,signal:AbortSignal,active?:()=>boolean):Promise<Buffer>{
    const {provider,path}=request,context=actor(request.context),scope=claimPagerRead(request,service,signal);
    const permitted=permission(context,active);
    const current=()=>{
      try{
        if(permitted()){
          const allowed=grant({...context},provider,path,scope);
          if(allowed&&permitted())return endpoint(allowed);
        }
      }catch{/* An uncertain credential or issuer cannot authorize a read. */}
      throw new AccessLost();
    };
    signal.throwIfAborted();
    const origin=current();
    if(provider==='confluence_page'&&!origin.publicPage)throw new AccessLost();
    const same=()=>digest(origin)===digest(current());
    const bytes=await read(path,origin,signal,same);
    if(!same())throw new AccessLost();
    if(provider==='confluence_page'){
      const page=decodeIntegerRecord(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes));
      ensure(isRecord(page._links)&&page._links.base==='https://'+origin.serverName+'/wiki'&&
        (page.visibility===undefined||page.visibility==='public'));
      return Buffer.from(JSON.stringify({...page,visibility:'public'}));
    }
    return bytes;
  }
  secureProviders.add(service);
  return service;
}
