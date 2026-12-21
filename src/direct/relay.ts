import {request} from 'node:http';
import {randomUUID} from 'node:crypto';
import {digest,fail,id} from '../contracts.ts';
import {assertConnectorReady,pauseConnector} from '../connector-pacing.ts';
import {confirmsIssuer,issuerCondition,type PagerIssuer} from '../provider-relay/issuer.ts';
import {isBranchPolicyPath} from './branch-policy.ts';

// One private, startup-only pairing per loopback port. Keep a deny marker
// when it ends. An old preview must never silently become an anonymous
// request, or start using a different user's pairing at the same port.
type Pair={binding:string;projectId?:string;issuer?:PagerIssuer;expiresAt:number;check:()=>string;signal:AbortSignal;stop:()=>void};
const pairs=new Map<number,Pair>();
function unavailable():never{
  fail(409,'Check the paired project and ask for a current relay pairing before reviewing again.','RELAY_SCOPE');
}
function scoped(port:number,projectId?:string){
  const entry=pairs.get(port);
  // Do not end another project's pairing on a misdirected request.
  if(entry?.projectId!==undefined&&entry.projectId!==projectId)unavailable();
  return entry;
}
// Bind reviews to this pairing, never a credential or just a listener address.
export function relayBinding(port:number,projectId?:string){
  const entry=scoped(port,projectId);
  entry?.check();
  return entry?.binding;
}
// Clip the displayed one-use consent too. The transport independently
// checks both clocks and current access even if this timestamp is later.
export function relayExpiry(port:number,projectId?:string){
  return scoped(port,projectId)?.expiresAt??Infinity;
}
export function pairedPagerStamp(port:number,projectId:string,source:string,instance?:string){
  const pair=scoped(port,projectId);
  pair?.check();
  if(pair?.issuer){
    if(pair.issuer.source!==source||pair.issuer.instance!==instance)unavailable();
    return pair.issuer.stamp;
  }
}
export function providerRelayHeaders(port:number,projectId?:string):{authorization:string;signal:AbortSignal;issuer?:PagerIssuer}|undefined{
  const entry=scoped(port,projectId);
  if(entry)return {authorization:'Bearer '+entry.check(),signal:entry.signal,...(entry.issuer&&{issuer:entry.issuer})};
}
export function providerRelayState(port:number):'unpaired'|'paired'|'ended'{
  const entry=pairs.get(port);
  if(!entry)return 'unpaired';
  try{entry.check();return 'paired'}catch{return 'ended'}
}
// Settings discovery may invalidate local metadata, but it cannot obtain
// the scoped binding, a credential, or permission to use a paired route.
export function relayDiscovery(port:number){
  const state=providerRelayState(port);
  const pin=digest(['relay.discovery.v1',state,pairs.get(port)?.binding??null]);
  return {pin,ended:state==='ended'};
}
export function pairProviderRelay(input:{port:number;bearer:string;expiresAt:number;projectId?:string;issuer?:PagerIssuer},authorized:()=>boolean){
  const {port,expiresAt}=input,start=Date.now(),remaining=expiresAt-start;
  const projectId=input.projectId===undefined?undefined:id(input.projectId);
  const issuer=input.issuer===undefined?undefined:Object.freeze({...input.issuer});
  let key=input.bearer;
  if(!Number.isSafeInteger(port)||port<1024||port>65535||pairs.has(port)||pairs.size>=32||
     issuer&&(!projectId||typeof issuer.stamp!=='string'||!/^[a-f0-9]{64}$/.test(issuer.stamp)||
       typeof issuer.source!=='string'||!/^urn:rig:pagerduty:[A-Z0-9]{1,32}$/.test(issuer.source)||
       typeof issuer.instance!=='string'||!/^[a-z][a-z0-9-]{0,31}$/.test(issuer.instance))||
     typeof key!=='string'||!/^[a-f0-9]{64}$/.test(key)||!Number.isSafeInteger(expiresAt)||
     remaining<=0||remaining>900000||typeof authorized!=='function')
    throw Error('Invalid provider relay pairing.');
  const until=performance.now()+remaining,abort=new AbortController();
  const timer=setTimeout(stop,remaining).unref();
  function stop(){clearTimeout(timer);key='';abort.abort()}
  function check(){
    try{
      if(!abort.signal.aborted&&Date.now()>=start&&Date.now()<expiresAt&&performance.now()<until&&
        authorized()===true&&!abort.signal.aborted&&Date.now()>=start&&Date.now()<expiresAt&&performance.now()<until)return key;
    }catch{}
    stop();
    return unavailable();
  }
  check();
  pairs.set(port,{binding:randomUUID(),projectId,issuer,expiresAt,check,signal:abort.signal,stop});
  return stop;
}

// Callers reconstruct these paths from reviewed typed selectors. Independently
// constrain the transport to the supported paths and literal loopback address.
function route(path:string){
  if(path.length>2200||path.includes('..')||/[^\x21-\x7e]/.test(path))return false;
  const page=path.match(/^\/rig\/v1\/confluence\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\/spaces\/([1-9]\d{0,15})\/pages\/([1-9]\d{0,15})$/);
  if(page)return !page[1].startsWith('xn--')&&Number.isSafeInteger(Number(page[2]))&&Number.isSafeInteger(Number(page[3]));
  if(isBranchPolicyPath(path)||/^\/incidents\/[A-Z0-9]{1,32}$/.test(path)||
    /^\/repos\/[a-zA-Z0-9-]{1,39}\/[a-zA-Z0-9_.-]{1,100}\/(?:issues|pulls|actions\/runs)\/[1-9]\d{0,15}$/.test(path)||
    /^\/api\/v4\/projects\/[1-9]\d{0,15}\/issues\/[1-9]\d{0,15}$/.test(path)||
    /^\/rest\/api\/3\/issue\/[A-Z][A-Z0-9]{1,31}-[1-9]\d{0,15}$/.test(path))return true;
  const query=path.match(/^\/(loki\/)?api\/v1\/query\?query=([^&]+)&time=([1-9]\d{0,18})$/);
  if(!query)return false;
  try{
    const expression=decodeURIComponent(query[2]);
    if(encodeURIComponent(expression)!==query[2]||expression.length>1152||/[^\x20-\x7e]/.test(expression))return false;
    const selector=query[1]?expression.match(/^count_over_time\((\{.*\}) \|= "(?:error|timeout|restart|rejected)" \[(?:300|900|1800|3600)s\]\)$/):
      expression.match(/^(\{.*\})\[(?:300|900|1800|3600)s\]$/);
    if(!selector||!selector[1].includes('service=')||!selector[1].includes('environment=')||
      !!query[1]===selector[1].includes('__name__='))return false;
    return selector[1].slice(1,-1).split(',').every(pair=>
      /^(?:__name__|service|environment|job|instance|region|namespace|cluster)="[a-zA-Z0-9_.:-]{1,96}"$/.test(pair));
  }catch{return false}
}
const maxBytes = 64*1024;

// Single, bounded read. A fresh socket avoids pooled connections and global
// agent proxy settings. No cookies, forwarded headers, redirects or retries.
export function relayBytes(port:number,path:string,signal:AbortSignal,projectId?:string,observation?:'pull'){
  if(observation!==undefined&&(observation!=='pull'||!/^\/repos\/[^/]+\/[^/]+\/pulls\/[1-9]\d*$/.test(path)))
    throw Error('Invalid review purpose.');
  if(!Number.isSafeInteger(port)||port<1024||port>65535||!route(path))throw Error('Invalid reviewed relay request.');
  signal.throwIfAborted();
  const pair=scoped(port,projectId);
  const issuer=path.startsWith('/incidents/')?pair?.issuer:undefined;
  function current(){
    signal.throwIfAborted();
    if(scoped(port,projectId)!==pair)unavailable();
    return pair?.check();
  }
  current();
  if(pair)signal=AbortSignal.any([signal,pair.signal]);
  return new Promise<Buffer>((resolve, reject) => {
    assertConnectorReady('direct',port);
    let sent=false;
    const outgoing = request({host:'127.0.0.1', port, method:'GET', path,
      agent:false, signal, maxHeaderSize:8192, headers:{Accept:'application/json'}}, response => {
      const refuse = () => { reject(new Error()); response.destroy(); };
      response.on('error', refuse);
      response.on('aborted', refuse);
      if(!sent||response.socket.remoteAddress!=='127.0.0.1'||response.socket.remotePort!==port)return refuse();
      try{current()}catch{return refuse()}
      if(pair&&[401,403,410].includes(response.statusCode??0)){
        pair.stop();
        return refuse();
      }
      const headers = response.headersDistinct;
      if(response.statusCode===200&&!confirmsIssuer(headers['rig-issuer-scope'],issuer)){
        pair?.stop();
        return refuse();
      }
      if(response.statusCode===429){
        reject(pauseConnector('direct',port,headers['retry-after']));
        response.destroy();
        return;
      }
      const type = headers['content-type'], encoding = headers['content-encoding'];
      const length = headers['content-length'], transfer = headers['transfer-encoding'];
      if (response.statusCode !== 200 || headers.location || headers['content-range'] || headers.trailer ||
          type?.length !== 1 || !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(type[0]) ||
          (encoding && (encoding.length !== 1 || encoding[0].toLowerCase() !== 'identity')) ||
          (length ? transfer || length.length !== 1 || !/^[1-9]\d{0,4}$/.test(length[0]) || Number(length[0]) > maxBytes :
            transfer?.length !== 1 || transfer[0].toLowerCase() !== 'chunked')) return refuse();
      const chunks: Buffer[] = [];
      let bytes = 0;
      response.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > maxBytes) return refuse();
        chunks.push(chunk);
      });
      response.on('end', () => {
        try{current()}catch{return refuse()}
        if (signal.aborted || !response.complete || !bytes || response.rawTrailers.length ||
            (length && Number(length[0]) !== bytes)) return refuse();
        resolve(Buffer.concat(chunks, bytes));
      });
    });
    // Bound headers by bytes without silently discarding duplicate fields.
    outgoing.maxHeadersCount = 0;
    outgoing.on('information', () => { reject(new Error()); outgoing.destroy(); });
    outgoing.on('upgrade', (_response, socket) => { socket.destroy(); reject(new Error()); });
    outgoing.on('error', ()=>reject(Error('Relay unavailable.')));
    outgoing.once('socket',socket=>socket.once('connect',()=>{
      try{
        if(socket.remoteAddress!=='127.0.0.1'||socket.remotePort!==port)throw Error();
        assertConnectorReady('direct',port);
        const bearer=current();
        if(bearer)outgoing.setHeader('Authorization','Bearer '+bearer);
        if(bearer&&observation)outgoing.setHeader('Rig-Observation',observation);
        if(issuer)outgoing.setHeader('Rig-If-Issuer',issuerCondition(issuer));
        sent=true;
        outgoing.end();
      }catch(error){reject(error);outgoing.destroy()}
    }));
  });
}
