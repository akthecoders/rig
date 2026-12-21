import {z} from 'zod';
import {digest} from '../contracts.ts';
import {sensitive} from '../retrieval/runtime-rank.ts';
import {sensitiveModelInput} from '../source-checks.ts';
import {exactTool,hex,readLabel,readTool,textHash,toolRequest} from './wire.ts';

const token=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/);
const revision=z.string().regex(/^[1-9][0-9]{0,17}$/);
export const contextSchema=z.strictObject({
  organization:token,subject:token,session:token,revision,expiresAt:z.number().int().positive()
});
export type GatewayContext=z.infer<typeof contextSchema>;
const safe=(s:string)=>s.isWellFormed()&&!!s.trim()&&!sensitive(s)&&!sensitiveModelInput(s);
const title=z.string().max(80).regex(/^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u)
  .refine(s=>s===s.trim()&&s.normalize('NFKC')===s&&!/^tool read\b/i.test(s)&&safe(s));
const text=z.string().max(8192).refine(s=>Buffer.byteLength(s)<=8192&&safe(s));
const record=z.strictObject({id:token,revision,name:title,kind:z.enum(['resource','tool'])});
const listing=z.strictObject({version:z.literal(1),context:contextSchema,revision,complete:z.literal(true),
  records:z.array(record.extend({digest:z.string().regex(hex)})).max(120),tools:z.array(z.unknown()).max(1)});
const reading=z.strictObject({version:z.literal(1),context:contextSchema,catalogRevision:revision,id:token,revision,text});
const snapshot=z.strictObject({version:z.literal(1),revision,records:z.array(record.extend({text})).max(120)});
type Selection={catalogRevision:string;id:string;revision:string};
export type GatewayRead=Selection&{method:'resources/read'};
export type GatewayCall=Selection&{method:'tools/call';params:ReturnType<typeof toolRequest>};
export type GatewayListing=z.infer<typeof listing>;
export type GatewayReading=z.infer<typeof reading>;

// An installed operator adapter owns its upstream session and checks access
// on each call. Only an already authorized, complete listing may be paged.
// Each reply echoes the session and revision that produced it.
export type GatewayService={
  list:(context:GatewayContext,signal:AbortSignal)=>Promise<GatewayListing>;
  readResource?:(context:GatewayContext,input:GatewayRead,signal:AbortSignal)=>Promise<GatewayReading>;
  callTool?:(context:GatewayContext,input:GatewayCall,signal:AbortSignal)=>Promise<GatewayReading>;
};
export class GatewayRateLimit extends Error{
  readonly seconds:number;
  constructor(seconds=60){
    super('Gateway temporarily limited.');
    this.seconds=Number.isSafeInteger(seconds)&&seconds>0?seconds:60;
  }
}
// A service contradicting its own exact item revision cannot rehabilitate
// that revision just by rolling the outer catalog forward.
export class GatewayConflict extends Error {}
export function deny():never{throw Error('Controlled gateway access unavailable.')}
export function parse<T>(schema:z.ZodType<T>,value:unknown):T{
  const result=schema.safeParse(value);
  return result.success?result.data:deny();
}

// Only for the disposable CLI. This adapter has no client, URL, file
// operation, process launcher, interpolation or mutable record API.
export function demoService(value:unknown):GatewayService{
  const data=parse(snapshot,value);
  async function read(context:GatewayContext,input:GatewayRead|GatewayCall,signal:AbortSignal):Promise<GatewayReading>{
    signal.throwIfAborted();
    const row=data.records.find(r=>r.id===input.id&&r.revision===input.revision);
    if(!row||data.revision!==input.catalogRevision||(input.method==='tools/call')!==(row.kind==='tool'))deny();
    return {version:1,context,catalogRevision:data.revision,id:row.id,revision:row.revision,text:row.text};
  }
  return {async list(context,signal){
    signal.throwIfAborted();
    return {version:1,context,revision:data.revision,complete:true,
      tools:data.records.some(row=>row.kind==='tool')?[readTool]:[],
      records:data.records.map(({text,...rest})=>({...rest,digest:textHash(text)}))};
  },readResource:read,callTool:read};
}

export async function catalog(service:GatewayService,context:GatewayContext,instance:string,signal:AbortSignal){
  signal.throwIfAborted();
  const data=parse(listing,await service.list({...context},signal));
  signal.throwIfAborted();
  const tools=data.records.some(r=>r.kind==='tool');
  if(digest(data.context)!==digest(context)||data.tools.length!==Number(tools)||
     tools&&(!service.callTool||!exactTool(data.tools[0]))||
     !service.readResource&&data.records.some(r=>r.kind==='resource'))deny();
  const names=new Set<string>(),ids=new Set<string>();
  const basis=digest(['rig.mcp.scope.v1',instance,data]);
  const entries=data.records.map(row=>{
    const key=row.name.toLowerCase().replace(/\s+/g,' ');
    if(ids.has(row.id)||names.has(key))deny();
    ids.add(row.id);names.add(key);
    const handle=digest(['rig.mcp.record.v1',basis,row.id,row.revision]);
    const resource={name:(row.kind==='tool'?readLabel:'')+row.name,mimeType:'text/plain',
      uri:'rigrecord://'+row.kind+'/'+handle+'/'+row.digest};
    async function read(){
      signal.throwIfAborted();
      const expected={catalogRevision:data.revision,id:row.id,revision:row.revision};
      const value=row.kind==='resource'?
        await service.readResource!({...context},{...expected,method:'resources/read'},signal):
        await service.callTool!({...context},{...expected,method:'tools/call',params:toolRequest(handle)},signal);
      signal.throwIfAborted();
      const {version,context:actor,text,...actual}=parse(reading,value);
      if(digest(context)!==digest(actor)||digest(expected)!==digest(actual))deny();
      if(textHash(text)!==row.digest)throw new GatewayConflict();
      return text;
    }
    return {handle,resource,kind:row.kind,read,id:row.id,revision:row.revision,stamp:digest(row)};
  });
  return {basis,revision:data.revision,entries,tools};
}
