import {randomBytes} from 'node:crypto'
import {createServer, request} from 'node:http'
import {once} from 'node:events'
import {createMcpHandler, Server, type Tool} from '@modelcontextprotocol/server'
import {type Entry, type Seed, type Source} from './seeds.ts'

export type Fault = 'cursorLoop'|'badSchema'|'deny'|'expired'|'incomplete'|'duplicate'
export type Service = {
  names:()=>string[]
  schema:Tool['inputSchema']
  read:(name:string, input:Entry)=>unknown
}
const maxBytes=256*1024
const forbidden=()=>new Response(null,{status:403})

/** Each run owns one short-lived endpoint. Only the returned client can address it.
 * No proxy resolution, arbitrary origins, external token or executable is involved. */
export async function listen(handler:(request:Request)=>Promise<Response>){
  const authorization='Bearer '+randomBytes(32).toString('hex')
  const server=createServer({maxHeaderSize:8192},async(req,res)=>{
    const deny=()=>{res.writeHead(403,{connection:'close'});res.end()}
    if(req.headers.host!==host || req.headers.authorization!==authorization ||
       req.headers.origin || !['/mcp','/direct'].includes(req.url??'') || req.method!=='POST')return deny()
    try {
      let size=0
      const chunks:Buffer[]=[]
      for await(const chunk of req){
        size+=chunk.length
        if(size>maxBytes)return deny()
        chunks.push(chunk)
      }
      const headers=new Headers()
      for(const [key,value] of Object.entries(req.headers)){
        if(typeof value==='string' && key!=='authorization')headers.set(key,value)
      }
      const reply=await handler(new Request(base+req.url,{method:'POST',headers,body:Buffer.concat(chunks)}))
      const parts:Buffer[]=[]
      let length=0
      const reader=reply.body?.getReader()
      while(reader){
        const {value,done}=await reader.read()
        if(done)break
        length+=value.byteLength
        if(length>maxBytes){
          res.writeHead(413,{connection:'close'});res.end()
          void reader.cancel().catch(()=>{})
          return
        }
        parts.push(Buffer.from(value))
      }
      const data=Buffer.concat(parts,length)
      res.writeHead(reply.status,Object.fromEntries(reply.headers))
      res.end(data)
    } catch {deny()}
  })
  let host='', base=''
  server.setTimeout(4500,socket=>socket.destroy())
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const address=server.address()
  if(!address||typeof address==='string')throw new Error('FIXTURE_OFFLINE')
  host='127.0.0.1:'+address.port
  base='http://'+host
  const localFetch=async(url:string|URL|Request, init?:RequestInit):Promise<Response>=>{
    const input=new Request(url, init)
    if(![base+'/mcp',base+'/direct'].includes(input.url))throw new Error('ACCESS_DENIED')
    // A legacy SDK may probe for a standalone event stream. This fixture never offers one.
    if(input.method!=='POST')return new Response(null,{status:405})
    const body=Buffer.from(await input.arrayBuffer())
    if(body.length>maxBytes)throw new Error('RESULT_TOO_LARGE')
    return new Promise((resolve,reject)=>{
      const q=request({hostname:'127.0.0.1',port:address.port,path:new URL(input.url).pathname,
        method:'POST',agent:false,signal:input.signal,timeout:4000,
        headers:{...Object.fromEntries(input.headers),authorization,'Content-Length':body.length}},r=>{
        if(r.statusCode===413){r.resume();reject(new Error('RESULT_TOO_LARGE'));return}
        const bytes:Buffer[]=[]
        let length=0
        r.on('data',chunk=>{
          length+=chunk.length
          if(length>maxBytes)r.destroy(new Error('RESULT_TOO_LARGE'))
          else bytes.push(chunk)
        })
        r.on('error',reject)
        r.on('end',()=>resolve(new Response(length?Buffer.concat(bytes):null,
          {status:r.statusCode,headers:r.headers as Record<string,string>})))
      })
      q.on('timeout',()=>q.destroy(new Error('SOURCE_TIMEOUT')))
      q.on('error',reject)
      q.end(body)
    })
  }
  return {url:new URL(base+'/mcp'),localFetch,close:async()=>{
    const done=once(server,'close')
    server.close()
    server.closeAllConnections()
    await done
  }}
}

// Deliberately implement the raw MCP operations for pagination and malformed-provider tests.
export function mcpService(service:Service,fault?:Fault){
  const handler=createMcpHandler(()=>{
    const server=new Server({name:'rig-fixture',version:'1.0.0'},{capabilities:{tools:{},resources:{},prompts:{}}})
    server.setRequestHandler('resources/list',()=>({resources:[]}))
    server.setRequestHandler('resources/templates/list',()=>({resourceTemplates:[]}))
    server.setRequestHandler('prompts/list',()=>({prompts:[]}))
    server.setRequestHandler('tools/list',({params})=>{
      const names=service.names(), index=params?.cursor===undefined?0:params.cursor===''?1:Number(params.cursor)
      if(!Number.isSafeInteger(index)||index<0||index>names.length)throw new Error('INVALID_CURSOR')
      const nextCursor=fault==='cursorLoop'?'':index+1<names.length?index===0?'':String(index+1):undefined
      return {tools:names.slice(index,index+1).map(name=>({name,inputSchema:fault==='badSchema'?
        {type:'object' as const,additionalProperties:true}:service.schema})),nextCursor}
    })
    server.setRequestHandler('tools/call',({params})=>{
      const {name,arguments:args}=params
      if(!service.names().includes(name)||!args||fault==='deny')return {isError:true,content:[{type:'text',text:'unavailable'}]}
      return {content:[{type:'text',text:JSON.stringify(service.read(name,args))}]}
    })
    return server
  },{maxRequestBodySize:maxBytes})
  return (req:Request)=>handler.fetch(req)
}

export const readSchema:Tool['inputSchema']={type:'object',properties:{
  project:{type:'string'},asOf:{type:'string'}},required:['project','asOf'],additionalProperties:false}

export function providers(state:Seed, fault?:Fault) {
  const revision=state.generation
  const sources=state.allowed()
  const activity:string[]=[]
  function read(source:Source,project:string,asOf:string){
    if(state.generation!==revision||state.project!==project||state.asOf!==asOf||
       !sources.includes(source)||!state.allowed().includes(source))throw new Error('ACCESS_DENIED')
    activity.push(source)
    const rows=state.read(source)
    if(fault==='duplicate' && rows.length)rows.push(rows[0]!)
    return rows
  }
  const mcp=mcpService({
    names:()=>state.generation===revision?sources.map(s=>'read_'+s):[],
    schema:readSchema,
    read:(name,args)=>{
      if(Object.keys(args).sort().join(',')!=='asOf,project')throw new Error('UNSUPPORTED')
      const source=name.slice(5) as Source
      return {source,org:state.org,project:state.project,asOf:state.asOf,
        generation:fault==='expired'?0:revision,complete:fault!=='incomplete',rows:read(source,args.project,args.asOf)}
    }
  },fault)
  async function handle(input:Request){
    if(new URL(input.url).pathname==='/mcp')return mcp(input)
    const q=await input.json() as Entry
    if(state.generation!==revision)return forbidden()
    if(q.action==='catalog'){
      const offset=q.page===undefined?0:q.page
      if(!Number.isInteger(offset)||offset<0||offset>sources.length)return forbidden()
      return Response.json({reads:sources.slice(offset,offset+2),schema:fault==='badSchema'?2:1,
        more:fault==='cursorLoop'?0:offset+2<sources.length?offset+2:null})
    }
    if(q.action!=='fetch'||fault==='deny'||Object.keys(q).sort().join(',')!=='action,atMillis,scope,service')return forbidden()
    // This provider uses millisecond dates and a different object layout.
    const rows=read(q.service,q.scope,new Date(q.atMillis).toISOString().replace('.000Z','Z'))
    return Response.json({service:q.service,tenant:state.org,scope:q.scope,atMillis:q.atMillis,
      epoch:fault==='expired'?0:revision,done:fault!=='incomplete',
      items:rows.map(row=>({key:row.id,type:row.kind,scope:row.project,etag:row.revision,payload:row.value}))})
  }
  return {handle,activity}
}
