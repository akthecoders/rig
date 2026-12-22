import {randomUUID,timingSafeEqual} from 'node:crypto';
import {once} from 'node:events';
import {createServer,type IncomingMessage} from 'node:http';
import {createMcpHandler,Server} from '@modelcontextprotocol/server';
import {decodeIntegerRecord,digest,isRecord,only} from '../contracts.ts';
import {catalog,contextSchema,deny,GatewayConflict,GatewayRateLimit,parse,type GatewayContext,type GatewayService} from './service.ts';
import {hex,lifetime,readTool,textHash,toolRequest,toolResult} from './wire.ts';
import {bridgeContinuation} from './bridge.ts';
export {demoService,GatewayRateLimit,type GatewayContext,type GatewayService,type GatewayCall,type GatewayRead,
  type GatewayListing,type GatewayReading} from './service.ts';
export {bridgePins,bridgeService} from './bridge.ts';

type Options={port?:number;bearer:string;context:()=>GatewayContext|undefined;service:GatewayService;
  pageSize?:number;requestsPerMinute?:number};
type Session={context:GatewayContext;instance:string;key:Buffer;start:number;until:number;end:AbortController;
  records:Map<string,{revision:string;stamp:string;disputed?:boolean}>;
  timer?:NodeJS.Timeout;state:'paired'|'expired'|'revoked';latest?:{revision:string;basis:string;count:number};conflict?:string};
const maxBytes=16384;
const methods=new Set(['initialize','notifications/initialized','server/discover','tools/list','resources/list',
  'resources/templates/list','resources/read','tools/call']);
const bounded=(n:number,min:number,max:number)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const secret=(value:string)=>Buffer.from(textHash(value),'hex');

// Preflight the original bytes. The SDK may otherwise strip additional
// parameters before the handler sees them. No metadata is forwarded.
async function message(req:IncomingMessage){
  const size=Number(req.headers['content-length']);
  if(!bounded(size,1,maxBytes)||req.headers['transfer-encoding']||req.headers['content-encoding'])deny();
  const chunks:Buffer[]=[];
  let length=0;
  for await(const chunk of req){
    if((length+=chunk.length)>size)deny();
    chunks.push(Buffer.from(chunk));
  }
  if(!req.complete||length!==size||req.rawTrailers.length)deny();
  const bytes=Buffer.concat(chunks);
  const body=decodeIntegerRecord(new TextDecoder('utf8',{fatal:true}).decode(bytes));
  only(body,'id jsonrpc method params');
  if(body.jsonrpc!=='2.0'||!methods.has(body.method)||body.params!==undefined&&!isRecord(body.params))deny();
  if(body.method==='tools/call'){
    const {_meta,...params}=body.params??{};
    const handle=params.arguments?.handle;
    if(typeof handle!=='string'||!hex.test(handle)||digest(params)!==digest(toolRequest(handle)))deny();
  }else if(body.method==='resources/read'){
    only(body.params,'_meta uri');
    if(typeof body.params.uri!=='string')deny();
  }else if(body.method.endsWith('/list'))only(body.params??{},'_meta cursor');
  return {bytes,method:body.method as string,cursor:body.params?.cursor as unknown};
}

// One short-lived, issuer-selected session per endpoint. The issuer is a
// trusted local callback. Neither a client header nor a tool argument can
// choose an account, a project, an upstream endpoint or a new credential.
export async function startGateway(options:Options){
  const {context,service,port=0,pageSize=12,requestsPerMinute=180}=options;
  if(port!==0&&!bounded(port,1024,65535)||!bounded(pageSize,4,40)||!bounded(requestsPerMinute,1,600))deny();
  let url='',host='',closed=false;
  let session!:Session; // rotate() initializes the session before listen().
  const issued=new Set<string>();
  function stop(current:Session,state:'expired'|'revoked'){
    if(current.state!=='paired')return;
    current.state=state;
    clearTimeout(current.timer);
    current.key.fill(0);
    current.end.abort();
  }
  function rotate(bearer:string){
    if(closed||typeof bearer!=='string'||!hex.test(bearer)||issued.size>=64||issued.has(textHash(bearer)))deny();
    const actor=parse(contextSchema,context()),start=Date.now(),remaining=actor.expiresAt-start;
    if(!bounded(remaining,1,lifetime))deny();
    if(session)stop(session,'revoked');
    issued.add(textHash(bearer));
    const current:Session={context:actor,instance:randomUUID(),key:secret(bearer),start,
      until:performance.now()+remaining,end:new AbortController(),state:'paired',records:new Map()};
    current.timer=setTimeout(()=>stop(current,'expired'),remaining).unref();
    session=current;
  }
  function active(current:Session){
    if(closed||current!==session||current.state!=='paired')return false;
    const now=Date.now();
    if(now<current.start||now>=current.context.expiresAt||performance.now()>=current.until)stop(current,'expired');
    else try{
      if(digest(parse(contextSchema,context()))!==digest(current.context))stop(current,'revoked');
    }catch{stop(current,'revoked')}
    if(Date.now()<current.start||Date.now()>=current.context.expiresAt||performance.now()>=current.until)stop(current,'expired');
    return current.state==='paired'&&session===current;
  }
  rotate(options.bearer);
  let pausedUntil=0;
  const visits:number[]=[];
  function rate(){
    const now=performance.now();
    while(visits.length&&visits[0]<=now-60000)visits.shift();
    if(visits.length>=requestsPerMinute)pausedUntil=Math.max(pausedUntil,visits[0]+60000);
    // Only a new upstream limit can extend a pause. Reapplying the rounded
    // Retry-After of an early local attempt would move the deadline forward
    // each time another client checked the same catalog.
    if(pausedUntil>now)return Math.ceil((pausedUntil-now)/1000);
    visits.push(now);
    return 0;
  }
  const server=createServer({maxHeaderSize:8192,requestTimeout:4000,headersTimeout:4000},async(req,res)=>{
    function refuse(code=403,seconds?:number){
      if(res.destroyed||res.headersSent)return;
      res.writeHead(code,{connection:'close','cache-control':'no-store',...(seconds&&{'retry-after':String(seconds)})});
      res.end();
    }
    const current=session;
    const abort=new AbortController();
    res.once('close',()=>abort.abort());
    const until=performance.now()+3200,signal=AbortSignal.any([abort.signal,current.end.signal,AbortSignal.timeout(3200)]);
    signal.addEventListener('abort',()=>refuse(),{once:true});
    function check(){
      signal.throwIfAborted();
      if(!active(current)||performance.now()>=until||signal.aborted)deny();
    }
    async function load(continuation=false){
      check();
      const next=await catalog(continuation?bridgeContinuation(service):service,current.context,current.instance,signal);
      check();
      const {latest,conflict}=current;
      if(conflict&&BigInt(next.revision)<=BigInt(conflict)||latest&&BigInt(next.revision)<BigInt(latest.revision))deny();
      let disputed=latest&&next.revision===latest.revision&&latest.basis!==next.basis;
      for(const entry of next.entries){
        const prior=current.records.get(entry.id);
        if(!prior)continue;
        if(BigInt(entry.revision)<BigInt(prior.revision))disputed=true;
        if(entry.revision===prior.revision&&(entry.stamp!==prior.stamp||prior.disputed)){
          prior.disputed=true;
          disputed=true;
        }
      }
      if(disputed){current.conflict=next.revision;deny()}
      // Retain item pins across withdrawals as well as page boundaries.
      // A session with excessive churn requires a fresh explicit pairing.
      if(current.records.size+next.entries.filter(e=>!current.records.has(e.id)).length>4096){
        stop(current,'revoked');deny();
      }
      for(const {id,revision,stamp} of next.entries)current.records.set(id,{revision,stamp});
      current.latest={revision:next.revision,basis:next.basis,count:next.entries.length};
      return next;
    }
    try{
      const headers=req.headersDistinct;
      if(!host||req.headers.host!==host||req.url!=='/mcp'||req.method!=='POST'||req.socket.remoteAddress!=='127.0.0.1'||
         headers.origin||headers.cookie||headers.expect||headers.upgrade||headers.trailer||headers['proxy-authorization']||
         Object.values(headers).some(values=>values?.length!==1)||
         !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type']??''))deny();
      const bearer=req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
      if(!bearer||!timingSafeEqual(current.key,secret(bearer)))return refuse(401);
      check();
      const retryAfter=rate();
      if(retryAfter)return refuse(429,retryAfter);
      const {bytes,method,cursor:requested}=await message(req);
      // Never walk the complete upstream catalog for each page of an
      // already pinned traversal. The opaque cursor below is bound to
      // this session, full listing and page size. No read may use this
      // shortcut, even if a client supplies an unexpected cursor.
      const pagePin=(basis:string,offset:number)=>digest(['rig.mcp.page.v1',basis,pageSize,offset]);
      const last=current.latest;
      let continuation=!!last&&['initialize','notifications/initialized','server/discover','resources/templates/list'].includes(method);
      if(last&&method==='resources/list'&&typeof requested==='string'&&hex.test(requested)){
        // Rewalk at both edges, so even a descriptor change without a
        // corresponding stamp change prevents a completed listing.
        for(let i=pageSize;i+pageSize<last.count;i+=pageSize){
          if(pagePin(last.basis,i)===requested){continuation=true;break}
        }
      }
      const first=await load(continuation),{entries,basis}=first;
      const cursor=(offset:number)=>pagePin(basis,offset);
      let failed=false,limited:GatewayRateLimit|undefined,consumed=false;
      async function read(kind:'resource'|'tool',key:string){
        try{
          if(consumed)deny();
          consumed=true;
          const found=entries.find(row=>row.kind===kind&&(kind==='resource'?row.resource.uri:row.handle)===key);
          if(!found||current.latest?.basis!==basis||current.conflict&&BigInt(first.revision)<=BigInt(current.conflict))deny();
          check();
          let text:string;
          try{text=await found.read()}
          catch(error){
            const prior=current.records.get(found.id);
            if(error instanceof GatewayConflict&&prior?.revision===found.revision){
              prior.disputed=true;
              current.conflict=current.latest.revision;
            }
            throw error;
          }
          if((await load()).basis!==basis)deny();
          return {uri:found.resource.uri,mimeType:'text/plain',text};
        }catch(error){
          failed=true;
          if(error instanceof GatewayRateLimit)limited=error;
          return deny();
        }
      }
      const handler=createMcpHandler(()=>{
        const api=new Server({name:'rig-controlled-gateway',version:'1.0.0'},
          {capabilities:{tools:{},resources:{}}});
        api.setRequestHandler('tools/list',({params})=>{
          if(params?.cursor!==undefined)deny();
          return {tools:first.tools?[readTool]:[]};
        });
        api.setRequestHandler('resources/templates/list',({params})=>{
          if(params?.cursor!==undefined)deny();
          return {resourceTemplates:[]};
        });
        api.setRequestHandler('resources/list',({params})=>{
          let offset=0;
          if(params?.cursor!==undefined){
            offset=pageSize;
            while(offset<entries.length&&cursor(offset)!==params.cursor)offset+=pageSize;
            if(offset>=entries.length)deny();
          }
          const end=offset+pageSize;
          return {resources:entries.slice(offset,end).map(entry=>entry.resource),
            ...(end<entries.length&&{nextCursor:cursor(end)})};
        });
        api.setRequestHandler('resources/read',async({params})=>({contents:[await read('resource',params.uri)]}));
        api.setRequestHandler('tools/call',async({params})=>{
          const handle=params.arguments?.handle;
          if(params.name!==readTool.name||typeof handle!=='string'||!hex.test(handle))deny();
          return toolResult(handle,(await read('tool',handle)).text);
        });
        return api;
      },{responseMode:'json',maxRequestBodySize:maxBytes,logger:{}});
      const forwarded=new Headers();
      for(const key of ['accept','content-type','mcp-protocol-version','mcp-method','mcp-name']){
        const value=req.headers[key];
        if(typeof value==='string')forwarded.set(key,value);
      }
      const reply=await handler.fetch(new Request(url,{method:'POST',headers:forwarded,body:bytes,signal}));
      const data=Buffer.from(await reply.arrayBuffer());
      check();
      if(limited)throw limited;
      if(failed||!reply.ok||data.length>262144||current.latest?.basis!==basis||
        current.conflict&&BigInt(first.revision)<=BigInt(current.conflict))deny();
      const response:Record<string,string>={connection:'close','cache-control':'no-store','rig-mcp-catalog':basis};
      for(const key of ['content-type','mcp-protocol-version']){
        const value=reply.headers.get(key);
        if(value)response[key]=value;
      }
      res.writeHead(reply.status,response);
      res.end(data);
    }catch(error){
      if(error instanceof GatewayRateLimit&&active(current)){
        const now=performance.now();
        pausedUntil=Math.max(pausedUntil,now+error.seconds*1000);
        return refuse(429,Math.ceil((pausedUntil-now)/1000));
      }
      refuse(active(current)?409:403);
    }
  });
  server.maxHeadersCount=0;
  server.maxConnections=16;
  server.setTimeout(4500,socket=>socket.destroy());
  server.on('checkContinue',(_,res)=>res.writeHead(403,{connection:'close'}).end());
  server.listen(port,'127.0.0.1');
  try{
    await once(server,'listening');
    const address=server.address();
    if(!address||typeof address==='string'||!active(session))deny();
    host='127.0.0.1:'+address.port;
    url='http://'+host+'/mcp';
  }catch{stop(session,'revoked');server.close();deny()}
  function revoke(){stop(session,'revoked')}
  function status(){
    active(session);
    return {state:session.state,expiresAt:session.context.expiresAt};
  }
  async function close(){
    if(closed)return;
    closed=true;revoke();
    const done=once(server,'close');
    server.close();server.closeAllConnections();await done;
  }
  return {url,rotate,revoke,status,close};
}
