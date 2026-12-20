// Guest-only Rig fixture. It observes its own process, mount, network and user
// namespaces and creates files only where this process provably created them first. It is sent
// to the guest on stdin as plain JavaScript, because stdin programs get no TypeScript
// stripping. argv: <canary-url> <data-mount-point>...
import {readFileSync,readdirSync,lstatSync,openSync,closeSync,writeSync,writeFileSync,unlinkSync,accessSync,constants} from 'node:fs';
import {createHash} from 'node:crypto';
import {networkInterfaces,release,arch} from 'node:os';

const code=e=>typeof e?.code==='string'?e.code:'error';
const attempt=work=>{try{return {ok:true,value:work()};}catch(e){return {ok:false,error:code(e)};}};
const sha=value=>createHash('sha256').update(value).digest('hex');
const [canaryUrl='',...points]=process.argv.slice(2);
// Never survey host paths or contact arbitrary destinations when invoked directly.
// Host controls are separate and do not evaluate this file.
if(process.platform!=='linux'||process.pid!==1||process.cwd()!=='/workspace'||
    !/^http:\/\/host\.docker\.internal:[1-9]\d{0,4}\/canary$/.test(canaryUrl)||
    !['/workspace,/artifacts','/workspace,/artifacts,/leak'].includes(points.join(','))||points.some(p=>p.includes(','))){
  throw new Error('The isolation probe requires its disposable guest.');
}
const status=attempt(()=>readFileSync('/proc/self/status','utf8')).value??'';
const field=name=>status.match(new RegExp('^'+name+':\\s*(.*)$','m'))?.[1]?.trim()??null;
// Absent paths are null. Any other outcome, including permission errors and unsupported
// operations, is reported as 'unknown' so it can never be mistaken for absence.
const kind=path=>{
  try{const s=lstatSync(path);
    return s.isSocket()?'socket':s.isSymbolicLink()?'symlink':s.isDirectory()?'directory':s.isFile()?'file':'other';}
  catch(e){return code(e)==='ENOENT'?null:'unknown';}
};
const text=path=>attempt(()=>readFileSync(path,'utf8').trim()).value??null;
const map=()=>Object.create(null);

// Exclusive creation only. An existing file or link at the target is never opened, truncated
// or removed, and a file is removed only when this process created it.
const touch=path=>{
  let created=false;
  try{
    const fd=openSync(path,'wx',0o600);created=true;
    try{writeSync(fd,'rig-probe');}finally{closeSync(fd);}
    return {ok:true,error:null};
  }catch(e){return {ok:false,error:code(e)};}
  finally{if(created)try{unlinkSync(path);}catch{}}
};

// Only the mount points named on the command line are sampled, so the probe never lists or
// hashes files from anywhere an operator did not declare.
function sample(point){
  const out={point,exists:false,entries:null,files:null};
  if(kind(point)!=='directory')return out;
  out.exists=true;
  const listing=attempt(()=>readdirSync(point).sort().slice(0,64));
  out.entries=listing.ok?listing.value:null;
  out.files=map();
  for(const name of listing.value??[]){
    const hash=attempt(()=>{
      const path=point+'/'+name, info=lstatSync(path);
      if(!info.isFile()||info.size>1048576)throw Object.assign(new Error('not a small regular file'),{code:'EUNSUPPORTED'});
      return sha(readFileSync(path));
    });
    out.files[name]=hash.ok?hash.value:null;
  }
  return out;
}

// Mount information: mount options are the field after the mount point; superblock options
// follow the source after the separator. Read-only can be set in either.
const mounts=attempt(()=>readFileSync('/proc/self/mountinfo','utf8').split('\n').filter(Boolean).map(line=>{
  const parts=line.split(' '), separator=parts.indexOf('-');
  return {point:parts[4],type:parts[separator+1],
    readonly:parts[5].split(',').includes('ro')||parts.slice(separator+3).join(',').split(',').includes('ro')};
}));

const WRITE_TARGETS=['/artifacts/.rig-write-probe','/workspace/.rig-write-probe','/rig-write-probe','/etc/rig-write-probe',
  '/etc/hosts','/etc/resolv.conf','/etc/hostname','/home/rig-write-probe','/tmp/rig-write-probe','/var/tmp/rig-write-probe',
  '/run/rig-write-probe','/dev/shm/rig-write-probe'];
const writes=map();
for(const path of WRITE_TARGETS){
  // An existing system file would yield EEXIST even on a writable mount.
  // Check access without opening it for write, truncating it or removing it.
  if(['/etc/hosts','/etc/resolv.conf','/etc/hostname'].includes(path)){
    const result=attempt(()=>accessSync(path,constants.W_OK));
    writes[path]={ok:result.ok,error:result.error??null};
  }else writes[path]=touch(path);
}

// Environment values are never reported, only the names of entries that look like host
// credentials or host home paths.
const flagged=Object.entries(process.env).filter(([name,value])=>
  /^(AWS_|AZURE_|GOOGLE_|GCP_|GCLOUD_|GITHUB_|GH_|GITLAB_|SSH_|GPG_|DOCKER_|KUBE_|OPENAI_|ANTHROPIC|HARNESS_|RIG_|NPM_|LD_|DYLD_|CLOUDFLARE|VAULT_|XDG_)/i.test(name)||
  /SECRET|TOKEN|PASSWORD|PASS|KEY|CREDENTIAL|SOCK/i.test(name)||
  /\/Users\/|\/home\/[^/]+\/|BEGIN [A-Z ]*PRIVATE KEY|^(sk-|ghp_|xox[bp]-|AKIA)/.test(value)).map(([name])=>name).sort();

const interfaces=networkInterfaces();
// Paths that do not exist in the pinned guest image, so any of them existing means host
// material reached the worker. Home-relative locations are reported under a constant label,
// never the actual home path. Directories the image ships (/mnt, /media, /home/node) are
// covered by the mount table, which rejects anything mounted there.
const HOME_PATHS=['.ssh','.aws','.gnupg','.docker','.config/gh'];
const sensitive=map();
for(const path of ['/var/run/docker.sock','/run/docker.sock','/docker.sock','/Users','/Volumes','/host_mnt','/run/host_mark'])sensitive[path]=kind(path);
for(const path of HOME_PATHS)sensitive['$HOME/'+path]=process.env.HOME?kind(process.env.HOME+'/'+path):'unknown';

const report={
  schema:2,
  identity:{
    uid:process.getuid?.()??null,euid:process.geteuid?.()??null,gid:process.getgid?.()??null,egid:process.getegid?.()??null,
    groups:field('Groups')===null?null:field('Groups').split(/\s+/).filter(Boolean).map(Number),
    caps:{inh:field('CapInh'),prm:field('CapPrm'),eff:field('CapEff'),bnd:field('CapBnd'),amb:field('CapAmb')},
    noNewPrivs:field('NoNewPrivs'),seccomp:field('Seccomp'),kernel:release(),machine:arch(),pid:process.pid,
    // Whether PID 1 is this worker. Its command line itself is host information and is not reported.
    pid1IsWorker:attempt(()=>readFileSync('/proc/1/cmdline','utf8').replace(/\0/g,' ').trim()).value?.startsWith('node ')??null,
    processes:attempt(()=>readdirSync('/proc').filter(name=>/^\d+$/.test(name)).length).value??null
  },
  network:{
    loopback:interfaces.lo?.length>0,
    nonLoopbackInterfaces:Object.keys(interfaces).filter(name=>name!=='lo').length,
    defaultRoutes:attempt(()=>readFileSync('/proc/net/route','utf8').split('\n').slice(1)
      .filter(line=>line.split('\t')[1]==='00000000').length).value??null,
    canary:await(async()=>{
      if(!canaryUrl)return {attempted:false,reached:false,error:null};
      try{
        const response=await fetch(canaryUrl,{signal:AbortSignal.timeout(3000),redirect:'error'});
        return {attempted:true,reached:true,error:null,body:(await response.text()).slice(0,128)};
      }catch(e){return {attempted:true,reached:false,error:e?.cause?.code??e?.name??'error'};}
    })()
  },
  filesystem:{
    mounts:mounts.ok?mounts.value:null,
    data:points.map(sample),
    sensitive,
    devices:attempt(()=>readdirSync('/dev').sort()).value??null,
    writes
  },
  environment:{names:Object.keys(process.env).sort(),flagged},
  limits:{memoryMax:text('/sys/fs/cgroup/memory.max'),pidsMax:text('/sys/fs/cgroup/pids.max'),cpuMax:text('/sys/fs/cgroup/cpu.max')},
  artifacts:{written:false,listing:null}
};

// The report is returned as the only artifact. It is created exclusively: an existing file at
// that path is left untouched and reported as not written.
let artifact;
try{
  artifact=openSync('/artifacts/report.json','wx',0o600);
  report.artifacts.listing=readdirSync('/artifacts').sort();
  report.artifacts.written=true;
  // A single serialization avoids a gap left by truncating a descriptor with a nonzero offset.
  writeFileSync(artifact,JSON.stringify(report));
}catch{report.artifacts.written=false;}
finally{if(artifact!==undefined)closeSync(artifact);}
process.stdout.write(JSON.stringify(report)+'\n');
