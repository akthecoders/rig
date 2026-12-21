import {request} from 'node:http';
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
type FeedEntry={event:Data;provider?:ProviderIdentity};
type FeedBatch={events:FeedEntry[];filtered:number};
export type InboundAdmission=InboundEnrollment&{check:()=>void;charge?:()=>void;provider?:ProviderIdentity};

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
  only(input,'source type types instance purpose events seconds evidence');
  const {source,type,types,instance,evidence,purpose='goal',events=64,seconds=lifetimeMs/1000}=input;
  if(typeof source!=='string'||!sourcePattern.test(source)||(type!==undefined&&(typeof type!=='string'||!typePattern.test(type)))||
    (purpose!=='goal'&&purpose!=='incident'&&purpose!=='feature')||!count(events,1,maxSeen)||!count(seconds,5,lifetimeMs/1000))
    fail(400,'Choose one local event source, type and bounded subscription.');
  return {scope:{source,type,types:Array.isArray(types)?[...types]:types,instance,purpose,
    ...(evidence===undefined?{}:{evidence:Array.isArray(evidence)?[...evidence]:evidence})} as InboundEnrollment,events,seconds};
}

function settings(config:Data) {
  only(config,'url token interval subscription format resume');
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
  return {port,token:token as string|undefined,interval,subscription,format};

}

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

async function readFeed(port:number,token:string|undefined,abort:AbortSignal,format?:ProviderFormat,scope?:InboundEnrollment):Promise<FeedBatch> {
  const signal=AbortSignal.any([abort,AbortSignal.timeout(4000)]);
  const bytes=await new Promise<Buffer>((resolve,reject)=>{
    const headers:Record<string,string>={Accept:'application/json'};
    if(token)headers.Authorization='Bearer '+token;
    const outgoing=request({host:'127.0.0.1',port,path,method:'GET',agent:false,signal,headers},res=>{
      const length=Number(res.headers['content-length']??0);
      const type=res.headers['content-type'];
      const encoding=res.headers['content-encoding'];
      const refused=()=>reject(Error('Invalid feed response.'));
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
        if(!res.complete){refused();return}
        resolve(Buffer.concat(chunks,total));
      });
      res.on('error',refused);
      res.on('aborted',refused);
    });
    outgoing.on('error',reject);
    outgoing.end();
  });
  const raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  if(format){
    if(!scope)fail(400,'A provider feed requires a reviewed subscription.');
    const bridge=digest(['loopback-incident-bridge.v1','127.0.0.1',port,path,...(scope.instance?[scope.instance]:[])]);
    const {input,exact}=decodeObservation(raw);
    const {observations,filtered}=enrolledProviderObservations(format,input,scope,exact);
    return {events:observations.map(({event,occurrence,reportedAt,signal})=>({
      event:validateInbound(event),provider:{format,bridge,occurrence,reportedAt,...(signal?{signal}:{})}
    })),filtered};
  }
  const body=decode(raw);
  if(body.specversion==='1.0')return {events:[{event:validateInbound(body)}],filtered:0};
  only(body,'version events');
  if(body.version!==1||!Array.isArray(body.events)||body.events.length>10)fail(400,'Invalid feed response.');
  return {events:body.events.map((entry:unknown)=>({event:validateInbound(entry)})),filtered:0};
}

type Poll = ReturnType<typeof settings> & {
  projectId:string; contextId:string; abort:AbortController; deadline:number;startedAt:number;expiresAt:number;
  lease?:IncidentLease;recovered:boolean;seen:Map<string,string>; failures:number; timer?:ReturnType<typeof setTimeout>; expiry?:ReturnType<typeof setTimeout>;
  admitted:number;filtered:number;duplicates:number;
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
    if(active!==run||remaining(run)<=0)return false;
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
      batch=await readFeed(run.port,run.token,run.abort.signal,run.format,run.subscription?.scope);
    }catch(error){
      if(active!==run)return;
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
    const fresh=new Map<string,FeedEntry&{mark:string}>();
    run.filtered+=batch.filtered;
    for(const {event,provider} of batch.events){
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
      else fresh.set(key,{mark,event,provider});
    }
    if(run.seen.size+fresh.size>maxSeen){end(run,'The event feed reached the session limit.');return}
    for(const [eventId,{mark,event,provider}] of fresh){
      if(!permitted(run)){end(run,'Event feed access ended.');return}
      run.seen.set(eventId,mark);
      try {
        const subscription=run.subscription;
        const admission=subscription?{...subscription.scope,provider,
          ...(run.lease?{charge:()=>store!.admit(run.lease!)}:{}),check(){
          if(!permitted(run))fail(403,'The event subscription has ended.');
        }}:undefined;
        if(ingest(run.projectId,run.contextId,event,subscription?enrolledEventOrigin:'http://127.0.0.1:'+run.port,admission)){
          processed++;
          run.admitted++;
        }else run.duplicates++;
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
    run.failures=0;
    lastError=undefined;
    if(run.lease)store!.schedule(run.lease,0,run.interval*1000);
    schedule(run,run.interval*1000);
  }
  function activate(projectId:string,contextId:string,options:ReturnType<typeof settings>,lease?:IncidentLease,recovered=false){
    const duration=lease?remainingLease(lease):(options.subscription?.seconds??lifetimeMs/1000)*1000;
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
      if(lease.config.resume!==true||!options.subscription||options.subscription.events!==lease.eventLimit||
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
