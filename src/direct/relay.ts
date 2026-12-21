import {request} from 'node:http';
import {assertConnectorReady,pauseConnector} from '../connector-pacing.ts';
import {isBranchPolicyPath} from './branch-policy.ts';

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
export function relayBytes(port:number,path:string,signal:AbortSignal){
  if(!Number.isSafeInteger(port)||port<1024||port>65535||!route(path))throw Error('Invalid reviewed relay request.');
  signal.throwIfAborted();
  return new Promise<Buffer>((resolve, reject) => {
    assertConnectorReady('direct',port);
    const outgoing = request({host:'127.0.0.1', port, method:'GET', path,
      agent:false, signal, maxHeaderSize:8192, headers:{Accept:'application/json'}}, response => {
      const refuse = () => { reject(new Error()); response.destroy(); };
      response.on('error', refuse);
      response.on('aborted', refuse);
      const headers = response.headersDistinct;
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
        if (signal.aborted || !response.complete || !bytes || response.rawTrailers.length ||
            (length && Number(length[0]) !== bytes)) return refuse();
        resolve(Buffer.concat(chunks, bytes));
      });
    });
    // Bound headers by bytes without silently discarding duplicate fields.
    outgoing.maxHeadersCount = 0;
    outgoing.on('information', () => { reject(new Error()); outgoing.destroy(); });
    outgoing.on('upgrade', (_response, socket) => { socket.destroy(); reject(new Error()); });
    outgoing.on('error', reject);
    outgoing.end();
  });
}
