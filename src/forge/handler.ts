// Request handlers for an operator's existing private server. No listener,
// proxy, upstream URL selection or direct provider write implementation.
import {createHash,KeyObject,timingSafeEqual,verify} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {isIPv4} from 'node:net';
import type {DatabaseSync} from 'node:sqlite';
import {TLSSocket} from 'node:tls';
import {canonical,decodeIntegerRecord,digest,id,only} from '../contracts.ts';
import {actor,type ProviderContext} from '../provider-relay/service.ts';
import {hex,inspectSource,instant,requireForge} from './basis.ts';
import type {ForgeGateway,GatewayGrant,GatewayRequest} from './gateway.ts';
import {atomic,durable,validatePublication,verifyReceipt,type History,type OperatorForgeTransport,
  type Publication} from './protocol.ts';
import {forgeService,type ForgeConfig} from './service.ts';

type Identity={context:ProviderContext;grant:GatewayGrant};
export type GatewayWitness={issuedAt:number;signature:string};
type Lookup=(grantId:string)=>(Identity&{witness?:GatewayWitness})|undefined;
type Conditions={current:()=>boolean;expiresAt:number};
type Target=Extract<ForgeGateway,{protocol:'https'}>;
type Transport=(request:GatewayRequest,conditions:Conditions)=>OperatorForgeTransport;
type Review={issuer:string;pair:string;stamp:string;target:string;expiresAt:number;until:number};
const root='/rig/v1/forge/',max=65536;
const sha=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest();

// The independent issuer must validate the operator's delivery proof and
// scope before signing. Sign the exact raw body hash, never a bearer.
export function gatewayWitnessBytes(request:GatewayRequest,grantId:string,expiresAt:number,issuedAt:number){
  requireForge(request.version===1&&request.destination.protocol==='https'&&hex(request.bodySha256)&&
    id(grantId)&&instant(issuedAt)&&instant(expiresAt)&&issuedAt<expiresAt&&expiresAt-issuedAt<=60000&&
    expiresAt<=actor(request.context).expiresAt);
  return Buffer.from(canonical(['rig.conditional-forge.witness.v1',request,grantId,expiresAt,issuedAt]));
}

export function controlledForgeHandler(options:{
  db:DatabaseSync;port:number;forge:ForgeConfig;lookup:(grantId:string)=>Identity|undefined;
}){
  only(options,'db port forge lookup');
  const {db,port,forge,lookup}=options,{authorized}=forge;
  requireForge(Number.isSafeInteger(port)&&port>=1024&&port<=65535&&
    ![durable(forge.db),durable(forge.ledger)].includes(durable(db)));
  // The loopback path can address only the synchronous disposable
  // service. No supplied transport, signing key or forwarding mode.
  let guard:(()=>boolean)|undefined;
  const local=forgeService({...forge,authorized(kind,key){
    return guard?.()===true&&authorized(kind,key)===true&&guard()===true;
  }});
  const {providerId}=local;
  return attach(db,{protocol:'http',address:'127.0.0.1',providerId,port},lookup,(_request,{current})=>{
    function invoke<T>(fn:()=>T){
      requireForge(!guard);
      guard=current;
      try{return fn()}finally{guard=undefined}
    }
    return {providerId,async readTrackedRefs(){return invoke(local.refs)},
      async conditionalCreate(row){return invoke(()=>local.submit(row))},
      async readReceiptHistory(key){return invoke(()=>local.history(key))}};
  });
}

// The independently installed destination owns the issuer key and the
// authenticated conditional forge. The forge must enforce current(),
// expiry, matching refs/checks and durable uniqueness at its own commit.
export function admittedForgeHandler(options:{
  db:DatabaseSync;destination:Target;witnessKey:KeyObject;
  lookup:(grantId:string)=>(Identity&{witness:GatewayWitness})|undefined;transport:Transport;
}){
  only(options,'db destination witnessKey lookup transport');
  const {db,witnessKey,lookup,transport}=options,d=structuredClone(options.destination);
  only(d,'providerId protocol address serverName certificateSha256');
  requireForge(d.protocol==='https'&&isIPv4(d.address)&&!/^(?:0|127|169\.254|22[4-9]|23\d|24\d|25[0-5])\./.test(d.address)&&
    typeof d.serverName==='string'&&d.serverName.length<=253&&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d.serverName)&&
    !/(^|\.)(?:github\.com|githubusercontent\.com|github\.io)$/.test(d.serverName)&&hex(d.certificateSha256)&&
    witnessKey instanceof KeyObject&&witnessKey.type==='public'&&witnessKey.asymmetricKeyType==='ed25519');
  return attach(db,d,lookup,transport,witnessKey);
}

function headers(req:IncomingMessage,d:ForgeGateway){
  const {socket,headers:h,method,url:path,rawHeaders}=req;
  const post=method==='POST';
  requireForge(req.httpVersion==='1.1'&&socket.localAddress===d.address&&
    (post?path===root+'pulls':method==='GET'&&(path===root+'refs'||/^\/rig\/v1\/forge\/history\/[a-f0-9]{64}$/.test(path??''))));
  if(d.protocol==='http'){
    requireForge(!(socket instanceof TLSSocket)&&socket.remoteAddress===d.address&&socket.localPort===d.port&&
      h.host===d.address+':'+d.port);
  }else{
    requireForge(socket instanceof TLSSocket&&socket.encrypted&&socket.localPort===443&&
      socket.servername===d.serverName&&h.host===d.serverName&&
      ['TLSv1.2','TLSv1.3'].includes(socket.getProtocol()??'')&&!socket.isSessionReused());
    const certificate=socket.getCertificate();
    requireForge(certificate&&'raw' in certificate&&Buffer.isBuffer(certificate.raw)&&
      sha(certificate.raw).toString('hex')===d.certificateSha256);
  }
  const names=rawHeaders.filter((_,i)=>i%2===0).map(s=>s.toLowerCase());
  const allowed=['host','connection','accept','x-rig-grant','x-rig-expires','authorization',
    ...(post?['content-type','content-length','if-match','idempotency-key']:[])];
  requireForge(names.length===new Set(names).size&&names.every(k=>allowed.includes(k))&&
    Buffer.byteLength(rawHeaders.join('\r\n'))<=8192&&h.accept==='application/json'&&
    (h.connection===undefined||h.connection.toLowerCase()==='close')&&typeof h.authorization==='string');
  const length=post?Number(h['content-length']):0,expiresAt=Number(h['x-rig-expires']);
  requireForge(instant(expiresAt)&&String(expiresAt)===h['x-rig-expires']&&
    (!post||instant(length)&&length<=max&&String(length)===h['content-length']&&h['content-type']==='application/json'));
  return {post,path:path!,grantId:id(h['x-rig-grant']),length,expiresAt,secret:sha(h.authorization)};
}

function attach(db:DatabaseSync,d:ForgeGateway,lookup:Lookup,transport:Transport,witnessKey?:KeyObject){
  const storage=durable(db),providerId=id(d.providerId),closed=new AbortController();
  const offers=new Map<string,Review>();
  requireForge(typeof lookup==='function'&&typeof transport==='function');
  db.exec(`CREATE TABLE IF NOT EXISTS forge_gateway_hold_v1(
    operation TEXT PRIMARY KEY,provider TEXT NOT NULL,owner TEXT NOT NULL,pair TEXT NOT NULL,
    grant_id TEXT NOT NULL UNIQUE,review_id TEXT NOT NULL UNIQUE,review TEXT NOT NULL,
    request TEXT NOT NULL,target TEXT NOT NULL,reserved INTEGER NOT NULL,expires INTEGER NOT NULL,
    response TEXT,UNIQUE(provider,pair)) STRICT`);
  function reserved(owner:string,key:string){
    const row=db.prepare('SELECT * FROM forge_gateway_hold_v1 WHERE provider=? AND owner=? AND operation=?')
      .get(providerId,owner,key);
    requireForge(row&&hex(row.pair)&&id(row.review_id)&&id(row.grant_id)&&hex(row.review)&&hex(row.request)&&
      hex(row.target)&&instant(row.reserved)&&instant(row.expires)&&row.reserved<row.expires&&
      (row.response===null||hex(row.response)));
    return row;
  }
  function history(owner:string,key:string,record:History){
    const row=reserved(owner,key);
    only(record,'version providerId operationKey provider witness');
    requireForge(record.version===1&&record.providerId===providerId&&record.operationKey===key&&
      record.provider&&record.witness);
    const receipt=verifyReceipt(record.provider);
    requireForge(digest(receipt)===digest(verifyReceipt(record.witness))&&receipt.providerId===providerId&&
      receipt.operationKey===key&&receipt.requestDigest===row.request&&receipt.targetDigest===row.target&&
      receipt.reviewDigest===row.review&&receipt.createdAt>=Number(row.reserved)&&
      receipt.createdAt<Number(row.expires)&&receipt.createdAt<=Date.now()&&
      (row.response===null||row.response===receipt.responseDigest));
    if(row.response===null)atomic(db,()=>requireForge(db.prepare(
      'UPDATE forge_gateway_hold_v1 SET response=? WHERE operation=? AND owner=? AND (response IS NULL OR response=?)'
    ).run(receipt.responseDigest,key,owner,receipt.responseDigest).changes===1));
    return record;
  }
  async function serve(req:IncomingMessage,res:ServerResponse,signal:AbortSignal){
    const {post,path,length,grantId,expiresAt,secret}=headers(req,d);
    const started=Date.now(),until=performance.now()+Math.min(4000,expiresAt-started);
    function identity(){
      const found=structuredClone(lookup(grantId));
      requireForge(found);
      only(found,witnessKey?'grant context witness':'grant context');
      const {grant}=found;
      only(grant,'grantId requestPin expiresAt bearer');
      const context=actor(found.context);
      requireForge(grant.grantId===grantId&&instant(grant.expiresAt)&&grant.expiresAt<=context.expiresAt&&
        context.expiresAt-started<=900000&&hex(grant.requestPin)&&typeof grant.bearer==='string'&&
        (witnessKey?/^[a-zA-Z0-9_.~+/=-]{24,2048}$/.test(grant.bearer):hex(grant.bearer))&&
        timingSafeEqual(secret,sha('Bearer '+grant.bearer)));
      return found;
    }
    const record=identity(),{context,grant,witness}=record,pin=digest(record);
    const owner=digest(['rig.conditional-forge.owner.v1',d,context.organization,context.subject]);
    let withdrawn=false;
    function current(){
      try{
        if(!withdrawn&&!signal.aborted&&durable(db)===storage&&digest(identity())===pin&&Date.now()>=started&&
          Date.now()<expiresAt&&performance.now()<until&&!signal.aborted)return true;
      }catch{/* A withdrawn grant cannot resume an in-flight delivery. */}
      withdrawn=true;
      return false;
    }
    requireForge(current());
    const chunks:Buffer[]=[];
    let size=0;
    for await(const part of req){
      requireForge(Buffer.isBuffer(part)&&(size+=part.length)<=length);
      chunks.push(part);
    }
    requireForge(req.complete&&!req.rawTrailers.length&&size===length&&current());
    const bytes=Buffer.concat(chunks,size);
    const publication=post?decodeIntegerRecord(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)) as Publication:undefined;
    if(publication){
      validatePublication(publication);
      requireForge(publication.providerId===providerId&&req.headers['if-match']==='"'+publication.sourceStamp+'"'&&
        req.headers['idempotency-key']===publication.operationKey);
    }
    const query:GatewayRequest={version:1,destination:d,context,method:post?'POST':'GET',path,
      bodySha256:sha(bytes).toString('hex'),...(publication&&{operationKey:publication.operationKey,reviewDigest:publication.reviewDigest})};
    requireForge(grant.requestPin===digest(query)&&expiresAt===Math.min(grant.expiresAt,publication?.expiresAt??Infinity));
    if(witnessKey){
      requireForge(witness&&witness.issuedAt<=started&&typeof witness.signature==='string'&&
        /^[A-Za-z0-9+/]{86}==$/.test(witness.signature));
      only(witness,'issuedAt signature');
      const signature=Buffer.from(witness.signature,'base64');
      requireForge(signature.toString('base64')===witness.signature&&verify(null,
        gatewayWitnessBytes(query,grantId,grant.expiresAt,witness.issuedAt),witnessKey,signature));
    }
    const issuer=digest(context),conditions={current,expiresAt};
    function source(){
      requireForge(current());
      const api=transport(structuredClone(query),conditions);
      requireForge(api.providerId===providerId&&current());
      return api;
    }
    let response;
    if(path===root+'refs'){
      const offer=structuredClone(await source().readTrackedRefs(signal));
      only(offer,'providerId reviewId sourceStamp expiresAt source');
      const {stamp,pair,passed}=inspectSource(offer.source),now=Date.now();
      requireForge(current()&&offer.sourceStamp===stamp&&offer.providerId===providerId&&id(offer.reviewId)&&
        instant(offer.expiresAt)&&offer.source.observedAt<=now&&now<offer.expiresAt&&
        offer.expiresAt<=Math.min(context.expiresAt,offer.source.observedAt+60000));
      for(const [key,item] of offers)if(item.expiresAt<=now||performance.now()>=item.until)offers.delete(key);
      requireForge(!offers.has(offer.reviewId)&&offers.size<128);
      if(passed)offers.set(offer.reviewId,{issuer,pair,stamp,target:digest(offer.source.target),
        expiresAt:offer.expiresAt,until:performance.now()+offer.expiresAt-now});
      response=offer;
    }else if(publication){
      const {reviewId,operationKey,targetDigest,reviewDigest,requestDigest}=publication;
      const offer=offers.get(reviewId);
      requireForge(offer&&issuer===offer.issuer&&offer.stamp===publication.sourceStamp&&offer.target===targetDigest&&
        offer.expiresAt===publication.expiresAt&&performance.now()<offer.until&&current());
      offers.delete(reviewId);
      // A crash or a lost acknowledgement leaves a permanent hold. The
      // only subsequent operation on this pair is evidence readback.
      atomic(db,()=>{
        requireForge(Date.now()<expiresAt&&performance.now()<offer.until);
        db.prepare('INSERT INTO forge_gateway_hold_v1 VALUES(?,?,?,?,?,?,?,?,?,?,?,NULL)')
          .run(operationKey,providerId,owner,offer.pair,grantId,reviewId,reviewDigest,requestDigest,targetDigest,Date.now(),expiresAt);
      });
      const result=structuredClone(await source().conditionalCreate(publication,signal));
      requireForge(current());
      response=history(owner,operationKey,result);
    }else{
      const key=path.slice((root+'history/').length);
      reserved(owner,key);
      const result=structuredClone(await source().readReceiptHistory(key,signal));
      requireForge(current());
      response=history(owner,key,result);
    }
    const output=Buffer.from(JSON.stringify(response));
    requireForge(output.length<=max&&current());
    res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store','Content-Length':output.length,
      Connection:'close'}).end(output);
  }
  let active=0;
  function handler(req:IncomingMessage,res:ServerResponse){
    const abort=new AbortController(),signal=AbortSignal.any([closed.signal,abort.signal,AbortSignal.timeout(4000)]);
    const stop=()=>res.destroy();
    const cancel=()=>abort.abort();
    req.on('error',cancel);
    res.on('error',stop);
    if(signal.aborted||active>=8){stop();return}
    active++;
    req.once('aborted',cancel);
    res.once('close',cancel);
    signal.addEventListener('abort',stop,{once:true});
    void serve(req,res,signal).catch(()=>{
      if(res.headersSent||signal.aborted)stop();
      else res.writeHead(409,{'Content-Length':0,Connection:'close','Cache-Control':'no-store'}).end();
    }).finally(()=>{
      active--;
      signal.removeEventListener('abort',stop);
      req.removeListener('aborted',cancel);
      res.removeListener('close',cancel);
    });
  }
  return {handler,providerId,close(){closed.abort();offers.clear()}};
}
