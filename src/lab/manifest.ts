// Discovery is metadata-only. The separate goal adapter can read a single
// previously listed text resource on a reviewed loopback source. A manifest
// never grants a read, tool call, skill activation or approval.
import {createHash,randomUUID} from 'node:crypto'
import {closeSync,constants,fstatSync,openSync,readSync} from 'node:fs'
import {request} from 'node:http'
import {isAbsolute} from 'node:path'
import {SkillsClient} from '@modelcontextprotocol/client/ext/skills'
import {z} from 'zod'
import {decode,decodeProvider,isRecord,type Data} from '../contracts.ts'
import {assertConnectorReady,ConnectorRateLimit,pauseConnector} from '../connector-pacing.ts'
import {sensitiveModelInput} from '../source-checks.ts'
import {sensitive} from '../local-search.ts'
import {invoke} from '../client.ts'
import {listen,providers} from '../../fixtures/lab/services.ts'
import {datasets,seed,sourceFor} from '../../fixtures/lab/seeds.ts'
import {mcpClient} from './broker.ts'
import {toolTopics} from './catalog.ts'
import {compareDiscoveryScope,discoveryLabel,discoveryScope,discoveryTerms,relatedKinds} from './intents.ts'
import {bindGateway,gatewayBinding,gatewaySession} from './manifest-gateway.ts'
import {boundText,exactTool,readLabel,selector,textHash,toolRequest} from '../gateway/wire.ts'
export {gatewayStatus} from './manifest-gateway.ts'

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
const metadataStamp=(data:unknown)=>createHash('sha256').update(JSON.stringify(data,(_key,value)=>
  value&&typeof value==='object'&&!Array.isArray(value)?
    Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]])):value)).digest('hex')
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
// Daemon launch only, from an explicit private bootstrap. Never accept a
// pairing from a settings row, provider response or discovery operation.
export function pairGateway(value:unknown,current:()=>boolean=()=>true){
  if(isRecord(value)){
    const source=endpoint.safeParse(value.source)
    if(source.success&&'url' in source.data)return bindGateway(value,source.data,current)
  }
  throw Error('Invalid controlled gateway pairing.')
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
function loopback(endpoint:string,session:ReturnType<typeof gatewaySession>):Wire{
  const url=new URL(endpoint)
  const port=Number(url.port)
  const localFetch:Wire['localFetch']=async(target,init)=>{
    const input=new Request(target,init)
    const body=Buffer.from(await input.arrayBuffer())
    const headers:Record<string,string>={'content-length':String(body.length)}
    for(const key of ['content-type','accept','mcp-protocol-version','mcp-method','mcp-name','mcp-session-id']){
      const value=input.headers.get(key)
      if(value)headers[key]=value
    }
    return new Promise<Response>((resolve,reject)=>{
      input.signal.throwIfAborted()
      session.authorize(headers)
      const signal=session.signal?AbortSignal.any([input.signal,session.signal]):input.signal
      assertConnectorReady('mcp',port)
      const req=request({hostname:'127.0.0.1',port,path:'/mcp',agent:false,
        method:'POST',headers,signal,maxHeaderSize:8192},res=>{
        if(res.statusCode===429){
          reject(pauseConnector('mcp',port,res.headersDistinct['retry-after']))
          res.destroy()
          return
        }
        try{session.response(res.statusCode,res.headersDistinct['rig-mcp-catalog'])}
        catch{res.destroy();reject(Error());return}
        // A complete HTTP frame can still be only part of a catalog. Check
        // before narrowing the headers passed through to the SDK.
        if(!res.statusCode||![200,202,204].includes(res.statusCode)||res.headersDistinct['content-range']||
           (res.headersDistinct['content-type']?.length??0)>1){res.destroy();reject(Error());return}
        let length=0
        const chunks:Buffer[]=[]
        res.on('error',reject)
        res.on('aborted',()=>reject(Error('Discovery response was interrupted.')))
        res.on('data',(chunk:Buffer)=>{
          if((length+=chunk.length)>limit)res.destroy(Error())
          else chunks.push(chunk)
        })
        res.on('end',()=>{
          if(!res.complete||res.trailersDistinct['content-range']){reject(Error('Discovery response was interrupted.'));return}
          const metadata=new Headers()
          try{
            signal.throwIfAborted();session.check()
            for(const key of ['content-type','mcp-protocol-version','mcp-session-id']){
              const value=res.headers[key]
              if(typeof value==='string')metadata.set(key,value)
            }
            resolve(new Response(length?Buffer.concat(chunks):null,{status:res.statusCode,headers:metadata}))
          }catch{reject(Error())}
        })
      })
      req.maxHeadersCount=0
      req.on('error',reject)
      req.once('socket',socket=>{
        const transmit=()=>{
          try{
            signal.throwIfAborted()
            session.check()
            if(req.destroyed||socket.remoteAddress!=='127.0.0.1'||socket.remotePort!==port)throw Error()
            req.end(body)
          }catch{req.destroy();reject(Error('Connector authorization changed.'))}
        }
        if(socket.connecting)socket.once('connect',transmit);else transmit()
      })
    })
  }
  return {url,localFetch,close:async()=>{}}
}

type Budget={deadline:number,remaining:number,bytes:number,signal:AbortSignal;check:(signal?:AbortSignal)=>Promise<void>;
  limited?:ConnectorRateLimit;invalidated?:boolean}
type ReviewedRead={stamp:string;readMethod?:'tools/call';uri?:string;toolHandle?:string;consumed?:boolean;text?:string}

// The SDK can invalidate its own cache, but pages already collected by
// Rig belong to the earlier catalog. Reject the entire response, even if
// the change comes after the requested result in the same HTTP body.
function checkMessage(message:Data){
  const method=message.method
  if(method==='notifications/resources/updated'||
    typeof method==='string'&&method.startsWith('notifications/')&&method.endsWith('/list_changed'))return fail()
}

// Validate the bounded wire bytes before the SDK's JSON parser can collapse
// duplicate keys or replace invalid UTF-8. Leave protocol decoding, dispatch
// and the original bytes to the SDK. Never parse a resource's inner text here.
function checkReply(response:Response,body:ArrayBuffer,notification:boolean){
  if(response.headers.has('content-range'))return fail()
  if(notification&&!body.byteLength&&[200,202,204].includes(response.status))return
  if(response.status!==200||!body.byteLength)return fail()
  const type=response.headers.get('content-type')?.split(';',1)[0].trim().toLowerCase()
  try{
    const text=new TextDecoder('utf8',{fatal:true}).decode(body)
    if(type==='application/json'){
      // Streamable HTTP also accepts an array of JSON-RPC messages.
      if(/^\s*\[/.test(text)){
        const {batch}=decodeProvider('{"batch":'+text+'}')
        for(const item of batch){
          if(!isRecord(item))return fail()
          checkMessage(item)
        }
      }else checkMessage(decodeProvider(text))
      return
    }
    // TextDecoder already removed any UTF-8 BOM. The SDK also removes a
    // Latin-1 rendition of it, which could expose a different first field.
    if(type!=='text/event-stream'||text.startsWith('\u00ef\u00bb\u00bf'))return fail()
    // Match the SDK's message events, including multiline data and empty
    // priming events. Comments, ids, retries and other event types are inert.
    const lines=text.split(/\r\n|[\r\n]/)
    const tail=lines.pop()!
    const data:string[]=[]
    let event=''
    for(const line of lines){
      if(line===''){
        const message=data.join('\n')
        if(message&&(!event||event==='message'))checkMessage(decodeProvider(message))
        event=''
        data.length=0
      }else if(line==='data'||line.startsWith('data:'))data.push(line.slice(5).replace(/^ /,''))
      else if(line==='event'||line.startsWith('event:'))event=line.slice(6).replace(/^ /,'')
    }
    if(data.length||tail==='data'||tail.startsWith('data:'))return fail()
  }catch{return fail()}
}

function acceptCursor(cursors:Set<string>,cursor:unknown):cursor is string{
  if(typeof cursor!=='string'||cursors.has(cursor)||cursors.size>=31||cursor.length>1024)return false
  cursors.add(cursor)
  return true
}

// SkillsClient validates entries and walks pages itself. It can end that
// walk on a repeated cursor and identical page, returning no nextCursor.
// Require a terminal page on the wire before using any names. Keep the
// original SDK handler for both JSON and event streams, including errors.
function skillPages(){
  const cursors=new Set<string>()
  let pending:string|number|undefined,next:string|undefined,complete=false,invalid=false,count=0
  function sent(message:Data){
    if(invalid||complete||pending!==undefined||message.params?.cursor!==next||
       typeof message.id!=='string'&&typeof message.id!=='number')return fail()
    pending=message.id
  }
  async function list(client:Awaited<ReturnType<typeof mcpClient>>,skills:SkillsClient,available:number){
    const transport=client.transport,receive=transport?.onmessage
    if(!transport||!receive)return fail()
    transport.onmessage=(message,extra)=>{
      if('result' in message){
        const page=message.result
        if(pending===undefined||!('id' in message)||message.id!==pending||!isRecord(page)||!Array.isArray(page.skills))invalid=true
        else{
          count+=page.skills.length
          if(count>available)invalid=true
          else if(page.nextCursor===undefined)complete=true
          else if(acceptCursor(cursors,page.nextCursor))next=page.nextCursor
          else invalid=true
        }
        pending=undefined
      }
      receive(message,extra)
    }
    try{
      const listing=await skills.list({},{timeout:4000})
      if(invalid||!complete||pending!==undefined||listing.nextCursor!==undefined||listing.skills.length!==count)return fail()
      return listing.skills
    }finally{transport.onmessage=receive}
  }
  return {sent,list}
}
function restricted(wire:Wire,budget:Budget,pages:ReturnType<typeof skillPages>,read?:ReviewedRead):Wire{
  return {...wire,async localFetch(target,init){
    if(budget.invalidated)return fail()
    if(budget.limited)throw budget.limited
    const input=new Request(target,init)
    if(input.url!==wire.url.href)return fail()
    if(input.method!=='POST')return new Response(null,{status:405})
    const body=await input.clone().text()
    if(--budget.remaining<0||body.length>16384)return fail()
    const message=decode(body)
    if(message.method==='skills/list')pages.sent(message)
    if(message.method==='tools/call'){
      if(!read?.toolHandle||read.consumed||!isRecord(message.params))return fail()
      const {_meta,...params}=message.params
      if(metadataStamp(params)!==metadataStamp(toolRequest(read.toolHandle)))return fail()
      read.consumed=true
    }else if(message.method==='resources/read'){
      if(!read?.uri||read.toolHandle||read.consumed||message.params?.uri!==read.uri)return fail()
      read.consumed=true
    }else if(!methods.has(message.method))return fail()
    const duration=Math.ceil(Math.min(3500,budget.deadline-performance.now()))
    if(duration<1)return fail()
    const signal=AbortSignal.any([input.signal,budget.signal,AbortSignal.timeout(duration)])
    await budget.check(signal)
    signal.throwIfAborted()
    // Remember the transport outcome before the SDK can replace it with a
    // protocol error or negotiate again, even for a zero-second pause.
    if(budget.invalidated)return fail()
    if(budget.limited)throw budget.limited
    const response=await wire.localFetch(input,{signal}).catch(error=>{
      if(error instanceof ConnectorRateLimit)budget.limited=error
      throw error
    })
    const reply=await response.clone().arrayBuffer()
    try{
      if(budget.invalidated||!response.ok||reply.byteLength>limit||(budget.bytes+=reply.byteLength)>2*1024*1024)return fail()
      checkReply(response,reply,message.method==='notifications/initialized')
    }catch{
      // A malformed frame could also conceal a change. No negotiation or
      // later page in this session can rehabilitate the previous results.
      budget.invalidated=true
      return fail()
    }
    return response
  }}
}

type Item={source:string,protocol:string,kind:string,name:string,identity:string,stamp:string,fixture:boolean,mimeType?:string,readMethod?:'tools/call'}
// Catalog names can be much longer than ordinary search prose, and tools
// that manage tokens are valid. Withhold recognizable values before any
// punctuation replacement, ranking, voting or resource selection.
function withholdMetadata(value:string,selector=false){
  const text=value.normalize('NFKC').replace(/\p{Cf}/gu,'')
  return (selector?/^[^:]+:\/\/[^/]*@/.test(text):text.includes('://'))||sensitiveModelInput(text)||
    /(?:^|[^a-z0-9])(?:(?:akia|asia)[a-z0-9]{16}(?![a-z0-9])|(?:gh[pousr]_|github_pat_)\w{30,}|(?:glpat-|xox[baprs]-|sk-)[\w-]{16,})/i.test(text)||
    /(?:^|[^a-z0-9])(?:eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}|(?:bearer|basic)\s+[a-z0-9._~+\/=-]{12,})/i.test(text)||
    /(?:^|[^a-z0-9])(?:token|access[_ -]?token|api[_ -]?key|password|secret)\s*[:=]\s*[^\s&]{8,}/i.test(text)
}

// A URI is used only as an opaque selector on the same local MCP connection.
// No filesystem, credential, template, external link or parameter expansion.
function readable(row:Data){
  return ['text/plain','text/markdown','application/json'].includes(row.mimeType)&&
    typeof row.uri==='string'&&row.uri.length<=384&&
    /^(?:[a-z][a-z0-9+.-]{1,31}):\/\/[a-z0-9][a-z0-9.-]{0,62}\/[\w./-]+$/iu.test(row.uri)&&
    !/^(?:https?|file|ftp|data|javascript|ws|wss|ssh|smb|chrome):/i.test(row.uri)&&
    !row.uri.split('/').some((part:string)=>part==='.'||part==='..')&&
    /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,95}$/u.test(row.name)&&row.name.trim()===row.name&&
    !sensitive(row.name)&&!sensitiveModelInput(row.name)&&
    (row.size===undefined||Number.isSafeInteger(row.size)&&row.size>0&&row.size<=8192)
}
async function enumerate(entry:Endpoint,budget:Budget,read?:ReviewedRead){
  const gateway='url' in entry?gatewaySession(entry):undefined
  const wire='url' in entry?loopback(entry.url,gateway!):
    await listen(providers(seed(entry.fixture,{relay:'journey',media:'reuse',work:'me'}[entry.fixture])).handle)
  const items:Item[]=[]
  try{
    const skillWalk=skillPages()
    const client=await mcpClient(restricted(wire,budget,skillWalk,read),entry.protocol)
    let selected:Data|undefined
    try{
      const caps=client.getServerCapabilities()
      if(!caps)return fail()
      const skills=new SkillsClient(client)
      const authorityParts:unknown[]=[entry,client.getServerVersion(),caps]
      if(gateway?.paired)authorityParts.push(gateway.stamp())
      const authority=metadataStamp(authorityParts)
      let toolListed=false,toolRecords=false
      const seen=new Set<string>()
      // Count raw labels before sanitizing, including ineligible resources on
      // later pages. A displayed choice must be unambiguous on both visits.
      const resourceNames=new Map<string,number>()
      const collect=(kind:string,rows:Data[])=>{
        for(const row of rows){
          let toolRead=false
          if(gateway?.paired){
            if(kind==='tool'){
              if(toolListed||!exactTool(row))return fail()
              toolListed=true
            }else if(kind==='resource'){
              toolRead=selector(row).tool
              if(toolRead)toolRecords=true
            }else return fail()
          }
          const meta=kind==='skill'?row.frontmatter:row
          const name=meta?.name
          const identity=kind==='resource'||kind==='skill'?row.uri:kind==='template'?row.uriTemplate:name
          if(typeof identity!=='string'||!identity||seen.size>=256||typeof name!=='string'||!name.trim()||name.length>160)return fail()
          const id=digest([kind,identity])
          if(seen.has(id))return fail()
          seen.add(id)
          if(kind==='resource'){
            const label=discoveryLabel(name)
            resourceNames.set(label,(resourceNames.get(label)??0)+1)
          }
          // A source can also copy a URI into its display name, or embed a
          // credential in the opaque selector that a read would echo back.
          if(withholdMetadata(name)||identity!==name&&withholdMetadata(identity,true))continue
          // Only bounded names are displayed. URIs, schemas, descriptions and
          // instructions are neither ranked nor returned to a user or model.
          const stamp=metadataStamp([authority,kind,row])
          // An anonymous source may advertise a title that resembles a
          // paired tool. Leave it metadata-only, never a callable choice.
          const eligible=kind==='resource'&&'url' in entry&&readable(row)&&(toolRead||!name.startsWith(readLabel))
          if(eligible&&read?.stamp===stamp)selected=row
          items.push({source:entry.id,protocol:entry.protocol,kind,name:name.replace(/[^\p{L}\p{N} ._-]/gu,'?'),
            identity:digest([entry.id,id]),stamp,fixture:'fixture' in entry,...(eligible&&{mimeType:row.mimeType}),
            ...(eligible&&toolRead&&{readMethod:'tools/call' as const})})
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
          if(cursor!==undefined&&!acceptCursor(cursors,cursor))return fail()
        }while(cursor!==undefined)
      }
      if(caps.tools)await pages('tools/list','tools','tool')
      if(caps.resources){
        await pages('resources/list','resources','resource')
        await pages('resources/templates/list','resourceTemplates','template')
      }
      if(caps.prompts)await pages('prompts/list','prompts','prompt')
      if(skills.supported)collect('skill',await skillWalk.list(client,skills,256-seen.size))
      gateway?.check()
      if(gateway?.paired&&(!caps.resources||toolListed!==toolRecords))return fail()
      for(const item of items)if(item.mimeType&&resourceNames.get(discoveryLabel(item.name))!==1)delete item.mimeType
      if(read){
        await budget.check()
        if(!selected||resourceNames.get(discoveryLabel(selected.name))!==1)return fail()
        read.uri=selected.uri
        const record=gateway?.paired?selector(selected):undefined
        // A visible title cannot authorize a method. Match the reviewed
        // method against the re-enumerated, paired selector before dispatch.
        if(read.readMethod!==(record?.tool?'tools/call':undefined))return fail()
        if(record?.tool)read.toolHandle=record.handle
        const result:Data=read.toolHandle?
          boundText(selected,await client.request({method:'tools/call',params:toolRequest(read.toolHandle)},{timeout:4000})):
          await client.request({method:'resources/read',params:{uri:selected.uri}},{timeout:4000})
        await budget.check()
        gateway?.check()
        const value=result.contents?.[0]
        if(!read.consumed||!Array.isArray(result.contents)||result.contents.length!==1||
           value?.uri!==selected.uri||value.mimeType!==undefined&&value.mimeType!==selected.mimeType||
           typeof value.text!=='string'||value.blob!==undefined||!value.text.trim()||!value.text.isWellFormed()||
           Buffer.byteLength(value.text)>8192||selected.size!==undefined&&selected.size!==Buffer.byteLength(value.text)||
           /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(value.text)||
           record&&record.digest!==textHash(value.text)||sensitiveModelInput(value.text)||sensitive(value.text))return fail()
        if(selected.mimeType==='application/json')decode(value.text)
        read.text=value.text
      }
      if(budget.invalidated)return fail()
      if(budget.limited)throw budget.limited
      return {items,withheld:seen.size-items.length}
    }finally{await client.close();gateway?.check()}
  }catch(error){
    if(budget.limited){
      await budget.check()
      throw budget.limited
    }
    throw error
  }finally{await wire.close()}
}

// Only the daemon can supply a stamped descriptor issued by its own
// complete goal discovery. Never accept a client-supplied endpoint or URI.
export async function readGoalResource(source:Endpoint,stamp:string,check:()=>void,cancel?:AbortSignal,readMethod?:'tools/call'){
  if(!('url' in source)||!endpoint.safeParse(source).success)return fail()
  const signal=AbortSignal.any([AbortSignal.timeout(10000),...(cancel?[cancel]:[])])
  const gateway=gatewaySession(source)
  const valid=async(request=signal)=>{request.throwIfAborted();signal.throwIfAborted();check();gateway.check()}
  const read:ReviewedRead={stamp,readMethod}
  await valid()
  assertConnectorReady('mcp',Number(new URL(source.url).port))
  await enumerate(source,{deadline:performance.now()+10000,remaining:64,bytes:0,signal,check:valid},read)
  await valid()
  if(!read.consumed||!read.text)return fail()
  return read.text
}

type Match='exact'|'related'|'other'
export type DiscoveryResult={
  version:string,sources:number,expiresAt?:number,withheld?:number,drift:{added:number,removed:number,changed:number}|null,
  entries:{index:number,source:string,protocol:string,kind:string,name:string,match:Match,reasons:string[],helpful:boolean|null,
    usefulness:{useful:number,lessUseful:number}}[]
}

function prepareQuery(phrase:string,salt:string){
  const identity=(value:string)=>digest([salt,value])
  const {terms,verb,intent}=discoveryTerms(phrase,true)
  const scope=discoveryScope(phrase,identity)
  const qualifiers=[...scope].map(([family,values])=>digest([family,[...values].sort()])).sort()
  const topic=digest([salt,intent,intent==='change'?verb:null,[...terms].sort(),qualifiers])
  return {salt,scope,exact:identity(discoveryLabel(phrase)),topic,words:new Set(terms.map(identity)),
    verb:verb===undefined?undefined:identity(verb),intent,sources:new Set(relatedKinds(phrase).map(sourceFor))}
}

type Observation={stamp:string,topic:string,query:string,helpful:boolean}
function rank(items:Item[],query:ReturnType<typeof prepareQuery>,votes:Map<string,Observation>){
  const identity=(value:string)=>digest([query.salt,value])
  const feedback=new Map<string,{helpful:boolean|null,useful:number,lessUseful:number}>()
  for(const v of votes.values()){
    if(v.topic!==query.topic)continue
    const stats=feedback.get(v.stamp)??{helpful:null,useful:0,lessUseful:0}
    if(v.query===query.exact)stats.helpful=v.helpful
    if(v.helpful)stats.useful++;else stats.lessUseful++
    feedback.set(v.stamp,stats)
  }
  return items.map(item=>{
    const name=discoveryLabel(item.name)
    const scope=compareDiscoveryScope(query.scope,discoveryScope(item.source+' '+item.name,identity))
    const exact=!scope.conflict&&(query.exact===identity(name)||query.exact===identity(item.source+'.'+name))
    const profile=discoveryTerms(item.name)
    const intent=['tool','skill'].includes(item.kind)?profile.intent:'unknown'
    const remaining=new Set(query.words)
    const overlap=(terms:string[])=>terms.filter(term=>remaining.delete(identity(term))).length
    const nameMatches=overlap(profile.terms)
    const sourceMatches=overlap(discoveryTerms(item.source).terms)
    const topic=item.fixture&&item.kind==='tool'?toolTopics(name):undefined
    const fixtureMatch=overlap(topic?.words??[])>0||topic?.source!==undefined&&query.sources.has(topic.source)
    const actionMatch=intent!=='unknown'&&profile.verb!==undefined&&query.verb===identity(profile.verb)
    const relevance=nameMatches*3+sourceMatches*2+Number(fixtureMatch)*3
    const related=!scope.conflict&&(relevance>0||query.words.size===0&&actionMatch)
    const match:Match=exact?'exact':related?'related':'other'
    const opposite=related&&intent!=='unknown'&&query.intent!=='unknown'&&
      (intent!==query.intent||intent==='change'&&!actionMatch)
    const score=scope.conflict?0:relevance+scope.matches*3+Number(related&&actionMatch)*2+Number(related&&intent!=='unknown'&&intent===query.intent)
    const reasons:string[]=[]
    if(exact)reasons.push('Exact advertised name')
    else if(scope.conflict)reasons.push('An advertised qualifier differs from the search')
    else if(related){
      if(nameMatches)reasons.push('Search terms match the advertised name')
      if(sourceMatches)reasons.push('Search terms match the source label')
      if(fixtureMatch)reasons.push('Matches a known fixture topic')
      if(actionMatch)reasons.push('The requested action appears in the name')
      if(scope.matches)reasons.push('Matches an environment or reference in the search')
    }
    if(intent==='lookup')reasons.push('Name suggests a lookup')
    if(intent==='change')reasons.push('Name suggests a change')
    const {helpful,useful,lessUseful}=feedback.get(item.stamp)??{helpful:null,useful:0,lessUseful:0}
    if(useful+lessUseful>0)reasons.push('Rated in this task for this search topic')
    return {...item,score,match,order:exact?3:related?opposite?1:2:0,reasons,helpful,
      usefulness:{useful,lessUseful},preference:useful-lessUseful}
  }).sort((a,b)=>b.order-a.order||b.score-a.score||b.preference-a.preference||a.source.localeCompare(b.source,'en')||
    a.kind.localeCompare(b.kind,'en')||a.name.localeCompare(b.name,'en')||a.stamp.localeCompare(b.stamp,'en'))
}

type Rating={version:string,index:number,helpful:boolean}
class AccessLost extends Error {
  readonly code='ACCESS_DENIED'
  constructor(){super('Workspace access changed. Reopen the task and discover again.')}
}
type Binding={contextId:string,projectId:string,workItemId:string,taskId:string,sessionId:string}
type TaskRoute={binding:Binding;revision?:string}
type TaskPlan={pin:string;paired:string[];expiresAt?:number}
function expired(plan:TaskPlan){return !!plan.paired.length&&(!Number.isSafeInteger(plan.expiresAt)||plan.expiresAt!<=Date.now())}
function rateLimited(error:unknown){
  return error instanceof ConnectorRateLimit||error instanceof Error&&'code' in error&&error.code==='CONNECTOR_RATE_LIMIT'
}

// A gateway belongs to the daemon, while a manifest, its query and the
// usefulness votes belong to the foreground client. Plan before making any
// request, then use the remaining shared budget for the authenticated subset.
// An unpaired file entry is never a destination the daemon may contact.
export async function taskGatewaySurvey(a:Data,scope:()=>string,cancel?:AbortSignal){
  const {sources}=connectorManifest({version:1,sources:a.sources})
  const inspect=()=>{
    cancel?.throwIfAborted()
    const authority=scope(),paired:string[]=[],pins:string[]=[]
    let expiresAt=Infinity
    for(const source of sources){
      if(!('url' in source))continue
      const {status,stamp}=gatewayBinding(source)
      if(status.state==='unpaired')continue
      if(status.state!=='paired'||!stamp||status.expiresAt===undefined)return fail()
      expiresAt=Math.min(expiresAt,status.expiresAt)
      paired.push(source.id);pins.push(stamp)
      assertConnectorReady('mcp',Number(new URL(source.url).port))
    }
    return {pin:digest(['task.gateway.v1',authority,sources,pins]),paired,...(paired.length&&{expiresAt})}
  }
  const plan=inspect()
  if(a.pin===undefined){
    if(a.remaining!==undefined||a.bytes!==undefined||a.count!==undefined)return fail()
    return plan
  }
  if(a.pin!==plan.pin||!plan.paired.length||
    !Number.isInteger(a.remaining)||a.remaining<1||a.remaining>128||
    !Number.isInteger(a.bytes)||a.bytes<0||a.bytes>2*1024*1024||
    !Number.isInteger(a.count)||a.count<0||a.count>512)return fail()
  const signal=AbortSignal.any([AbortSignal.timeout(15000),...(cancel?[cancel]:[])])
  const deadline=performance.now()+15000
  const check=async(request?:AbortSignal)=>{
    request?.throwIfAborted()
    signal.throwIfAborted()
    if(performance.now()>=deadline||inspect().pin!==plan.pin)return fail()
  }
  const budget:Budget={signal,check,deadline,remaining:a.remaining,bytes:a.bytes}
  const items:Item[]=[]
  let withheld=0
  for(const source of sources)if(plan.paired.includes(source.id)){
    await check()
    const result=await enumerate(source,budget)
    items.push(...result.items)
    withheld+=result.withheld
    if(a.count+items.length+withheld>512)return fail()
    await check()
  }
  // Only display-safe item metadata plus opaque identity/stamp digests.
  return {pin:plan.pin,items,withheld}
}

function daemonSelection({binding,revision}:TaskRoute,sources:Endpoint[],signal:AbortSignal,extra:Data={}){
  const {projectId,...task}=binding
  return invoke('discovery.task',{...task,sources,...(revision!==undefined&&{revision}),...extra},projectId,signal)
}
// A task can remain readable after a lab grant is withdrawn. Check both
// authorities, and never carry votes across a regrant or checkout relink.
export function createTaskDiscovery({contextId,projectId,workItemId,taskId,sessionId}:Binding,guard?:(signal:AbortSignal)=>Promise<void>,revision?:string){
  if([contextId,projectId,workItemId,taskId,sessionId].some(id=>typeof id!=='string'||!id))throw new AccessLost()
  let authority:string|undefined
  return discoverySession(async signal=>{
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
  },undefined,{binding:{contextId,projectId,workItemId,taskId,sessionId},revision})
}
export function createDiscovery(checkAccess:(signal:AbortSignal)=>Promise<void>=async()=>{}){
  return discoverySession(checkAccess)
}

// A goal pins one complete, authorized enumeration. UI versions are random
// and presentation names can collide after sanitization, so bind the original
// identity hashes and metadata stamps without exposing either URI or schema.
export async function discoverGoalNames(sources:unknown[],checkAccess:(signal:AbortSignal)=>Promise<void>,signal?:AbortSignal){
  const observed:Item[]=[]
  const reader=discoverySession(checkAccess,observed)
  try{
    const {withheld}=await reader.configured(sources,signal)
    signal?.throwIfAborted()
    observed.sort((a,b)=>a.identity<b.identity?-1:a.identity>b.identity?1:0)
    const visible=observed.map(({identity,stamp})=>[identity,stamp])
    return {
      stamp:digest(withheld?{visible,withheld}:visible),...(withheld&&{withheld}),
      entries:observed.map(({source,kind,name,protocol,stamp,identity,mimeType,readMethod})=>({
        source,kind,name,protocol,stamp,...(mimeType&&{identity,mimeType,...(readMethod&&{readMethod})})}))
    }
  }finally{reader.clear()}
}

function discoverySession(checkAccess:(signal:AbortSignal)=>Promise<void>,goalItems?:Item[],task?:TaskRoute){
  let approved:ReturnType<typeof readManifest>|undefined
  let query:ReturnType<typeof prepareQuery>|undefined
  let version='',shown:string[]=[],epoch=0,busy=false,salt=randomUUID()
  let previous:Map<string,string>|undefined,previousWithheld=0,sourcePin:string|undefined
  const votes=new Map<string,Observation>()
  let watchTimer:ReturnType<typeof setTimeout>|undefined,watchEpoch=0
  let watchCancel:AbortController|undefined,lastFailure=-1
  let observation:Promise<DiscoveryResult>|undefined
  function unwatch(){clearTimeout(watchTimer);watchTimer=undefined;watchCancel?.abort();watchCancel=undefined;watchEpoch++}
  let controller:AbortController|undefined
  function clear(){
    controller?.abort()
    unwatch()
    approved=undefined;query=undefined;version='';shown=[];sourcePin=undefined;previous=undefined;previousWithheld=0;votes.clear();salt=randomUUID();epoch++;lastFailure=-1
  }
  async function run(phrase?:string,rating?:Rating,file?:string,expected?:string,cancel?:AbortSignal,background=false):Promise<DiscoveryResult>{
    if(!background&&observation)await observation.catch(()=>{})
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
    const sessions:ReturnType<typeof gatewaySession>[]=[]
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
      for(const session of sessions)session.check()
      if(scope!==epoch||manifest.file&&manifest.stamp!==readManifest(manifest.file).stamp)throw Error()
    }
    const budget:Budget={deadline,remaining:128,bytes:0,signal,check:current}
    try{
      await current()
      // Validate the entire approved set before contacting even the first
      // source. The transport checks again for pauses between pages.
      let plan:TaskPlan|undefined
      if(task&&manifest.sources.some(s=>'url' in s)){
        const result=await daemonSelection(task,manifest.sources,signal)
        if(!/^[a-f0-9]{64}$/.test(result.pin)||!Array.isArray(result.paired)||
           result.paired.some(id=>!manifest.sources.some(s=>'url' in s&&s.id===id)))return fail()
        plan={pin:result.pin,paired:result.paired,expiresAt:result.expiresAt}
        // A renewed or revoked session needs a new explicit selection, even
        // when the server reused its URL, display names and revision.
        if(expired(plan)||sourcePin!==undefined&&sourcePin!==plan.pin)return fail()
        sourcePin=plan.pin
        await current()
      }
      for(const source of manifest.sources)if('url' in source&&!plan?.paired.includes(source.id)){
        sessions.push(gatewaySession(source))
        assertConnectorReady('mcp',Number(new URL(source.url).port))
      }
      // Never serve a cached capability. Atomic failure prevents ranking a
      // partial list, applying a stale vote, or silently dropping a provider.
      const items:Item[]=[]
      let withheld=0
      for(const source of manifest.sources){
        if(plan?.paired.includes(source.id))continue
        const result=await enumerate(source,budget)
        items.push(...result.items)
        withheld+=result.withheld
        if(items.length+withheld>512||budget.deadline<performance.now())return fail()
        await current()
      }
      if(task&&plan?.paired.length){
        const response=await daemonSelection(task,manifest.sources,signal,{pin:plan.pin,bytes:budget.bytes,
          remaining:budget.remaining,count:items.length+withheld})
        if(response.pin!==plan.pin||!Array.isArray(response.items)||!Number.isInteger(response.withheld)||response.withheld<0||
           response.items.some(i=>!plan!.paired.includes(i.source)))return fail()
        items.push(...response.items)
        withheld+=response.withheld
        if(items.length+withheld>512||budget.deadline<performance.now())return fail()
        await current()
      }
      if(plan&&expired(plan))return fail()
      const live=new Set(items.map(i=>i.stamp))
      for(const [key,old] of votes)if(!live.has(old.stamp))votes.delete(key)
      query=phrase===undefined?query??prepareQuery('',salt):prepareQuery(phrase,salt)
      if(rating){
        const stamp=shown[rating.index-1]
        if(!live.has(stamp))throw Error()
        const key=digest([stamp,query.exact])
        votes.delete(key)
        if(votes.size>=512)votes.delete(votes.keys().next().value!)
        votes.set(key,{stamp,topic:query.topic,query:query.exact,helpful:rating.helpful})
      }
      // Refresh and feedback can re-rank newer names without retaining the
      // raw query or sending it to a connector.
      const ranked=rank(items,query,votes)
      const next=new Map(items.map(i=>[i.identity,i.stamp]))
      const drift=previous?{added:0,removed:0,changed:0}:null
      if(previous&&drift){
        for(const [id,stamp] of next){
          if(!previous.has(id))drift.added++
          else if(previous.get(id)!==stamp)drift.changed++
        }
        for(const id of previous.keys())if(!next.has(id))drift.removed++
      }
      previous=next
      shown=ranked.map(i=>i.stamp)
      if(!version||phrase!==undefined||rating||drift?.added||drift?.removed||drift?.changed||withheld!==previousWithheld)version=randomUUID()
      previousWithheld=withheld
      goalItems?.push(...items)
      return {version,sources:manifest.sources.length,...(plan?.expiresAt&&{expiresAt:plan.expiresAt}),...(withheld&&{withheld}),drift,entries:ranked.map(({source,protocol,kind,name,match,helpful,usefulness,reasons},i)=>({
        index:i+1,source,protocol,kind,name,match,reasons,helpful,usefulness
      }))}
    }catch(error){
      const limited=rateLimited(error)&&scope===epoch&&!signal.aborted
      if(scope===epoch&&(budget.invalidated||accessLost||!background||!cancel?.aborted)){clear();lastFailure=scope}
      if(accessLost)throw accessLost
      if(limited)throw error
      return fail()
    }
    finally{busy=false;controller=undefined}
  }
  async function observe(expected:string,cancel?:AbortSignal){
    if(!version||version!==expected)throw Error('Select the latest discovery results.')
    if(busy)throw Error('A local MCP discovery is already running.')
    const request=run(undefined,undefined,undefined,undefined,cancel,true)
    observation=request
    try{return await request}finally{if(observation===request)observation=undefined}
  }
  // Studio drives this only for the active task. Browser polling belongs to
  // the visible dialog, so a closed tab cannot leave a server-side poller.
  function watch(notify:(result:DiscoveryResult|null,pause?:string)=>void){
    if(!approved||!version)throw Error('Discover the current capabilities first.')
    unwatch()
    const generation=watchEpoch,scope=epoch
    function schedule(){
      watchTimer=setTimeout(async()=>{
        if(generation!==watchEpoch)return
        if(!busy){
          const current=new AbortController()
          watchCancel=current
          try{
            const result=await observe(version,current.signal)
            if(generation===watchEpoch)notify(result)
          }catch(error){
            // run clears the session on failure. Never revive it or display
            // old metadata after the user changed tasks or stopped watching.
            if(lastFailure===scope&&watchEpoch===generation+1&&!approved){
              if(error instanceof Error&&rateLimited(error))notify(null,error.message)
              else notify(null)
            }
            return
          }finally{if(watchCancel===current)watchCancel=undefined}
        }
        if(generation===watchEpoch)schedule()
      },30000).unref()
    }
    schedule()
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
    observe,watch,unwatch,clear
  }
}
