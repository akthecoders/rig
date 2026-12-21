// Controlled loopback transport. A local operator owns the server object,
// databases and access callbacks. A port, URL or serialized object cannot
// establish a pairing. No Git credential is accepted or forwarded.
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {createServer,request} from 'node:http';
import {decodeIntegerRecord} from '../contracts.ts';
import {hex,requireForge} from './basis.ts';
import {durable,type History,type Offer,type Publication} from './protocol.ts';
import {forgeService,type ForgeConfig} from './service.ts';
import type {ForgeSource} from './basis.ts';

const host='127.0.0.1',limit=65536,base='/rig/v1/forge/';
export type ForgeServer=Readonly<{providerId:string;port:number;expiresAt:number}>;
type Connection={token:string;stop:AbortController;databases:string[];guards:Map<string,()=>boolean>};
const paired=new WeakMap<ForgeServer,Connection>();
function decode(bytes:Buffer){
  return decodeIntegerRecord(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
}
function unique(headers:string[]){
  const names=headers.filter((_,i)=>i%2===0).map(s=>s.toLowerCase());
  requireForge(names.length===new Set(names).size);
}
export async function startForge(config:ForgeConfig){
  const {expiresAt,authorized}=config;
  const pair:Connection={token:randomBytes(32).toString('hex'),stop:new AbortController(),
    databases:[durable(config.db),durable(config.ledger)],guards:new Map()};
  const service=forgeService({...config,authorized(kind,key){
    return !pair.stop.signal.aborted&&authorized(kind,key)===true&&
      (kind!=='submit'||!!key&&pair.guards.get(key)?.()===true);
  }});
  const server=createServer({maxHeaderSize:4096,requestTimeout:5000,headersTimeout:4000},async(req,res)=>{
    res.on('error',()=>res.destroy());
    try{
      unique(req.rawHeaders);
      const h=req.headers,secret=h['x-rig-forge'];
      requireForge(req.socket.remoteAddress===host&&h.host===host+':'+req.socket.localPort&&
        !pair.stop.signal.aborted&&typeof secret==='string'&&hex(secret)&&
        timingSafeEqual(Buffer.from(secret),Buffer.from(pair.token))&&
        Object.keys(h).every(k=>['host','content-length','content-type','connection','accept','x-rig-forge'].includes(k)));
      let result;
      if(req.method==='GET'&&h['content-length']===undefined){
        if(req.url===base+'refs')result=service.refs();
        else{
          const op=req.url?.slice((base+'history/').length);
          requireForge(hex(op)&&req.url===base+'history/'+op);
          result=service.history(op);
        }
      }else{
        const length=Number(h['content-length']);
        requireForge(req.method==='POST'&&req.url===base+'pulls'&&h['content-type']==='application/json'&&
          Number.isSafeInteger(length)&&length>0&&length<=limit&&String(length)===h['content-length']);
        const chunks:Buffer[]=[];
        let count=0;
        for await(const chunk of req){
          requireForge((count+=chunk.length)<=length);
          chunks.push(chunk);
        }
        requireForge(req.complete&&!req.rawTrailers.length&&count===length&&!pair.stop.signal.aborted);
        result=service.submit(decode(Buffer.concat(chunks)) as Publication);
      }
      const bytes=Buffer.from(JSON.stringify(result));
      requireForge(bytes.length<=limit);
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store','Content-Length':bytes.length,
        Connection:'close'}).end(bytes);
    }catch{res.writeHead(409,{'Content-Length':0,Connection:'close'}).end()}
  });
  server.maxHeadersCount=0;
  server.maxConnections=8;
  server.on('checkContinue',(_req,res)=>res.destroy());
  server.on('clientError',(_err,socket)=>socket.destroy());
  server.on('upgrade',(_req,socket)=>socket.destroy());
  server.on('connect',(_req,socket)=>socket.destroy());
  await new Promise<void>((resolve,reject)=>{
    server.once('error',reject);
    server.listen(0,host,()=>{server.removeListener('error',reject);resolve()});
  });
  const address=server.address();
  requireForge(address&&typeof address!=='string'&&address.address===host);
  const handle:ForgeServer=Object.freeze({providerId:service.providerId,port:address.port,expiresAt});
  paired.set(handle,pair);
  const timer=setTimeout(close,Math.max(1,expiresAt-Date.now())).unref();
  let closing:Promise<void>|undefined;
  function close(){
    if(closing)return closing;
    clearTimeout(timer);
    paired.delete(handle);
    pair.stop.abort();
    pair.token='';
    pair.guards.clear();
    closing=new Promise<void>(resolve=>{
      server.close(()=>resolve());
      server.closeAllConnections();
    });
    return closing;
  }
  server.on('error',close);
  return {server:handle,close};
}

export function loopback(server:ForgeServer,local:string){
  const pair=paired.get(server);
  requireForge(pair&&!pair.databases.includes(local));
  async function send(path:string,signal?:AbortSignal,post?:Publication){
    const abort=AbortSignal.any([pair!.stop.signal,AbortSignal.timeout(5000),...(signal?[signal]:[])]);
    abort.throwIfAborted();
    requireForge(paired.get(server)===pair&&Date.now()<server.expiresAt);
    const bytes=post?Buffer.from(JSON.stringify(post)):undefined;
    requireForge(!bytes||bytes.length<=limit);
    return new Promise<Buffer>((resolve,reject)=>{
      const req=request({host,port:server.port,agent:false,method:post?'POST':'GET',path:base+path,signal:abort,
        maxHeaderSize:4096,headers:{'x-rig-forge':pair!.token,Accept:'application/json',
          ...(bytes&&{'Content-Type':'application/json','Content-Length':bytes.length})}},res=>{
        const refuse=()=>{res.destroy();reject(Error('Forge readback unavailable.'))};
        res.on('error',refuse);
        res.on('aborted',refuse);
        try{unique(res.rawHeaders)}catch{return refuse()}
        const h=res.headers,length=Number(h['content-length']);
        if(res.statusCode!==200||h.location||h['content-encoding']||h['transfer-encoding']||h.trailer||
          h['content-type']!=='application/json'||!Number.isSafeInteger(length)||length<1||length>limit)return refuse();
        let count=0;
        const chunks:Buffer[]=[];
        res.on('data',(chunk:Buffer)=>{
          if((count+=chunk.length)>length)return refuse();
          chunks.push(chunk);
        });
        res.on('end',()=>{
          if(!res.complete||res.rawTrailers.length||length!==count||abort.aborted)return refuse();
          resolve(Buffer.concat(chunks));
        });
      });
      req.maxHeadersCount=0;
      req.on('error',reject);
      req.on('information',()=>req.destroy(Error('Unexpected response.')));
      req.on('upgrade',(_res,socket)=>{socket.destroy();reject(Error('Unexpected response.'))});
      req.end(bytes);
    });
  }
  return {
    async read(signal?:AbortSignal){return decode(await send('refs',signal)) as Offer&{source:ForgeSource}},
    async history(key:string,signal?:AbortSignal){
      requireForge(hex(key));
      return decode(await send('history/'+key,signal)) as History;
    },
    async submit(row:Publication,current:()=>boolean,signal?:AbortSignal){
      const key=row.operationKey;
      requireForge(hex(key)&&!pair.guards.has(key)&&current());
      pair.guards.set(key,()=>!signal?.aborted&&current());
      try{return decode(await send('pulls',signal,row)) as History}
      finally{pair.guards.delete(key)}
    }
  };
}
