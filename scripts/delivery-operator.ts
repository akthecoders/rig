// Local, exclusive owner IPC. The operator launcher's two private pipes
// never become an RPC socket. No credentials, paths or key material in argv.
import {randomUUID} from 'node:crypto';
import {fstatSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {decodeIntegerRecord,digest,id,only,type Data} from '../src/contracts.ts';
import {stateDir} from '../src/config.ts';
import {newRegistry} from '../src/registry.ts';
import {continuity,exclusive,inspectStore} from '../src/storage.ts';
import {newWorkspace} from '../src/rpc.ts';
import {privateItem} from '../src/delivery/broker/journal.ts';
import {ensure} from '../src/isolation/supervisor-policy.ts';
import {deliverySession,verificationCommand,type Exchange} from '../src/operator/session.ts';
import {checkoutCommand,publicationCommand} from '../src/operator/effects.ts';

function channel(){
  ensure(process.argv.length===2&&[0,1].every(n=>fstatSync(n).isFIFO()||fstatSync(n).isSocket()));
  const stop=new AbortController(),signal=stop.signal;
  const abort=()=>stop.abort();
  const timer=setTimeout(abort,15*60*1000);
  let receive:((body:Data)=>void)|undefined,parts:Buffer[]=[],size=0,remaining=16*1024*1024;
  function clear(){for(const part of parts)part.fill(0);parts=[];size=0}
  function frame(chunk:Buffer){
    let all:Buffer|undefined;
    try{
      ensure(receive&&!signal.aborted&&Buffer.isBuffer(chunk));
      const end=chunk.indexOf(10);
      ensure((size+=chunk.length)<=2*1024*1024&&(remaining-=chunk.length)>=0&&(end===-1||end===chunk.length-1));
      parts.push(chunk);
      if(end===-1)return;
      all=Buffer.concat(parts);
      const body=decodeIntegerRecord(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(all.subarray(0,-1)));
      const reply=receive;receive=undefined;
      reply(body);
    }catch{chunk.fill(0);abort()}
    finally{if(all){all.fill(0);clear()}}
  }
  process.on('SIGTERM',abort);process.on('SIGINT',abort);
  process.stdin.on('error',abort).on('end',abort).on('data',frame);
  process.stdout.on('error',abort);
  const send=(value:unknown)=>{
    signal.throwIfAborted();
    const output=JSON.stringify(value);
    ensure(Buffer.byteLength(output)<=4*1024*1024);
    process.stdout.write(output+'\n');
  };
  const ask:Exchange=async(prompt,external)=>{
    const combined=AbortSignal.any([signal,external,AbortSignal.timeout(90_000)]);
    const promptId=randomUUID();
    ensure(!receive&&!combined.aborted);
    const result=await new Promise<Data>((resolve,reject)=>{
      const cancel=()=>{receive=undefined;abort();reject(Error())};
      combined.addEventListener('abort',cancel,{once:true});
      receive=body=>{combined.removeEventListener('abort',cancel);resolve(body)};
      send({version:1,promptId,prompt});
    });
    only(result,'version promptId response');
    ensure(!combined.aborted&&result.version===1&&result.promptId===promptId&&result.response&&
      typeof result.response==='object'&&!Array.isArray(result.response));
    return result.response;
  };
  return {signal,send,ask,close(){
    abort();clearTimeout(timer);clear();
    process.stdin.pause();process.stdin.off('data',frame);process.stdin.destroy();
  }};
}

async function operate(io:ReturnType<typeof channel>){
  const {ask,signal,send}=io;
  const opening=await ask({kind:'reference'},signal);
  const profileId=id(opening.profileId),projectId=id(opening.scope?.projectId);
  const path=join(stateDir,'registry.sqlite');
  const location=privateItem(stateDir,true),file=privateItem(path,false);
  privateItem(join(stateDir,'continuity.sqlite'),false);
  ensure(!!process.env.HARNESS_HOME&&!process.env.HARNESS_TEAM_URL&&!process.env.HARNESS_TEAM_TOKEN&&
    !process.env.HARNESS_SYNC_URL&&!process.env.HARNESS_SYNC_TOKEN&&!exclusive());
  const read=new DatabaseSync(path,{readOnly:true,allowExtension:false});
  try{
    ensure(read.prepare('SELECT profile_id FROM store_identity').get()?.profile_id===profileId);
  }finally{read.close()}
  await inspectStore(path,{team:false});
  const registry=newRegistry(path);
  try{
    const identity=()=>registry.db.prepare('SELECT profile_id,device_id,principal_id,generation FROM store_identity').get();
    const profile=digest(identity());
    const bound=()=>privateItem(stateDir,true)===location&&privateItem(path,false)===file&&
      identity()?.profile_id===profileId&&digest(identity())===profile;
    const connected=()=>!signal.aborted;
    const live=()=>connected()&&bound();
    ensure(live()&&registry.db.prepare('SELECT 1 FROM git_identity WHERE project_id=?').get(projectId)&&
      !registry.db.prepare('SELECT 1 FROM lab_projects WHERE project_id=?').get(projectId)&&
      !registry.db.prepare('SELECT 1 FROM explicit_shares WHERE project_id=?').get(projectId)&&
      !registry.db.prepare('SELECT 1 FROM sync_links WHERE id=?').get(projectId));
    let history:ReturnType<typeof continuity>|undefined,release:(()=>void)|undefined;
    const workspace=newWorkspace(registry,stateDir,undefined,()=>history?.advance());
    try{
      history=continuity(registry.db,stateDir);
      const project=registry.get(projectId);
      ensure(live()&&project.available);
      const pin=digest(['rig.operator.checkout.v1',profile,project.revision,opening]);
      const grant=await ask({kind:'read-git-revision',profileId,projectId,projectRevision:project.revision,
        pin,processOnly:true},signal);
      only(grant,'pin confirmed');
      ensure(grant.pin===pin&&grant.confirmed===true&&live());
      release=registry.pinOperatorCheckout(projectId,project.revision);
      const opened=await deliverySession(workspace,{home:stateDir,profileId,profile,live:bound,connected},opening,ask);
      try{
        const {session,receipt}=opened;
        if(!session){send(receipt);return}
        let last:unknown=receipt;
        for(let n=0;n<64;n++){
          const q=await ask({kind:'command',last},signal);
          ensure(live()&&typeof q.action==='string');
          if(q.action==='close'){only(q,'action');send({version:1,status:'closed'});return}
          last=q.action.startsWith('checkout.')?await checkoutCommand(session,q,ask,signal):
            q.action.startsWith('publication.')?await publicationCommand(session,q,ask,signal):
            await verificationCommand(session,q,signal);
          history.advance();
        }
        send({version:1,status:'closed',last});
      }finally{opened.close()}
    }finally{release?.();workspace.close();history?.close()}
  }finally{registry.close()}
}

if(import.meta.main){
  process.umask(0o077);
  let io:ReturnType<typeof channel>|undefined;
  try{io=channel();await operate(io)}
  catch{
    process.stderr.write('Operator review unavailable or interrupted. Retain all records and reconcile any uncertain operation before proceeding.\n');
    process.exitCode=1;
  }finally{io?.close()}
}
