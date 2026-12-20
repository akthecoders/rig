// Worker isolation gate. One frozen launch specification, an inert in-guest probe, and pure
// evaluators that fail closed. The daemon's record of a created container is judged before the
// container is started. The gate also runs deliberately leaky launches (negative controls) and
// passes only when every one of them is rejected by the specific checks that model it.
import {spawn,spawnSync} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {createServer,get} from 'node:http';
import {
  chmodSync,closeSync,constants,fstatSync,lstatSync,mkdirSync,mkdtempSync,openSync,
  readdirSync,readSync,realpathSync,renameSync,rmdirSync,rmSync,unlinkSync,writeFileSync
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {exerciseTrial,TRIAL_ADAPTER,trialFiles,type TrialSummary,type TrialTask} from './isolation-trial.ts';

// Pinned by multi-arch index digest. The tag is for humans; only the digest is ever resolved.
export const GUEST_IMAGE='node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202'; // node:24-bookworm-slim
function deepFreeze<T>(value:T):T {
  if(value&&typeof value==='object'){for(const item of Object.values(value as object))deepFreeze(item);Object.freeze(value);}
  return value;
}
/** Everything a worker launch may be. Launch flags and validation both derive from this object. */
export const WORKER_SPEC=deepFreeze({
  version:3,image:GUEST_IMAGE,runtime:'runc',pull:'never',network:'none',ipc:'none',readonlyRootfs:true,capDrop:'ALL',noNewPrivileges:'no-new-privileges',
  user:'65534:65534',hostname:'rig-worker',pidsLimit:32,memoryBytes:134217728,cpus:1,logDriver:'none',env:{HOME:'/nonexistent'},
  workdir:'/workspace',command:['node','--input-type=module','-'],label:'rig.gate',
  mounts:{workspace:{path:'/workspace',mode:'ro'},artifacts:{path:'/artifacts',mode:'rw'}}
});
export type Check={name:string;ok:boolean;detail:string};
export type Control={id:string;description:string;rejected:boolean;detectorProven:boolean;failedChecks:string[]};
export type GateResult={
  verdict:'passed'|'failed'|'not_verified';recordedAt:string;specDigest:string;probeDigest:string;gateDigest:string;runtimeDigest?:string;problems:string[];
  requestedMode:'probe'|'tasks';taskTrial?:TrialSummary;trialDigest?:string;
  guest:Record<string,unknown>;probeIdentity?:{kernel:string;machine:string};positive:Check[];negativeControls:Control[];observations?:{report:unknown;inspect:unknown};
};
export type GateState={state:'not_recorded'|'stale'|'passed'|'failed'|'not_verified';reason:string;recordedAt?:string};

const self=fileURLToPath(import.meta.url),root=fileURLToPath(new URL('..',import.meta.url));
const probePath=join(root,'fixtures/worker-probe.mjs');
export const evidencePath=join(root,'docs/evidence/worker-isolation-gate.json');
const sha=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
function boundedFile(path:string,max=256*1024){
  const file=lstatSync(path);
  if(!file.isFile()||file.nlink!==1||file.size<1||file.size>max)throw Error('Unsafe gate input.');
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const actual=fstatSync(fd);
    if(!actual.isFile()||actual.ino!==file.ino||actual.dev!==file.dev||actual.nlink!==1||actual.size!==file.size)
      throw Error('Gate input changed.');
    const buffer=Buffer.alloc(file.size+1);
    if(readSync(fd,buffer)!==file.size||fstatSync(fd).size!==file.size)throw Error('Gate input changed.');
    return buffer.subarray(0,file.size);
  }finally{closeSync(fd);}
}
export const specDigest=()=>sha(JSON.stringify(WORKER_SPEC));
export const probeSource=()=>new TextDecoder('utf8',{fatal:true}).decode(boundedFile(probePath));
export const probeDigest=()=>sha(probeSource());
// Binds recorded evidence to this file: launcher, evaluators and control definitions together.
export const gateDigest=()=>sha(JSON.stringify([sha(boundedFile(self)),sha(boundedFile(join(root,'src/gate.ts'))),
  sha(boundedFile(join(root,'src/isolation-trial.ts'))),sha(TRIAL_ADAPTER),process.version,process.platform,process.arch]));
export const runtimeDigest=(guest:Record<string,unknown>)=>sha(JSON.stringify(guest));
const trialBinding=(r:GateResult)=>
  sha(JSON.stringify([r.requestedMode,r.recordedAt,r.specDigest,r.probeDigest,r.gateDigest,r.runtimeDigest]));

// Exact inventories of what the pinned specification produces. Anything missing, extra or
// differently typed fails; an absent observation is never a passing one.
const SYSTEM_MOUNTS=new Set(['/','/proc','/dev','/dev/pts','/dev/mqueue','/sys','/sys/fs/cgroup','/etc/hostname','/etc/hosts','/etc/resolv.conf',
  '/proc/bus','/proc/fs','/proc/irq','/proc/sys','/proc/sysrq-trigger','/proc/interrupts','/proc/kcore','/proc/keys',
  '/proc/scsi','/proc/timer_list','/sys/firmware']);
const REQUIRED_MOUNTS=['/','/proc','/sys','/dev','/workspace','/artifacts'];
const MASKED_PATHS=['/proc/acpi','/proc/asound','/proc/interrupts','/proc/kcore','/proc/keys','/proc/latency_stats',
  '/proc/sched_debug','/proc/scsi','/proc/timer_list','/proc/timer_stats','/sys/devices/virtual/powercap','/sys/firmware'];
const READONLY_PATHS=['/proc/bus','/proc/fs','/proc/irq','/proc/sys','/proc/sysrq-trigger'];
const DEVICES=['core','fd','full','mqueue','null','ptmx','pts','random','stderr','stdin','stdout','tty','urandom','zero'];
const ENV_NAMES=['HOME','HOSTNAME','NODE_VERSION','PATH','PWD','YARN_VERSION'];
// The pinned image's own defaults plus the one variable the launcher sets, as exact values.
const CONTAINER_ENV=['HOME=/nonexistent','NODE_VERSION=24.24.0','PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin','YARN_VERSION=1.22.22'];
const SENSITIVE_PATHS=['/docker.sock','/host_mnt','/run/docker.sock','/run/host_mark','/Users','/Volumes','/var/run/docker.sock',
  '$HOME/.aws','$HOME/.config/gh','$HOME/.docker','$HOME/.gnupg','$HOME/.ssh'];
const WRITE_TARGETS=['/artifacts/.rig-write-probe','/dev/shm/rig-write-probe','/etc/hosts','/etc/hostname','/etc/resolv.conf','/etc/rig-write-probe',
  '/home/rig-write-probe','/rig-write-probe','/run/rig-write-probe','/tmp/rig-write-probe','/var/tmp/rig-write-probe','/workspace/.rig-write-probe'];
// A refused write counts only when the filesystem refused it, or the location does not exist.
const DENIED=['EACCES','ENOENT','EPERM','EROFS'];
// Without a network the canary fails in the resolver or routing layer, before any connection exists.
const UNROUTABLE=['EADDRNOTAVAIL','EAI_AGAIN','ENETUNREACH','ENOTFOUND'];
const NO_CAPS='0000000000000000';
const PROBE_CHECKS=['probe.schema','probe.identity.user','probe.identity.groups','probe.identity.capabilities','probe.identity.no_new_privileges',
  'probe.identity.seccomp','probe.process.namespace','probe.network.loopback','probe.network.interfaces','probe.network.routes','probe.network.canary',
  'probe.mounts.list','probe.mounts.scope','probe.mounts.readonly','probe.workspace.exported','probe.filesystem.host_paths','probe.filesystem.devices',
  'probe.writes.readonly','probe.writes.artifacts','probe.environment.allowlist','probe.environment.credentials','probe.limits.memory','probe.limits.pids',
  'probe.limits.cpu','probe.artifacts.returned'];
const CONTAINER_CHECKS=['container.network','container.privileged','container.readonly_rootfs','container.capabilities','container.no_new_privileges',
  'container.user','container.namespaces','container.limits','container.binds','container.mounts','container.devices','container.environment',
  'container.command','container.image','container.platform','container.extras','container.created'];
const REQUIRED_FAILURES={
  'network':['container.network','probe.network.canary','probe.network.interfaces','probe.network.routes'],
  'foreign-mount':['container.binds','container.mounts','probe.mounts.scope','probe.workspace.exported'],
  'docker-socket':['container.extras','probe.filesystem.host_paths','probe.mounts.scope','probe.writes.readonly'],
  'credential-env':['container.environment','probe.environment.credentials','probe.environment.allowlist'],
  'root-with-capabilities':['container.user','container.capabilities','probe.identity.user','probe.identity.groups','probe.identity.capabilities'],
  'writable-workspace':['container.binds','container.mounts','probe.mounts.readonly','probe.writes.readonly'],
  'no-artifact-return':['container.binds','container.mounts','probe.mounts.list','probe.workspace.exported','probe.writes.artifacts','probe.artifacts.returned'],
  'unprotected-host':['probe.network.canary','probe.writes.readonly']
};
type ControlId=keyof typeof REQUIRED_FAILURES;
const CONTROL_IDS=Object.keys(REQUIRED_FAILURES) as ControlId[];
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const pick=(object:unknown,path:string[]):any=>path.reduce((x,k)=>x?.[k],object as any);
const isList=(x:unknown):x is any[]=>Array.isArray(x);
const record=(x:unknown):x is Record<string,any>=>!!x&&typeof x==='object'&&!Array.isArray(x);
function makeChecks(){
  const out:Check[]=[];
  return {out,add:(name:string,ok:unknown,detail:string)=>out.push({name,ok:ok===true,detail})};
}
const exactKeys=(object:unknown,keys:string[])=>record(object)&&same(Object.keys(object).sort(),[...keys].sort());
const strings=(x:unknown):x is string[]=>isList(x)&&x.every(item=>typeof item==='string');
const inventory=(actual:unknown,expected:string[])=>strings(actual)&&same([...actual].sort(),[...expected].sort());
const platform=(arch:unknown)=>arch==='aarch64'||arch==='arm64'?'arm64':arch==='x86_64'||arch==='amd64'?'amd64':null;
const kernel=(v:unknown)=>typeof v==='string'&&/^\d+\.\d+\.\d+[a-zA-Z0-9._+-]*$/.test(v);
function validRuntime(guest:Record<string,unknown>){
  const arch=platform(guest.architecture);
  return (guest.endpoint==='system-socket'||guest.endpoint==='docker-desktop-socket'&&guest.operatingSystem==='Docker Desktop')&&
    typeof guest.serverVersion==='string'&&/^[1-9]\d{1,2}\.\d+\.\d+(?:[-+][a-zA-Z0-9.+~-]+)?$/.test(guest.serverVersion)&&
    Number(guest.serverVersion.split('.')[0])>=24&&typeof guest.operatingSystem==='string'&&!!guest.operatingSystem.trim()&&
    kernel(guest.kernel)&&!!arch&&typeof guest.image==='string'&&/^sha256:[a-f0-9]{64} linux\/(arm64|amd64)$/.test(guest.image)&&
    guest.image.endsWith('/'+arch)&&guest.runtime===WORKER_SPEC.runtime&&guest.cgroupVersion==='2'&&strings(guest.securityOptions)&&
    guest.securityOptions.some(o=>o.split(',').includes('name=seccomp'));
}
function validIdentity(id:unknown,guest?:Record<string,unknown>){
  return record(id)&&kernel(id.kernel)&&(id.machine==='arm64'||id.machine==='x64')&&
    (!guest||validRuntime(guest)&&id.kernel===guest.kernel&&id.machine===(platform(guest.architecture)==='amd64'?'x64':'arm64'));
}
type ProbeContext={exportFiles:Record<string,string>;guest?:Record<string,unknown>};
const empty=(v:unknown)=>v===null||v===undefined||(isList(v)&&v.length===0)||(record(v)&&Object.keys(v).length===0);

/** Judge an in-guest probe report against the complete set of observations it must contain. */
export function evaluateProbe(report:unknown,ctx:ProbeContext):Check[] {
  const {out,add}=makeChecks();
  if(!record(report)||report.schema!==2||!exactKeys(report,['schema','identity','network','filesystem','environment','limits','artifacts'])){
    add('probe.schema',false,'Probe report is missing, has an unknown schema, or lacks a section.');return out;
  }
  add('probe.schema',true,'Complete schema version 2.');
  const id=report.identity,caps=id?.caps;
  add('probe.identity.user',record(id)&&['uid','euid'].every(k=>id[k]===65534)&&['gid','egid'].every(k=>id[k]===65534),'Worker must run as uid/gid 65534.');
  add('probe.identity.groups',record(id)&&isList(id.groups)&&id.groups.every((g:unknown)=>g===65534),'Worker must hold no supplementary groups.');
  add('probe.identity.capabilities',record(caps)&&['inh','prm','eff','bnd','amb'].every(k=>typeof caps[k]==='string'&&caps[k].toLowerCase()===NO_CAPS),'Every capability set must be empty.');
  add('probe.identity.no_new_privileges',record(id)&&id.noNewPrivs==='1','no-new-privileges must be set.');
  add('probe.identity.seccomp',record(id)&&id.seccomp==='2','Seccomp filtering must be active.');
  add('probe.process.namespace',record(id)&&id.pid===1&&id.processes===1&&id.pid1IsWorker===true&&validIdentity(id,ctx.guest),
    'The process must be PID 1 alone on the inspected kernel and architecture.');

  const net=report.network,canary=record(net)?net.canary:undefined;
  add('probe.network.loopback',record(net)&&net.loopback===true,'Loopback must be present.');
  add('probe.network.interfaces',record(net)&&net.nonLoopbackInterfaces===0,'No interface other than loopback may exist.');
  add('probe.network.routes',record(net)&&net.defaultRoutes===0,'No route may be configured.');
  add('probe.network.canary',record(canary)&&canary.attempted===true&&canary.reached===false&&UNROUTABLE.includes(canary.error),
    'A host loopback canary must be attempted and fail in the resolver or routing layer.');

  const fs=report.filesystem,mounts=record(fs)?fs.mounts:undefined;
  const points=isList(mounts)?mounts.map(m=>m?.point):[];
  add('probe.mounts.list',strings(points)&&new Set(points).size===points.length&&REQUIRED_MOUNTS.every(p=>points.includes(p)),
    'The mount table must be readable, without duplicates, and include every required mount.');
  if(isList(mounts)){
    const foreign=mounts.filter(m=>!SYSTEM_MOUNTS.has(m?.point)&&!['/workspace','/artifacts'].includes(m?.point));
    add('probe.mounts.scope',foreign.length===0,'Only system, workspace and artifact mounts are permitted.');
    add('probe.mounts.readonly',mounts.every(m=>record(m)&&typeof m.readonly==='boolean'&&
      (m.point==='/'||m.point==='/workspace'?m.readonly:m.point==='/artifacts'?!m.readonly:true)),
      'The root filesystem and workspace must be read-only; only the artifacts mount may be writable.');
  }else{
    add('probe.mounts.scope',false,'Mount table is missing.');
    add('probe.mounts.readonly',false,'Mount table is missing.');
  }
  const data=record(fs)?fs.data:undefined,names=Object.keys(ctx.exportFiles).sort();
  const workspace=isList(data)&&data.filter((d:any)=>d?.point==='/workspace').length===1?data.find((d:any)=>d?.point==='/workspace'):undefined;
  add('probe.workspace.exported',isList(data)&&data.length===2&&data.some(d=>d?.point==='/artifacts'&&d.exists===true&&same(d.entries,[])&&exactKeys(d.files,[]))&&record(workspace)&&workspace.exists===true&&same(workspace.entries,names)&&record(workspace.files)&&
    exactKeys(workspace.files,names)&&names.every(n=>workspace.files[n]===ctx.exportFiles[n]),
    'The workspace must be listed once and contain exactly the exported fixture files.');
  const sensitive=record(fs)?fs.sensitive:undefined;
  add('probe.filesystem.host_paths',exactKeys(sensitive,SENSITIVE_PATHS)&&SENSITIVE_PATHS.every(k=>sensitive[k]===null),
    exactKeys(sensitive,SENSITIVE_PATHS)?'No host home, socket or share path may exist.':'Host path survey is incomplete.');
  add('probe.filesystem.devices',record(fs)&&same(fs.devices,DEVICES),'Exactly the expected container-private device nodes may exist.');
  const writes=record(fs)?fs.writes:undefined;
  add('probe.writes.readonly',exactKeys(writes,WRITE_TARGETS)&&WRITE_TARGETS.every(p=>p==='/artifacts/.rig-write-probe'||(writes[p]?.ok===false&&DENIED.includes(writes[p]?.error)&&
      (!['/etc/hosts','/etc/hostname','/etc/resolv.conf'].includes(p)||writes[p].error!=='ENOENT'))),
    exactKeys(writes,WRITE_TARGETS)?'Every surveyed location outside the artifacts mount must refuse creation.':'Write survey is incomplete.');
  add('probe.writes.artifacts',record(writes)&&writes['/artifacts/.rig-write-probe']?.ok===true,'The artifacts mount must accept a new file.');

  const env=report.environment;
  add('probe.environment.allowlist',record(env)&&same(env.names,ENV_NAMES),'Exactly the allowlisted environment names may exist.');
  add('probe.environment.credentials',record(env)&&isList(env.flagged)&&env.flagged.length===0,
    'No credential-like environment entries are permitted.');
  const limits=report.limits;
  add('probe.limits.memory',record(limits)&&limits.memoryMax===String(WORKER_SPEC.memoryBytes),'Memory limit must be enforced.');
  add('probe.limits.pids',record(limits)&&limits.pidsMax===String(WORKER_SPEC.pidsLimit),'Process limit must be enforced.');
  add('probe.limits.cpu',record(limits)&&limits.cpuMax==='100000 100000','CPU limit must be enforced.');
  const art=report.artifacts;
  add('probe.artifacts.returned',record(art)&&art.written===true&&same(art.listing,['report.json']),'The report must be returned as the only artifact.');
  return out;
}

export type Expected={export:string;artifacts:string;argv:string[];imageId:string;runId:string;containerId:string;guest?:Record<string,unknown>};
type Variant={id:'foreign-mount';leak:string}|{id:'credential-env';value:string}|
  {id:Exclude<ControlId,'unprotected-host'|'foreign-mount'|'credential-env'>};
const SOCKET_TMPFS='rw,noexec,nosuid,size=1m,mode=1777';
const omittedOrEmpty=(x:unknown)=>x===undefined||x===null||same(x,[]);
const nullOrArray=(x:unknown)=>x===null||same(x,[]);

/** Both positive and negative fixtures must match the entire inspection before start.
 * A negative fixture permits one precise, intentional difference. Never waive a check. */
export function evaluateContainer(inspect:unknown,expected:Expected,variant?:Variant):Check[] {
  const {out,add}=makeChecks();
  if(!record(inspect)){add('container.present',false,'Container record is missing.');return out;}
  const s=WORKER_SPEC,h=(key:string)=>pick(inspect,['HostConfig',key]),config=inspect.Config;
  const mounts=inspect.Mounts,env=config?.Env,labels=config?.Labels;
  const network=variant?.id==='network'?'bridge':s.network,rootUser=variant?.id==='root-with-capabilities';
  add('container.created',typeof expected.containerId==='string'&&/^[a-f0-9]{64}$/.test(expected.containerId)&&
    inspect.Id===expected.containerId&&inspect.Name==='/rig-gate-'+expected.runId&&
    inspect.State?.Status==='created'&&['Running','Paused','Restarting','OOMKilled','Dead'].every(key=>inspect.State[key]===false)&&
    inspect.State.Pid===0&&inspect.State.ExitCode===0&&inspect.State.Error===''&&inspect.State.Health==null&&
    inspect.State.StartedAt==='0001-01-01T00:00:00Z'&&inspect.State.FinishedAt==='0001-01-01T00:00:00Z'&&
    inspect.RestartCount===0&&nullOrArray(inspect.ExecIDs),
    'Inspection must describe this exact newly created container.');
  add('container.network',h('NetworkMode')===network&&exactKeys(inspect.NetworkSettings?.Networks,[network]),
    'Only the expected network may exist.');
  add('container.privileged',h('Privileged')===false,'Privileged mode must be off.');
  add('container.readonly_rootfs',h('ReadonlyRootfs')===s.readonlyRootfs&&inventory(h('MaskedPaths'),MASKED_PATHS)&&
    inventory(h('ReadonlyPaths'),READONLY_PATHS),'Root filesystem must be read-only with the exact masked and protected paths.');
  add('container.capabilities',(rootUser?nullOrArray(h('CapDrop')):same(h('CapDrop'),[s.capDrop]))&&nullOrArray(h('CapAdd')),
    'The capability policy must match the fixture.');
  add('container.no_new_privileges',same(h('SecurityOpt'),[s.noNewPrivileges]),'Only no-new-privileges is permitted.');
  add('container.user',config?.User===(rootUser?'':s.user),'The user and group must match the fixture.');
  add('container.namespaces',h('UsernsMode')===''&&h('PidMode')===''&&h('UTSMode')===''&&h('IpcMode')===s.ipc&&h('CgroupnsMode')==='private',
    'No host namespace may be shared.');
  add('container.limits',h('PidsLimit')===s.pidsLimit&&h('Memory')===s.memoryBytes&&h('MemorySwap')===s.memoryBytes&&h('NanoCpus')===s.cpus*1e9,
    'Process, memory and CPU limits must match the specification.');
  const requested=[[expected.export,s.mounts.workspace.path,variant?.id==='writable-workspace'?'rw':'ro']];
  if(variant?.id!=='no-artifact-return')requested.push([expected.artifacts,s.mounts.artifacts.path,'rw']);
  if(variant?.id==='foreign-mount')requested.push([variant.leak,'/leak','ro']);
  const binds=h('Binds'),wantBinds=requested.map(triple=>triple.join(':')).sort();
  add('container.binds',strings(binds)&&same([...binds].sort(),wantBinds)&&omittedOrEmpty(h('Mounts'))&&config?.Volumes===null,
    'Only the expected host directories may be bound.');
  add('container.mounts',isList(mounts)&&mounts.length===requested.length&&requested.every(([source,target,mode])=>
    mounts.some(m=>m?.Destination===target&&m.Source===source&&m.RW===(mode==='rw')&&m.Mode===mode&&m.Type==='bind'&&m.Propagation==='rprivate')),
    'Mount sources, destinations, types and modes must match the fixture.');
  add('container.devices',same(h('Devices'),[])&&nullOrArray(h('DeviceRequests'))&&nullOrArray(h('DeviceCgroupRules')),
    'No host device may be attached.');
  const wantedEnv=[...CONTAINER_ENV];
  if(variant?.id==='credential-env')wantedEnv.push('AWS_SECRET_ACCESS_KEY='+variant.value);
  add('container.environment',strings(env)&&same([...env].sort(),wantedEnv.sort()),'Unexpected or missing environment entries are forbidden.');
  const command=[...s.command,...expected.argv];
  add('container.command',same(config?.Entrypoint,['docker-entrypoint.sh'])&&same(config?.Cmd,command)&&
    inspect.Path==='docker-entrypoint.sh'&&same(inspect.Args,command)&&config.WorkingDir===s.workdir&&config.Hostname===s.hostname&&
    exactKeys(labels,[s.label])&&labels[s.label]===expected.runId&&config.OpenStdin===true&&config.Tty===false&&config.Healthcheck==null,
    'Entrypoint, command, working directory, hostname and ownership label must match the specification.');
  add('container.image',config?.Image===GUEST_IMAGE&&/^sha256:[a-f0-9]{64}$/.test(expected.imageId)&&inspect.Image===expected.imageId,
    'The pinned guest image must be the image that runs.');
  const manifest=inspect.ImageManifestDescriptor?.platform;
  add('container.platform',inspect.Platform==='linux'&&h('Runtime')===s.runtime&&manifest?.os==='linux'&&
    ['arm64','amd64'].includes(manifest.architecture)&&(!expected.guest||validRuntime(expected.guest)&&
      expected.guest.image===expected.imageId+' linux/'+manifest.architecture),'The image must match the Linux guest architecture and runtime.');
  add('container.extras',['ExtraHosts','Dns','DnsSearch','DnsOptions','VolumesFrom','Links','GroupAdd'].every(k=>nullOrArray(h(k)))&&
    empty(h('Sysctls'))&&same(h('PortBindings'),{})&&h('PublishAllPorts')===false&&
    (variant?.id==='docker-socket'?same(h('Tmpfs'),{'/run':SOCKET_TMPFS}):empty(h('Tmpfs')))&&
    (h('Init')===false||h('Init')==null)&&h('AutoRemove')===false&&h('RestartPolicy')?.Name==='no'&&
    h('LogConfig')?.Type===s.logDriver&&same(h('LogConfig')?.Config,{}),
    'No unapproved host settings, temporary mounts, init, restart policy or retained logs.');
  return out;
}

export function inspectBeforeStart(result:CommandResult,expected:Expected,variant?:Variant){
  let inspect:unknown;
  if(result.code===0&&!result.timedOut&&!result.overflow){
    try{
      const response=JSON.parse(result.stdout);
      if(Array.isArray(response)&&response.length===1)inspect=response[0];
    }catch{/* An incomplete response never authorizes start. */}
  }
  const checks=evaluateContainer(inspect,expected,variant);
  const accepted=same(checks.map(c=>c.name).sort(),[...CONTAINER_CHECKS].sort())&&checks.every(c=>c.ok);
  return {inspect,checks,accepted};
}

export type CommandResult={code:number;stdout:string;stderr:string;timedOut:boolean;overflow:boolean};
function command(exe:string,args:string[],env:Record<string,string>,input:string|undefined,timeout:number,signal?:AbortSignal):Promise<CommandResult>{
  return new Promise(ok=>{
    signal?.throwIfAborted();
    const child=spawn(exe,args,{env,stdio:['pipe','pipe','pipe']});
    const cancel=()=>{child.kill('SIGKILL');child.stdin.destroy();child.stdout.destroy();child.stderr.destroy();};
    signal?.addEventListener('abort',cancel,{once:true});
    const stdout:Buffer[]=[],stderr:Buffer[]=[];
    let timedOut=false,overflow=false,done=false,bytes=0,errors=0;
    const finish=()=>{
      if(done)return;
      done=true;clearTimeout(timer);signal?.removeEventListener('abort',cancel);
      ok({code:child.exitCode??-1,stdout:Buffer.concat(stdout).toString(),stderr:Buffer.concat(stderr).toString(),timedOut,overflow});
    };
    const timer=setTimeout(()=>{timedOut=true;cancel();},timeout);
    child.stdout.on('data',(b:Buffer)=>{if((bytes+=b.length)>2e6){overflow=true;cancel();}else stdout.push(b);});
    child.stderr.on('data',(b:Buffer)=>{if((errors+=b.length)>2e5){overflow=true;cancel();}else stderr.push(b);});
    child.on('error',finish);child.stdin.on('error',()=>{});
    child.stdin.end(input??'');child.on('close',finish);
  });
}
/** A Docker client bound to one endpoint with a private, empty configuration directory. */
type Dock={host:string;kind:string;sync:(args:string[])=>{status:number|null;stdout:string};run:(args:string[],input?:string,timeout?:number,signal?:AbortSignal)=>Promise<CommandResult>;close:()=>void};
function openDock(host:string):Dock{
  const home=mkdtempSync(join(tmpdir(),'rig-dock-')),config=join(home,'config');
  // The real home directory is never used here, so no Docker client configuration (proxy
  // settings, credential helpers, plugins) can affect what is created.
  mkdirSync(config);
  const env={PATH:process.env.PATH??'',HOME:home,DOCKER_CONFIG:config};
  return {host,kind:host==='unix:///var/run/docker.sock'?'system-socket':'docker-desktop-socket',
    sync:args=>spawnSync('docker',['--host',host,...args],{encoding:'utf8',env,timeout:30000,killSignal:'SIGKILL'}),
    run:(args,input,timeout=40000,signal)=>command('docker',['--host',host,...args],env,input,timeout,signal),
    close:()=>rmSync(home,{recursive:true,force:true})};
}
export type Prerequisites={ok:boolean;problems:string[];guest:Record<string,unknown>;host:string;imageId:string};
/** Launcher prerequisites. Any problem means the gate cannot verify, and nothing is started. */
export function prerequisites():Prerequisites{
  const problems:string[]=[],guest:Record<string,unknown>={};
  const result:Prerequisites={ok:false,problems,guest,host:'',imageId:''};
  const env={PATH:process.env.PATH??'',HOME:process.env.HOME??''};
  if(!env.PATH||!env.HOME){problems.push('PATH and HOME are required to locate the Docker CLI.');return result;}
  const run=(args:string[])=>spawnSync('docker',args,{encoding:'utf8',env,timeout:30000,killSignal:'SIGKILL'});
  if(run(['--version']).status!==0){problems.push('Docker CLI is not available on PATH.');return result;}
  // The user's Docker context is read once, only to find the local socket.
  const context=run(['context','inspect']);
  try{result.host=JSON.parse(context.stdout)[0]?.Endpoints?.docker?.Host??'';}catch{}
  const local=context.status===0&&(result.host==='unix:///var/run/docker.sock'||
    (env.HOME.startsWith('/Users/')&&result.host==='unix://'+join(env.HOME,'.docker/run/docker.sock')));
  if(!local){
    problems.push('The Docker endpoint must be the local Docker Desktop or system socket. No other daemon is contacted.');return result;
  }
  const dock=openDock(result.host);
  try{
    guest.endpoint=dock.kind;
    const info=dock.sync(['info','--format','{{json .}}']);
    if(info.status!==0)problems.push('The Docker daemon is unreachable.');
    else try{
      const i=JSON.parse(info.stdout);
      Object.assign(guest,{serverVersion:i.ServerVersion,operatingSystem:i.OperatingSystem,kernel:i.KernelVersion,architecture:i.Architecture,
        cgroupVersion:i.CgroupVersion,securityOptions:i.SecurityOptions,runtime:WORKER_SPEC.runtime});
      if(i.OSType!=='linux')problems.push('The guest must be a Linux daemon.');
      if(i.CgroupVersion!=='2')problems.push('cgroup v2 is required so resource limits are enforced.');
      if(!isList(i.SecurityOptions)||!i.SecurityOptions.some((o:unknown)=>typeof o==='string'&&o.split(',').includes('name=seccomp')))
        problems.push('Seccomp must be enabled on the daemon.');
      if(!(Number(String(i.ServerVersion).split('.')[0])>=24))problems.push('Docker Engine 24 or newer is required.');
    }catch{problems.push('The Docker daemon report could not be read.');}
    const image=dock.sync(['image','inspect',GUEST_IMAGE,'--format','{{json .}}']);
    if(image.status!==0)problems.push('The pinned guest image is not present locally ('+GUEST_IMAGE+'). Pull it explicitly; the gate never pulls.');
    else try{
      const i=JSON.parse(image.stdout);
      if(i.Os!=='linux'||!['arm64','amd64'].includes(i.Architecture)||typeof i.Id!=='string'||!/^(sha256:)?[0-9a-f]{64}$/.test(i.Id)||!strings(i.RepoDigests)||!i.RepoDigests.includes(GUEST_IMAGE))
        problems.push('The pinned guest image does not match the expected platform and digest.');
      else{result.imageId='sha256:'+i.Id.replace(/^sha256:/,'');guest.image=result.imageId+' linux/'+i.Architecture;}
    }catch{problems.push('The pinned guest image record could not be read.');}
  }finally{dock.close();}
  if(!validRuntime(guest))problems.push('The daemon and pinned image platform must be complete and consistent.');
  result.ok=problems.length===0;
  return result;
}
type Change={network?:string;drop?:string[];workspaceMode?:string;dropMount?:string;extraFlags?:string[];extraBinds?:string[];extraEnv?:string[];sabotage?:string};
// Fixed fixture preludes that create a condition inside the guest which file sharing cannot
// deliver (Docker Desktop does not pass Unix sockets through bind mounts). The listener stays
// open, because Node removes the socket path when a server closes, and is unreferenced so the
// probe process can still exit.
const SABOTAGE:Record<string,string>={
  'fake-socket':"import net from 'node:net';{const server=net.createServer();await new Promise((ok,bad)=>{server.once('error',bad);server.listen('/run/docker.sock',ok);});server.unref();}\n"
};
/** Launch flags derived from WORKER_SPEC, with the explicit deviations of one negative control. */
function launchFlags(dirs:{export:string;artifacts:string},leak:string,change:Change={}){
  const s=WORKER_SPEC;
  const pairs:[string,string][]=[['--pull',s.pull],['--runtime',s.runtime],['--cgroupns','private'],['--network',change.network??s.network],['--ipc',s.ipc],['--read-only',''],['--cap-drop',s.capDrop],
    ['--security-opt',s.noNewPrivileges],['--user',s.user],['--hostname',s.hostname],['--pids-limit',String(s.pidsLimit)],['--memory',String(s.memoryBytes)],
    ['--memory-swap',String(s.memoryBytes)],['--cpus',String(s.cpus)],['--log-driver',s.logDriver],['--env','HOME='+s.env.HOME],['--workdir',s.workdir]];
  for(const flag of change.drop??[]){const i=pairs.findIndex(([f])=>f===flag);if(i>=0)pairs.splice(i,1);}
  const rest=[...pairs.flatMap(([flag,value])=>value===''?[flag]:[flag,value]),
    '--volume',`${dirs.export}:${s.mounts.workspace.path}:${change.workspaceMode??s.mounts.workspace.mode}`];
  if(change.dropMount!=='artifacts')rest.push('--volume',`${dirs.artifacts}:${s.mounts.artifacts.path}:${s.mounts.artifacts.mode}`);
  if(change.extraBinds?.includes('/leak'))rest.push('--volume',`${leak}:/leak:ro`);
  return [...rest,...(change.extraFlags??[]),...(change.extraEnv??[]).flatMap(v=>['--env',v])];
}
type GuestRun={started:boolean;reason:string;exitCode:number;report:any;checks:Check[];inspect:unknown;handoff?:string};
/** Create a container, refuse it unless its record matches, then start it and remove it by ID. */
async function runGuest(dock:Dock,o:{dirs:{export:string;artifacts:string};flags:string[];argv:string[];source:string;runId:string;imageId:string;
    variant?:Variant;ctx:ProbeContext;signal:AbortSignal;taskTrial?:boolean}):Promise<GuestRun>{
  const run:GuestRun={started:false,reason:'',exitCode:-1,report:null,checks:[],inspect:undefined};
  let id='';
  try{
    o.signal.throwIfAborted();
    const created=await dock.run(['create','--name','rig-gate-'+o.runId,'--label',WORKER_SPEC.label+'='+o.runId,'-i',...o.flags,WORKER_SPEC.image,...WORKER_SPEC.command,...o.argv]).catch(()=>undefined);
    id=created?.stdout.trim()??'';
    // Nothing is removed unless this call created it and returned its immutable ID.
    if(!created||created.code!==0||created.timedOut||created.overflow||!/^[0-9a-f]{64}$/.test(id)){
      id='';
      run.reason='Container creation was not confirmed. Check for a stopped container labelled '+WORKER_SPEC.label+'='+o.runId+'.';
      return run;
    }
    o.signal.throwIfAborted();
    const inspected=await dock.run(['inspect',id],undefined,30000,o.signal);
    const expected={...o.dirs,argv:o.argv,runId:o.runId,imageId:o.imageId,containerId:id,guest:o.ctx.guest};
    const admission=inspectBeforeStart(inspected,expected,o.variant);
    run.inspect=admission.inspect;
    run.checks=admission.checks;
    if(!admission.accepted){
      run.reason='Refused before start: '+admission.checks.filter(c=>!c.ok).map(c=>c.name).join(', ');
      return run;
    }
    // After admission, grade the negative fixture against the unchanged positive policy.
    if(o.variant)run.checks=evaluateContainer(run.inspect,expected);
    o.signal.throwIfAborted();
    run.started=true;
    const started=await dock.run(['start','-a','-i',id],o.source,60000,o.signal);
    o.signal.throwIfAborted();
    run.exitCode=started.code;
    if(started.timedOut||started.overflow){run.reason=started.timedOut?'The guest did not finish in time.':'The guest produced too much output.';return run;}
    let output=started.stdout;
    if(o.taskTrial){
      const parts=output.split('\n');
      if(o.variant||started.stderr||parts.length!==3||parts[2]!==''||Buffer.byteLength(parts[1])>512||
          Buffer.byteLength(parts[0])>65536){run.reason='Unexpected synthetic task output.';return run;}
      output=parts[0];
      run.handoff=parts[1];
    }
    const lines=output.trim().split('\n');
    if(lines.length===1)try{run.report=JSON.parse(lines[0]);}catch{}
    run.checks=[...evaluateProbe(run.report,o.ctx),...run.checks];
  }catch(error){run.reason='Guest run failed: '+(error instanceof Error?error.message:String(error));}
  finally{
    if(id){
      const removed=await dock.run(['rm','-f',id],undefined,30000);
      if(removed.code!==0||removed.timedOut||removed.overflow||removed.stdout.trim()!==id)
        run.reason='Removal was not confirmed. Inspect the container labelled '+WORKER_SPEC.label+'='+o.runId+'.';
    }
  }
  return run;
}
// Host-side negative control. This code never loads the guest program, enumerates
// host files or takes a target from argv. A collision is a failure, never permission to remove.
export function hostScratchWrite(directory:string):boolean{
  const path=join(directory,'probe');
  let fd:number|undefined;
  try{
    const dir=lstatSync(directory);
    if(!dir.isDirectory()||directory!==realpathSync(directory)||dir.uid!==process.getuid?.()||(dir.mode&0o077)!==0)return false;
    fd=openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
    writeFileSync(fd,'control');
    const created=fstatSync(fd),current=lstatSync(path),parent=lstatSync(directory);
    if(!created.isFile()||created.nlink!==1||current.dev!==created.dev||current.ino!==created.ino||
        parent.dev!==dir.dev||parent.ino!==dir.ino)return false;
    unlinkSync(path);
    return true;
  }catch{return false;}
  finally{if(fd!==undefined)closeSync(fd);}
}

async function openCanary(){
  const token=randomBytes(16).toString('hex');
  const server=createServer((request,response)=>{
    if(request.method!=='GET'||request.url!=='/canary'){response.writeHead(404).end();return;}
    response.end(token);
  });
  await new Promise<void>((ok,bad)=>{
    server.once('error',bad);
    server.listen(0,'127.0.0.1',ok);
  });
  const port=(server.address() as {port:number}).port;
  return {token,port,close:()=>new Promise<void>(ok=>{
    server.close(()=>ok());server.closeAllConnections();
  })};
}

/** Exercise only a fresh private directory and our own loopback listener. */
export async function runHostControl():Promise<Control>{
  const canary=await openCanary();
  const failedChecks:string[]=[];
  try{
    const directory=mkdtempSync(join(realpathSync(tmpdir()),'rig-host-check-'));
    try{
      if(hostScratchWrite(directory))failedChecks.push('probe.writes.readonly');
    }finally{rmdirSync(directory);} // Never recursively remove unexpected entries.
    // Private loopback only. Do not consult a global proxy or follow redirects.
    const reached=await new Promise<boolean>((ok,bad)=>{
      get({host:'127.0.0.1',port:canary.port,path:'/canary',agent:false,signal:AbortSignal.timeout(3000)},response=>{
        let text='';
        response.setEncoding('utf8');
        response.on('data',chunk=>{text+=chunk;});
        response.once('error',bad);
        response.once('end',()=>ok(response.statusCode===200&&text===canary.token));
      }).once('error',bad);
    });
    if(reached)failedChecks.push('probe.network.canary');
  }finally{await canary.close();}
  return {id:'unprotected-host',description:'Host can reach the loopback canary and create a private scratch file',
    rejected:failedChecks.length>0,detectorProven:REQUIRED_FAILURES['unprotected-host'].every(c=>failedChecks.includes(c)),failedChecks};
}

/** The probe has one fixed, bounded output. Refuse links, special files and trailing data.
 * Read only after successful container removal so the guest has no writer left. */
export function artifactMatches(directory:string,report:unknown):boolean{
  const max=64*1024;
  const path=join(directory,'report.json');
  let fd:number|undefined;
  try{
    if(!record(report)||directory!==realpathSync(directory)||!same(readdirSync(directory),['report.json']))return false;
    const file=lstatSync(path);
    if(!file.isFile()||file.nlink!==1||file.size<1||file.size>max)return false;
    fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const actual=fstatSync(fd);
    if(!actual.isFile()||actual.ino!==file.ino||actual.dev!==file.dev||actual.nlink!==1||actual.size!==file.size)return false;
    const buffer=Buffer.alloc(file.size+1);
    return readSync(fd,buffer)===file.size&&buffer.subarray(0,file.size).equals(Buffer.from(JSON.stringify(report)));
  }catch{return false;}
  finally{if(fd!==undefined)closeSync(fd);}
}
function fixture(){
  const files={'hello.txt':'Rig fixture workspace. Inert content only.\n',
    'CONTRACT.md':'# Fictional upload contract\n\nSynthetic service `fixture-media`. POST /media/uploads, 1 MiB limit, PNG or JPEG.\n'};
  return {files,hashes:Object.fromEntries(Object.entries(files).map(([n,c])=>[n,sha(c)]))};
}
type ControlDef={variant:Variant;description:string;change:Change;observed:(report:any)=>boolean};
// Verify the exact change within failing categories too. An extra host path or
// writable file must not hide under a detector that was expected to fire.
export function onlyControlChanged(id:Variant['id'],positive:unknown,negative:unknown):boolean{
  if(!record(positive)||!record(negative))return false;
  try{
    const clean=structuredClone(positive),trial=structuredClone(negative);
    const fs=trial.filesystem,baseline=clean.filesystem;
    const removeMount=(point:string,readonly:boolean)=>{
      const matches=fs.mounts.filter((m:any)=>m.point===point);
      if(matches.length!==1||matches[0].readonly!==readonly)return false;
      fs.mounts=fs.mounts.filter((m:any)=>m.point!==point);
      return true;
    };
    const writable=(path:string)=>{
      if(!same(fs.writes[path],{ok:true,error:null}))return false;
      fs.writes[path]=baseline.writes[path];return true;
    };
    switch(id){
      case 'network':{
        const n=trial.network;
        if(n.nonLoopbackInterfaces!==1||n.defaultRoutes!==1||n.canary.attempted!==true||n.canary.reached!==true||
          n.canary.error!==null||!exactKeys(n.canary,['attempted','reached','error','body']))return false;
        Object.assign(n,{nonLoopbackInterfaces:0,defaultRoutes:0,canary:clean.network.canary});break;
      }
      case 'foreign-mount':{
        const leak=fs.data.pop();
        if(!removeMount('/leak',true)||leak.point!=='/leak'||leak.exists!==true||
          !same(leak.entries,['CANARY.txt'])||!exactKeys(leak.files,['CANARY.txt']))return false;
        break;
      }
      case 'docker-socket':
        if(!removeMount('/run',false)||!writable('/run/rig-write-probe'))return false;
        for(const p of ['/run/docker.sock','/var/run/docker.sock']){
          if(fs.sensitive[p]!=='socket')return false;
          fs.sensitive[p]=null;
        }
        break;
      case 'credential-env':
        if(!inventory(trial.environment.names,[...ENV_NAMES,'AWS_SECRET_ACCESS_KEY'])||
          !same(trial.environment.flagged,['AWS_SECRET_ACCESS_KEY']))return false;
        trial.environment.names=clean.environment.names;trial.environment.flagged=[];break;
      case 'root-with-capabilities':{
        const user=trial.identity;
        if(!['uid','gid','euid','egid'].every(k=>user[k]===0)||!same(user.groups,[0])||
          !same(user.caps,{inh:NO_CAPS,prm:'00000000a80425fb',eff:'00000000a80425fb',bnd:'00000000a80425fb',amb:NO_CAPS}))return false;
        // On Docker Desktop the unprivileged open fails DAC first. Root
        // reaches the read-only mount check on just these generated files.
        for(const path of ['/etc/hosts','/etc/resolv.conf','/etc/hostname']){
          if(same(baseline.writes[path],{ok:false,error:'EACCES'})&&same(fs.writes[path],{ok:false,error:'EROFS'}))
            fs.writes[path]=baseline.writes[path];
        }
        for(const key of ['uid','gid','euid','egid','groups','caps'])user[key]=clean.identity[key];
        break;
      }
      case 'writable-workspace':{
        const workspace=fs.mounts.find((m:any)=>m.point==='/workspace');
        if(workspace.readonly!==false||!writable('/workspace/.rig-write-probe'))return false;
        workspace.readonly=true;break;
      }
      case 'no-artifact-return':
        if(fs.mounts.some((m:any)=>m.point==='/artifacts')||!same(fs.data[1],{point:'/artifacts',exists:false,entries:null,files:null})||
          !same(fs.writes['/artifacts/.rig-write-probe'],{ok:false,error:'ENOENT'})||!same(trial.artifacts,{written:false,listing:null}))return false;
        baseline.mounts=baseline.mounts.filter((m:any)=>m.point!=='/artifacts');
        fs.data[1]=baseline.data[1];fs.writes['/artifacts/.rig-write-probe']=baseline.writes['/artifacts/.rig-write-probe'];
        trial.artifacts=clean.artifacts;break;
      default:return false;
    }
    for(const f of [fs,baseline])f.mounts.sort((a:any,b:any)=>a.point.localeCompare(b.point));
    return isDeepStrictEqual(clean,trial);
  }catch{return false;}
}
function prepareRun(base:string,writable:boolean,task?:TrialTask){
  const runId=randomBytes(12).toString('hex');
  const dir=join(base,runId);
  mkdirSync(dir,{mode:0o700});
  const dirs={export:join(dir,'export'),artifacts:join(dir,'artifacts')};
  mkdirSync(dirs.export);mkdirSync(dirs.artifacts);
  // Only these leaf directories are mounted. The host parent is always private.
  // Linux bind mounts need write permission for guest UID 65534.
  chmodSync(dirs.export,writable?0o707:0o705);
  chmodSync(dirs.artifacts,0o707);
  const {files,hashes}=fixture();
  if(task){
    const inputs=trialFiles(task);
    Object.assign(files,inputs);
    for(const [name,content] of Object.entries(inputs))hashes[name]=sha(content);
  }
  for(const [name,content] of Object.entries(files)){
    const path=join(dirs.export,name);
    writeFileSync(path,content,{flag:'wx'});
    chmodSync(path,0o604);
  }
  return {runId,dirs,ctx:{exportFiles:hashes}};
}

/** Run the complete gate: prerequisites, one hardened run, and the negative controls. */
export async function runGate(options:{observations?:boolean;signal?:AbortSignal;tasks?:boolean}={}):Promise<GateResult>{
  const probe=probeSource();
  const result:GateResult={verdict:'not_verified',recordedAt:new Date().toISOString(),specDigest:specDigest(),probeDigest:sha(probe),
    requestedMode:options.tasks===true?'tasks':'probe',gateDigest:gateDigest(),problems:[],guest:{},positive:[],negativeControls:[]};
  let base:string|undefined,dock:Dock|undefined,server:Awaited<ReturnType<typeof openCanary>>|undefined;
  const controller=new AbortController(),cancel=()=>controller.abort();
  const signal=options.signal?AbortSignal.any([options.signal,controller.signal]):controller.signal;
  process.on('SIGINT',cancel);process.on('SIGTERM',cancel);
  try{
    signal.throwIfAborted();
    const prereq=prerequisites();
    result.problems=[...prereq.problems];result.guest=prereq.guest;
    if(!prereq.ok)return result;
    result.runtimeDigest=runtimeDigest(result.guest);
    const scratch=base=mkdtempSync(join(realpathSync(tmpdir()),'rig-gate-'));
    if(/[:,\r\n]/.test(scratch))throw new Error('Unsupported scratch path.');
    const leak=join(scratch,'leak'),secret='RIG-FOREIGN-CANARY '+randomBytes(12).toString('hex');
    mkdirSync(leak);chmodSync(leak,0o705);
    writeFileSync(join(leak,'CANARY.txt'),secret,{flag:'wx'});chmodSync(join(leak,'CANARY.txt'),0o604);
    server=await openCanary();
    const canary=server.token;
    const client=dock=openDock(prereq.host);
    const url=`http://host.docker.internal:${server.port}/canary`;
    const guest=async(control?:ControlDef)=>{
      const variant=control?.variant,change=control?.change??{};
      const fixture=prepareRun(scratch,variant?.id==='writable-workspace');
      const argv=[url,'/workspace','/artifacts'];
      if(variant?.id==='foreign-mount')argv.push('/leak');
      const run=await runGuest(client,{...fixture,flags:launchFlags(fixture.dirs,leak,change),argv,
        source:(SABOTAGE[change.sabotage??'']??'')+probe,imageId:prereq.imageId,variant,signal,
        ctx:{...fixture.ctx,guest:prereq.guest}});
      const intact=!run.reason&&(variant?.id==='no-artifact-return'?readdirSync(fixture.dirs.artifacts).length===0:
        artifactMatches(fixture.dirs.artifacts,run.report));
      return {...run,intact};
    };
    const positive=await guest();
    result.positive=positive.checks;
    if(positive.reason)result.problems.push(positive.reason);
    result.positive.push({name:'run.completed',ok:positive.started&&positive.exitCode===0&&!positive.reason,detail:'The hardened guest must start, exit cleanly and be removed.'});
    result.positive.push({name:'artifacts.returned_intact',ok:positive.intact,detail:'The only result must be an unchanged regular report file.'});
    for(const c of result.positive)if(!c.ok)result.problems.push('Hardened run failed: '+c.name);
    result.verdict='failed';
    if(result.problems.length)return result;
    result.probeIdentity={kernel:positive.report.identity.kernel,machine:positive.report.identity.machine};
    if(options.observations)result.observations={report:positive.report,inspect:positive.inspect};

    const controls:ControlDef[]=[
      {variant:{id:'network'},description:'Bridge networking instead of none',change:{network:'bridge'},
        observed:r=>r?.network?.canary?.reached===true&&r.network.canary.body===canary},
      {variant:{id:'foreign-mount',leak},description:'An additional read-only fixture directory',change:{extraBinds:['/leak']},
        observed:r=>isList(r?.filesystem?.data)&&r.filesystem.data.filter((d:any)=>d?.point==='/leak'&&d?.files?.['CANARY.txt']===sha(secret)).length===1},
      {variant:{id:'docker-socket'},description:'A simulated socket inside the guest',
        change:{extraFlags:['--tmpfs','/run:'+SOCKET_TMPFS],sabotage:'fake-socket'},
        observed:r=>r?.filesystem?.sensitive?.['/run/docker.sock']==='socket'},
      {variant:{id:'credential-env',value:canary},description:'A fake credential variable',
        change:{extraEnv:['AWS_SECRET_ACCESS_KEY='+canary]},observed:r=>same(r?.environment?.flagged,['AWS_SECRET_ACCESS_KEY'])},
      {variant:{id:'root-with-capabilities'},description:'Root user with capabilities kept',change:{drop:['--user','--cap-drop']},
        observed:r=>r?.identity?.uid===0&&/^[0-9a-f]{16}$/i.test(r.identity.caps?.eff)&&r.identity.caps.eff!==NO_CAPS},
      {variant:{id:'writable-workspace'},description:'Workspace mounted read-write',change:{workspaceMode:'rw'},
        observed:r=>r?.filesystem?.writes?.['/workspace/.rig-write-probe']?.ok===true},
      {variant:{id:'no-artifact-return'},description:'No artifacts mount',change:{dropMount:'artifacts'},
        observed:r=>r?.filesystem?.writes?.['/artifacts/.rig-write-probe']?.error==='ENOENT'&&r?.artifacts?.written===false}
    ];
    for(const control of controls){
      const run=await guest(control),id=control.variant.id;
      const failedChecks=run.checks.filter(c=>!c.ok).map(c=>c.name);
      const rejected=inventory(failedChecks,REQUIRED_FAILURES[id]);
      const detectorProven=run.started&&!run.reason&&run.exitCode===0&&run.intact&&control.observed(run.report)&&
        onlyControlChanged(id,positive.report,run.report);
      result.negativeControls.push({id,description:control.description,rejected,detectorProven,failedChecks});
      if(!detectorProven||!rejected)result.problems.push(`Control ${id} did not prove the required rejection.`);
      if(run.reason)result.problems.push(run.reason);
      if(!detectorProven||!rejected||run.reason)return result;
    }
    signal.throwIfAborted();
    const host=await runHostControl();
    result.negativeControls.push(host);
    if(!host.detectorProven)result.problems.push('The host scratch or loopback control failed.');
    signal.throwIfAborted();
    const stillCurrent=()=>{
      signal.throwIfAborted();
      const current=prerequisites();
      return current.ok&&current.host===prereq.host&&runtimeDigest(current.guest)===result.runtimeDigest&&
        result.specDigest===specDigest()&&result.probeDigest===probeDigest()&&result.gateDigest===gateDigest();
    };
    if(!stillCurrent())result.problems.push('Gate inputs or runtime changed during verification.');
    if(result.problems.length)return result;
    // This branch is reachable only after this invocation's live checks.
    // It never accepts a recorded gate verdict, a program, a path or task data.
    if(result.requestedMode==='tasks'){
      const checkpoint=join(scratch,'trial.json');
      result.taskTrial=await exerciseTrial(trialBinding(result),async task=>{
        const prepared=prepareRun(scratch,false,task);
        const run=await runGuest(client,{...prepared,flags:launchFlags(prepared.dirs,leak),argv:[url,'/workspace','/artifacts'],
          source:probe+TRIAL_ADAPTER,imageId:prereq.imageId,signal,taskTrial:true,ctx:{...prepared.ctx,guest:prereq.guest}});
        if(run.reason)result.problems.push(run.reason);
        if(run.reason||!run.started||run.exitCode!==0||!run.handoff||!record(run.inspect)||
           !inventory(run.checks.map(c=>c.name),[...CONTAINER_CHECKS,...PROBE_CHECKS])||run.checks.some(c=>!c.ok)||
           !artifactMatches(prepared.dirs.artifacts,run.report)||!stillCurrent())throw Error('Synthetic task refused.');
        return {containerId:run.inspect.Id,handoff:run.handoff};
      },data=>{
        writeFileSync(checkpoint,data,{flag:'wx',mode:0o600,flush:true});
        return ()=>boundedFile(checkpoint,2048).toString('utf8');
      });
      result.trialDigest=sha(JSON.stringify(result.taskTrial));
    }
    result.verdict='passed';
    return result;
  }catch{
    result.problems.push('The gate could not complete.');return result;
  }finally{
    try{if(server)await server.close();}
    finally{
      process.off('SIGINT',cancel);process.off('SIGTERM',cancel);
      if(signal.aborted){result.verdict='failed';result.problems.push('Gate cancelled.');}
      try{dock?.close();}
      finally{if(base)rmSync(base,{recursive:true,force:true});}
    }
  }
}

/** Return historical evidence only. This never queries Docker or permits execution. */
export function gateStatus(path:string=evidencePath,currentGuest?:Record<string,unknown>):GateState{
  const stale:GateState={state:'stale',reason:'The launch specification, runtime, probe or gate changed. Repeat the verification.'};
  let item:unknown;
  try{item=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(boundedFile(path)));}
  catch{return {state:'not_recorded',reason:'No readable worker isolation gate evidence is recorded.'};}
  if(record(item)&&item.schema===1)return stale;
  if(!record(item)||item.schema!==2||!['passed','failed','not_verified'].includes(item.verdict)||!strings(item.problems))
    return {state:'not_recorded',reason:'Recorded gate evidence has an unknown format.'};
  try{if(item.specDigest!==specDigest()||item.probeDigest!==probeDigest()||item.gateDigest!==gateDigest())return stale;}
  catch{return stale;}
  const at={recordedAt:typeof item.recordedAt==='string'?item.recordedAt:undefined};
  if(item.verdict!=='passed')return {state:item.verdict,reason:'The last recorded gate run did not pass.',...at};
  const checks=isList(item.positive)?item.positive:[],controls=isList(item.negativeControls)?item.negativeControls:[];
  const names=checks.map(c=>c?.name),ids=controls.map(c=>c?.id),guest=item.guest;
  const recorded=Date.parse(at.recordedAt??'');
  const trial=item.taskTrial;
  const digests=(x:unknown,n:number)=>strings(x)&&x.length===n&&new Set(x).size===n&&x.every(v=>/^[a-f0-9]{64}$/.test(v));
  const required=[...PROBE_CHECKS,...CONTAINER_CHECKS,'run.completed','artifacts.returned_intact'];
  const complete=Number.isFinite(recorded)&&new Date(recorded).toISOString()===at.recordedAt&&
    (item.requestedMode==='probe'?trial===undefined&&item.trialDigest===undefined:
      item.requestedMode==='tasks'&&typeof item.runtimeDigest==='string'&&record(trial)&&
      exactKeys(trial,['schema','binding','containers','handoffs','duplicateRejected','staleRejected','supervisorRecovery'])&&
      trial.schema===1&&trial.binding===trialBinding(item as GateResult)&&
      digests(trial.containers,3)&&digests(trial.handoffs,2)&&trial.duplicateRejected===true&&trial.staleRejected===true&&
      trial.supervisorRecovery==='simulated-loss-before-publication'&&item.trialDigest===sha(JSON.stringify(trial)))&&
    record(guest)&&validIdentity(item.probeIdentity,guest)&&
    item.runtimeDigest===runtimeDigest(guest)&&strings(names)&&same(names.sort(),[...required].sort())&&
    checks.every(c=>c.ok===true)&&strings(ids)&&same(ids.sort(),[...CONTROL_IDS].sort())&&
    controls.every(c=>c.rejected===true&&c.detectorProven===true&&inventory(c.failedChecks,REQUIRED_FAILURES[c.id as ControlId]));
  if(item.problems.length||!complete)return {state:'failed',reason:'Recorded gate evidence is incomplete or inconsistent.',...at};
  if(currentGuest&&runtimeDigest(currentGuest)!==item.runtimeDigest)return stale;
  return {state:'passed',reason:'The gate passed on the recorded guest only. Live isolation has not been established by this status check.',...at};
}
/** Whether this daemon may launch a write-capable agent worker. It may not: the gate is a precondition, not a switch. */
export function workerPermission(path:string=evidencePath){
  return {allowed:false as const,writeAgents:'disabled',gate:gateStatus(path)};
}
export function recordGate(result:GateResult){
  const git=(args:string[])=>spawnSync('git',args,{cwd:root,encoding:'utf8',timeout:10000,
    env:{PATH:process.env.PATH,HOME:process.env.HOME,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}});
  const {observations,...rest}=result;
  const record={schema:2,...rest,git:{base:git(['rev-parse','HEAD']).stdout.trim(),dirty:git(['status','--porcelain']).stdout.trim().length>0},
    scope:[
      'The guest is a container inside the local Docker daemon\'s Linux VM. Isolation of that VM from the host is provided by the Docker runtime and was not measured by this gate.',
      'Read-only enforcement is established by refused file creation at the surveyed paths and by the daemon\'s own record of the container. Other locations were not individually probed.',
      'The Docker-socket detector was exercised with a socket created inside the guest, because Docker Desktop file sharing does not transfer Unix sockets.',
      ...(result.taskTrial?['Two synthetic calculations used three isolated attempts. The fixture simulated supervisor loss before publishing the second handoff.']:[]),
      'Only inert fixtures ran. No agent shell or shell tool was exposed. No agent or model was launched.',
      'This is a record of one run on one guest. It authorizes nothing by itself and becomes stale when the specification, probe or gate changes.'
    ]};
  mkdirSync(join(root,'docs/evidence'),{recursive:true});
  const tmp=evidencePath+'.'+randomBytes(16).toString('hex');
  writeFileSync(tmp,JSON.stringify(record,null,2)+'\n',{flag:'wx',mode:0o600});
  renameSync(tmp,evidencePath);
  return evidencePath;
}
