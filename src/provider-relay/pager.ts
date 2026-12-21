import {randomBytes} from 'node:crypto';
import {decodeIntegerRecord,digest,isRecord,only,type Data} from '../contracts.ts';
import {incidentInstant,millisecondsToNs} from '../incident-time.ts';
import {consistentPagerIdentity,enrolledProviderObservations} from '../provider-intake.ts';
import {pagerTarget} from '../direct/pager.ts';
import {Disagreement,type monitoring} from './monitoring.ts';
import {Withdrawn,type Read} from './records.ts';
import {ensure,type PagerFeed,type PagerScope,type Policy,type ProviderRead,type ProviderService} from './service.ts';

function time(raw:unknown){
  ensure(typeof raw==='string'&&!raw.endsWith('-00:00')&&!/[+-](?:1[5-9]|2\d):\d\d$|[+-]14:(?!00)\d\d$/.test(raw));
  const parsed=incidentInstant(raw);
  ensure(parsed.ns>0n&&parsed.ns<=millisecondsToNs(Date.now()));
  return parsed;
}
function assigned(incident:Data,who:string,required:boolean){
  const rows=incident.assignments;
  if(!required&&(rows===undefined||Array.isArray(rows)&&!rows.length))return;
  if(!Array.isArray(rows)||!rows.length||rows.length>32)throw new Withdrawn();
  const ids=new Set<string>();
  for(const row of rows){
    const a=row?.assignee;
    if(!isRecord(a)||a.type!=='user_reference'||typeof a.id!=='string'||!/^[A-Z0-9]{1,32}$/.test(a.id)||
       ids.has(a.id)||a.self!==undefined&&a.self!=='https://api.pagerduty.com/users/'+a.id)throw new Withdrawn();
    ids.add(a.id);
  }
  if(!ids.has(who))throw new Withdrawn();
}

// GitHub deployment_status webhook. Do not infer a rollback, success or
// completion from an enqueue, cancellation, inactivity or failed status.
function deployment(feed:PagerFeed,raw:Data){
  const {deployment_status:status,deployment:run,repository}=raw,{release,labels}=feed;
  ensure(release&&labels&&raw.action==='created'&&isRecord(status)&&isRecord(run)&&isRecord(repository));
  const repo='https://api.github.com/repos/'+release.repository,url=repo+'/deployments/'+release.deploymentId;
  ensure(repository.full_name===release.repository&&repository.id===release.repositoryId&&repository.url===repo&&
    run.id===release.deploymentId&&run.url===url&&run.sha===release.commit&&run.environment===labels.environment&&
    status.environment===labels.environment&&status.deployment_url===url&&Number.isSafeInteger(status.id)&&status.id>0&&
    status.url===url+'/statuses/'+status.id&&['in_progress','success'].includes(status.state));
  const changed=time(status.created_at);
  ensure(changed.ns>=time(run.created_at).ns);
  return {id:'deployment-'+status.id,kind:'release',deploymentId:String(release.deploymentId),
    phase:status.state==='success'?'completed':'started',at:changed.text};
}

type Subscription={source:string;instance:string;purpose:string;types:string[];evidence?:PagerFeed['evidence'];maxIncidents?:number};
export class PageAdvanced extends Error {}
function incident(feed:PagerFeed,policy:Policy,signals:ReturnType<typeof monitoring>,subscription:Subscription,incidentId:string){
  const {serviceId,assignee,instance,evidence,labels}=feed;
  const {source}=subscription;
  const scoped=feed.maxIncidents!==undefined;
  const parents=new Map<string,Data>(),ids=new Map<string,string>(),transitions=new Map<string,{stamp:string;webhook:Data}>();
  let first:bigint|undefined,resolved:bigint|undefined,latest=0n,watermark=0n;
  let lastStatus:string|undefined;
  function identity(row:unknown,event?:Data):asserts row is Data{
    ensure(isRecord(row)&&row.type==='incident'&&row.id===incidentId&&row.service?.type==='service_reference'&&
      typeof row.service.id==='string'&&/^[A-Z0-9]{1,32}$/.test(row.service.id)&&consistentPagerIdentity(row,event));
    // A provider can move the same incident to another service. Stop the
    // original subscription without following or naming the new service.
    if(row.service.id!==serviceId)throw new Withdrawn();
  }
  function identify(id:string,stamp:string){
    const seen=ids.get(id);
    if(seen&&seen!==stamp)throw new Disagreement();
    if(seen)return false;
    ensure(ids.size<128);
    ids.set(id,stamp);
    return true;
  }
  function page(input:Data){
    const e=input.event,row=e?.data;
    ensure(isRecord(e)&&e.resource_type==='incident');
    const at=time(e.occurred_at);
    ensure(typeof e.id==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(e.id));
    identity(row,e);
    // In service mode idempotent deliveries have already been recognized
    // across all incidents. Never reopen a resolved occurrence or let a
    // late delivery move its accepted state backwards.
    if(e.event_type==='incident.reassigned'||e.event_type==='incident.unassigned'){
      if(e.event_type==='incident.unassigned')throw new Withdrawn();
      assigned(row,assignee,true);
      if(scoped&&(at.ns<=watermark||resolved!==undefined))throw new Disagreement();
      identify('page/'+e.id,digest([e.event_type,at.text]));
      watermark=at.ns;
      return;
    }
    ensure(subscription.types.includes(e.event_type));
    assigned(row,assignee,scoped||row.status!=='resolved');
    if(scoped&&(at.ns<=watermark||resolved!==undefined))throw new Disagreement();
    const event={id:e.id,event_type:e.event_type,resource_type:e.resource_type,occurred_at:at.text,
      data:{id:incidentId,type:'incident',status:row.status,service:{type:'service_reference',id:serviceId},
        ...(row.urgency!==undefined&&{urgency:row.urgency})}};
    const envelope={version:1,instance,webhook:{event}};
    ensure(enrolledProviderObservations('pagerduty-v3',envelope,subscription).observations.length===1);
    if(first===undefined)ensure(row.status==='triggered');
    const created=row.created_at===undefined?first??at.ns:time(row.created_at).ns;
    ensure(created===(first??at.ns)&&at.ns>=created);
    const stamp=digest([event.data,at.text]);
    if(!identify('page/'+e.id,stamp))return;
    if(resolved!==undefined&&at.ns>resolved||row.status==='resolved'&&at.ns<latest)throw new Disagreement();
    const previous=transitions.get(at.text);
    if(previous&&previous.stamp!==stamp)throw new Disagreement();
    parents.set(e.id,previous?.webhook??envelope.webhook);
    if(previous)return;
    transitions.set(at.text,{stamp,webhook:envelope.webhook});
    first=created;
    watermark=at.ns;
    lastStatus=row.status;
    if(at.ns>latest)latest=at.ns;
    if(row.status==='resolved')resolved=at.ns;
    return envelope;
  }
  function attach(input:Data){
    only(input,'version serviceId instance incidentId parentId labels signal deployment');
    ensure(input.version===1&&input.instance===instance&&input.serviceId===serviceId&&input.incidentId===incidentId&&
      typeof input.parentId==='string'&&labels&&digest(labels)===digest(input.labels)&&
      ('signal' in input)!==('deployment' in input));
    const webhook=parents.get(input.parentId);
    ensure(webhook);
    let raw:Data;
    if('deployment' in input)raw=deployment(feed,input.deployment);
    else{
      raw=input.signal;
      ensure(isRecord(raw)&&!('source' in raw||'occurrence' in raw)&&(
        raw.kind==='metrics'&&policy.aggregates.some(w=>w.metric===raw.metric&&w.rangeSeconds===raw.windowSeconds&&digest(w.labels)===digest(labels))||
        raw.kind==='logs'&&policy.searches.some(w=>w.category===raw.pattern&&w.rangeSeconds===raw.windowSeconds&&digest(w.labels)===digest(labels))));
    }
    ensure(evidence?.includes(raw.kind));
    const row:Data={...raw,source,occurrence:incidentId};
    // Bind all signal kinds to the same reviewed population. The page
    // keeps its own occurrence across renewals, including label changes.
    const selector=digest(['rig.pager-selector.v1',source,instance,incidentId,labels]);
    const envelope={version:3,instance,webhook,evidence:[row],selector};
    const projected=enrolledProviderObservations('pagerduty-v3',envelope,subscription,undefined,true);
    ensure(projected.filtered===0&&projected.observations.length===2);
    time(row.at);
    if(row.baseline)time(row.baseline.at);
    if(!identify('signal/'+row.id,digest(projected.observations[1].event.data.inputs)))return;
    signals.evidence(labels,row);
    return envelope;
  }
  const path='/incidents/'+incidentId;
  function project(raw:string,before:bigint,delivering:boolean){
    ensure(first!==undefined);
    const response=decodeIntegerRecord(raw);
    only(response,'incident');
    const row=response.incident;
    identity(row);
    ensure(typeof row.self==='string'&&typeof row.service.self==='string'&&
      typeof row.status==='string'&&subscription.types.includes('incident.'+row.status)&&
      !['error','errors','incidents','incident','incident_id','service_id','services','status_id'].some(k=>k in row));
    assigned(row,assignee,scoped||row.status!=='resolved');
    const changed=time(row.last_status_change_at);
    ensure(time(row.created_at).ns===first&&changed.ns>=first&&
      (row.updated_at===undefined||time(row.updated_at).ns>=changed.ns)&&
      (row.resolved_at===undefined||row.resolved_at===null&&row.status!=='resolved'||
        row.status==='resolved'&&time(row.resolved_at).ns===changed.ns)&&
      (row.urgency===undefined||['high','low'].includes(row.urgency)));
    if(scoped){
      // A valid new ingress raced this GET. Leave the cursor untouched so
      // the next poll can select that transition and recheck its authority.
      if(before!==watermark)throw new PageAdvanced();
      if(changed.ns<latest||changed.ns===latest&&row.status!==lastStatus||
         delivering&&changed.ns!==latest)throw new Disagreement();
    }
    const {id,type,self,status,created_at,last_status_change_at,updated_at,resolved_at,urgency}=row;
    return {version:1,instance,observedAt:Date.now(),incident:{id,type,self,status,created_at,last_status_change_at,
      updated_at,resolved_at,urgency,service:{id:serviceId,type:'service_reference',self:row.service.self}}};
  }
  async function observe(read:Read,delivering=false){
    ensure(first!==undefined);
    const before=watermark;
    const raw=await read('pagerduty',path);
    try{return project(raw,before,delivering)}
    catch(error){
      if(scoped&&!(error instanceof Withdrawn)&&!(error instanceof PageAdvanced))throw new Disagreement();
      throw error;
    }
  }
  return {page,attach,path,observe};
}

// Only the exact request created for an admitted, still active incident
// may use a service-scoped grant. A copied selector is never a capability.
const approved=new WeakMap<ProviderRead,{scope:PagerScope;stamp:string;service:ProviderService;signal:AbortSignal}>();
export function claimPagerRead(request:ProviderRead,service:ProviderService,signal:AbortSignal){
  const proof=approved.get(request);
  if(!proof)return;
  approved.delete(request);
  ensure(proof.stamp===digest(request)&&service===proof.service&&signal===proof.signal&&!signal.aborted);
  return proof.scope;
}

export function pager(feed:PagerFeed,policy:Policy,signals:ReturnType<typeof monitoring>,start:number){
  const {serviceId,assignee,instance,incidentId,maxIncidents,evidence}=feed;
  const scope=maxIncidents===undefined?undefined:Object.freeze({serviceId,assignee,instance,maxIncidents});
  const subscription:Subscription={source:'urn:rig:pagerduty:'+serviceId,instance,purpose:'incident',
    types:['incident.triggered','incident.acknowledged','incident.resolved'],
    ...(evidence&&{evidence}),...(scope&&{maxIncidents:scope.maxIncidents})};
  const cases=new Map<string,ReturnType<typeof incident>>();
  const admissions=new Map<string,string>();
  const create=(key:string)=>incident(feed,policy,signals,subscription,key);
  if(incidentId)cases.set(incidentId,create(incidentId));
  function page(input:Data){
    const event=input.event,row=event?.data;
    ensure(isRecord(event)&&isRecord(row)&&typeof row.id==='string');
    const key=row.id,known=cases.get(key);
    if(!scope){
      ensure(known);
      const result=known.page(input);
      if(result)signals.track(key);
      return result;
    }
    ensure(typeof event.id==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(event.id));
    const stamp=digest(event),prior=admissions.get(event.id);
    if(prior!==undefined){
      if(prior!==stamp)throw new Disagreement();
      return;
    }
    if(admissions.size>=128)throw new Disagreement();
    if(!known){
      // Only a new, assigned trigger can open another exact path. Rejected
      // or foreign incidents consume no slots and never authorize a read.
      ensure(event.event_type==='incident.triggered'&&row.status==='triggered'&&
        row.service?.id===serviceId&&time(event.occurred_at).ns>=millisecondsToNs(start));
      pagerTarget({port:1024,incidentId:key,serviceId,instance});
      ensure(cases.size<scope.maxIncidents);
    }
    const selected=known??create(key);
    let result:ReturnType<typeof selected.page>;
    try{result=selected.page(input)}
    catch(error){
      // An unrelated incoming trigger must not cancel another person's
      // approved page. Conflicting evidence on a known ID is terminal.
      if(!known)throw Error('Page outside the selected scope.');
      if(error instanceof Withdrawn)throw error;
      throw new Disagreement();
    }
    if(!known){
      ensure(result);
      cases.set(key,selected);
      signals.track(key);
    }
    admissions.set(event.id,stamp);
    return result;
  }
  function attach(input:Data){
    const selected=cases.get(input.incidentId);
    ensure(selected);
    return selected.attach(input);
  }
  function selected(path:string){
    const item=cases.get(path.slice('/incidents/'.length));
    return item?.path===path?item:undefined;
  }
  function authorize(request:ProviderRead,service:ProviderService,signal:AbortSignal){
    ensure(request.provider==='pagerduty'&&selected(request.path));
    if(scope)approved.set(request,{scope,stamp:digest(request),service,signal});
    return ()=>approved.delete(request);
  }
  // A paired relay may already have an acknowledgement or resolution before
  // the listener first polls. Return that state first. A cursor names an
  // immutable set, not an array offset, so reordering cannot skip a receipt
  // or orphan its evidence. Each queue slot is immutable and never recycled.
  const cursors=new Map<string,bigint>(),issued=new Map<bigint,string>();
  async function next(queue:readonly {entry:Data}[],cursor:string|undefined,read:Read){
    const seen=cursor===undefined?0n:cursors.get(cursor);
    ensure(seen!==undefined&&queue.length<=(scope?64:128));
    const pending=(i:number)=>(seen&(1n<<BigInt(i)))===0n;
    let index=queue.findIndex((_,i)=>pending(i));
    if(index<0)return;
    const occurrence=(i:number)=>queue[i].entry.webhook.event.data.id;
    const key=occurrence(index),current=cases.get(key);
    ensure(current);
    // Exact subscriptions can receive older reports late. Select the
    // newest *time*, then drain history in order of receipt. An evidence
    // envelope never overtakes its own parent.
    let newest=-1,latest=0n;
    for(let i=0;i<queue.length;i++){
      if(queue[i].entry.version!==1||occurrence(i)!==key)continue;
      const at=incidentInstant(queue[i].entry.webhook.event.occurred_at).ns;
      if(at>latest){latest=at;newest=i}
    }
    ensure(newest>=0);
    if(pending(newest))index=newest;
    // Only service-wide grants include a live assignment check per row.
    if(scope)await current.observe(read,true);
    const state=seen|(1n<<BigInt(index));
    let token=issued.get(state);
    if(!token){
      if(cursors.size>=256)throw new Disagreement();
      token=randomBytes(32).toString('hex');
      cursors.set(token,state);
      issued.set(state,token);
    }
    return {entry:queue[index].entry,cursor:token};
  }
  return {subscription,page,attach,selected,next,authorize,has:(key:string)=>cases.has(key)};
}
