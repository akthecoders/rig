import {createHash} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client'
import {z} from 'zod'
import {listen,providers,readSchema,type Fault} from '../../fixtures/lab/services.ts'
import {sources,sourceFor,type Entry,type Row,type Seed,type Source,type Route} from '../../fixtures/lab/seeds.ts'

export type Channel=Exclude<Route,'mixed'>
type RouteHealth='reachable'|'partial'|'schema_changed'|'denied'|'timeout'|'rate_limited'|'unavailable'
export type InventoryRoute={
  channel:Channel;protocol:string;status:RouteHealth;observedMs:number;capabilityCount:number
}
export type CapabilityInventory={
  status:'complete'|'partial'|'unavailable';checkedAt:number;
  routes:InventoryRoute[];
  capabilities:{id:string;contract:'fixture.read.v1';channels:Channel[]}[]
}
export type Observation=Row & {
  source:Source; route:Channel; evidenceId:string; observedAt:string
}
type Wire=Awaited<ReturnType<typeof listen>>
type Options={
  deadline?:number
  checkAccess?:()=>void
  fault?:Fault
  beforeRead?:(source:Source)=>void
  onRead?:(source:Source)=>void
  onPage?:()=>void
  duplicateRoute?:Source
  catalogFaults?:Partial<Record<Channel,'rate_limited'|'unavailable'>>
}
export const protocol={current:'2026-07-28',legacy:'2025-11-25',direct:'direct-v1'} as const

const entry=z.strictObject({
  id:z.string().min(1),kind:z.string(),project:z.string(),revision:z.string().min(1),value:z.record(z.string(),z.unknown())
})
const envelope=z.strictObject({
  org:z.string(),generation:z.number().int(),asOf:z.string(),source:z.enum(sources),
  project:z.string(),complete:z.boolean(),rows:z.array(entry)
})
const validSources=new Set<string>(sources)
function fail(code:string):never{throw new Error(code)}
const check=(condition:unknown,code='SCHEMA_CHANGED')=>{if(!condition)fail(code)}
const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')

export async function mcpClient(wire:Wire,version:'current'|'legacy'){
  const client=new Client({name:'rig-lab',version:'1.0.0'},{
    versionNegotiation:{mode:version==='legacy'?'legacy':{pin:protocol.current}}
  })
  const transport=new StreamableHTTPClientTransport(wire.url,{fetch:wire.localFetch})
  try {
    await client.connect(transport,{timeout:4000})
    check(client.getNegotiatedProtocolVersion()===protocol[version])
    return client
  } catch (e) {await client.close();throw e}
}
async function direct(wire:Wire,payload:Entry):Promise<Entry> {
  const r=await wire.localFetch(new URL('/direct',wire.url),{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify(payload)})
  check(r.status===200,r.status===403?'ACCESS_DENIED':r.status===429?'SOURCE_RATE_LIMIT':'PARTIAL_RESULT')
  return await r.json() as Entry
}
function routeFor(route:Route,source:Source):Channel {
  if(route!=='mixed')return route
  return ['tracker','monitoring','pager','catalog'].includes(source)?'current':'direct'
}
async function discover(wire:Wire,client:Client|undefined,options:Options,checkScope:()=>void) {
  let cursor:string|number|undefined,pages=0
  const seen=new Set<string|number>(), names=new Set<Source>()
  do {
    checkScope()
    check(++pages<=20 && (cursor===undefined||!seen.has(cursor)),'PARTIAL_RESULT')
    if(cursor!==undefined)seen.add(cursor)
    let page:string[]
    if(client){
      const r=await client.listTools(cursor===undefined?{}:{cursor:String(cursor)},{timeout:4000})
      page=r.tools.map(t=>{
        check(t.name.startsWith('read_') && isDeepStrictEqual(t.inputSchema,readSchema))
        return t.name.slice(5)
      })
      cursor=r.nextCursor
    }else{
      const r=await direct(wire,{action:'catalog',page:cursor})
      check(r.schema===1 && Array.isArray(r.reads) && (Number.isSafeInteger(r.more)&&r.more>=0||r.more===null))
      page=r.reads
      cursor=r.more??undefined
    }
    if(cursor!==undefined&&seen.has(cursor))fail("PARTIAL_RESULT")
    for(const name of page) {
      check(validSources.has(name)&&!names.has(name as Source))
      names.add(name as Source)
    }
    options.onPage?.()
    checkScope()
  }while(cursor!==undefined)
  if(client) {
    const caps=client.getServerCapabilities()
    if(caps?.resources){
      const r=await client.listResources({},{timeout:4000})
      const t=await client.listResourceTemplates({},{timeout:4000})
      check(!r.resources.length&&!t.resourceTemplates.length&&r.nextCursor==null&&t.nextCursor==null)
    }
    if(caps?.prompts){
      const p=await client.listPrompts({},{timeout:4000})
      check(!p.prompts.length&&p.nextCursor==null)
    }
  }
  return names
}

export function discoveryChannels(route:Route):Channel[]{
  return route==='mixed'?['current','direct']:[route]
}

function inventory(routes:InventoryRoute[],scoped:Map<Channel,Set<Source>>):CapabilityInventory{
  const count=routes.filter(route=>route.status==='reachable').length
  return {
    status:count===routes.length?'complete':count?'partial':'unavailable',
    checkedAt:Date.now(),routes,
    capabilities:sources.flatMap(source=>{
      const channels=routes.filter(route=>scoped.get(route.channel)?.has(source)).map(route=>route.channel)
      return channels.length?[{id:source+'.read',contract:'fixture.read.v1',channels}]:[]
    })
  }
}

function routeHealth(error:unknown):RouteHealth{
  if(!(error instanceof Error))return 'unavailable'
  switch(error.message){
    case 'ACCESS_DENIED':return 'denied'
    case 'SCHEMA_CHANGED':return 'schema_changed'
    case 'PARTIAL_RESULT':
    case 'RESULT_TOO_LARGE':return 'partial'
    case 'SOURCE_TIMEOUT':return 'timeout'
    case 'SOURCE_RATE_LIMIT':return 'rate_limited'
    default:return 'unavailable'
  }
}

// Only the fixed fixture can instantiate a direct adapter. A reported tool
// descriptor agrees with this adapter only after the whole catalog validates.
// A failed channel contributes coverage status, never its partial names.
export async function discoverCapabilities(state:Seed,route:Route,options:Options={}){
  const generation=state.generation
  const deadline=Math.min(performance.now()+4500,options.deadline??Infinity)
  const checkScope=()=>{
    options.checkAccess?.()
    check(state.generation===generation,'ACCESS_DENIED')
  }
  checkScope()
  const allowed=state.allowed()
  const service=providers(state,options.fault)
  const catalog=new Map<Channel,Set<Source>>()
  const channels=discoveryChannels(route)
  const wire=await listen(req=>{
    const channel=new URL(req.url).pathname==='/direct'?'direct':route==='legacy'?'legacy':'current'
    const fault=options.catalogFaults?.[channel]
    return fault?Promise.resolve(new Response(null,{status:fault==='rate_limited'?429:503})):service.handle(req)
  })
  try{
    const routes=await Promise.allSettled(channels.map(async channel=>{
      let client:Client|undefined,transportFailure:RouteHealth|undefined
      const started=performance.now()
      const bounded:Wire={...wire,async localFetch(url,init){
        checkScope()
        const remaining=Math.ceil(Math.min(3000,deadline-performance.now()))
        if(remaining<1){
          transportFailure='timeout'
          fail('SOURCE_TIMEOUT')
        }
        const limit=AbortSignal.timeout(remaining)
        const input=new Request(url,init)
        try{
          const response=await wire.localFetch(input,{signal:AbortSignal.any([input.signal,limit])})
          if(response.status===429)fail('SOURCE_RATE_LIMIT')
          if(response.status===401||response.status===403)fail('ACCESS_DENIED')
          if(response.status>=500)fail('SOURCE_UNAVAILABLE')
          return response
        }catch(error){
          transportFailure=limit.aborted?'timeout':routeHealth(error)
          if(limit.aborted)fail('SOURCE_TIMEOUT')
          throw error
        }
      }}
      let status:RouteHealth
      try{
        if(channel!=='direct')client=await mcpClient(bounded,channel)
        const listed=await discover(bounded,client,options,checkScope)
        checkScope()
        check([...listed].every(source=>allowed.includes(source)),'ACCESS_DENIED')
        check(listed.size===allowed.length,'PARTIAL_RESULT')
        catalog.set(channel,listed)
        status='reachable'
      }catch(error){
        checkScope()
        status=transportFailure??routeHealth(error)
      }finally{await client?.close()}
      return {channel,protocol:protocol[channel],status,observedMs:Math.round(performance.now()-started),
        capabilityCount:catalog.get(channel)?.size??0}
    }))
    checkScope()
    for(const result of routes)if(result.status==='rejected')throw result.reason
    check(service.activity.length===0,'SCHEMA_CHANGED')
    return inventory(routes.flatMap(result=>result.status==='fulfilled'?[result.value]:[]),catalog)
  }finally{
    await wire.close()
    checkScope()
  }
}

async function readWire(wire:Wire, client:Client|undefined, source:Source, project:string, asOf:string){
  if(client) {
    const result=await client.callTool({name:'read_'+source,arguments:{project,asOf}},{timeout:4000})
    if(result.isError)fail('ACCESS_DENIED')
    const content=result.content[0]
    if(result.content.length!==1 || content?.type!=='text')fail('SCHEMA_CHANGED')
    return JSON.parse(content.text)
  }
  const r=await direct(wire,{action:'fetch',service:source,scope:project,atMillis:Date.parse(asOf)})
  check(Array.isArray(r.items)&&Number.isSafeInteger(r.atMillis))
  return {org:r.tenant,source:r.service,generation:r.epoch,project:r.scope,complete:r.done,
    asOf:new Date(r.atMillis).toISOString().replace('.000Z','Z'),
    rows:r.items.map((v:Entry)=>({id:v.key,kind:v.type,project:v.scope,revision:v.etag,value:v.payload}))}
}

export async function readSources(state:Seed,route:Route,requested:Source[],options:Options={}){
  const generation=state.generation
  const deadline=Math.min(performance.now()+20_000,options.deadline??Infinity)
  const checkScope=()=>{
    options.checkAccess?.()
    check(state.generation===generation,'ACCESS_DENIED')
    check(performance.now()<=deadline,'SOURCE_TIMEOUT')
  }
  checkScope()
  const allowed=state.allowed()
  const plan=[...new Set(requested)].filter(s=>allowed.includes(s))
  const service=providers(state,options.fault)
  const wire=await listen(service.handle)
  const send=wire.localFetch
  wire.localFetch=(url,init)=>{
    checkScope()
    const input=new Request(url,init)
    const timeout=AbortSignal.timeout(Math.max(1,Math.ceil(Math.min(4000,deadline-performance.now()))))
    return send(input,{signal:AbortSignal.any([input.signal,timeout])}).catch(error=>{
      if(timeout.aborted)fail('SOURCE_TIMEOUT')
      throw error
    })
  }
  const channels=discoveryChannels(route)
  const observed=new Map<string,Observation>(), ids=new Set<string>()
  const clients=new Map<Channel,Client>()
  const catalog=new Map<Channel,Set<Source>>()
  const health:InventoryRoute[]=[]
  let bytes=0
  try {
    for(const channel of channels){
      const started=performance.now()
      if(channel!=='direct')clients.set(channel,await mcpClient(wire,channel))
      const listed=await discover(wire,clients.get(channel),options,checkScope)
      check(allowed.every(source=>listed.has(source))&&listed.size===allowed.length,'PARTIAL_RESULT')
      catalog.set(channel,listed)
      health.push({channel,protocol:protocol[channel],status:'reachable',observedMs:Math.round(performance.now()-started),
        capabilityCount:listed.size})
    }
    checkScope()
    const eligible=allowed.filter(s=>catalog.get(routeFor(route,s))!.has(s))
    check(eligible.length===allowed.length,'PARTIAL_RESULT')
    async function read(source:Source,channel:Channel) {
      checkScope()
      check(catalog.get(channel)?.has(source)&&allowed.includes(source),'ACCESS_DENIED')
      options.beforeRead?.(source)
      const raw=await readWire(wire,clients.get(channel),source,state.project,state.asOf)
      options.onRead?.(source)
      checkScope()
      const result=envelope.safeParse(raw)
      if(!result.success)fail('SCHEMA_CHANGED')
      const fields=result.data
      check(fields.complete,'PARTIAL_RESULT')
      check(fields.source===source && fields.org===state.org && fields.generation===generation &&
        fields.project===state.project && fields.asOf===state.asOf, 'ACCESS_DENIED')
      const rowIds=new Set<string>()
      for(const row of fields.rows){
        const size=Buffer.byteLength(JSON.stringify(row))
        bytes+=size
        check(size<=262144 && bytes<=2097152,'RESULT_TOO_LARGE')
        check(sourceFor(row.kind)===source&&!rowIds.has(row.id))
        rowIds.add(row.id)
        if(row.kind==='metric')check(row.value.unit==='ms')
        const identity=[fields.org,row.project,source,row.kind,row.id,row.revision]
        const evidenceId=digest([...identity,row.value])
        if(observed.has(evidenceId))continue
        check(!ids.has(row.id))
        ids.add(row.id)
        observed.set(evidenceId,{...row,source,route:channel,evidenceId,observedAt:state.asOf})
      }
    }
    check(plan.length+Number(!!options.duplicateRoute)<=12,'PARTIAL_RESULT')
    for(let i=0;i<plan.length;i+=4){
      const results=await Promise.allSettled(plan.slice(i,i+4).map(s=>read(s,routeFor(route,s))))
      for(const result of results)if(result.status==='rejected')throw result.reason
    }
    const duplicate=options.duplicateRoute
    if(duplicate && route==='mixed' && plan.includes(duplicate))await read(duplicate,routeFor(route,duplicate)==='direct'?'current':'direct')
    checkScope()
    return {observations:[...observed.values()].sort((a,b)=>a.id.localeCompare(b.id)),
      capabilities:eligible.map(source=>source+'.read'), calls:service.activity.length,inventory:inventory(health,catalog)}
  } finally {
    await Promise.allSettled([...clients.values()].map(client=>client.close()))
    await wire.close()
    checkScope()
  }
}
