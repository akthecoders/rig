import {request} from 'node:http';
import {decode, digest, fail, id, isRecord, only, textField, type Data} from './contracts.ts';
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
export type InboundEnrollment={source:string;type:string;purpose:'goal'|'incident'|'feature'};
export type InboundAdmission=InboundEnrollment&{check:()=>void};

export function matchesEnrollment(event:Data,scope:InboundEnrollment){
  return event.specversion==='1.0'&&event.source===scope.source&&event.type===scope.type;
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
  only(input,'source type purpose events seconds');
  const {source,type,purpose='goal',events=64,seconds=lifetimeMs/1000}=input;
  if(typeof source!=='string'||!sourcePattern.test(source)||typeof type!=='string'||!typePattern.test(type)||
    (purpose!=='goal'&&purpose!=='incident'&&purpose!=='feature')||!count(events,1,maxSeen)||!count(seconds,5,lifetimeMs/1000))
    fail(400,'Choose one local event source, type and bounded subscription.');
  return {scope:{source,type,purpose} as InboundEnrollment,events,seconds};
}

function settings(config:Data) {
  only(config,'url token interval subscription');
  const matched=typeof config.url==='string'?/^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/rig\/v1\/events$/.exec(config.url):null;
  const port=Number(matched?.[1]);
  if(!matched||port>65535)fail(400,'Use the approved event path on HTTP IPv4 loopback with an explicit port.');
  const {token}=config;
  if(token!==undefined&&(typeof token!=='string'||!/^[a-zA-Z0-9._~+/=-]{1,256}$/.test(token)))
    fail(400,'Invalid event feed token.');
  const interval=config.interval??15;
  if(!Number.isInteger(interval)||interval<5||interval>300)fail(400,'Choose a feed interval of 5 to 300 seconds.');
  return {port,token:token as string|undefined,interval,subscription:enrollment(config.subscription)};
}

class FeedRateLimit extends Error {
  retryAfterMs:number;
  constructor(retryAfter:string|string[]|undefined){
    super('The local event feed is rate limited.');
    const seconds=typeof retryAfter==='string'&&/^\d{1,3}$/u.test(retryAfter)?Number(retryAfter):0;
    this.retryAfterMs=Math.min(300,seconds)*1000;
  }
}

async function readFeed(port:number,token:string|undefined,abort:AbortSignal):Promise<Data[]> {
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
  const body=decode(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  if(body.specversion==='1.0')return [validateInbound(body)];
  only(body,'version events');
  if(body.version!==1||!Array.isArray(body.events)||body.events.length>10)fail(400,'Invalid feed response.');
  return body.events.map(validateInbound);
}

type Poll = ReturnType<typeof settings> & {
  projectId:string; contextId:string; abort:AbortController; deadline:number;
  seen:Map<string,string>; failures:number; timer?:ReturnType<typeof setTimeout>; expiry?:ReturnType<typeof setTimeout>;
  admitted:number;filtered:number;duplicates:number;
};

export function incidentFeed(
  ingest:(projectId:string,contextId:string,event:Data,origin:string,enrollment?:InboundAdmission)=>boolean,
  authorized:(projectId:string,contextId:string)=>boolean=()=>true
) {
  let active:Poll|undefined;
  let processed=0,lastError:string|undefined;
  let outcome:{admitted:number;filtered:number;duplicates:number}|undefined;

  function status() {
    const enrolled=active?.subscription?active:undefined;
    return {running:!!active,processed,...(lastError?{lastError}:{}),
      ...(enrolled?{enrollment:{admitted:enrolled.admitted,filtered:enrolled.filtered,duplicates:enrolled.duplicates,
        remainingSeconds:Math.max(0,Math.ceil((enrolled.deadline-performance.now())/1000))}}:
        outcome?{enrollment:{...outcome,remainingSeconds:0}}:{})};
  }
  function end(run:Poll,message?:string) {
    if(active!==run)return;
    active=undefined;
    clearTimeout(run.timer);
    clearTimeout(run.expiry);
    run.abort.abort();
    run.token=undefined;
    run.seen.clear();
    if(run.subscription)outcome={admitted:run.admitted,filtered:run.filtered,duplicates:run.duplicates};
    lastError=message;
  }
  function permitted(run:Poll) {
    if(active!==run||performance.now()>=run.deadline)return false;
    try{return authorized(run.projectId,run.contextId)}catch{return false}
  }
  function schedule(run:Poll,ms:number) {
    if(active===run)run.timer=setTimeout(()=>void poll(run),ms).unref();
  }
  async function poll(run:Poll) {
    if(!permitted(run)){end(run,'Event feed access ended.');return}
    let events:Data[];
    try {
      events=await readFeed(run.port,run.token,run.abort.signal);
    }catch(error){
      if(active!==run)return;
      if(!permitted(run)){end(run,'Event feed access ended.');return}
      run.failures++;
      const rateLimit=error instanceof FeedRateLimit?error:undefined;
      const message=rateLimit?rateLimit.message:'The local event feed could not be read.';
      if(run.failures>=maxFailures)end(run,message);
      else {
        lastError=message;
        schedule(run,Math.min(300000,Math.max(rateLimit?.retryAfterMs??0,run.interval*1000*2**run.failures)));
      }
      return;
    }
    if(!permitted(run)){end(run,'Event feed access ended.');return}
    const fresh=new Map<string,{mark:string;event:Data}>();
    for(const event of events){
      if(run.subscription&&!matchesEnrollment(event,run.subscription.scope)){
        run.filtered++;
        continue;
      }
      const key=event.specversion?'event/'+digest([event.source,event.id]):event.id;
      const mark=digest(event),previous=fresh.get(key)?.mark??run.seen.get(key);
      if(previous&&previous!==mark){end(run,'The feed reused an identifier for a different event.');return}
      if(previous)run.duplicates++;
      else fresh.set(key,{mark,event});
    }
    if(run.seen.size+fresh.size>maxSeen){end(run,'The event feed reached the session limit.');return}
    for(const [eventId,{mark,event}] of fresh){
      if(!permitted(run)){end(run,'Event feed access ended.');return}
      run.seen.set(eventId,mark);
      try {
        const subscription=run.subscription;
        const admission=subscription?{...subscription.scope,check(){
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
      }catch{
        end(run,'The local event could not be confirmed. Review the inbox before restarting the feed.');
        return;
      }
    }
    run.failures=0;
    lastError=undefined;
    schedule(run,run.interval*1000);
  }
  function start(projectId:string,contextId:string,config:Data) {
    if(active)fail(409,'End the current event feed before starting another.');
    id(projectId);
    id(contextId);
    const options=settings(config);
    if(!authorized(projectId,contextId))fail(403,'Event feed access is unavailable.');
    const lease=(options.subscription?.seconds??lifetimeMs/1000)*1000;
    const run:Poll={...options,projectId,contextId,abort:new AbortController(),deadline:performance.now()+lease,
      seen:new Map(),failures:0,admitted:0,filtered:0,duplicates:0};
    active=run;
    processed=0;
    outcome=undefined;
    lastError=undefined;
    run.expiry=setTimeout(()=>end(run,'The event feed session expired.'),lease).unref();
    schedule(run,0);
    return status();
  }
  function stop() {
    if(active)end(active);
    return status();
  }
  return {status,start,stop};
}
