import {createHash,constants} from 'node:crypto';
import {request} from 'node:https';
import {isIPv4} from 'node:net';
import {checkServerIdentity,rootCertificates,TLSSocket} from 'node:tls';
import {journeyHTML,journeyLimit,journeyOrigin,journeyPath} from './journey-html.ts';
export {journeyHTML,journeyPath} from './journey-html.ts';

export type JourneyTarget={origin:string;address:string;certificateSha256:string};
function publicAddress(value:string){
  if(!isIPv4(value))return false;
  const [a,b,c]=value.split('.').map(Number);
  // Deny local, shared, protocol, documentation, benchmark, multicast,
  // reserved, cloud metadata and special-purpose anycast ranges.
  return ![0,10,127].includes(a)&&a<224&&!(a===100&&b>=64&&b<=127)&&
    !(a===169&&b===254)&&!(a===172&&b>=16&&b<=31)&&value!=='168.63.129.16'&&
    !(a===192&&(b===168||b===0&&(c===0||c===2)||b===31&&c===196||b===52&&c===193||
      b===88&&c===99||b===175&&c===48))&&
    !(a===198&&(b===18||b===19||b===51&&c===100))&&!(a===203&&b===0&&c===113);
}
export function journeyTarget(input:unknown):input is JourneyTarget{
  if(!input||typeof input!=='object'||Array.isArray(input)||
     Object.keys(input).sort().join(' ')!=='address certificateSha256 origin')return false;
  const {origin,address,certificateSha256}=input as JourneyTarget;
  return journeyOrigin(origin)&&typeof address==='string'&&publicAddress(address)&&
    typeof certificateSha256==='string'&&/^[a-f0-9]{64}$/.test(certificateSha256);
}
const forbidden=new Set(['location','refresh','content-range','content-disposition','content-location','set-cookie',
  'set-cookie2','cookie','www-authenticate','proxy-authenticate','authentication-info','proxy-authentication-info',
  'authorization','proxy-authorization','upgrade','trailer','link','alt-svc']);
const sessionHeader=/(?:^|-)(?:auth(?:entication|orization)?|credentials?|session|login|token|cookies?|sso|signed-out|logged-out|(?:access|permission)-(?:denied|revoked|expired)|unauthori[sz]ed|forbidden)(?:-|$)/;
export const journeyHeaderRules=Object.freeze({forbidden:Object.freeze([...forbidden]),session:sessionHeader.source});
// Require explicit framing. An unframed, apparently complete HTML prefix
// could also be a lost connection with the remainder still outstanding.
export function journeyHeaders(raw:readonly string[]){
  if(raw.length%2||raw.length>256)return false;
  const headers=new Map<string,string>();
  for(let i=0;i<raw.length;i+=2){
    const key=raw[i].toLowerCase(),value=raw[i+1];
    if(headers.has(key)||forbidden.has(key)||!/^[a-z0-9-]+$/.test(key)||/[\r\n\0]/.test(value)||
      sessionHeader.test(key))return false;
    headers.set(key,value);
  }
  if(!/^text\/html(?:[ \t]*;[ \t]*charset[ \t]*=[ \t]*(?:utf-8|"utf-8"))?[ \t]*$/i.test(headers.get('content-type')??'')||
    (headers.get('content-encoding')??'identity').toLowerCase()!=='identity')return false;
  const length=headers.get('content-length'),transfer=headers.get('transfer-encoding');
  if(length===undefined)return transfer?.toLowerCase()==='chunked';
  return transfer===undefined&&/^[1-9][0-9]{0,5}$/.test(length)&&Number(length)<=journeyLimit;
}
const unavailable=()=>Error('A complete static page from the approved origin was unavailable.');

// The TLS name is used only for SNI, the Host field and normal certificate
// checks. Connect to one fixed literal with a fresh, non-proxied agent.
export async function journeyTransport(input:JourneyTarget,path:string,signal:AbortSignal,current:()=>boolean,routes:readonly string[]):Promise<Buffer>{
  const target={...input};
  if(!journeyTarget(target)||!journeyPath(path)||target.origin.length+path.length>512||
    !Array.isArray(routes)||routes.length>32||!routes.includes(path))throw unavailable();
  const site={origin:target.origin,routes:[...routes]};
  signal.throwIfAborted();
  const {origin,address,certificateSha256}=target,host=origin.slice(8);
  const start=performance.now(),overall=AbortSignal.timeout(8000);
  const abort=AbortSignal.any([signal,overall]);
  return new Promise<Buffer>((resolve,reject)=>{
    let pinned=false;
    const outgoing=request({host:address,port:443,servername:host,method:'GET',path,agent:false,signal:abort,
      maxHeaderSize:16384,insecureHTTPParser:false,rejectUnauthorized:true,ca:[...rootCertificates],
      ...{ALPNProtocols:['http/1.1'],minVersion:'TLSv1.2' as const},
      secureOptions:constants.SSL_OP_NO_RENEGOTIATION|constants.SSL_OP_NO_COMPRESSION,
      lookup:()=>{throw unavailable()},
      checkServerIdentity(name,cert){
        if(name!==host||checkServerIdentity(host,cert)||!Buffer.isBuffer(cert.raw)||
          createHash('sha256').update(cert.raw).digest('hex')!==certificateSha256)return unavailable();
        pinned=true;
        return undefined;
      },
      headers:{Host:host,Connection:'close',Accept:'text/html','Accept-Encoding':'identity','Accept-Language':'*',
        'Cache-Control':'no-store','User-Agent':'LocalPageReview/1'}
    },response=>{
      response.on('error',stop);
      response.on('aborted',stop);
      if(!pinned||response.statusCode!==200||response.socket.remoteAddress!==address||performance.now()-start>=5000||
         !journeyHeaders(response.rawHeaders))return stop();
      clearTimeout(headers);
      const declared=response.headers['content-length'];
      const chunks:Buffer[]=[];
      let bytes=0;
      response.on('data',(chunk:Buffer)=>{
        if((bytes+=chunk.length)>journeyLimit||abort.aborted||performance.now()-start>=8000)return stop();
        chunks.push(chunk);
      });
      response.on('end',()=>{
        if(!response.complete||response.rawTrailers.length||declared!==undefined&&bytes!==Number(declared))return stop();
        const page=Buffer.concat(chunks,bytes);
        if(!journeyHTML(page,path,site)||abort.aborted||performance.now()-start>=8000)return stop();
        resolve(page);
      });
    });
    const headers=setTimeout(stop,5000).unref();
    function stop(){
      clearTimeout(headers);
      reject(unavailable());
      outgoing.destroy();
    }
    outgoing.maxHeadersCount=0;
    outgoing.setTimeout(5000,stop);
    outgoing.on('information',stop);
    outgoing.on('upgrade',(_,socket)=>{socket.destroy();stop()});
    outgoing.on('error',stop);
    // Never queue the path or headers until the specific socket has
    // completed normal TLS authentication and the leaf pin matched.
    outgoing.once('socket',socket=>{
      if(!(socket instanceof TLSSocket))return stop();
      socket.once('secureConnect',()=>{
        if(!pinned||!socket.authorized||socket.isSessionReused()||socket.remoteAddress!==address||
          abort.aborted||performance.now()-start>=5000)return stop();
        try{if(current()!==true||abort.aborted)return stop();outgoing.end()}catch{stop()}
      });
    });
  }).catch(()=>{throw unavailable()});
}
