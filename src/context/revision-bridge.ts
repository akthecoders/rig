import {request} from 'node:http';
import {decodeIntegerRecord,fail,only,type Data} from '../contracts.ts';
import {record,type DeploymentRevision,type RemoteRef} from './model.ts';
import {deploymentObservation,remoteObservation} from './revisions.ts';

export type RevisionTarget={sourceId:string;repositorySourceId:string;repository:string;port:number;
  ref:string;service?:string;environment?:string};
export type Observations={remote:RemoteRef;deployment?:DeploymentRevision};
const maxBytes=16*1024;

// Only the port is configurable. The bridge receives no request body, local
// identifiers, query parameters, credentials, cookie jar or forwarded headers.
function read(port:number,signal:AbortSignal){
  return new Promise<Buffer>((resolve,reject)=>{
    const outgoing=request({host:'127.0.0.1',port,path:'/rig/v1/revisions',method:'GET',agent:false,signal,
      headers:{Accept:'application/json'},maxHeaderSize:8192},res=>{
      const refuse=()=>{reject(new Error());res.destroy()};
      res.on('error',refuse);
      res.on('aborted',refuse);
      const length=Number(res.headers['content-length']??0),encoding=res.headers['content-encoding'];
      const transfer=res.headers['transfer-encoding'];
      const types=res.rawHeaders.filter((key,index)=>index%2===0&&key.toLowerCase()==='content-type');
      if(res.statusCode!==200||types.length!==1||res.headers['content-range']!==undefined||
        transfer!==undefined&&transfer.toLowerCase()!=='chunked'||
        !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(res.headers['content-type']??'')||
        encoding!==undefined&&encoding!=='identity'||!Number.isSafeInteger(length)||length<0||length>maxBytes)return refuse();
      const chunks:Buffer[]=[];
      let bytes=0;
      res.on('data',(chunk:Buffer)=>{
        bytes+=chunk.length;
        if(bytes>maxBytes)return refuse();
        chunks.push(chunk);
      });
      res.on('end',()=>{
        if(!res.complete||!bytes||res.rawTrailers.length||signal.aborted)return refuse();
        resolve(Buffer.concat(chunks,bytes));
      });
    });
    outgoing.on('upgrade',(_response,socket)=>{socket.destroy();reject(new Error())});
    outgoing.on('error',reject);
    outgoing.end();
  });
}

export async function readRevisions(target:RevisionTarget,abort:AbortSignal):Promise<Observations>{
  if(!Number.isSafeInteger(target.port)||target.port<1||target.port>65535)fail(400,'Choose a valid local port.');
  const signal=AbortSignal.any([abort,AbortSignal.timeout(4000)]);
  let data:Data;
  try{
    const bytes=await read(target.port,signal);
    signal.throwIfAborted();
    data=decodeIntegerRecord(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  }catch{
    fail(503,'The local revision bridge did not provide a complete JSON response.');
  }
  const {repositorySourceId}=target;
  only(data,target.service?'version repository remote deployment':'version repository remote');
  const remote=remoteObservation({...record(data.remote,'ref commit observedAt'),repositorySourceId});
  if(data.version!==1||data.repository!==target.repository||!remote||remote.ref!==target.ref||
    typeof data.remote.observedAt!=='number')fail(400,'The bridge must report the reviewed repository and branch.');
  if(!target.service)return {remote};
  const deployment=deploymentObservation({...record(data.deployment,'service environment deploymentId artifact commit observedAt'),
    repositorySourceId});
  if(!deployment||deployment.service!==target.service||deployment.environment!==target.environment||
    /[:@]/.test(deployment.deploymentId)||
    typeof data.deployment.observedAt!=='number')fail(400,'The bridge must report the reviewed service and environment.');
  return {remote,deployment};
}
