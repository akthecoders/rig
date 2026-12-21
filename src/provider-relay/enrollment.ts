import {digest,only,type Data} from '../contracts.ts';
import {prometheusQuery} from '../direct/prometheus.ts';
import {lokiQuery} from '../direct/loki.ts';
import {localPath,recordPath} from './records.ts';
import {pagerIssuer} from './issuer.ts';
import {assignmentGrant} from './assignment.ts';
import {actor,authorizedProvider,endpoint,ensure,policy,type ProviderOrigin,type ProviderRead} from './service.ts';

type Provider=Exclude<ProviderRead['provider'],'github_refs'>;
type Destination=Omit<ProviderOrigin,'authorization'>&{provider:Provider};
const selection='version action context policy destinations port issuerScope assignmentScope';
const github='api.github.com';

// Offline review and exact per-user installation. The issuer owns the
// credential and upstream account. No network access or credential is
// required to commit to destinations, selectors and the session.
function inspect(input:Data){
  const {port=0,destinations}=input;
  const principal=actor(input.context),scope=policy(input.policy);
  const now=Date.now(),lifetime=principal.expiresAt-now;
  ensure(input.version===2&&lifetime>0&&lifetime<=900000&&
    (port===0||Number.isSafeInteger(port)&&port>=1024&&port<=65535));
  const paths=new Map<Provider,Set<string>>(),hosts=new Map<Provider,string>();
  function allow(provider:Provider,host:string,path:string){
    ensure(!hosts.has(provider)||hosts.get(provider)===host);
    hosts.set(provider,host);
    const routes=paths.get(provider)??new Set<string>();
    ensure(!routes.has(path));
    routes.add(path);paths.set(provider,routes);
  }
  for(const target of scope.selected.values()){
    const host=target.tenant?target.tenant+'.atlassian.net':target.provider==='gitlab_issue'?'gitlab.com':github;
    allow(target.provider,host,recordPath(target));
  }
  for(const path of scope.delivery?.upstream??[])allow('github_delivery',github,path);
  const page=scope.feed?.kind==='pagerduty'?scope.feed:undefined;
  ensure(input.issuerScope===undefined||input.issuerScope===true&&page);
  const issuerScope=page&&input.issuerScope===true?pagerIssuer(principal,page,true).stamp:undefined;
  const assignment=assignmentGrant(principal,scope,input.assignmentScope,true);
  const service=page&&page.maxIncidents!==undefined?{serviceId:page.serviceId,instance:page.instance,
    assignee:page.assignee,maxIncidents:page.maxIncidents}:undefined;
  if(page)allow('pagerduty','api.pagerduty.com',service?'service-bound':'/incidents/'+page.incidentId);
  // Only the server's freshly selected timestamp may vary, never query
  // labels, expression, range, service, scheme, path or encoding.
  const prefix=(url:string)=>localPath(url).replace(/&time=[0-9]+$/,'&time=');
  for(const target of scope.windows)allow('prometheus','',prefix(prometheusQuery(target,now,true).endpoint));
  for(const target of scope.searches)allow('loki','',prefix(lokiQuery(target,now).endpoint));
  ensure(paths.size&&Array.isArray(destinations)&&destinations.length===paths.size);
  const endpoints=new Map<Provider,Destination>();
  for(const row of destinations){
    const {provider,serverName,address}=row;
    only(row,provider==='confluence_page'?'provider serverName address publicPage':'provider serverName address');
    ensure(paths.has(provider)&&!endpoints.has(provider)&&
      (!hosts.get(provider)||hosts.get(provider)===serverName)&&
      (provider!=='confluence_page'||row.publicPage===true));
    endpoint({serverName,address,authorization:'Bearer validation'});
    endpoints.set(provider,{provider,serverName,address,...(provider==='confluence_page'&&{publicPage:true as const})});
  }
  const binding=digest(['rig.provider-enrollment.v2',principal,input.policy,port,Array.from(endpoints.values()),
    ...(issuerScope?[issuerScope]:[]),...(assignment?[assignment.pin]:[])]);
  const review={version:2 as const,binding,expiresAt:principal.expiresAt,
    ...(issuerScope&&{issuerScope}),
    ...(assignment&&{assignmentScope:assignment.pin}),
    destinations:[...endpoints].map(([provider,row])=>({provider,serverName:row.serverName,address:row.address,
      selections:paths.get(provider)!.size,...(row.publicPage&&{publicPage:true})})),feed:scope.feed?.kind,
    ...(page&&{pages:service?{mode:'service',maxIncidents:service.maxIncidents}:{mode:'exact',maxIncidents:1}})};
  function selected(provider:ProviderRead['provider'],path:string,intake?:typeof service){
    if(provider==='github_refs')return false;
    if(provider==='pagerduty'&&service)return !!intake&&digest(intake)===digest(service)&&/^\/incidents\/[A-Z0-9]{1,32}$/.test(path);
    if(intake)return false;
    const allowed=paths.get(provider);
    if(provider!=='loki'&&provider!=='prometheus')return allowed?.has(path)===true;
    const time=/&time=(\d{1,19})$/.exec(path);
    if(!time||!allowed?.has(path.slice(0,-time[1].length)))return false;
    if(provider==='loki'&&!/^\d+000000$/.test(time[1]))return false;
    const at=provider==='loki'?Number(time[1].slice(0,-6)):Number(time[1])*1000;
    return Number.isSafeInteger(at)&&at<=Date.now()&&at>Date.now()-60000;
  }
  return {review,principal,endpoints,selected};
}

export function previewEnrollment(input:Data){
  only(input,selection);
  ensure(input.action==='preview');
  return inspect(input).review;
}

export function authorizedEnrollment(value:Data){
  const input=structuredClone(value);
  only(input,selection+' binding confirmed credentials bearer ingress');
  const {review,principal,endpoints,selected}=inspect(input);
  const {credentials,bearer,ingress,port,policy:allowed}=input;
  ensure(input.action==='start'&&input.confirmed===true&&input.binding===review.binding&&
    Array.isArray(credentials)&&credentials.length===endpoints.size);
  const grants=new Map<Provider,ProviderOrigin>();
  for(const row of credentials){
    only(row,'provider authorization');
    const {provider,authorization}=row,destination=endpoints.get(provider);
    ensure(destination&&!grants.has(provider));
    const {address,serverName,publicPage}=destination;
    const origin={serverName,address,authorization,...(publicPage&&{publicPage})};
    endpoint(origin);
    const token=authorization.slice(authorization.lastIndexOf(' ')+1);
    ensure(token!==bearer&&token!==ingress&&token!=='token='+bearer&&token!=='token='+ingress);
    grants.set(provider,origin);
  }
  const stamp=digest(principal);
  const service=authorizedProvider((context,provider,path,intake)=>{
    if(provider==='github_refs'||stamp!==digest(context)||!selected(provider,path,intake))return;
    return grants.get(provider);
  });
  return {port,bearer,ingress,policy:allowed,context:()=>({...principal}),service,
    ...(review.assignmentScope&&{assignmentScope:input.assignmentScope}),
    ...(review.issuerScope&&{issuerScope:true as const})};
}
