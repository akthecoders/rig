import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {once} from 'node:events';
import {createServer,type IncomingMessage} from 'node:http';
import {decodeIntegerRecord,digest,only,type Data} from '../contracts.ts';
import {Disagreement,monitoring} from './monitoring.ts';
import {pager,PageAdvanced} from './pager.ts';
import {issuerCondition,pagerIssuer} from './issuer.ts';
import {assignmentCondition,assignmentEventId,assignmentGrant,type AssignmentScope} from './assignment.ts';
import {records,Withdrawn,type Read} from './records.ts';
import {AccessLost,actor,ensure,hex,httpsProvider,policy,ProviderRateLimit,
  type ProviderContext,type ProviderPolicy,type ProviderRead,type ProviderService} from './service.ts';
export {AccessLost,authorizedProvider,loopbackProvider,ProviderRateLimit,type ProviderContext,type ProviderPolicy,
  type ProviderRead,type ProviderService,type ProviderOrigin} from './service.ts';

type Options={port?:number;bearer:string;ingress?:string;issuerScope?:true;assignmentScope?:AssignmentScope;context:()=>ProviderContext|undefined;
  service:ProviderService;policy:ProviderPolicy};
type State='paired'|'expired'|'revoked'|'withdrawn'|'conflict';
const hash=(value:string)=>createHash('sha256').update(value).digest();
const utf8=(bytes:Buffer)=>new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
const feedPath='/rig/v1/events';
async function body(req:IncomingMessage){
  const size=Number(req.headers['content-length']);
  ensure(Number.isSafeInteger(size)&&size>0&&size<=128*1024&&
    /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type']??''));
  const chunks:Buffer[]=[];
  let length=0;
  for await(const chunk of req){
    ensure((length+=chunk.length)<=size);
    chunks.push(chunk);
  }
  ensure(req.complete&&length===size&&!req.rawTrailers.length);
  return decodeIntegerRecord(utf8(Buffer.concat(chunks)));
}

// One issuer-selected principal, policy and enrollment per ephemeral
// listener. Neither HTTP client can switch account, scope or upstream.
export async function startProviderRelay(options:Options){
  const {port=0,context,service}=options;
  const scope=policy(options.policy),{feed}=scope;
  const subject=actor(context()),start=Date.now(),remaining=subject.expiresAt-start;
  ensure(remaining>0&&remaining<=900000&&(port===0||Number.isSafeInteger(port)&&port>=1024&&port<=65535)&&
    typeof service==='function'&&typeof options.bearer==='string'&&hex.test(options.bearer));
  const issuer=options.ingress;
  ensure(issuer===undefined?feed?.kind!=='pagerduty':feed&&typeof issuer==='string'&&hex.test(issuer)&&issuer!==options.bearer);
  ensure(options.issuerScope===undefined||options.issuerScope===true&&feed?.kind==='pagerduty');
  const identity=options.issuerScope&&feed?.kind==='pagerduty'?pagerIssuer(subject,feed,httpsProvider(service)):undefined;
  const assignment=assignmentGrant(subject,scope,options.assignmentScope,httpsProvider(service));
  const reader=hash(options.bearer),writer=issuer?hash(issuer):undefined;
  const sources=records(scope,digest([subject.organization,subject.subject]),assignment),signals=monitoring(scope);
  const pages=feed?.kind==='pagerduty'?pager(feed,scope,signals,start):undefined;
  const servicePages=feed?.kind==='pagerduty'&&feed.maxIncidents!==undefined;
  const subscription=pages?.subscription??(feed?.kind==='assignment'?
    {source:'urn:rig:assignment:'+feed.instance,type:'task.assigned',purpose:'feature'}:undefined);
  const until=performance.now()+remaining,stopped=new AbortController();
  let state:State='paired',host='',closed=false,pausedUntil=0;
  const queue:{cursor:string;entry:Data}[]=[];
  // One local GET can mean several upstream reads (including concurrent
  // samples of both Git refs). Reserve each attempt synchronously before
  // handing it to the provider. Failed or interrupted calls stay charged.
  const calls:number[]=[],upstream:number[]=[];
  function charge(window:number[]){
    const now=performance.now();
    while(window.length&&window[0]<=now-60000)window.shift();
    if(window.length>=120)throw new ProviderRateLimit(Math.ceil((window[0]+60000-now)/1000));
    window.push(now);
  }
  let deliveries=0;
  function finish(reason:Exclude<State,'paired'>){
    if(state==='paired'){
      state=reason;
      queue.length=0;
      stopped.abort();
    }
    if(reason==='expired'||reason==='revoked'){
      reader.fill(0);writer?.fill(0);
      clearTimeout(timer);
    }
  }
  const timer=setTimeout(()=>finish('expired'),remaining).unref();
  function active(){
    if(closed||state!=='paired')return false;
    const now=Date.now();
    if(now<start||now>=subject.expiresAt||performance.now()>=until)finish('expired');
    else try{
      if(digest(actor(context()))!==digest(subject))finish('revoked');
    }catch{finish('revoked')}
    if(state==='paired'&&(Date.now()<start||Date.now()>=subject.expiresAt||performance.now()>=until))finish('expired');
    return state==='paired';
  }
  function status(){
    active();
    return {state,expiresAt:subject.expiresAt,coverage:state==='paired'?signals.coverage():'unavailable'};
  }
  function terminal(){return state==='withdrawn'?410:state==='conflict'?409:403}
  function enqueue(entry:Data){
    // Never acknowledge a replay of an entry we could not retain.
    if(queue.length>=(servicePages?64:128)||Buffer.byteLength(JSON.stringify(entry))>65536)throw new Disagreement();
    queue.push({cursor:randomBytes(32).toString('hex'),entry});
  }
  const server=createServer({maxHeaderSize:8192,headersTimeout:4000,requestTimeout:4000},async(req,res)=>{
    const headers=req.headersDistinct,path=req.url,post=req.method==='POST';
    const scoped=!post&&(path===feedPath||path?.startsWith('/incidents/'))?identity:undefined;
    const paired=!post&&path===feedPath?assignment?.pin:undefined;
    function respond(code:number,data?:Data,extra:Record<string,string>={}){
      if(res.destroyed||res.headersSent)return;
      const bytes=data?Buffer.from(JSON.stringify(data)):undefined;
      ensure(!bytes||bytes.length<=65536);
      res.writeHead(code,{connection:'close','cache-control':'no-store',...extra,
        ...(scoped&&(code===200||code===204)&&{'rig-issuer-scope':scoped.stamp}),
        ...(paired&&(code===200||code===204)&&{'rig-assignment-scope':paired.stamp,'rig-assignment-revision':assignmentEventId(paired)}),
        ...(bytes?{'content-type':'application/json','content-length':bytes.length}:code===204?{}:{'content-length':0})});
      res.end(bytes);
    }
    if(!host||req.headers.host!==host||!path||path.length>2200||!post&&req.method!=='GET'||
       req.socket.remoteAddress!=='127.0.0.1'||headers.origin||headers.expect||headers.cookie||headers['proxy-authorization']||
       headers['transfer-encoding']||headers['content-encoding']||headers.trailer||headers.upgrade||
       !post&&headers['content-length']||Object.values(headers).some(values=>values?.length!==1))return respond(403);
    const incoming=req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    const expected=post?writer:reader;
    if(!expected||!incoming||!timingSafeEqual(expected,hash(incoming)))return respond(401);
    if(!active())return respond(terminal());
    if(headers['rig-issuer-scope']||headers['rig-if-issuer']?.[0]!==(scoped?issuerCondition(scoped):undefined))return respond(403);
    if(headers['rig-assignment-scope']||headers['rig-assignment-revision']||
       headers['rig-if-assignment']?.[0]!==(paired?assignmentCondition(paired,subscription!.source):undefined))return respond(403);
    const cancel=new AbortController(),deadline=performance.now()+3200;
    const signal=AbortSignal.any([cancel.signal,stopped.signal,AbortSignal.timeout(3200)]);
    res.once('close',()=>cancel.abort());
    signal.addEventListener('abort',()=>respond(stopped.signal.aborted?terminal():503),{once:true});
    function check(){
      signal.throwIfAborted();
      ensure(active()&&performance.now()<deadline);
    }
    const read:Read=async(provider,path)=>{
      check();
      const wait=pausedUntil-performance.now();
      if(wait>0)throw new ProviderRateLimit(Math.ceil(wait/1000));
      const request:ProviderRead={context:{...subject},provider,path};
      let clear:(()=>void)|undefined;
      if(provider==='pagerduty'){
        ensure(pages);
        clear=pages.authorize(request,service,signal);
      }
      try{
        charge(upstream);
        const bytes=await service(request,signal,active);
        check();
        ensure(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=512*1024);
        return utf8(bytes);
      }catch(error){
        // Apply a provider pause immediately, even while another ref in
        // the same comparison is still pending. Early retries above do
        // not renew this deadline.
        if(error instanceof ProviderRateLimit)pausedUntil=Math.max(pausedUntil,performance.now()+error.seconds*1000);
        throw error;
      }finally{clear?.()}
    };
    try{
      // Narrative and comparison requests share a GitHub URL. A
      // narrative review never consents to upstream ref/CI lookups.
      const comparePull=!post&&scope.delivery?.paths.has(path)&&path.includes('/pulls/');
      ensure(headers['rig-observation']?.[0]===(comparePull?'pull':undefined));
      const cursor=headers['rig-feed-after']?.[0];
      ensure(cursor===undefined||!post&&path===feedPath&&hex.test(cursor));
      // An exact legacy enrollment cannot silently opt in to new incidents.
      // Check the reviewed count before a provider call, even on a replay.
      const cap=headers['rig-feed-max-incidents']?.[0];
      const expectedCap=!post&&path===feedPath?pages?.subscription.maxIncidents:undefined;
      ensure(cap===(expectedCap===undefined?undefined:String(expectedCap)));
      // Ingress and withdrawal are never held behind an upstream limit.
      if(post){
        const input=await body(req);
        check();
        if(path==='/rig/v1/withdraw'&&feed){
          only(input,feed.kind==='pagerduty'?'version instance serviceId incidentId':'version instance task requirement');
          ensure(input.version===1&&input.instance===feed.instance&&(feed.kind==='pagerduty'?
            input.serviceId===feed.serviceId&&pages?.has(input.incidentId):
            input.task===feed.task&&input.requirement===feed.requirement));
          throw new Withdrawn();
        }
        ensure(pages&&(path==='/rig/v1/pagerduty'||path==='/rig/v1/evidence'));
        // A storm of replays must not postpone a withdrawal or leave a
        // potentially dropped transition behind a healthy-looking cursor.
        if(servicePages&&++deliveries>256)throw new Disagreement();
        const next=path==='/rig/v1/pagerduty'?pages.page(input):pages.attach(input);
        if(next)enqueue(next);
        check();
        return respond(next?202:204);
      }
      charge(calls);
      if(path===feedPath){
        ensure(feed);
        // The optional issuer stamp controls identity across pairings. It
        // must never decide whether an already resolved page is actionable.
        // Every PagerDuty queue uses the latest transition first and tracks
        // which immutable history entries the client has already observed.
        const index=cursor===undefined||pages?-1:queue.findIndex(row=>row.cursor===cursor);
        ensure(pages||!cursor||index>=0);
        if(feed.kind==='assignment'){
          const next=await sources.assignment(feed,read);
          check();
          if(!queue.length)enqueue(next);
        }
        // Keep immutable entries for the lifetime of this session. A lost
        // response before durable admission can request the same cursor.
        const row=pages?await pages.next(queue,cursor,read):queue[index+1];
        check();
        return row?respond(200,row.entry,{'rig-feed-cursor':row.cursor}):respond(204);
      }
      if(scope.delivery?.paths.has(path)){
        const evidence=await scope.delivery.query(path,read,signal);
        check();
        return respond(200,evidence);
      }
      const key=sources.paths.get(path);
      const incident=pages?.selected(path);
      const data=key?(await sources.direct(key,read)).body:incident?
        await incident.observe(read):await signals.query(path,read);
      check();
      return respond(200,data);
    }catch(error){
      if(error instanceof Withdrawn)finish('withdrawn');
      if(error instanceof AccessLost)finish('revoked');
      if(error instanceof Disagreement)finish('conflict');
      if(!active())return respond(terminal());
      if(error instanceof PageAdvanced)return respond(503);
      if(error instanceof ProviderRateLimit){
        const delay=Math.max(error.seconds,Math.ceil((pausedUntil-performance.now())/1000));
        return respond(429,undefined,{'retry-after':String(delay)});
      }
      respond(409);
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
    ensure(active()&&address&&typeof address!=='string');
    host='127.0.0.1:'+address.port;
    return {port:address.port,url:'http://'+host,subscription:structuredClone(subscription),
      ...(identity&&{issuerScope:identity.stamp}),
      ...(assignment&&{assignmentScope:{...assignment.pin}}),
      format:pages?'pagerduty-v3' as const:undefined,status,revoke:()=>finish('revoked'),
      async close(){
        if(closed)return;
        closed=true;finish('revoked');
        const done=once(server,'close');
        server.close();server.closeAllConnections();await done;
      }};
  }catch(error){
    finish('revoked');server.close();throw error;
  }
}
