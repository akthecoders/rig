import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {createServer,request} from 'node:http'
import {Readable} from 'node:stream'
import {setTimeout as wait} from 'node:timers/promises'

export type Script={text:string,tool?:boolean,stall?:boolean,delay?:number}
export const modelId='rig-scripted-v1'
const path='/v1/chat/completions'
const frame=(delta:object,finish_reason:string|null=null)=>'data: '+JSON.stringify({
  id:'fixture',model:modelId,object:'chat.completion.chunk',created:1,choices:[{index:0,delta,finish_reason}]
})+'\n\n'

/** Deliberately small, one-use fixture. No configurable origin, key, tool, URL or response redirect. */
export async function openStub(prompt:string,script:Script){
  const key=randomBytes(32).toString('hex')
  let base='',host='',attempts=0,received=0,violations=0
  const server=createServer({maxHeaderSize:4096},async(req,res)=>{
    const deny=()=>{violations++;res.writeHead(403,{connection:'close'});res.end()}
    if(req.method!=='POST'||req.url!==path||req.headers.host!==host||req.headers.origin||
      req.headers.authorization!=='Bearer '+key||received>0)return deny()
    const disconnected=new AbortController()
    res.on('close',()=>disconnected.abort())
    try{
      let length=0
      const chunks:Buffer[]=[]
      for await(const chunk of req){
        length+=chunk.length
        if(length>8192)return deny()
        chunks.push(chunk)
      }
      const body=JSON.parse(Buffer.concat(chunks).toString())
      if(Object.keys(body).sort().join(',')!=='max_tokens,messages,model,stream'||
        body.model!==modelId||body.stream!==true||body.max_tokens!==512||
        JSON.stringify(body.messages)!==JSON.stringify([{role:'user',content:prompt}]))return deny()
      received++
      res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'})
      res.write(frame({role:'assistant',content:script.text.slice(0,12)}))
      if(script.stall)return // The client deadline or cancellation must close this stream.
      if(script.delay)await wait(script.delay,undefined,{signal:disconnected.signal})
      if(script.tool){
        res.write(frame({tool_calls:[{index:0,id:'f',type:'function',function:{name:'hidden',arguments:'{}'}}]}))
      }else res.write(frame({content:script.text.slice(12)}))
      res.end(frame({},script.tool?'tool_calls':'stop')+'data: [DONE]\n\n')
    }catch{if(!res.destroyed)res.destroy()}
  })
  server.setTimeout(10_100,socket=>socket.destroy())
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const bound=server.address()
  if(!bound||typeof bound==='string')throw new Error('STUB_UNAVAILABLE')
  host='127.0.0.1:'+bound.port
  base='http://'+host

  // Pin the destination in the TCP request as well as validating the SDK's request.
  // Do not reuse global dispatchers, agents, environment proxies or ambient headers.
  const fetchLocal=async(url:string|URL|Request,init?:RequestInit):Promise<Response>=>{
    const target=typeof url==='string'?url:url instanceof URL?url.href:url.url
    const body=init?.body
    attempts++
    if(target!==base+path||attempts!==1||init?.method!=='POST'||typeof body!=='string'||
       Buffer.byteLength(body)>8192||new Headers(init.headers).get('authorization')!=='Bearer '+key){
      violations++
      throw new Error('STUB_DENIED')
    }
    return new Promise((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port:bound.port,path,method:'POST',agent:false,
        signal:init.signal??undefined,timeout:10_000,headers:{
          'Content-Type':'application/json','Content-Length':Buffer.byteLength(body),authorization:'Bearer '+key
        }},r=>{
        if(r.statusCode!==200||r.headers['content-type']!=='text/event-stream'){
          r.destroy()
          reject(new Error('STUB_DENIED'))
          return
        }
        resolve(new Response(Readable.toWeb(r) as ReadableStream<Uint8Array>,{
          status:200,headers:{'Content-Type':'text/event-stream'}
        }))
      })
      req.on('timeout',()=>req.destroy(new Error('STUB_TIMEOUT')))
      req.on('error',reject)
      req.end(body)
    })
  }
  return {baseURL:base+'/v1',key,fetchLocal,
    counts:()=>({attempts,received,violations}),
    close:async()=>{
      const closed=once(server,'close')
      server.close()
      server.closeAllConnections()
      await closed
    }
  }
}
