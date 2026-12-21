import {request} from 'node:http';
import {randomUUID} from 'node:crypto';
import {lstatSync,openSync,readFileSync,readdirSync,writeFileSync,fsyncSync,closeSync,renameSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {socketPath,stateDir} from './config.ts';
import {id,isRecord,only,type Data} from './contracts.ts';
import {changes,localOnly} from './operations.ts';

export function verifyLocalSocket(){
  const s=lstatSync(stateDir),socket=lstatSync(socketPath);
  if(!s.isDirectory()||s.uid!==process.getuid?.()||(s.mode&0o077)||!socket.isSocket()||
    socket.uid!==s.uid||(socket.mode&0o777)!==0o600)throw Error('Refusing an untrusted local socket.');
}
function transport(path:string,input:object,timeout=5000,signal?:AbortSignal):Promise<Data>{
  return new Promise((resolve,reject)=>{
    try{verifyLocalSocket()}catch{return reject(Error('Cannot reach a private local registry. Start the daemon first.'))}
    const raw=JSON.stringify(input);
    if(Buffer.byteLength(raw)>262144)return reject(Error('Request too large.'));
    const deadline=AbortSignal.timeout(timeout);
    const req=request({socketPath,method:'POST',path,agent:false,signal:signal?AbortSignal.any([deadline,signal]):deadline,headers:{'Content-Type':'application/json'}},res=>{
      const chunks:Buffer[]=[];let n=0;
      res.on('data',x=>{n+=x.length;if(n>1048576)res.destroy(Error('Response too large.'));else chunks.push(x)});
      res.on('error',reject);
      res.on('end',()=>{try{
        const x=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
        if(path==='/v2/rpc'&&(!isRecord(x)||!isRecord(x.ok?x.result:x.error)||(res.statusCode===200)!==x.ok))throw Error();
        if(path==='/v2/rpc'&&x.ok&&'managedView' in x.result)throw Error();
        if(path==='/v1/registry'&&res.statusCode!==200)reject(Error(x.error));
        else if(path==='/v2/rpc'&&(x.version!==2||x.requestId!==(input as Data).requestId||typeof x.ok!=='boolean'))reject(Error('Invalid response.'));
        else resolve(x);
      }catch{reject(Error('Malformed local response.'))}});
    });
    req.setTimeout(timeout,()=>req.destroy(Error('Local registry did not respond.')));
    req.on('error',()=>reject(Error('Cannot reach the local registry. Start the daemon first.')));
    req.end(raw);
  });
}
export function call<T>(input:object):Promise<T>{return transport('/v1/registry',input) as Promise<T>}
function send(q:Data,signal?:AbortSignal){
  // Model requests may need longer. Confirmed writes keep the ordinary deadline.
  return transport('/v2/rpc',{version:2,requestId:randomUUID(),...q},q.operation==='assistant.drive'||q.operation==='research.select'||q.operation==='research.answer'||q.operation==='goal.options'||q.operation==='delivery.changePreview'?62_000:undefined,signal);
}
const markers=new Map<string,Data>();
const record=(path:string,values:Data)=>{
  const file=path+'.'+randomUUID(),fd=openSync(file,'wx',0o600);
  try{writeFileSync(fd,JSON.stringify(values));fsyncSync(fd)}finally{closeSync(fd)}
  renameSync(file,path);
  const dir=openSync(stateDir,'r');try{fsyncSync(dir)}finally{closeSync(dir)}
};
async function resolveMarkers(account:Data){
  const unresolved:Data[]=[];
  for(const file of readdirSync(stateDir).filter(s=>/^pending-[0-9a-f-]{36}\.json$/.test(s))){
    const path=join(stateDir,file);
    let m;
    try{
      if(!lstatSync(path).isFile())throw Error();
      m=JSON.parse(readFileSync(path,'utf8'));
      if(!isRecord(m))throw Error();
      only(m,'requestId profileId principalId deviceId generation operation projectId taskId workItemId documentId');
      if(!changes.has(m.operation)||file!=='pending-'+id(m.requestId)+'.json')throw Error();
      for(const key of Object.keys(m))if(key!=='operation')id(m[key]);
      if(m.profileId!==account.profileId||m.principalId!==account.principalId||m.deviceId!==account.deviceId||m.generation!==account.generation)throw Error();
    }catch(e){
      if((e as NodeJS.ErrnoException).code==='ENOENT')continue;
      unresolved.push({invalid:true});continue;
    }
    const response=await send({operation:'request.status',projectId:m.projectId,input:{originalRequestId:m.requestId,contextId:account.contextId}});
    if(response.ok&&response.result.operation===m.operation&&['committed','cancelled'].includes(response.result.status)){
      try{unlinkSync(path)}catch{}
    }else unresolved.push({...m,canFence:localOnly(m.operation)});
  }
  return unresolved;
}
export async function rpc(q:Data,signal?:AbortSignal):Promise<Data>{
  const requestId=id(q.requestId??randomUUID()),msg={...q,requestId};
  if(!changes.has(q.operation)){
    const response=await send(msg,q.operation==='research.select'||q.operation==='research.answer'||q.operation==='goal.options'||q.operation==='delivery.changePreview'?signal:undefined);
    if(q.operation==='project.list'&&response.ok){
      const result=response.result;
      markers.set(result.contextId,result);
      result.pending=await resolveMarkers(result);
    }
    return response;
  }
  const contextId=q.input?.contextId;
  if(!contextId)return send(msg);
  const account=markers.get(contextId)??(await send({operation:'context.get',input:{contextId}})).result;
  if(!account)throw Error('Open a new local session before saving.');
  const {profileId,principalId,deviceId,generation}=account;
  const pending=await resolveMarkers(account);
  if(pending.some(m=>m.invalid||m.projectId===q.projectId&&(!m.taskId||!q.input.taskId||m.taskId===q.input.taskId))){
    return {version:2,requestId,ok:false,error:{code:'UNRESOLVED',message:'An earlier edit needs reconciliation before another change.'}};
  }
  for(const value of [q.projectId,q.input.taskId,q.input.workItemId,q.input.documentId])if(value!==undefined)id(value);
  const marker=join(stateDir,'pending-'+requestId+'.json');
  record(marker,{requestId,profileId,principalId,deviceId,generation,operation:q.operation,projectId:q.projectId,
    taskId:q.input.taskId,workItemId:q.input.workItemId,documentId:q.input.documentId});
  let reply;
  try{reply=await send(msg)}
  catch{
    try{
      const response=await send({operation:'request.status',projectId:q.projectId,input:{contextId,originalRequestId:requestId}});
      if(response.ok&&response.result.status==='committed'&&response.result.operation===q.operation)
        reply={version:2,requestId,ok:true,result:{...response.result.receipt,recovered:true}};
    }catch{}
    if(!reply)throw Error('Unresolved local request '+requestId+'. Reopen the workspace to check its receipt before editing.');
  }
  if(reply.ok||reply.error?.code!=='INTERNAL')try{unlinkSync(marker)}catch{}
  return reply;
}
// The managed board is only consumed by the clearing-capable web bridge.
// Never expose this response via generic rpc/invoke, journal or CLI output.
export async function transientBoard(input:Data,projectId?:string,research=false){
  const requestId=randomUUID();
  const reply=await transport('/v2/view',{operation:research?'research.stage':projectId===undefined?'team.directory':'team.list',version:2,requestId,projectId,input});
  if(reply.version===2&&reply.requestId===requestId&&reply.ok===false&&
    ['INVALID_CONTEXT','ACCESS_DENIED','NOT_AVAILABLE','UNAUTHENTICATED','PROFILE_MISMATCH','STALE_REVISION'].includes(reply.error?.code))
    throw Object.assign(Error('Team view expired. Reconnect to refresh.'),{code:reply.error.code});
  const view=reply.result?.managedView;
  if(reply.version!==2||reply.ok!==true||reply.requestId!==requestId||!isRecord(view)||
     view.scopeId!==(projectId??'directory')||view.contextId!==input.contextId||view.validForMs!==reply.result.validForMs||
     !Number.isSafeInteger(view.validForMs)||view.validForMs<=0||view.validForMs>5000)
    throw Error('Team view expired. Reconnect to refresh.');
  return reply.result as Data;
}
export async function invoke(operation:string,input:Data={},projectId?:string,signal?:AbortSignal){
  const r=await rpc({operation,projectId,input},signal);
  if(!r.ok)throw Object.assign(new Error(r.error.message),{code:r.error.code});
  return r.result as Data;
}
