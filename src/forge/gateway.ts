// Operator process only. This is a conditional gateway contract, never
// the GitHub Create PR endpoint. A destination must independently enforce
// the approval expiry, exact ref/patch/check conditions and durable key.
import {constants,createHash} from 'node:crypto';
import {request as http} from 'node:http';
import {request as https} from 'node:https';
import {isIPv4} from 'node:net';
import {checkServerIdentity,rootCertificates,TLSSocket,type PeerCertificate} from 'node:tls';
import {decodeIntegerRecord,digest,id,only} from '../contracts.ts';
import {isOperatorRecovery,type newWorkspace} from '../rpc.ts';
import {actor,type ProviderContext} from '../provider-relay/service.ts';
import {forgeOwner,hex,instant,requireForge,type ForgeSource} from './basis.ts';
import {forgeClient,type Inputs} from './client.ts';
import {durable,validatePublication,type History,type Offer,type Publication} from './protocol.ts';
import {verifiedInputs,type VerificationSelection} from './verified.ts';

export type ForgeGateway={providerId:string}&(
  {protocol:'http';address:'127.0.0.1';port:number}|
  {protocol:'https';address:string;serverName:string;certificateSha256:string}
);
export type GatewayRequest={
  version:1;context:ProviderContext;destination:ForgeGateway;method:'GET'|'POST';path:string;
  operationKey?:string;reviewDigest?:string;bodySha256:string;
};
export type GatewayGrant={grantId:string;requestPin:string;expiresAt:number;bearer:string};
type Options=Inputs&{destination:ForgeGateway;context:()=>ProviderContext|undefined;
  grant:(request:GatewayRequest)=>GatewayGrant|undefined};
const sha=(data:Buffer)=>createHash('sha256').update(data).digest('hex');
const root='/rig/v1/forge/';
const max=65536;

function validate(d:ForgeGateway){
  requireForge(id(d.providerId));
  if(d.protocol==='http'){
    only(d,'providerId protocol address port');
    requireForge(d.address==='127.0.0.1'&&Number.isSafeInteger(d.port)&&d.port>=1024&&d.port<=65535);
  }else{
    only(d,'providerId protocol address serverName certificateSha256');
    requireForge(d.protocol==='https'&&isIPv4(d.address)&&
      !/^(?:0|127|169\.254|22[4-9]|23\d|24\d|25[0-5])\./.test(d.address)&&
      typeof d.serverName==='string'&&d.serverName.length<=253&&
      /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d.serverName)&&
      !/(^|\.)(?:github\.com|githubusercontent\.com|github\.io)$/.test(d.serverName)&&hex(d.certificateSha256));
  }
}
function packet(destination:ForgeGateway,context:ProviderContext,path:string,post?:Publication){
  const bytes=Buffer.from(post?JSON.stringify(post):'');
  requireForge(bytes.length<=max);
  const query:GatewayRequest={version:1,destination,context,method:post?'POST':'GET',path,
    bodySha256:sha(bytes),...(post&&{operationKey:post.operationKey,reviewDigest:post.reviewDigest})};
  return {bytes,query};
}
export function readRequest(destination:ForgeGateway,context:ProviderContext,operationKey?:string){
  validate(destination);
  requireForge(operationKey===undefined||hex(operationKey));
  return packet(structuredClone(destination),actor(context),root+(operationKey?'history/'+operationKey:'refs')).query;
}
// Fixture-only client. No exported raw transport accepts a TLS target.
export function operatorForge(options:Options){
  return connect(options,'fixture');
}
export function verifiedForge(options:Omit<Options,'basis'|'recoveryScope'>&VerificationSelection){
  const {db,context,destination,grant}=options;
  return connect({db,context,destination,grant,...verifiedInputs(options)},'verified');
}

// Historical GETs only. The expired worker/checkout approval is neither
// restored nor consulted. Require the original operator channel and a
// fresh authorization to the same private project, delivery and checkout.
type HistoryOptions=Omit<Options,'basis'|'recoveryScope'>&{
  recoveryScope:ReturnType<ReturnType<typeof newWorkspace>['bindOperatorRecovery']>;
};
export function recoverForge(options:HistoryOptions){
  return historyClient(options,'verified');
}
// Never consult the verified reader when recovering disposable exercises.
export function recoverFixtureForge(options:HistoryOptions){
  return historyClient(options,'fixture');
}
function historyClient(options:HistoryOptions,channel:'verified'|'fixture'){
  only(options,'db context destination grant recoveryScope');
  const {db,context,destination,grant,recoveryScope}=options;
  requireForge(isOperatorRecovery(recoveryScope));
  const first=recoveryScope(),key=forgeOwner(first.scope,first.deliveryId,first.authority);
  const client=connect({db,context,destination,grant,basis(){throw Error('History only.')},
    recoveryScope(){
      const live=recoveryScope();
      requireForge(forgeOwner(live.scope,live.deliveryId,live.authority)===key&&live.checkoutRoot===first.checkoutRoot);
      return live;
    }
  },channel,true);
  return {status:client.status,operations:client.operations,close:client.close};
}

function connect(options:Options,mode:'fixture'|'verified',historyOnly=false){
  const {db,context,grant}=options,d=structuredClone(options.destination);
  validate(d);
  requireForge(mode!=='fixture'||d.protocol==='http');
  const journal=durable(db);
  const initial=actor(context()),start=Date.now(),remaining=initial.expiresAt-start;
  requireForge(remaining>0&&remaining<=900000&&typeof grant==='function');
  const until=performance.now()+remaining,ended=new AbortController();
  function active(){
    try{
      if(!ended.signal.aborted&&Date.now()>=start&&Date.now()<initial.expiresAt&&performance.now()<until&&
        digest(initial)===digest(actor(context())))return;
    }catch{/* Terminal withdrawal. */}
    ended.abort();
    throw Error('Forge pairing ended.');
  }
  if(!historyOnly)db.exec(`CREATE TABLE IF NOT EXISTS forge_grant_v1(
    grant_id TEXT PRIMARY KEY,operation TEXT NOT NULL UNIQUE,pin TEXT NOT NULL,expires INTEGER NOT NULL) STRICT`);
  const target={providerId:d.providerId,expiresAt:initial.expiresAt};
  const endpoint=(d.protocol==='http'?'http://127.0.0.1:'+d.port:'https://'+d.serverName)+root+'pulls';
  const channel=digest([mode==='fixture'?'rig.forge-channel.v1':'rig.forge-admitted-channel.v1',
    d,initial.organization,initial.subject]);

  function prepare(path:string,current:()=>boolean,external?:AbortSignal,post?:Publication){
    active();
    requireForge(durable(db)===journal&&(!historyOnly||!post&&path.startsWith(root+'history/')));
    const {bytes,query}=packet(d,initial,path,post);
    const pin=digest(query);
    const timeout=AbortSignal.timeout(5000),deadline=performance.now()+5000;
    const signal=AbortSignal.any([ended.signal,timeout,...(external?[external]:[])]);
    function allowed(){
      signal.throwIfAborted();
      active();
      let permit:GatewayGrant|undefined;
      try{permit=structuredClone(grant(structuredClone(query)))}
      catch{throw Error('Forge permission unavailable.')}
      requireForge(permit);
      only(permit,'grantId requestPin expiresAt bearer');
      requireForge(id(permit.grantId)&&permit.requestPin===pin&&instant(permit.expiresAt)&&
        permit.expiresAt<=initial.expiresAt&&permit.expiresAt>Date.now()&&typeof permit.bearer==='string'&&
        (d.protocol==='http'?hex(permit.bearer):/^[a-zA-Z0-9_.~+/=-]{24,2048}$/.test(permit.bearer)));
      requireForge(current()===true);
      active();
      signal.throwIfAborted();
      requireForge(durable(db)===journal&&performance.now()<deadline&&
        permit.expiresAt>Date.now()&&(!post||post.expiresAt>Date.now()));
      return permit;
    }
    const permit=allowed();
    const live=()=>requireForge(digest(allowed())===digest(permit));
    // Called inside the client's durable outbox transaction. In particular
    // a duplicate grant never strands an unrelated, unsent branch pair.
    function reserve(){
      requireForge(post&&post.providerId===target.providerId&&db.isTransaction);
      validatePublication(post);
      // The verification reader may share this journal. It must never
      // attest from an open transaction. Check just before reserving and
      // again after commit, including after the socket is connected.
      signal.throwIfAborted();
      requireForge(performance.now()<deadline&&permit.expiresAt>Date.now()&&post.expiresAt>Date.now());
      db.prepare('INSERT INTO forge_grant_v1 VALUES(?,?,?,?)')
        .run(permit.grantId,post.operationKey,pin,permit.expiresAt);
      requireForge(db.prepare(`UPDATE forge_outbox_v1 SET approval_deadline=min(approval_deadline,?)
        WHERE operation=? AND provider=? AND review=? AND response IS NULL`)
        .run(permit.expiresAt,post.operationKey,d.providerId,post.reviewDigest).changes===1);
    }
    return {reserve,send:()=>exchange(query,bytes,permit,signal,live,post)};
  }
  async function exchange(query:GatewayRequest,bytes:Buffer,permit:GatewayGrant,signal:AbortSignal,
    live:()=>void,post?:Publication){
    const {path}=query;
    const route=d.protocol==='http'?{host:d.address,port:d.port}:
      {host:d.address,port:443,servername:d.serverName,rejectUnauthorized:true,
        ca:[...rootCertificates],minVersion:'TLSv1.2' as const,ALPNProtocols:['http/1.1'],
        secureOptions:constants.SSL_OP_NO_RENEGOTIATION|constants.SSL_OP_NO_COMPRESSION,
        checkServerIdentity(_name:string,cert:PeerCertificate){
          return _name!==d.serverName||checkServerIdentity(d.serverName,cert)?Error('Gateway identity unavailable.'):
            sha(cert.raw)===d.certificateSha256?undefined:Error('Gateway certificate changed.');
        }};
    const request=d.protocol==='http'?http:https;
    live();
    const reply=await new Promise<Buffer>((resolve,reject)=>{
      const stop=()=>reject(Error('Gateway unavailable.'));
      let sent=false;
      const req=request({...route,method:query.method,path,agent:false,signal,maxHeaderSize:8192,
        insecureHTTPParser:false,lookup(){throw Error('Expected a fixed address.')},
        headers:{Accept:'application/json',
          ...(d.protocol==='https'&&{Host:d.serverName}),
          'X-Rig-Grant':permit.grantId,'X-Rig-Expires':String(Math.min(permit.expiresAt,post?.expiresAt??Infinity)),
          ...(post&&{'Content-Type':'application/json','Content-Length':bytes.length,
            'If-Match':'"'+post.sourceStamp+'"','Idempotency-Key':post.operationKey})}},res=>{
        const refuse=()=>{res.destroy();stop()};
        res.on('error',refuse);res.on('aborted',refuse);
        const h=res.headersDistinct,n=h['content-length'],transfer=h['transfer-encoding'];
        if([401,403,429].includes(res.statusCode??0))ended.abort();
        if(!sent||res.socket.remoteAddress!==d.address||res.socket.remotePort!==route.port||
          res.statusCode!==200||h.location||h.link||h.trailer||h['content-range']||h['content-encoding']||
          h['content-type']?.length!==1||!/^application\/json(?:;\s*charset=utf-8)?$/i.test(h['content-type'][0])||
          (n?transfer||n.length!==1||!/^[1-9]\d{0,4}$/.test(n[0])||Number(n[0])>max:
            transfer?.length!==1||transfer[0].toLowerCase()!=='chunked'))return refuse();
        const chunks:Buffer[]=[];
        let count=0;
        res.on('data',(chunk:Buffer)=>{
          if((count+=chunk.length)>max)return refuse();
          chunks.push(chunk);
        });
        res.on('end',()=>{
          if(signal.aborted||!res.complete||res.rawTrailers.length||!count||n&&Number(n[0])!==count)return refuse();
          resolve(Buffer.concat(chunks));
        });
      });
      req.maxHeadersCount=0;
      req.on('error',stop);
      req.on('information',()=>{req.destroy();stop()});
      req.on('upgrade',(_res,socket)=>{socket.destroy();stop()});
      req.once('socket',socket=>{
        socket.once(d.protocol==='http'?'connect':'secureConnect',()=>{
          try{
            requireForge(!sent&&!socket.destroyed&&socket.remoteAddress===d.address&&socket.remotePort===route.port);
            if(d.protocol==='https')requireForge(socket instanceof TLSSocket&&socket.authorized&&!socket.isSessionReused());
            live();
            req.setHeader('Authorization','Bearer '+permit.bearer);
            sent=true;
            req.end(post?bytes:undefined);
          }catch{req.destroy();stop()}
        });
      });
    });
    live();
    return decodeIntegerRecord(new TextDecoder('utf-8',{fatal:true}).decode(reply));
  }
  const client=forgeClient(options,target,{
    read:async (signal,current)=>await prepare(root+'refs',current,signal).send() as Offer&{source:ForgeSource},
    prepareSubmit(row,current,signal){
      const {reserve,send}=prepare(root+'pulls',current,signal,row);
      return {reserve,send:async()=>await send() as History};
    },
    history:async(key,signal,current)=>{
      requireForge(hex(key));
      return await prepare(root+'history/'+key,current,signal).send() as History;
    }
  },'operator_gateway',endpoint,channel,active,historyOnly);
  const {publication,...actions}=client;
  return {...actions,submitRequest(reviewId:string,reviewDigest:string){
    active();
    const reviewed=publication(reviewId,reviewDigest);
    return structuredClone(packet(d,initial,root+'pulls',reviewed).query);
  },close(){ended.abort();client.discard()}};
}
