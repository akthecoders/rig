// Fixed, unactivated local broker. No CLI or inherited Docker context.
// Nothing here grants admission. This distinct profile requires its own
// independent review, including the volume transfer and guest watchdog.
import {request,type ClientRequest} from 'node:http';
import {userInfo} from 'node:os';
import {join} from 'node:path';
import {isDeepStrictEqual as same} from 'node:util';
import {decodeProvider} from '../contracts.ts';
import {evaluateContainer,gateStatus,GUEST_IMAGE,runtimeDigest,WORKER_SPEC} from '../isolation.ts';
import {fixedEngineApi as api} from './installation.ts';
import {nodeArchive,verifyNodeArchive} from './supervisor-archive.ts';
import {installedContext,type Cleanup,type Context,type Runtime} from './supervisor.ts';
import {ensure,hash,supervisorDigest,supervisorJob,type NodeJob} from './supervisor-policy.ts';

const mount='/workspace';
const label='rig.node';
const node='/usr/local/bin/node';
// Constant guest code, included in the reviewed source pin. Recheck the
// absolute expiry in the guest before any project code. A late Engine
// start cannot reset the clock. Replace PID 1 with a kernel-timed watchdog,
// keeping a margin for clock skew and setup. No project module is loaded
// in the process computing this bound. There is no fallback on failure.
const watchdog=String.raw`
'use strict';
const stop=()=>process.exit(125);
const [exe,start,end,path]=process.argv;
const env={HOME:'/nonexistent',HOSTNAME:'rig-worker',NODE_VERSION:'24.24.0',YARN_VERSION:'1.22.22',
  PATH:'/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'};
if(process.env.PWD!==undefined)env.PWD='/workspace';
if(process.pid!==1||process.getuid()!==65534||process.getgid()!==65534||process.cwd()!=='/workspace'||
   Object.keys(process.env).length!==Object.keys(env).length||
   !Object.keys(env).every(key=>process.env[key]===env[key])||
   exe!=='/usr/local/bin/node'||process.argv.length!==4||typeof process.execve!=='function'||
   !/^[1-9]\d{12}$/.test(start)||!/^[1-9]\d{12}$/.test(end)||+end<=+start||+end-start>180000||
   !/^\/workspace\/[a-zA-Z0-9_@. /-]{1,96}$/.test(path)||path.split('/').slice(2).some(p=>!p||p.startsWith('.')))stop();
const now=Date.now(),remaining=Number(end)-now-500;
if(now<Number(start)-250||!Number.isSafeInteger(remaining)||remaining<1||remaining>180000)stop();
process.execve('/usr/bin/timeout',['/usr/bin/timeout','--foreground','--signal=KILL','--',
  (remaining/1000).toFixed(3)+'s',exe,'--test','--test-concurrency=1','--test-reporter=tap','--',path],env);
stop();
`;
const volume=(ctx:Cleanup)=>'rig-node-'+ctx.review.runId;
type Role='stageId'|'guestId';
type Inspectable=Cleanup&{job:NodeJob;current?:()=>void};
const name=(ctx:Cleanup,role:Role)=>'rig-gate-node-'+ctx.review.runId+'-'+role;
const labels=(ctx:Cleanup)=>({[label]:ctx.review.runId});

function socket(ctx:Cleanup){
  ensure(installedContext(ctx)&&ctx.review.supervisorDigest===supervisorDigest());
  ctx.signal.throwIfAborted();
  if(ctx.lease.endpoint==='system-socket')return '/var/run/docker.sock';
  const home=userInfo().homedir;
  ensure(process.platform==='darwin'&&ctx.lease.endpoint==='docker-desktop-socket'&&home.startsWith('/Users/'));
  return join(home,'.docker/run/docker.sock');
}

// Never queue an Engine mutation or archive before the socket connects.
// Cleanup carries only witnessed ownership, not a live execution grant.
function connected(ctx:Cleanup,req:ClientRequest,signal:AbortSignal,write:()=>void){
  req.once('socket',connection=>{
    const send=()=>{
      try{
        if('current' in ctx)(ctx as Context).current();
        ensure(installedContext(ctx)&&!req.destroyed&&!connection.destroyed&&!signal.aborted);
        write();
      }catch{req.destroy(Error('Broker permission unavailable.'))}
    };
    if(connection.connecting)connection.once('connect',send);
    else send();
  });
}

async function call(ctx:Cleanup,method:'GET'|'POST'|'DELETE'|'PUT',path:string,expect:number[],body?:unknown,
  beforeWrite?:()=>void){
  const data=Buffer.isBuffer(body)?body:body===undefined?undefined:Buffer.from(JSON.stringify(body));
  const signal=AbortSignal.any([ctx.signal,AbortSignal.timeout(4000)]);
  return new Promise<{status:number;bytes:Buffer}>((resolve,reject)=>{
    const req=request({socketPath:socket(ctx),method,path:api+path,signal,agent:false,
      headers:{'Content-Length':data?.length??0,'Content-Type':Buffer.isBuffer(body)?'application/x-tar':'application/json'}},
    response=>{
      const chunks:Buffer[]=[];
      let size=0;
      response.on('error',reject);
      response.on('data',(b:Buffer)=>{
        if((size+=b.length)>1048576)response.destroy(Error('Oversize response.'));
        else chunks.push(b);
      });
      response.on('end',()=>{
        const status=response.statusCode??0;
        if(!response.complete||size>1048576||!expect.includes(status))reject(Error('Unexpected response.'));
        else resolve({status,bytes:Buffer.concat(chunks)});
      });
    });
    req.on('error',reject);
    connected(ctx,req,signal,()=>{
      beforeWrite?.();
      req.end(data);
    });
  });
}
const json=(bytes:Buffer)=>decodeProvider(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
async function get(ctx:Cleanup,path:string){
  return json((await call(ctx,'GET',path,[200])).bytes);
}

// Bind the endpoint, kernel, image and runtime inventory to the same
// recorded gate as the diagnostic, plus the independent authorization.
async function identity(ctx:Cleanup){
  const i=await get(ctx,'/info');
  const clock=Date.parse(i.SystemTime);
  if('current' in ctx)ensure(Number.isSafeInteger(clock)&&Math.abs(clock-Date.now())<=250);
  const image=await get(ctx,'/images/'+encodeURIComponent(GUEST_IMAGE)+'/json');
  ensure(i.OSType==='linux'&&image.Os==='linux'&&['amd64','arm64'].includes(image.Architecture)&&
    typeof image.Id==='string'&&/^sha256:[0-9a-f]{64}$/.test(image.Id)&&
    Array.isArray(image.RepoDigests)&&image.RepoDigests.includes(GUEST_IMAGE));
  const guest={endpoint:ctx.lease.endpoint,serverVersion:i.ServerVersion,operatingSystem:i.OperatingSystem,
    kernel:i.KernelVersion,architecture:i.Architecture,cgroupVersion:i.CgroupVersion,
    securityOptions:i.SecurityOptions,runtime:WORKER_SPEC.runtime,image:image.Id+' linux/'+image.Architecture};
  ensure(runtimeDigest(guest)===ctx.lease.runtimeDigest&&gateStatus(undefined,guest).state==='passed');
  return {guest,imageId:String(image.Id)};
}

function config(ctx:Inspectable,role:Role){
  const s=WORKER_SPEC;
  const {requestedAt,maxSeconds}=ctx.review;
  const expiresAt=Math.min(requestedAt+maxSeconds*1000,ctx.lease.expiresAt,ctx.deadline??Infinity);
  return {
    Image:GUEST_IMAGE,Labels:labels(ctx),User:s.user,WorkingDir:mount,Hostname:s.hostname,
    Entrypoint:[node],Cmd:['--no-warnings','--input-type=commonjs','--eval',watchdog,'--',
      String(requestedAt),String(expiresAt),mount+'/'+ctx.job.testPath],
    AttachStdout:true,AttachStderr:true,AttachStdin:false,OpenStdin:false,Tty:false,
    Env:['HOME=/nonexistent'],HostConfig:{
      Runtime:s.runtime,CgroupnsMode:'private',NetworkMode:s.network,IpcMode:s.ipc,
      ReadonlyRootfs:true,CapDrop:[s.capDrop],SecurityOpt:[s.noNewPrivileges],
      Devices:[],PortBindings:{},PublishAllPorts:false,
      Memory:s.memoryBytes,MemorySwap:s.memoryBytes,PidsLimit:s.pidsLimit,NanoCpus:1_000_000_000,
      LogConfig:{Type:s.logDriver,Config:{}},RestartPolicy:{Name:'no',MaximumRetryCount:0},
      Mounts:[{Type:'volume',Source:volume(ctx),Target:mount,ReadOnly:role==='guestId',VolumeOptions:{NoCopy:true}}]
    }
  };
}
function validVolume(ctx:Cleanup,row:any){
  ensure(row.Name===volume(ctx)&&same(row.Labels,labels(ctx))&&row.Driver==='local'&&row.Scope==='local'&&
    (row.Options===null||same(row.Options,{}))&&typeof row.Mountpoint==='string'&&
    row.Mountpoint.endsWith('/volumes/'+volume(ctx)+'/_data'));
}
function owned(ctx:Cleanup,role:Role,container:any){
  ensure(hash(ctx.resources[role])&&container.Id===ctx.resources[role]&&container.Name==='/'+name(ctx,role)&&
    same(container.Config.Labels,labels(ctx))&&container.Config.Image===GUEST_IMAGE);
}
async function inspect(ctx:Inspectable,role:Role){
  ctx.current?.();
  ensure(supervisorJob(ctx.job).jobDigest===ctx.review.jobDigest);
  const {guest,imageId}=await identity(ctx);
  const vol=await get(ctx,'/volumes/'+volume(ctx));
  validVolume(ctx,vol);
  const id=ctx.resources[role];
  ensure(hash(id));
  const item=await get(ctx,'/containers/'+id+'/json');
  owned(ctx,role,item);
  const expected=config(ctx,role),h=item.HostConfig,c=item.Config;
  const checks=evaluateContainer(item,{imageId,guest,containerId:id,runId:name(ctx,role).slice('rig-gate-'.length),
    export:'',artifacts:'',argv:[]});
  // The diagnostic's host scratch binds and stdin script are forbidden.
  // Replace those exact checks with a single private engine volume and
  // non-interactive fixed argv. All other gate checks remain mandatory.
  // The engine omits false ReadOnly in some API versions. Verify the
  // actual writable bit and driver separately from the requested mount.
  const mounts=Array.isArray(h.Mounts)&&h.Mounts.length===1?[{ReadOnly:false,...h.Mounts[0]}]:[];
  const alternatives:Record<string,boolean>={
    'container.command':same(c.Entrypoint,expected.Entrypoint)&&same(c.Cmd,expected.Cmd)&&
      item.Path===node&&same(item.Args,expected.Cmd)&&c.WorkingDir===mount&&c.Hostname===expected.Hostname&&
      c.OpenStdin===false&&c.Tty===false&&c.Healthcheck==null&&c.AttachStdin===false&&
      c.AttachStdout===true&&c.AttachStderr===true,
    'container.binds':(h.Binds===null||same(h.Binds,[]))&&c.Volumes===null&&
      same(mounts,expected.HostConfig.Mounts),
    'container.mounts':Array.isArray(item.Mounts)&&item.Mounts.length===1&&
      item.Mounts[0].Type==='volume'&&item.Mounts[0].Name===volume(ctx)&&item.Mounts[0].Destination===mount&&
      item.Mounts[0].Driver==='local'&&item.Mounts[0].Source===vol.Mountpoint&&item.Mounts[0].RW===(role==='stageId')
  };
  ensure(checks.length===17&&new Set(checks.map(c=>c.name)).size===17&&
    checks.every(c=>Object.hasOwn(alternatives,c.name)?alternatives[c.name]:c.ok));
  ctx.current?.();
}
async function create(ctx:Context,role:Role){
  ctx.reserve(role);
  const result=json((await call(ctx,'POST','/containers/create?name='+name(ctx,role),[201],config(ctx,role))).bytes);
  ctx.own(role,result.Id);
  ensure(result.Warnings===null||same(result.Warnings,[]));
  await inspect(ctx,role);
}
async function remove(ctx:Cleanup,role:Role){
  const id=ctx.resources[role];
  if(!id)return;
  ensure(hash(id));
  const path='/containers/'+id;
  const observed=await call(ctx,'GET',path+'/json',[200,404]);
  if(observed.status===404)return;
  owned(ctx,role,json(observed.bytes));
  await call(ctx,'DELETE',path+'?force=true',[204]);
  ensure((await call(ctx,'GET',path+'/json',[404])).status===404);
}
async function prepare(ctx:Context){
  ctx.current();
  await identity(ctx);
  const path='/volumes/'+volume(ctx);
  await call(ctx,'GET',path,[404]);
  ctx.reserve('volume');
  const created=json((await call(ctx,'POST','/volumes/create',[201],
    {Name:volume(ctx),Driver:'local',Labels:labels(ctx)})).bytes);
  validVolume(ctx,created);
  ctx.own('volume',created.Name);
  await create(ctx,'stageId');
  // The writer is never started. Copy only the reviewed regular-file
  // archive, then remove that writable attachment before guest creation.
  await call(ctx,'PUT','/containers/'+ctx.resources.stageId+'/archive?path=/workspace&noOverwriteDirNonDir=true',
    [200],nodeArchive(ctx.job));
  await remove(ctx,'stageId');
  await create(ctx,'guestId');
  verifyNodeArchive(ctx.job,(await call(ctx,'GET',
    '/containers/'+ctx.resources.guestId+'/archive?path=/workspace/.',[200])).bytes);
  ctx.inspected();
}

// Docker's non-TTY attach format has an eight-byte header per frame.
// Consume only bounded stdout/stderr, never arbitrary control channels.
function attach(ctx:Context,path:string){
  return new Promise<{output:Promise<Buffer>;close:()=>void;begin:()=>void}>((resolve,reject)=>{
    const req=request({socketPath:socket(ctx),agent:false,method:'POST',signal:ctx.signal,
      path:api+path+'/attach?stream=1&stdout=1&stderr=1',headers:{Connection:'Upgrade',Upgrade:'tcp'}});
    req.on('error',reject);
    req.on('response',response=>{response.destroy();reject(Error('Attach unavailable.'))});
    req.on('upgrade',(response,stream,head)=>{
      if(response.statusCode!==101||response.headers.upgrade?.toLowerCase()!=='tcp'||ctx.signal.aborted||head.length){
        stream.destroy();reject(Error('Attach unavailable.'));return;
      }
      let started=false,closed=false;
      const close=()=>{closed=true;stream.destroy()};
      const ready=()=>ensure(!started&&!closed&&!ctx.signal.aborted&&!stream.destroyed&&
        !stream.errored&&stream.readable&&!stream.readableEnded&&stream.readableLength===0);
      const begin=()=>{
        ready();
        ctx.beforeLaunch();
        ready();
        started=true;
      };
      const output=new Promise<Buffer>((finished,failed)=>{
        const buffer=Buffer.alloc(ctx.review.maxOutputBytes);
        const header=Buffer.alloc(8);
        let used=0,inHeader=0,remaining=0;
        const consume=(b:Buffer)=>{
          if(!started||closed){close();failed(Error('Unexpected output.'));return}
          let offset=0;
          while(offset<b.length){
            if(!remaining){
              const n=b.copy(header,inHeader,offset,offset+8-inHeader);
              offset+=n;inHeader+=n;
              if(inHeader<8)continue;
              inHeader=0;remaining=header.readUInt32BE(4);
              if(![1,2].includes(header[0])||header.readUIntBE(1,3)!==0||remaining<1||
                remaining+used>buffer.length){failed(Error('Unbounded output.'));close();return}
            }
            const n=b.copy(buffer,used,offset,offset+remaining);
            remaining-=n;offset+=n;used+=n;
          }
        };
        req.on('error',error=>{close();failed(error)});
        stream.on('error',error=>{close();failed(error)});
        stream.once('end',()=>{
          closed=true;
          if(!started||inHeader||remaining)failed(Error('Incomplete output.'));
          else finished(buffer.subarray(0,used));
        });
        stream.once('close',()=>{
          closed=true;
          ctx.signal.removeEventListener('abort',close);
          failed(Error('Interrupted output.'));
        });
        ctx.signal.addEventListener('abort',close,{once:true});
        stream.on('data',consume);
      });
      void output.catch(()=>{}); // May close before the start response.
      resolve({output,close,begin});
    });
    connected(ctx,req,ctx.signal,()=>req.end());
  });
}

async function execute(ctx:Context){
  const path='/containers/'+ctx.resources.guestId;
  const attached=await attach(ctx,path);
  try{
    await inspect(ctx,'guestId');
    // Check the daemon clock again after preparing the attach channel.
    const time=Date.parse((await get(ctx,'/info')).SystemTime);
    const [,output]=await Promise.all([call(ctx,'POST',path+'/start',[204],undefined,()=>{
      attached.begin();
      ensure(Number.isSafeInteger(time)&&Math.abs(time-Date.now())<=250&&
        Math.min(ctx.lease.expiresAt,ctx.review.requestedAt+ctx.review.maxSeconds*1000,ctx.deadline??Infinity)>Date.now()+500);
    }),attached.output]);
    const item=await get(ctx,path+'/json');
    owned(ctx,'guestId',item);
    const state=item.State;
    ensure(state.Status==='exited'&&state.Pid===0&&state.Error===''&&item.RestartCount===0&&
      ['Running','Paused','Restarting','OOMKilled','Dead'].every(k=>state[k]===false));
    return {output,exitCode:state.ExitCode,startedAt:Date.parse(state.StartedAt),stoppedAt:Date.parse(state.FinishedAt)};
  }finally{attached.close()}
}
// Only called after a durable stop decision. Recover an ambiguous create
// by exact ownership, label, role, immutable identity and full inspection,
// never by a guessed name. This path cannot start a recovered container.
async function recover(ctx:Inspectable,role:'volume'|Role){
  await identity(ctx);
  if(role==='volume'){
    const vol=await get(ctx,'/volumes/'+volume(ctx));
    validVolume(ctx,vol);
    return volume(ctx);
  }
  ensure(ctx.resources.volume===volume(ctx));
  const filters=encodeURIComponent(JSON.stringify({label:[label+'='+ctx.review.runId]}));
  const list=await call(ctx,'GET','/containers/json?all=1&filters='+filters,[200]);
  const {rows}=decodeProvider('{"rows":'+new TextDecoder('utf-8',{fatal:true}).decode(list.bytes)+'}');
  ensure(Array.isArray(rows)&&rows.length===1&&hash(rows[0].Id)&&same(rows[0].Labels,labels(ctx))&&
    same(rows[0].Names,['/'+name(ctx,role)])&&rows[0].State==='created');
  const id=rows[0].Id;
  ctx.resources[role]=id;
  await inspect(ctx,role);
  return id;
}
async function cleanup(ctx:Cleanup){
  await identity(ctx);
  await remove(ctx,'guestId');
  await remove(ctx,'stageId');
  ensure(ctx.resources.volume===volume(ctx));
  const path='/volumes/'+volume(ctx);
  const vol=await call(ctx,'GET',path,[200,404]);
  if(vol.status===200){
    validVolume(ctx,json(vol.bytes));
    await call(ctx,'DELETE',path,[204]);
  }
  await call(ctx,'GET',path,[404]);
  return true;
}
export function fixedRuntime():Runtime{return {prepare,execute,recover,cleanup}}
