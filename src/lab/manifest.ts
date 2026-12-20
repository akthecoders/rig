// Explicit metadata-only discovery. A manifest never grants a read, tool call,
// skill activation or approval. Sessions and feedback live only in Studio memory.
import {createHash,randomUUID} from 'node:crypto'
import {closeSync,constants,fstatSync,openSync,readSync} from 'node:fs'
import {request} from 'node:http'
import {isAbsolute} from 'node:path'
import {SkillsClient} from '@modelcontextprotocol/client/ext/skills'
import {z} from 'zod'
import {decode,type Data} from '../contracts.ts'
import {invoke} from '../client.ts'
import {listen,providers} from '../../fixtures/lab/services.ts'
import {datasets,seed,sourceFor} from '../../fixtures/lab/seeds.ts'
import {mcpClient} from './broker.ts'
import {toolTopics} from './catalog.ts'
import {lexicalTerms,relatedKinds} from './intents.ts'

const fields={
  id:z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  protocol:z.enum(['current','legacy'])
}
const endpoint=z.union([
  z.strictObject({...fields,fixture:z.enum(datasets)}),
  z.strictObject({...fields,url:z.string().regex(/^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}\/mcp$/)
    .refine(value=>{
      const port=Number(value.split(':')[2]?.split('/')[0])
      return port>=1024&&port<=65535
    })})
])
const schema=z.strictObject({version:z.literal(1),sources:z.array(endpoint).min(1).max(8)})
type Endpoint=z.infer<typeof endpoint>
const digest=(data:unknown)=>createHash('sha256').update(JSON.stringify(data)).digest('hex')
const methods=new Set(['server/discover','initialize','notifications/initialized','tools/list',
  'prompts/list','resources/list','resources/templates/list','skills/list'])
const fail=():never=>{throw Error('Discovery incomplete. Check the selected source and protocol. No results retained.')}

export function connectorManifest(value:unknown){
  const manifest=schema.parse(value);
  const {sources}=manifest;
  if(new Set(sources.map(s=>s.id)).size!==sources.length||
    new Set(sources.map(s=>'url' in s?s.url:s.fixture)).size!==sources.length)throw Error('Duplicate source.');
  return manifest;
}
function readManifest(file:string){
  try{
    if(!isAbsolute(file)||!file.endsWith('.json')||file.length>4096)throw Error()
    const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    try{
      const info=fstatSync(fd)
      if(!info.isFile()||info.size>32768||info.size<2)throw Error()
      const bytes=Buffer.alloc(info.size+1)
      if(readSync(fd,bytes)!==info.size)throw Error()
      const manifest=schema.parse(decode(new TextDecoder('utf8',{fatal:true}).decode(bytes.subarray(0,info.size))))
      const {sources}=manifest
      if(new Set(sources.map(s=>s.id)).size!==sources.length||
        new Set(sources.map(s=>'url' in s?s.url:s.fixture)).size!==sources.length)throw Error()
      return {file,sources,stamp:digest(manifest)}
    }finally{closeSync(fd)}
  }catch{throw Error('Provide an absolute path to a valid, non-symlink Rig MCP manifest (.json).')}
}

export const manifestStamp=(file:string)=>readManifest(file).stamp

type Wire=Awaited<ReturnType<typeof listen>>
const limit=256*1024

// Use a literal IPv4 address and a fixed path. No proxy, authentication,
// redirects, cookie jar, ambient headers or unbounded event streams.
function loopback(endpoint:string):Wire{
  const url=new URL(endpoint)
  const localFetch:Wire['localFetch']=async(target,init)=>{
    const input=new Request(target,init)
    const body=Buffer.from(await input.arrayBuffer())
    const headers:Record<string,string>={'content-length':String(body.length)}
    for(const key of ['content-type','accept','mcp-protocol-version','mcp-method','mcp-name','mcp-session-id']){
      const value=input.headers.get(key)
      if(value)headers[key]=value
    }
    return new Promise<Response>((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port:Number(url.port),path:'/mcp',agent:false,
        method:'POST',headers,signal:input.signal,maxHeaderSize:8192},res=>{
        if(!res.statusCode||res.statusCode<200||res.statusCode>=300){res.destroy();reject(Error());return}
        let length=0
        const chunks:Buffer[]=[]
        res.on('error',reject)
        res.on('aborted',()=>reject(Error('Discovery response was interrupted.')))
        res.on('data',(chunk:Buffer)=>{
          if((length+=chunk.length)>limit)res.destroy(Error())
          else chunks.push(chunk)
        })
        res.on('end',()=>{
          if(!res.complete){reject(Error('Discovery response was interrupted.'));return}
          const metadata=new Headers()
          try{
            for(const key of ['content-type','mcp-protocol-version','mcp-session-id']){
              const value=res.headers[key]
              if(typeof value==='string')metadata.set(key,value)
            }
            resolve(new Response(length?Buffer.concat(chunks):null,{status:res.statusCode,headers:metadata}))
          }catch{reject(Error())}
        })
      })
      req.on('error',reject)
      req.end(body)
    })
  }
  return {url,localFetch,close:async()=>{}}
}

type Budget={deadline:number,remaining:number,bytes:number,signal:AbortSignal;check:(signal?:AbortSignal)=>Promise<void>}
function restricted(wire:Wire,budget:Budget):Wire{
  return {...wire,async localFetch(target,init){
    const input=new Request(target,init)
    if(input.url!==wire.url.href)return fail()
    if(input.method!=='POST')return new Response(null,{status:405})
    const body=await input.clone().text()
    if(--budget.remaining<0||body.length>16384||!methods.has(decode(body).method))return fail()
    const duration=Math.ceil(Math.min(3500,budget.deadline-performance.now()))
    if(duration<1)return fail()
    const signal=AbortSignal.any([input.signal,budget.signal,AbortSignal.timeout(duration)])
    await budget.check(signal)
    signal.throwIfAborted()
    const response=await wire.localFetch(input,{signal})
    const bytes=Number((await response.clone().arrayBuffer()).byteLength)
    if(!response.ok||bytes>limit||(budget.bytes+=bytes)>2*1024*1024)return fail()
    return response
  }}
}

type Item={source:string,protocol:string,kind:string,name:string,stamp:string,terms:string[]}
async function enumerate(entry:Endpoint,budget:Budget){
  const wire='url' in entry?loopback(entry.url):
    await listen(providers(seed(entry.fixture,{relay:'journey',media:'reuse',work:'me'}[entry.fixture])).handle)
  const items:Item[]=[]
  try{
    const client=await mcpClient(restricted(wire,budget),entry.protocol)
    try{
      const caps=client.getServerCapabilities()
      if(!caps)return fail()
      const skills=new SkillsClient(client)
      const authority=digest([entry,client.getServerVersion(),caps])
      const seen=new Set<string>()
      const collect=(kind:string,rows:Data[])=>{
        for(const row of rows){
          const meta=kind==='skill'?row.frontmatter:row
          const name=meta?.name
          const id=digest([kind,row.uri??row.uriTemplate??name])
          if(seen.has(id)||items.length>=256||typeof name!=='string'||!name.trim()||name.length>160)return fail()
          seen.add(id)
          // Only bounded names are displayed. URIs, schemas, descriptions and
          // instructions are never returned to the user, a model or a tool.
          const terms=lexicalTerms(name+' '+(typeof meta.description==='string'?meta.description.slice(0,600):''))
          items.push({source:entry.id,protocol:entry.protocol,kind,name:name.replace(/[^\p{L}\p{N} ._-]/gu,'?'),
            stamp:digest([authority,kind,row]),terms})
        }
      }
      // Read validated SDK pages explicitly. A provider repeating a cursor is
      // incomplete even if the duplicate page happens to be byte-identical.
      const pages=async(method:'tools/list'|'resources/list'|'resources/templates/list'|'prompts/list',
        field:string,kind:string)=>{
        const cursors=new Set<string>()
        let cursor:string|undefined
        do{
          const params=cursor===undefined?{}:{cursor}
          const page:Data=await client.request({method,params},{timeout:4000})
          collect(kind,page[field])
          cursor=page.nextCursor??undefined
          if(cursor!==undefined){
            if(cursors.has(cursor)||cursors.size>=31||cursor.length>1024)return fail()
            cursors.add(cursor)
          }
        }while(cursor!==undefined)
      }
      if(caps.tools)await pages('tools/list','tools','tool')
      if(caps.resources){
        await pages('resources/list','resources','resource')
        await pages('resources/templates/list','resourceTemplates','template')
      }
      if(caps.prompts)await pages('prompts/list','prompts','prompt')
      if(skills.supported){
        const listing:Data=await skills.list({},{timeout:4000})
        if(listing.nextCursor!==undefined&&listing.nextCursor!==null)return fail()
        collect('skill',listing.skills)
      }
      return items
    }finally{await client.close()}
  }finally{await wire.close()}
}

type Match='exact'|'related'|'other'
export type DiscoveryResult={
  version:string,sources:number,
  entries:{index:number,source:string,protocol:string,kind:string,name:string,match:Match,helpful:boolean|null}[]
}

function rank(items:Item[],phrase:string,votes:Map<string,boolean>){
  const query=phrase.toLowerCase().trim(),words=lexicalTerms(query)
  const sources=new Set(relatedKinds(phrase).map(sourceFor))
  const vote=(id:string)=>votes.has(id)?votes.get(id)?1:-1:0
  return items.map(item=>{
    const name=item.name.toLowerCase()
    const direct=new Set(lexicalTerms(item.source+' '+item.name))
    const topic=toolTopics(name)
    const terms=new Set([...item.terms,...topic.words])
    const exact=query===name||query===item.source+'.'+name
    const score=exact?1000:words.reduce((sum,w)=>sum+(direct.has(w)?3:terms.has(w)?1:0),0)+
      (topic.source&&sources.has(topic.source)?3:0)
    const match:Match=exact?'exact':score?'related':'other'
    return {...item,score,match}
  }).sort((a,b)=>b.score-a.score||vote(b.stamp)-vote(a.stamp)||a.source.localeCompare(b.source,'en')||
    a.kind.localeCompare(b.kind,'en')||a.name.localeCompare(b.name,'en'))
}

type Rating={version:string,index:number,helpful:boolean}
class AccessLost extends Error {
  readonly code='ACCESS_DENIED'
  constructor(){super('Workspace access changed. Reopen the task and discover again.')}
}
type Binding={contextId:string,projectId:string,workItemId:string,taskId:string,sessionId:string}
// A task can remain readable after a lab grant is withdrawn. Check both
// authorities, and never carry votes across a regrant or checkout relink.
export function createTaskDiscovery({contextId,projectId,workItemId,taskId,sessionId}:Binding,guard?:(signal:AbortSignal)=>Promise<void>){
  if([contextId,projectId,workItemId,taskId,sessionId].some(id=>typeof id!=='string'||!id))throw new AccessLost()
  let authority:string|undefined
  return createDiscovery(async signal=>{
    await guard?.(signal)
    try{
      signal.throwIfAborted()
      await invoke('work.get',{contextId,workItemId,taskId,sessionId},projectId)
      signal.throwIfAborted()
      const project=await invoke('project.get',{contextId},projectId)
      signal.throwIfAborted()
      if(project.id!==projectId||!project.available||project.detached||project.authority!=='local'||typeof project.lab!=='boolean'||
        (project.lab&&project.enabled!==true)||typeof project.grantRevision!=='string'||
        typeof project.checkoutGeneration!=='string')throw new AccessLost()
      const current=digest([project.lab,project.grantRevision,project.checkoutGeneration,project.authority])
      if(authority!==undefined&&authority!==current)throw new AccessLost()
      authority=current
    }catch{signal.throwIfAborted();throw new AccessLost()}
  })
}
export function createDiscovery(checkAccess:(signal:AbortSignal)=>Promise<void>=async()=>{}){
  let approved:ReturnType<typeof readManifest>|undefined
  let query='',version='',shown:string[]=[],epoch=0,busy=false
  const votes=new Map<string,boolean>()
  let controller:AbortController|undefined
  function clear(){
    controller?.abort()
    approved=undefined;query='';version='';shown=[];votes.clear();epoch++
  }
  async function run(phrase?:string,rating?:Rating,file?:string,expected?:string,cancel?:AbortSignal):Promise<DiscoveryResult>{
    cancel?.throwIfAborted()
    if(busy)throw Error('A local MCP discovery is already running.')
    if(file!==undefined){
      clear()
      const snapshot=readManifest(file)
      if(expected!==undefined&&snapshot.stamp!==expected)throw Error('The source list changed. Restart with a reviewed manifest.')
      approved=snapshot
    }
    if(!approved)throw Error('Select an authorized manifest with /mcp discover first.')
    if(phrase!==undefined&&(typeof phrase!=='string'||phrase.length>200))throw Error('Search with at most 200 characters.')
    const manifest=approved,scope=epoch
    if(rating&&(rating.version!==version||typeof rating.helpful!=='boolean'||!Number.isInteger(rating.index)||
       !shown[rating.index-1]))throw Error('Select a number from the latest MCP results.')
    busy=true
    controller=new AbortController()
    const deadline=performance.now()+15_000
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(15_000),...(cancel?[cancel]:[])])
    let accessLost:AccessLost|undefined
    const current=async(request:AbortSignal=signal)=>{
      request.throwIfAborted()
      let interrupt=()=>{}
      const canceled=new Promise<never>((_,reject)=>{
        interrupt=()=>reject(request.reason)
        request.addEventListener('abort',interrupt,{once:true})
      })
      try{await Promise.race([checkAccess(request),canceled])}
      catch(error){if(error instanceof AccessLost)accessLost=error;throw error}
      finally{request.removeEventListener('abort',interrupt)}
      request.throwIfAborted()
      if(scope!==epoch||manifest.file&&manifest.stamp!==readManifest(manifest.file).stamp)throw Error()
    }
    try{
      await current()
      // Never serve a cached capability. Atomic failure prevents ranking a
      // partial list, applying a stale vote, or silently dropping a provider.
      const budget:Budget={deadline,remaining:128,bytes:0,signal,check:current}
      const items:Item[]=[]
      for(const source of manifest.sources){
        items.push(...await enumerate(source,budget))
        if(items.length>512||budget.deadline<performance.now())return fail()
        await current()
      }
      const live=new Set(items.map(i=>i.stamp))
      for(const old of votes.keys())if(!live.has(old))votes.delete(old)
      if(rating){
        const id=shown[rating.index-1]
        if(!live.has(id))throw Error()
        votes.set(id,rating.helpful)
      }
      query=phrase??query
      const ranked=rank(items,query,votes)
      shown=ranked.map(i=>i.stamp)
      version=randomUUID()
      return {version,sources:manifest.sources.length,entries:ranked.map(({source,protocol,kind,name,match,stamp},i)=>({
        index:i+1,source,protocol,kind,name,match,helpful:votes.get(stamp)??null
      }))}
    }catch{clear();if(accessLost)throw accessLost;return fail()}
    finally{busy=false;controller=undefined}
  }
  return {
    configured:(sources:unknown[],cancel?:AbortSignal)=>{
      cancel?.throwIfAborted()
      if(busy)throw Error('Discovery busy.');
      const config=connectorManifest({version:1,sources});
      clear();approved={file:'',sources:config.sources,stamp:digest(config)};
      return run('',undefined,undefined,undefined,cancel);
    },
    discover:(file:string,expected?:string,cancel?:AbortSignal)=>run('',undefined,file,expected,cancel),
    refresh:(cancel?:AbortSignal)=>run(undefined,undefined,undefined,undefined,cancel),
    rank:(query:string,cancel?:AbortSignal)=>run(query,undefined,undefined,undefined,cancel),
    rate:(version:string,index:number,helpful:boolean,cancel?:AbortSignal)=>run(undefined,{version,index,helpful},undefined,undefined,cancel),
    clear
  }
}
