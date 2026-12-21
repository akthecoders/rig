import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import {decodeIntegerRecord,digest,isRecord,only,type Data} from '../contracts.ts';
import {sensitive} from '../retrieval/runtime-rank.ts';
import {sensitiveModelInput} from '../source-checks.ts';
import {contextSchema,deny,GatewayRateLimit,parse,type GatewayCall,type GatewayContext,type GatewayListing,
  type GatewayRead,type GatewayService} from './service.ts';
import {exactTool,hex,lifetime,readTool,textHash,toolRequest,toolResult} from './wire.ts';
import {withBridge,type Ask} from './bridge-wire.ts';

const stamp=z.string().regex(hex);
const revision=z.string().regex(/^[1-9]\d{0,17}$/);
const token=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/);
const safe=(s:string)=>s.isWellFormed()&&!!s.trim()&&!sensitive(s)&&!sensitiveModelInput(s);
const label=z.string().max(80).regex(/^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u)
  .refine(s=>s===s.trim()&&s.normalize('NFKC')===s&&!/^tool read\b/i.test(s)&&safe(s));
// A resource URI is only an opaque, operator-supplied selector. Never fetch
// the URI itself or allow an authority, template, traversal or query string.
const selector=z.string().max(384).regex(/^[a-z][a-z0-9+.-]{1,31}:\/\/[a-z0-9][a-z0-9.-]{0,62}\/[\w./-]+$/)
  .refine(s=>!/^(?:https?|file|ftp|data|javascript|ws|wss|ssh|smb|chrome):/i.test(s)&&
    !s.split('/').some(p=>p==='.'||p==='..')&&!sensitiveModelInput(s));
const shared={id:token,name:label,revision,descriptor:stamp,digest:stamp};
const record=z.discriminatedUnion('kind',[
  z.strictObject({...shared,kind:z.literal('resource'),uri:selector}),
  z.strictObject({...shared,kind:z.literal('tool'),handle:stamp})
]);
const route=z.strictObject({port:z.number().int().min(1024).max(65535),protocol:z.enum(['legacy','current']),
  server:z.strictObject({name:token,version:token}),catalog:stamp,revision,records:z.array(record).min(1).max(120)});
type RecordPin=z.infer<typeof record>;
const routeWithSecret=route.extend({binding:stamp,bearer:stamp});
const subject=(row:RecordPin)=>row.kind==='resource'?row.uri:row.handle;
function validate(view:z.infer<typeof route>){
  for(const keys of [view.records.map(r=>r.id),view.records.map(subject),view.records.map(r=>r.name.toLowerCase().replace(/\s+/g,' '))]){
    if(keys.length!==new Set(keys).size)deny();
  }
  if(view.records.some(r=>r.kind==='tool'&&r.descriptor!==digest(readTool)))deny();
  return view;
}
function text(value:unknown){
  if(typeof value!=='string'||!safe(value)||Buffer.byteLength(value)>8192||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(value))deny();
  return value;
}
function resource(row:Data,uri:string,body?:string){
  if(row.uri!==uri||typeof row.name!=='string'||!safe(row.name)||row.name.length>96||
    !['text/plain','text/markdown','application/json'].includes(row.mimeType)||
    row.size!==undefined&&(!Number.isSafeInteger(row.size)||row.size<1||row.size>8192||
      body!==undefined&&row.size!==Buffer.byteLength(body)))deny();
  if(row.mimeType==='application/json'&&body!==undefined)decodeIntegerRecord(body);
}
const bind=(actor:GatewayContext,view:z.infer<typeof route>)=>digest(['rig.mcp.bridge.v1',actor,view]);

// Offline only. The operator supplies already reviewed descriptors and text.
// There is no discovery, probe or fetch-to-trust bootstrap. A pin commits
// to the approved input; it does not prove that its owner was authorized.
export function bridgePins(context:GatewayContext,value:unknown){
  const actor=parse(contextSchema,context);
  if(!isRecord(value)||!Array.isArray(value.records)||value.records.length>120)deny();
  const records=value.records.map((item:unknown)=>{
    if(!isRecord(item)||!isRecord(item.descriptor))deny();
    const {descriptor,text:raw,...rest}=item;
    if('digest' in rest)deny();
    const body=text(raw);
    const pin=parse(record,{...rest,descriptor:digest(descriptor),digest:textHash(body)});
    if(pin.kind==='resource')resource(descriptor,pin.uri,body);
    else if(!exactTool(descriptor))deny();
    return pin;
  });
  const view=validate(parse(route,{...value,records}));
  return {...view,binding:bind(actor,view)};
}

// Request only the capabilities explicitly present in the operator's plan.
// Bind all pages (including withheld entries) for this short-lived pairing.
async function discover(ask:Ask,caps:Data,records:RecordPin[]){
  const resources=new Map<string,Data>(),tools=new Map<string,Data>();
  for(const field of ['resources','tools'] as const){
    const needed=records.some(r=>r.kind===(field==='tools'?'tool':'resource'));
    if(!needed)continue;
    if(!isRecord(caps[field]))deny();
    const rows=field==='resources'?resources:tools,cursors=new Set<string>();
    let cursor:string|undefined;
    do{
      const page=await ask({method:field==='resources'?'resources/list':'tools/list',params:cursor?{cursor}:{}});
      only(page,field+' _meta resultType ttlMs cacheScope nextCursor');
      if(!Array.isArray(page[field])||!page[field].length&&page.nextCursor!==undefined)deny();
      for(const row of page[field]){
        if(!isRecord(row)||typeof row.name!=='string'||!row.name.trim()||row.name.length>160)deny();
        const key=field==='resources'?row.uri:row.name;
        if(typeof key!=='string'||!key||key.length>1024||rows.has(key)||resources.size+tools.size>=256)deny();
        rows.set(key,row);
      }
      cursor=page.nextCursor;
      if(cursor!==undefined){
        if(typeof cursor!=='string'||!cursor||cursor.length>1024||cursors.size>=31||cursors.has(cursor))deny();
        cursors.add(cursor);
      }
    }while(cursor!==undefined);
  }
  for(const row of records){
    const selected=row.kind==='resource'?resources.get(row.uri):tools.get(readTool.name);
    if(!selected||digest(selected)!==row.descriptor)deny();
    if(row.kind==='tool'){if(!exactTool(selected))deny()}
    else resource(selected,row.uri);
  }
  return {resources,basis:digest([caps,[...resources.values()],[...tools.values()]])};
}
async function read(ask:Ask,row:RecordPin,resources:Map<string,Data>){
  if(row.kind==='tool'){
    const {_meta,resultType,...payload}=await ask({method:'tools/call',params:toolRequest(row.handle)});
    const body=text(payload.content?.[0]?.text);
    if(!isDeepStrictEqual(payload,toolResult(row.handle,body)))deny();
    return body;
  }
  const result=await ask({method:'resources/read',params:{uri:row.uri}});
  only(result,'contents _meta resultType ttlMs cacheScope');
  if(!Array.isArray(result.contents)||result.contents.length!==1)deny();
  const item=result.contents[0],descriptor=resources.get(row.uri);
  only(item,'uri mimeType text');
  if(!descriptor||item.uri!==row.uri||item.mimeType!==undefined&&item.mimeType!==descriptor.mimeType)deny();
  const body=text(item.text);
  resource(descriptor,row.uri,body);
  return body;
}

// Metadata continuations are available only for this operator adapter.
// An injected GatewayService must always supply a complete fresh catalog.
const continuations=new WeakMap<GatewayService,GatewayService>();
export function bridgeContinuation(service:GatewayService){
  return continuations.get(service)??service;
}

// The operator dedicates a loopback listener and a short-lived bearer to
// one user. Its opaque Rig-MCP-Catalog response header must change on any
// access, revision or inventory change. Nothing from a client selects it.
export function bridgeService(context:GatewayContext,value:unknown):GatewayService&{active:()=>boolean;close:()=>void}{
  const actor=parse(contextSchema,context),{bearer,binding,...view}=parse(routeWithSecret,value);
  const start=Date.now(),duration=actor.expiresAt-start,until=performance.now()+duration;
  if(duration<=0||duration>lifetime||binding!==bind(actor,validate(view))||bearer===view.catalog||bearer===binding)deny();
  const key=Buffer.from(bearer,'hex'),end=new AbortController();
  const timer=setTimeout(close,duration).unref(),visits:number[]=[];
  let pinned:string|undefined,capabilities:string|undefined,paused=0;
  function close(){clearTimeout(timer);key.fill(0);end.abort()}
  function active(){
    if(Date.now()<start||Date.now()>=actor.expiresAt||performance.now()>=until)close();
    return !end.signal.aborted;
  }
  const listing:GatewayListing={version:1,context:actor,revision:view.revision,complete:true,
    tools:view.records.some(r=>r.kind==='tool')?[readTool]:[],
    records:view.records.map(({id,revision,name,kind,digest})=>({id,revision,name,kind,digest}))};
  async function visit(who:GatewayContext,cancel:AbortSignal,row?:RecordPin,continuation=false){
    if(!active()||digest(who)!==digest(actor))deny();
    const deadline=performance.now()+3000,signal=AbortSignal.any([cancel,end.signal,AbortSignal.timeout(3000)]);
    function limit(error:GatewayRateLimit){paused=Math.max(paused,performance.now()+error.seconds*1000)}
    function check(){
      if(!active()||signal.aborted||performance.now()>=deadline)deny();
      if(performance.now()<paused)throw new GatewayRateLimit(Math.ceil((paused-performance.now())/1000));
    }
    function authorize(){
      check();
      const now=performance.now();
      while(visits.length&&visits[0]<=now-60000)visits.shift();
      if(visits.length>=600){
        paused=Math.max(paused,visits[0]+60000);
        throw new GatewayRateLimit(Math.ceil((paused-now)/1000));
      }
      visits.push(now);
      return 'Bearer '+key.toString('hex');
    }
    check();
    try{
      const result=await withBridge(view,{signal,check,authorize,limit,revoke:close},async(ask,caps)=>{
        // Each request still negotiates the exact server, protocol, user
        // session and operator's immutable Rig-MCP-Catalog access stamp.
        // No upstream cursor or body is cached. The first resource page,
        // tool descriptors and reads always check the entire inventory.
        const current=digest(caps);
        if(capabilities&&current!==capabilities)deny();
        if(continuation&&pinned&&!row)return;
        const {basis,resources}=await discover(ask,caps,view.records);
        check();
        if(pinned&&basis!==pinned)deny();
        capabilities=current;
        pinned=basis;
        if(!row)return;
        const body=await read(ask,row,resources);
        if(textHash(body)!==row.digest)deny();
        return body;
      });
      check();
      return result;
    }catch{
      // Cancellation is local; throttling retains its monotonic pause even
      // if SDK negotiation replaced the original transport error.
      check();
      close();
      return deny();
    }
  }
  async function selected(who:GatewayContext,input:GatewayRead|GatewayCall,signal:AbortSignal){
    only(input,'catalogRevision id revision method'+(input.method==='tools/call'?' params':''));
    const row=view.records.find(r=>r.id===input.id&&r.revision===input.revision);
    if(!pinned||!row||input.catalogRevision!==view.revision)deny();
    if(input.method==='tools/call'){
      const handle=input.params.arguments.handle;
      if(row.kind!=='tool'||!hex.test(handle)||!isDeepStrictEqual(input.params,toolRequest(handle)))deny();
    }else if(input.method!=='resources/read'||row.kind!=='resource')deny();
    const body=await visit(who,signal,row);
    if(!body)deny();
    return {version:1 as const,context:{...actor},id:row.id,revision:row.revision,catalogRevision:view.revision,text:body};
  }
  const service:GatewayService&{active:()=>boolean;close:()=>void}={
    active,close,async list(who,signal){await visit(who,signal);return structuredClone(listing)},
    async readResource(who,input,signal){
      if(input.method!=='resources/read')deny();
      return selected(who,input,signal);
    },
    async callTool(who,input,signal){
      if(input.method!=='tools/call')deny();
      return selected(who,input,signal);
    }};
  continuations.set(service,{...service,async list(who,signal){
    await visit(who,signal,undefined,true);
    return structuredClone(listing);
  }});
  return service;
}
