import {request} from 'node:http';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {decodeIntegerRecord,digest,isRecord,only,type Data} from '../contracts.ts';
import {deny,GatewayRateLimit} from './service.ts';
import {toolRequest} from './wire.ts';

type Route={port:number;catalog:string;protocol:'current'|'legacy';server:{name:string;version:string}};
type Method='server/discover'|'initialize'|'notifications/initialized'|'resources/list'|'tools/list'|'resources/read'|'tools/call';
type BridgeRequest={method:'resources/list'|'tools/list';params:{cursor?:string}}|
  {method:'resources/read';params:{uri:string}}|{method:'tools/call';params:ReturnType<typeof toolRequest>};
export type Ask=(input:BridgeRequest)=>Promise<Data>;
type Session={signal:AbortSignal;check:()=>void;authorize:()=>string;limit:(error:GatewayRateLimit)=>void;revoke:()=>void};
const versions={legacy:'2025-11-25',current:'2026-07-28'};
const json=/^application\/json(?:\s*;\s*charset=utf-8)?$/i;
const sse=/^text\/event-stream(?:\s*;\s*charset=utf-8)?$/i;
const utf8=(data:Buffer)=>new TextDecoder('utf8',{fatal:true}).decode(data);
// The SDK's legacy stateless handler returns a finite SSE envelope even
// when JSON mode is enabled. Unframe exactly one complete message after
// HTTP close. Never open a stream or let the SDK skip an extra event.
function singleMessage(body:string){
  const normalized=body.replace(/\r\n?/g,'\n');
  if(!normalized.endsWith('\n\n'))deny();
  const lines=normalized.slice(0,-2).split('\n');
  if(lines[0]==='event: message'||lines[0]==='event:message')lines.shift();
  if(!lines.length||lines.length>1024||lines.some(line=>!line.startsWith('data:')))deny();
  return lines.map(line=>line.slice(line[5]===' '?6:5)).join('\n');
}
function retry(values?:string[]){
  const value=values?.length===1?values[0]:'';
  if(/^\d+$/.test(value))return Math.min(86400,Math.max(1,Number(value)));
  const at=Date.parse(value);
  return value.length===29&&Number.isFinite(at)&&new Date(at).toUTCString()===value?
    Math.min(86400,Math.max(1,Math.ceil((at-Date.now())/1000))):60;
}

// A private per-user proxy owns provider authentication. Only this POST
// transport sees its short-lived loopback bearer. No general fetch, cookies,
// redirect following, stream reconnects, authorization negotiation or DELETE.
function post(route:Route,session:Session,message:Data,body:Buffer,input:Request){
  const {port,protocol}=route;
  const signal=AbortSignal.any([session.signal,input.signal]);
  const headers:Record<string,string>={'content-length':String(body.length),'content-type':'application/json',
    accept:'application/json, text/event-stream','cache-control':'no-cache, no-store',connection:'close'};
  for(const name of ['mcp-method','mcp-name','mcp-protocol-version','mcp-session-id']){
    const value=input.headers.get(name);
    if(value)headers[name]=value;
  }
  return new Promise<{response:Response;result?:Data;sessionId?:string;bytes:number}>((resolve,reject)=>{
    session.check();
    const req=request({hostname:'127.0.0.1',port,path:'/mcp',agent:false,method:'POST',maxHeaderSize:8192,headers,signal},res=>{
      const fail=()=>{res.destroy();reject(Error())};
      res.on('error',fail);
      res.on('aborted',fail);
      const fields=res.headersDistinct;
      const stamp=fields['rig-mcp-catalog'];
      if(res.statusCode===401||res.statusCode===403||(!stamp?res.statusCode!==429:stamp.length!==1||stamp[0]!==route.catalog)){
        session.revoke();return fail();
      }
      if(res.statusCode===429){
        const error=new GatewayRateLimit(retry(fields['retry-after']));
        session.limit(error);
        reject(error);res.destroy();return;
      }
      const notice=message.method==='notifications/initialized';
      const sessionId=res.headers['mcp-session-id'];
      const type=res.headers['content-type']??'';
      const framed=protocol==='legacy'&&sse.test(type);
      if(!res.statusCode||!(notice?[200,202,204]:[200]).includes(res.statusCode)||
        !notice&&!json.test(type)&&!framed||
        Object.values(fields).some(values=>values?.length!==1)||
        ['location','set-cookie','content-encoding','content-range','trailer','upgrade','www-authenticate'].some(key=>fields[key])||
        notice&&fields['content-length']&&res.headers['content-length']!=='0'||
        fields['mcp-protocol-version']&&res.headers['mcp-protocol-version']!==versions[protocol]||
        sessionId!==undefined&&(protocol!=='legacy'||typeof sessionId!=='string'||!/^[!-~]{1,256}$/.test(sessionId)||
           message.method!=='initialize'&&sessionId!==headers['mcp-session-id']))return fail();
      const chunks:Buffer[]=[];
      let bytes=0;
      res.on('data',(part:Buffer)=>{
        if((bytes+=part.length)>256*1024||notice&&bytes)return fail();
        chunks.push(part);
      });
      res.on('end',()=>{
        try{
          session.check();
          if(!res.complete||res.rawTrailers.length||signal.aborted)deny();
          if(notice)return resolve({response:new Response(null,{status:204}),bytes});
          const body=utf8(Buffer.concat(chunks)),data=framed?singleMessage(body):body;
          const reply=decodeIntegerRecord(data);
          only(reply,'jsonrpc id result');
          if(reply.jsonrpc!=='2.0'||reply.id!==message.id||!isRecord(reply.result))deny();
          const metadata:Record<string,string>={'content-type':'application/json'};
          if(sessionId)metadata['mcp-session-id']=sessionId;
          resolve({response:new Response(data,{headers:metadata}),result:reply.result,sessionId,bytes});
        }catch{fail()}
      });
    });
    req.maxHeadersCount=0;
    req.on('error',reject);
    req.once('information',()=>{req.destroy();reject(Error())});
    req.once('upgrade',(_res,socket)=>{socket.destroy();reject(Error())});
    req.once('socket',socket=>{
      function send(){
        try{
          signal.throwIfAborted();session.check();
          if(req.destroyed||socket.remoteAddress!=='127.0.0.1'||socket.remotePort!==port)deny();
          req.setHeader('authorization',session.authorize());
          req.end(body);
        }catch(error){req.destroy();reject(error)}
      }
      if(socket.connecting)socket.once('connect',send);else send();
    });
  });
}

// Retain the original result until the SDK has independently validated it.
// Compare descriptor pins against wire objects, before SDK normalization.
export async function withBridge<T>(route:Route,session:Session,
  use:(request:Ask,capabilities:Data)=>Promise<T>){
  const {protocol,server,port}=route,version=versions[protocol];
  const url=new URL('http://127.0.0.1:'+port+'/mcp');
  const client=new Client({name:'rig-read-gateway',version:'1.0.0'},
    {versionNegotiation:{mode:protocol==='legacy'?'legacy':{pin:version}}});
  const queue:{method:Method;params?:Data}[]=protocol==='legacy'?
    [{method:'initialize'},{method:'notifications/initialized'}]:[{method:'server/discover'}];
  let total=0,sessionId:string|undefined,result:Data|undefined,failed=false;
  const transport=new StreamableHTTPClientTransport(url,{fetch:async(target,init)=>{
    try{
      session.check();
      const input=new Request(target,init),expected=queue.shift();
      if(failed||input.url!==url.href||input.method!=='POST'||!expected||
        input.headers.get('mcp-session-id')!==(sessionId??null))deny();
      const body=Buffer.from(await input.arrayBuffer());
      if(body.length>16384)deny();
      const message=decodeIntegerRecord(utf8(body));
      only(message,'jsonrpc method id params');
      const {method,id}=message;
      if(message.jsonrpc!=='2.0'||method!==expected.method||
        (method==='notifications/initialized'?id!==undefined:typeof id!=='string'&&!Number.isSafeInteger(id))||
        message.params!==undefined&&!isRecord(message.params))deny();
      const {_meta,...params}=message.params??{};
      if(expected.params&&digest(expected.params)!==digest(params)||
        method==='initialize'&&params.protocolVersion!==version)deny();
      const reply=await post(route,session,message,body,input);
      session.check();
      if((total+=reply.bytes)>1024*1024)deny();
      if(method==='initialize')sessionId=reply.sessionId;
      if(reply.result){
        const raw=reply.result;
        if(raw._meta!==undefined)only(raw._meta,'io.modelcontextprotocol/serverInfo');
        if(method==='server/discover')only(raw,'_meta resultType supportedVersions capabilities instructions ttlMs cacheScope');
        if(method==='initialize')only(raw,'_meta resultType protocolVersion capabilities instructions serverInfo');
        const info=raw._meta?.['io.modelcontextprotocol/serverInfo'];
        if(raw.resultType!==undefined&&raw.resultType!=='complete'||
          info!==undefined&&(info?.name!==server.name||info?.version!==server.version)||
          method==='initialize'&&(raw.protocolVersion!==version||raw.serverInfo?.name!==server.name||
            raw.serverInfo?.version!==server.version))deny();
        if(method!=='initialize'&&method!=='server/discover')result=raw;
      }
      return reply.response;
    }catch(error){failed=true;throw error}
  }});
  const options={signal:session.signal,timeout:3000};
  try{
    await client.connect(transport,options);
    session.check();
    const peer=client.getServerVersion(),caps=client.getServerCapabilities();
    if(failed||queue.length||client.getNegotiatedProtocolVersion()!==version||
      peer?.name!==server.name||peer.version!==server.version||!caps)deny();
    return await use(async input=>{
      session.check();
      if(failed||queue.length)deny();
      queue.push(input);
      result=undefined;
      await client.request(input,options);
      session.check();
      if(failed||queue.length||!result)deny();
      return result;
    },caps);
  }finally{await client.close()}
}
