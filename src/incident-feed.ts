import {request} from 'node:http';
import {randomUUID} from 'node:crypto';
import {pairProviderRelay,providerRelayHeaders,providerRelayState} from './direct/relay.ts';
import {confirmsIssuer,incidentBridge,issuerCondition} from './provider-relay/issuer.ts';
import {assignmentCondition,assignmentEventId,assignmentPin,matchesAssignment,type AssignmentPin} from './provider-relay/assignment.ts';
import {decode, decodeObservation, digest, fail, id, isRecord, only, textField, type Data} from './contracts.ts';
import {enrolledProviderObservations, matchesEventType, providerFeedFormat, type ProviderFormat} from './provider-intake.ts';
import {remainingLease,type IncidentLease,type IncidentLeaseStore} from './incident-lease.ts';
import type {SignalScope,SignalLink} from './incident-signals.ts';
import {sourceText} from './source-files.ts';

const path='/rig/v1/events';
const maxBytes=512*1024;
const maxSeen=1000;
const maxFailures=4;
const lifetimeMs=15*60*1000;
const kinds=new Set(['ticket','pager','source','contract','test','directory','metrics','logs','release','ci','decision']);
const sourcePattern=/^(?:urn:|\/)[a-zA-Z0-9.:/_-]{1,155}$/;
const typePattern=/^[a-zA-Z][a-zA-Z0-9_.-]{0,119}$/;
const count=(value:unknown,min:number,max:number):value is number=>
  typeof value==='number'&&Number.isSafeInteger(value)&&value>=min&&value<=max;
export const enrolledEventOrigin='local-enrolled:v1';
export type InboundEnrollment=SignalScope & {source:string;type?:string;types?:string[];instance?:string;purpose:'goal'|'incident'|'feature'};
type ProviderIdentity={format:ProviderFormat;bridge:string;occurrence:string;reportedAt:string;signal?:SignalLink};
type FeedEntry={event:Data;provider?:ProviderIdentity;assignment?:AssignmentPin};
type FeedBatch={events:FeedEntry[];filtered:number;cursor?:string};
export type InboundAdmission=InboundEnrollment&{check:()=>void;charge?:()=>void;provider?:ProviderIdentity;assignment?:AssignmentPin;historyOnly?:true};

export function matchesEnrollment(event:Data,scope:InboundEnrollment){
  return event.specversion==='1.0'&&event.source===scope.source&&matchesEventType(event.type,scope);
}

export function validateInbound(value:unknown):Data {
  if(!isRecord(value))fail(400,'Invalid event.');
  const generic=value.specversion==='1.0';
  only(value,generic?'specversion id type source data':'id type reference title inputs');
  let data=value;
  if(generic){
    if(!isRecord(value.data)||typeof value.source!=='string'||!sourcePattern.test(value.source)||
      typeof value.type!=='string'||!typePattern.test(value.type))fail(400,'Invalid local event envelope.');
    data=value.data;
    only(data,'reference title inputs');
  }
  const eventId=textField(value.id,128);
  if(!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(eventId))fail(400,'Invalid event identifier.');
  const {type}=value;
  if(!generic&&type!=='incident.triggered'&&type!=='task.assigned')fail(400,'Unsupported event type.');
  const reference=textField(data.reference,120);
  const title=textField(data.title,160);
  if(/[\p{Cc}\p{Cf}]/u.test(reference+title))fail(400,'Invalid event label.');
  if(!Array.isArray(data.inputs)||!data.inputs.length||data.inputs.length>10)fail(400,'Provide one to ten event inputs.');
  const inputs=data.inputs.map(input=>{
    if(!isRecord(input))fail(400,'Invalid event input.');
    only(input,'kind text');
    if(!kinds.has(input.kind))fail(400,'Invalid event input kind.');
    const text=sourceText(input.text);
    if(!text.trim())fail(400,'Event inputs require text.');
    return {kind:input.kind,text};
  });
  if(generic)return {specversion:'1.0',id:eventId,source:value.source,type,data:{reference,title,inputs}};
  const required=type==='incident.triggered'?'pager':'ticket';
  if(!inputs.some(input=>input.kind===required))fail(400,'The event requires its primary input.');
  return {id:eventId,type,reference,title,inputs};
}

function enrollment(input:unknown){
  if(input===undefined)return;
  if(!isRecord(input))fail(400,'Invalid event subscription.');
  only(input,'source type types instance purpose events seconds evidence maxIncidents');
  const {source,type,types,instance,evidence,purpose='goal',events=64,seconds=lifetimeMs/1000}=input;
  if(typeof source!=='string'||!sourcePattern.test(source)||(type!==undefined&&(typeof type!=='string'||!typePattern.test(type)))||
    (purpose!=='goal'&&purpose!=='incident'&&purpose!=='feature')||!count(events,1,maxSeen)||!count(seconds,5,lifetimeMs/1000))
    fail(400,'Choose one local event source, type and bounded subscription.');
  return {scope:{source,type,types:Array.isArray(types)?[...types]:types,instance,purpose,
    ...(evidence===undefined?{}:{evidence:Array.isArray(evidence)?[...evidence]:evidence})} as InboundEnrollment,events,seconds};
}

function settings(config:Data) {
  only(config,'url token interval subscription format resume pairId');
  const matched=typeof config.url==='string'?/^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/rig\/v1\/events$/.exec(config.url):null;
  const port=Number(matched?.[1]);
  if(!matched||port>65535)fail(400,'Use the approved event path on HTTP IPv4 loopback with an explicit port.');
  const {token}=config;
  if(token!==undefined&&(typeof token!=='string'||!/^[a-zA-Z0-9._~+/=-]{1,256}$/.test(token)))
    fail(400,'Invalid event feed token.');
  const interval=config.interval??15;
  if(!Number.isInteger(interval)||interval<5||interval>300)fail(400,'Choose a feed interval of 5 to 300 seconds.');
  const subscription=enrollment(config.subscription);
  const format=providerFeedFormat(config.format,subscription?.scope);
  if(config.resume!==undefined&&(config.resume!==true||!format||!subscription?.scope.instance||token!==undefined))
    fail(400,'Restart recovery requires a labeled provider feed without a bridge token.');
  const pairId=config.pairId===undefined?undefined:id(config.pairId);
  const maxIncidents=config.subscription?.maxIncidents;
  if(maxIncidents!==undefined&&(!pairId||token!==undefined||config.resume!==undefined||
    format!=='pagerduty-v3'||!subscription?.scope.instance||!subscription.scope.types||
    subscription.events>64||!count(maxIncidents,1,8)))fail(400,'Review a bounded service with its operator pairing.');
  return {port,token:token as string|undefined,interval,subscription,format,pairId,maxIncidents:maxIncidents as number|undefined};

}

// A paired relay is an ephemeral operator capability. A port or a pasted
// credential alone cannot select its user, project, event or restart policy.
type PairedFeed={projectId:string;expiresAt:number;config:Data;stop:()=>void;occurrences:Set<string>;assignment?:AssignmentPin};
const relays=new Map<number,PairedFeed>();
export function enrollRelay(input:Data,authorized:()=>boolean){
  only(input,'port bearer expiresAt projectId format subscription issuerScope assignmentScope');
  const {port,bearer,expiresAt,projectId,subscription,format,issuerScope}=input;
  if(subscription!==undefined||projectId!==undefined)id(projectId);
  if(subscription===undefined&&format!==undefined)throw Error('Invalid provider subscription.');
  if(issuerScope!==undefined&&(format!=='pagerduty-v3'||!isRecord(subscription)))throw Error('Invalid provider subscription.');
  const assignment=input.assignmentScope===undefined?undefined:assignmentPin(input.assignmentScope);
  if(assignment){
    if(format!==undefined||!isRecord(subscription)||typeof subscription.source!=='string'||
      !/^urn:rig:assignment:[a-z][a-z0-9-]{0,31}$/.test(subscription.source)||
      subscription.type!=='task.assigned'||subscription.purpose!=='feature')throw Error('Invalid provider subscription.');
    only(subscription,'source type purpose events seconds');
  }
  const issuer=issuerScope===undefined?undefined:{stamp:issuerScope,source:subscription.source,instance:subscription.instance};
  const stop=pairProviderRelay({port,bearer,expiresAt,projectId,issuer},authorized);
  try{
    if(subscription===undefined)return stop;
    if(!isRecord(subscription))throw Error();
    const config={url:'http://127.0.0.1:'+port+path,interval:5,pairId:randomUUID(),
      ...(format!==undefined?{format}:{}),subscription:{events:64,seconds:Math.min(900,Math.floor((expiresAt-Date.now())/1000)),...structuredClone(subscription)}};
    const options=settings(config);
    if(!options.subscription||issuer&&!options.subscription.scope.types||!authorized())throw Error();
    relays.set(port,{projectId,expiresAt,config,stop,occurrences:new Set(),assignment});
    return stop;
  }catch{stop();throw Error('Invalid provider subscription.')}
}
export function pairedFeeds(access:(projectId:string)=>boolean){
  return [...relays].flatMap(([port,entry])=>providerRelayState(port)==='paired'&&access(entry.projectId)?
    [{projectId:entry.projectId,expiresAt:entry.expiresAt,config:structuredClone(entry.config),
      ...(entry.assignment&&{assignmentScope:{...entry.assignment}})}]:[]);
}
class FeedEnded extends Error {}
class FeedRateLimit extends Error {
  retryAfterMs:number;
  constructor(retryAfter:string|string[]|undefined){
    super('The local event feed is rate limited.');
    const value=typeof retryAfter==='string'?retryAfter:'';
    const date=Date.parse(value);
    this.retryAfterMs=/^\d+$/u.test(value)?Number(value)*1000:
      Number.isFinite(date)&&new Date(date).toUTCString()===value?Math.max(0,date-Date.now()):0;
  }
}

async function readFeed(projectId:string,port:number,token:string|undefined,abort:AbortSignal,format?:ProviderFormat,scope?:InboundEnrollment,after?:string,maxIncidents?:number):Promise<FeedBatch> {
  const access=providerRelayHeaders(port,projectId);
  const pair=access?relays.get(port):undefined,assignment=pair?.assignment;
  const signal=AbortSignal.any([abort,AbortSignal.timeout(4000),...(access?[access.signal]:[])]);
  let cursor:string|undefined,confirmedIssuer:string|undefined;
  const bytes=await new Promise<Buffer|undefined>((resolve,reject)=>{
    const headers:Record<string,string>={Accept:'application/json'};
    if(access)headers.Authorization=access.authorization;
    else if(token)headers.Authorization='Bearer '+token;
    if(access&&after)headers['Rig-Feed-After']=after;
    if(access&&maxIncidents!==undefined)headers['Rig-Feed-Max-Incidents']=String(maxIncidents);
    if(access?.issuer)headers['Rig-If-Issuer']=issuerCondition(access.issuer);
    if(assignment)headers['Rig-If-Assignment']=assignmentCondition(assignment,scope!.source);
    const outgoing=request({host:'127.0.0.1',port,path,method:'GET',agent:false,signal,headers,maxHeaderSize:8192},res=>{
      const length=Number(res.headers['content-length']??0);
      const type=res.headers['content-type'];
      const encoding=res.headers['content-encoding'];
      const refused=()=>reject(Error('Invalid feed response.'));
      function end(message:string){
        reject(new FeedEnded(message));
        pair?.stop();
        res.destroy();
      }
      if(res.statusCode===200||res.statusCode===204){
        const declared=res.headersDistinct['rig-issuer-scope'];
        if(!confirmsIssuer(declared,access?.issuer))return end('The provider identity could not be confirmed.');
        const stamp=res.headersDistinct['rig-assignment-scope'],revision=res.headersDistinct['rig-assignment-revision'];
        if(assignment?stamp?.length!==1||stamp[0]!==assignment.stamp||revision?.length!==1||revision[0]!==assignmentEventId(assignment):
          stamp!==undefined||revision!==undefined)return end('The assignment identity could not be confirmed.');
        confirmedIssuer=declared?.[0];
      }
      if(access){
        if(res.statusCode===410)return end('The provider withdrew or reassigned this work. Intake stopped.');
        if(res.statusCode===409)return end('Conflicting provider records. Review the assignment before reconnecting.');
        if(res.statusCode===401||res.statusCode===403)return end('The provider pairing is no longer authorized.');
        const h=res.headersDistinct;
        if(h.location||h.trailer||h['content-range']||h['transfer-encoding']||h['set-cookie']||
           Object.values(h).some(v=>v?.length!==1))return end('The provider response could not be confirmed.');
        if(res.statusCode===204&&!length&&!h['rig-feed-cursor']){
          res.on('end',()=>res.complete&&!res.rawTrailers.length?resolve(undefined):refused());
          res.on('error',refused);res.on('aborted',refused);res.resume();return;
        }
        if(res.statusCode===200){
          cursor=h['rig-feed-cursor']?.[0];
          if(!cursor||!/^[a-f0-9]{64}$/.test(cursor)||after===cursor||!length)
            return end('The provider cursor could not be confirmed.');
        }
      }
      if(res.statusCode===429){
        reject(new FeedRateLimit(res.headers['retry-after']));
        res.destroy();
        return;
      }
      if(res.statusCode!==200||typeof type!=='string'||!/^application\/json(?:\s*;\s*charset\s*=\s*"?utf-8"?)?$/i.test(type)||
        encoding&&encoding!=='identity'||!Number.isSafeInteger(length)||length<0||length>maxBytes){
        refused();
        res.destroy();
        return;
      }
      const chunks:Buffer[]=[];
      let total=0;
      res.on('data',(chunk:Buffer)=>{
        total+=chunk.length;
        if(total>maxBytes){
          refused();
          res.destroy();
        }else chunks.push(chunk);
      });
      res.on('end',()=>{
        if(!res.complete||res.rawTrailers.length||length&&length!==total){refused();return}
        resolve(Buffer.concat(chunks,total));
      });
      res.on('error',refused);
      res.on('aborted',refused);
    });
    outgoing.maxHeadersCount=0;
    outgoing.on('information',()=>{outgoing.destroy();reject(Error())});
    outgoing.on('upgrade',(_,socket)=>{socket.destroy();reject(Error())});
    outgoing.on('error',reject);
    outgoing.once('socket',socket=>{
      const transmit=()=>{
        try{
          signal.throwIfAborted();
          if(outgoing.destroyed||socket.remoteAddress!=='127.0.0.1'||socket.remotePort!==port||
            providerRelayHeaders(port,projectId)?.authorization!==access?.authorization)throw Error();
          outgoing.end();
        }catch{outgoing.destroy();reject(Error('The feed connection changed.'))}
      };
      if(socket.connecting)socket.once('connect',transmit);else transmit();
    });
  });
  signal.throwIfAborted();
  if(providerRelayHeaders(port,projectId)?.authorization!==access?.authorization)throw Error('The feed connection changed.');
  if(!bytes)return {events:[],filtered:0};
  const raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  if(format){
    if(!scope)fail(400,'A provider feed requires a reviewed subscription.');
    const bridge=incidentBridge(port,scope.instance,confirmedIssuer);
    const {input,exact}=decodeObservation(raw);
    const {observations,filtered}=enrolledProviderObservations(format,input,scope,exact,!!pair);
    return {events:observations.map(({event,occurrence,reportedAt,signal})=>({
      event:validateInbound(event),provider:{format,bridge,occurrence,reportedAt,...(signal?{signal}:{})}
    })),filtered,cursor};
  }
  if(assignment){
    try{
      const event=validateInbound(decode(raw));
      if(scope&&matchesAssignment(event,scope.source,assignment))return {events:[{event,assignment}],filtered:0,cursor};
    }catch{/* A paired assignment cannot fall through to generic event ingestion. */}
    pair?.stop();
    throw new FeedEnded('The assignment did not match its reviewed revisions.');
  }
  const body=decode(raw);
  if(body.specversion==='1.0')return {events:[{event:validateInbound(body)}],filtered:0,cursor};
  only(body,'version events');
  if(body.version!==1||!Array.isArray(body.events)||body.events.length>10)fail(400,'Invalid feed response.');
  return {events:body.events.map((entry:unknown)=>({event:validateInbound(entry)})),filtered:0,cursor};
}

type Poll = ReturnType<typeof settings> & {
  projectId:string; contextId:string; abort:AbortController; deadline:number;startedAt:number;expiresAt:number;
  lease?:IncidentLease;recovered:boolean;seen:Map<string,string>; failures:number; timer?:ReturnType<typeof setTimeout>; expiry?:ReturnType<typeof setTimeout>;
  admitted:number;filtered:number;duplicates:number;cursor?:string;
};

export function incidentFeed(
  ingest:(projectId:string,contextId:string,event:Data,origin:string,enrollment?:InboundAdmission)=>boolean,
  authorized:(projectId:string,contextId:string)=>boolean=()=>true,
  store?:IncidentLeaseStore
) {
  let active:Poll|undefined;
  let pendingRevocation:IncidentLease|undefined;
  let processed=0,lastError:string|undefined;
  let outcome:{admitted:number;filtered:number;duplicates:number}|undefined;

  function remaining(run:Poll){
    const now=Date.now();
    return now<run.startedAt?0:Math.max(0,Math.min(run.deadline-performance.now(),run.expiresAt-now));
  }
  function status() {
    if(active&&!permitted(active))end(active,'Event feed access ended.');
    const enrolled=active?.subscription?active:undefined;
    return {running:!!active,processed,...(lastError?{lastError}:{}),
      ...(active?.lease?{recovery:{enabled:true,recovered:active.recovered,expiresAt:active.lease.expires,
        remainingEvents:Math.max(0,active.lease.eventLimit-active.admitted)}}:{}),
      ...(enrolled?{enrollment:{admitted:enrolled.admitted,filtered:enrolled.filtered,duplicates:enrolled.duplicates,
        remainingSeconds:Math.ceil(remaining(enrolled)/1000)}}:
        outcome?{enrollment:{...outcome,remainingSeconds:0}}:{})};
  }
  function clearRevocation(){
    if(!pendingRevocation)return;
    store!.drop(pendingRevocation);
    pendingRevocation=undefined;
  }
  function end(run:Poll,message?:string,retain=false) {
    if(active!==run)return;
    active=undefined;
    clearTimeout(run.timer);
    clearTimeout(run.expiry);
    run.abort.abort();
    run.token=undefined;
    run.seen.clear();
    if(run.subscription)outcome={admitted:run.admitted,filtered:run.filtered,duplicates:run.duplicates};
    lastError=message;
    if(run.lease&&!retain){
      pendingRevocation=run.lease;
      try{clearRevocation()}catch{lastError='Polling stopped. The saved lease cancellation could not be confirmed.'}
    }
  }
  function permitted(run:Poll) {
    if(active!==run||remaining(run)<=0||providerRelayState(run.port)!==(run.pairId?'paired':'unpaired'))return false;
    if(run.pairId&&relays.get(run.port)?.config.pairId!==run.pairId)return false;
    try{if(run.lease)store!.check(run.lease);return authorized(run.projectId,run.contextId)}catch{return false}
  }
  function schedule(run:Poll,ms:number) {
    if(active===run)run.timer=setTimeout(()=>void poll(run).catch(()=>{
      if(active===run)end(run,'The monitoring lease could not be confirmed.');
    }),ms).unref();
  }
  async function poll(run:Poll) {
    if(!permitted(run)){end(run,'Event feed access ended.');return}
    if(run.lease)store!.schedule(run.lease,run.failures+1,Math.min(300000,run.interval*1000*2**(run.failures+1)));
    let batch:FeedBatch;
    try {
      batch=await readFeed(run.projectId,run.port,run.token,run.abort.signal,run.format,run.subscription?.scope,run.cursor,run.maxIncidents);
    }catch(error){
      if(active!==run)return;
      if(error instanceof FeedEnded){end(run,error.message);return}
      if(!permitted(run)){end(run,'Event feed access ended.');return}
      run.failures++;
      const rateLimit=error instanceof FeedRateLimit?error:undefined;
      const message=rateLimit?rateLimit.message:'The local event feed could not be read.';
      // A long Retry-After must not be shortened to the local backoff cap,
      // including across a daemon restart. Never renew an expiring grant.
      if(run.failures>=maxFailures||rateLimit&&rateLimit.retryAfterMs>=remaining(run))end(run,message);
      else {
        lastError=message;
        const delay=Math.max(rateLimit?.retryAfterMs??0,Math.min(300000,run.interval*1000*2**run.failures));
        if(run.lease)store!.schedule(run.lease,run.failures,delay);
        schedule(run,delay);
      }
      return;
    }
    if(!permitted(run)){end(run,'Event feed access ended.');return}
    const firstTriggers=new Set<string>();
    // Exact pairings also deliver the latest status before older triggers,
    // even when the operator did not enroll a cross-session issuer stamp.
    const orderedPages=!!run.pairId&&run.format==='pagerduty-v3';
    const pair=orderedPages?relays.get(run.port):undefined;
    if(orderedPages){
      // Count distinct occurrences for the whole pairing, even when the
      // operator stops and restarts polling within this session.
      if(!pair||pair.projectId!==run.projectId||pair.config.pairId!==run.pairId){
        end(run,'Event feed access ended.');return;
      }
      // Check the complete batch against the cap before committing any
      // entry. A failed first admission must not consume its trigger.
      const reserved=new Set(pair.occurrences);
      for(const {provider,event} of batch.events){
        if(provider&&reserved.has(provider.occurrence))continue;
        if(!provider||provider.signal||reserved.size>=(run.maxIncidents??1)){
          pair.stop();end(run,'The provider exceeded the reviewed incident scope.');return;
        }
        // The relay can deliver the latest phase before earlier receipts.
        // Only a trigger seen first for this occurrence gets a read window.
        if(event.type==='incident.triggered')firstTriggers.add(event.id);
        reserved.add(provider.occurrence);
      }
    }
    const fresh=new Map<string,FeedEntry&{mark:string}>();
    run.filtered+=batch.filtered;
    for(const {event,provider,assignment} of batch.events){
      if(run.subscription&&!matchesEnrollment(event,run.subscription.scope)){
        run.filtered++;
        continue;
      }
      const key=event.specversion?'event/'+digest([event.source,event.id]):event.id;
      const mark=provider?.signal?digest([provider.format,provider.bridge,provider.occurrence,provider.reportedAt,provider.signal.kind,event.data.inputs]):
        digest(provider?[provider,event]:event);
      const previous=fresh.get(key)?.mark??run.seen.get(key);
      if(previous&&previous!==mark){end(run,'The feed reused an identifier for a different event.');return}
      if(previous)run.duplicates++;
      else fresh.set(key,{mark,event,provider,assignment});
    }
    if(run.seen.size+fresh.size>maxSeen){end(run,'The event feed reached the session limit.');return}
    for(const [eventId,{mark,event,provider,assignment}] of fresh){
      if(!permitted(run)){end(run,'Event feed access ended.');return}
      run.seen.set(eventId,mark);
      try {
        const subscription=run.subscription;
        // A manually subscribed native feed may start mid-incident. Retain
        // that first observation without granting research on a resolution,
        // acknowledgment or attachment. Generic CloudEvents keep their
        // explicitly enrolled purpose and type.
        const trigger=orderedPages?firstTriggers.has(event.id):
          event.type==='incident.triggered'||event.type==='alert.firing';
        const historyOnly=!!provider&&(!!provider.signal||!trigger);
        const admission=subscription?{...subscription.scope,provider,...(assignment&&{assignment}),
          ...(historyOnly?{historyOnly:true as const}:{}),
          ...(run.lease?{charge:()=>store!.admit(run.lease!)}:{}),check(){
          if(!permitted(run))fail(403,'The event subscription has ended.');
        }}:undefined;
        if(ingest(run.projectId,run.contextId,event,subscription?enrolledEventOrigin:'http://127.0.0.1:'+run.port,admission)){
          processed++;
          run.admitted++;
        }else run.duplicates++;
        // Both a committed receipt and a durable duplicate establish the
        // occurrence. An unconfirmed commit stops polling below.
        if(pair&&provider&&!provider.signal)pair.occurrences.add(provider.occurrence);
        if(subscription&&run.admitted>=subscription.events){
          end(run,'The event subscription reached its admission limit.');
          return;
        }
      }catch(error){
        if(error instanceof Error&&'code' in error&&error.code==='SNAPSHOT_LIMIT'){
          end(run,'The event exceeded the limit of 128 visible snapshots. Review retained files before resuming intake.');
          return;
        }
        end(run,'The local event could not be confirmed. Review the inbox before restarting the feed.');
        return;
      }
    }
    // Acknowledge only a fully recorded batch. On an interrupted read
    // the relay keeps its last delivery, and admission is idempotent.
    if(batch.cursor)run.cursor=batch.cursor;
    run.failures=0;
    lastError=undefined;
    if(run.lease)store!.schedule(run.lease,0,run.interval*1000);
    schedule(run,run.interval*1000);
  }
  function activate(projectId:string,contextId:string,options:ReturnType<typeof settings>,lease?:IncidentLease,recovered=false){
    const pair=relays.get(options.port);
    const duration=lease?remainingLease(lease):Math.min((options.subscription?.seconds??lifetimeMs/1000)*1000,
      pair?pair.expiresAt-Date.now():lifetimeMs);
    if(duration<=0)fail(403,'The monitoring lease expired.');
    const now=Date.now();
    const run:Poll={...options,projectId,contextId,lease,recovered,abort:new AbortController(),deadline:performance.now()+duration,
      startedAt:lease?.started??now,expiresAt:lease?.expires??now+duration,
      seen:new Map(),failures:lease?.failures??0,admitted:lease?.admitted??0,filtered:0,duplicates:0};
    active=run;
    processed=run.admitted;
    outcome=undefined;
    lastError=undefined;
    run.expiry=setTimeout(()=>end(run,'The event feed session expired.'),duration).unref();
    schedule(run,lease?Math.max(0,lease.nextPoll-Date.now()):0);
    return status();
  }
  function start(projectId:string,contextId:string,config:Data) {
    if(active)fail(409,'End the current event feed before starting another.');
    clearRevocation();
    id(projectId);
    id(contextId);
    const options=settings(config);
    const state=providerRelayState(options.port),pair=relays.get(options.port);
    if((options.pairId||state!=='unpaired')&&(!pair||state!=='paired'||projectId!==pair.projectId||
      digest(config)!==digest(pair.config)))fail(403,'Review the exact paired provider feed.');
    if(!authorized(projectId,contextId))fail(403,'Event feed access is unavailable.');
    let lease:IncidentLease|undefined;
    if(config.resume===true){
      if(!store||!options.subscription)fail(400,'Monitoring recovery is unavailable.');
      const {scope,events,seconds}=options.subscription;
      lease=store.create(projectId,{resume:true,url:config.url,format:options.format,interval:options.interval,
        subscription:{...scope,events,seconds}});
    }
    try{return activate(projectId,contextId,options,lease)}
    catch(error){if(lease)store!.drop(lease);throw error}
  }
  function recover(context:(p:string,remainingMs:number)=>string){
    if(active||!store)return;
    const lease=store.claim();
    if(!lease)return;
    try{
      const options=settings(lease.config);
      if(options.pairId||providerRelayState(options.port)!=='unpaired'||lease.config.resume!==true||!options.subscription||options.subscription.events!==lease.eventLimit||
        options.subscription.seconds*1000!==lease.expires-lease.started)fail(403,'The monitoring lease changed.');
      const contextId=id(context(lease.projectId,remainingLease(lease)));
      if(!authorized(lease.projectId,contextId))fail(403,'Event feed access is unavailable.');
      activate(lease.projectId,contextId,options,lease,true);
    }catch{store.drop(lease);lastError='The saved monitoring lease could not be resumed.'}
  }
  function stop() {
    if(active)end(active);
    clearRevocation();
    return status();
  }
  function suspend(){
    if(active)end(active,undefined,permitted(active));
    clearRevocation();
  }
  return {status,start,recover,stop,suspend};
}
