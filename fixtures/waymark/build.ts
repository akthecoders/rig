import {createHash,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {readFileSync,writeFileSync,mkdirSync,realpathSync} from 'node:fs';
import {digest} from '../../src/contracts.ts';
import type {Check} from './organization.ts';

const sha=(data:string|Buffer)=>createHash('sha256').update(data).digest('hex');
const image='node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202';
const sources=['src/documents/model.ts','src/registry.ts','src/checkout.ts'];
const json=(value:object)=>JSON.stringify(value,null,2)+'\n';
export const projectNames=['Console','Coordinator','Documents','Retry engine'];
export const repository='waymark/engine',base='main',head='feature/wm-31';
export const checks=['contract','budget','boundary','legacy','rendering'] as const;
export type Build={oid:string,run:string,artifact:string,artifactId:string,text:string,snapshot:string,
  waitMs:number,samples:number,checks:Record<typeof checks[number],boolean>,observedAt:number};
// Reviewed inert fixture inputs are independent of historical product snapshots.
const manifest=new Map([
  ['src/documents/model.ts','7faf92ab08ceba13ff7afe4761eac13c8124d62414ca706935b0c2155e19c6be'],
  ['src/registry.ts','ecb0f5c99a4f24add338132d42c5dc3b1d96b2b243516c2a56b373ba2f28ab3d'],
  ['src/checkout.ts','3fccfaa41ec7d9cc48cfe0affc54c87dc0663b93f024308819598c3ff9523d73'],
  ['check.mjs','6bf69d4d05cf2cf54fe7a3068f2831f73a7262fb8c54a57a62d31772fd764f1d']
]);

function inspectArchive(dir:string,archive:Buffer){
  const socket=execFileSync('docker',['context','inspect','--format','{{.Endpoints.docker.Host}}'],{encoding:'utf8'}).trim();
  assert.match(socket,/^unix:\/\/\//);
  const env={PATH:process.env.PATH,HOME:dir,DOCKER_CONFIG:join(dir,'docker'),DOCKER_HOST:socket};
  const docker=(args:string[],input?:Buffer)=>execFileSync('docker',args,{env,input,encoding:'utf8',
    stdio:['pipe','pipe','pipe'],timeout:25000,maxBuffer:1048576}).trim();
  docker(['image','inspect','--format','{{.Id}}',image]);
  const id=docker(['create','--pull=never','--name','waymark-ci-'+randomUUID(),'--network=none',
    '--read-only','--user=1000:1000','--cap-drop=ALL','--security-opt=no-new-privileges:true','--ipc=none',
    '--pids-limit=48','--memory=256m','--memory-swap=256m','--cpus=1','--tmpfs=/job:rw,nosuid,nodev,noexec,size=8m,uid=1000,gid=1000,mode=0700',
    '--entrypoint=/bin/sh','-i',image,'-ec','cd /job && tar -xf - && exec node check.mjs']);
  assert.match(id,/^[a-f0-9]{64}$/);
  try{
    const spec=JSON.parse(docker(['inspect','--format','{{json .HostConfig}}',id]));
    assert.equal(spec.NetworkMode,'none');
    assert.ok(!spec.Privileged&&spec.ReadonlyRootfs&&!spec.Binds?.length&&!spec.Mounts?.length);
    assert.equal(docker(['inspect','--format','{{len .Mounts}}',id]),'0');
    const value=JSON.parse(docker(['start','-ai',id],archive));
    assert.equal(docker(['inspect','--format','{{.State.ExitCode}}',id]),'0');
    assert.equal(value.version,'24.24.0');
    assert.deepEqual(Object.keys(value.checks),[...checks]);
    assert.ok(checks.every(k=>typeof value.checks[k]==='boolean'));
    assert.equal(value.samples,40);
    return value;
  }finally{docker(['rm','-f',id])}
}

export function repositories(dir:string,pass:Check){
  const env={PATH:process.env.PATH,HOME:dir,LANG:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',
    GIT_TERMINAL_PROMPT:'0',GIT_AUTHOR_NAME:'Waymark Fixture',GIT_AUTHOR_EMAIL:'maintainer@waymark.example',
    GIT_COMMITTER_NAME:'Waymark Fixture',GIT_COMMITTER_EMAIL:'maintainer@waymark.example'};
  const roots=['console','coordinator','documents','engine'].map(n=>join(dir,n));
  const raw=(cwd:string,...args:string[])=>execFileSync('git',['-c','core.hooksPath=/dev/null',...args],
    {env,cwd,stdio:['ignore','pipe','pipe'],timeout:8000});
  const git=(cwd:string,...args:string[])=>raw(cwd,...args).toString().trim();
  const engine=roots[3],packages=['console','coordinator','documents','engine'].map(s=>'@waymark/'+s);
  const policy=(delay:number)=>json({mode:'exponential',delay,budget:10});
  function commit(cwd:string,message:string){
    git(cwd,'add','--all');
    git(cwd,'commit','-qm',message);
    return git(cwd,'rev-parse','HEAD');
  }
  for(const [i,cwd] of roots.entries()){
    mkdirSync(cwd,{mode:0o700});
    git(cwd,'init','-q','-b',base);
    writeFileSync(join(cwd,'package.json'),json({name:packages[i],private:true,type:'module',version:'1.0.0',
      ...(i<3?{dependencies:{[packages[i+1]]:'1.0.0'}}:{})}));
    writeFileSync(join(cwd,'README.md'),i===3?'Waymark retry scheduling uses the cobalt envelope. Exponential retries double the initial delay.\n':
      projectNames[i]+' consumes '+projectNames[i+1]+'.\n');
    if(i===3){
      mkdirSync(join(cwd,'src/documents'),{recursive:true});
      // Only the known, reviewed Rig module and its two runtime imports may enter the image.
      for(const path of sources){
        assert.equal(realpathSync(path),join(process.cwd(),path));
        const body=readFileSync(path);
        assert.equal(sha(body),manifest.get(path),'The reference Rig component changed. Review before exercising this fixture.');
        writeFileSync(join(cwd,path),body);
      }
      const check=readFileSync(new URL('check.mjs',import.meta.url));
      assert.equal(sha(check),manifest.get('check.mjs'),'Review the fixed CI program before running it.');
      writeFileSync(join(cwd,'check.mjs'),check);
      writeFileSync(join(cwd,'retry.json'),policy(2));
    }
    commit(cwd,'Waymark baseline');
  }
  const baseOid=git(engine,'rev-parse',base);
  pass('Four private repositories','Created an offline Git chain from Console through Coordinator and Documents to Retry engine. The engine uses three hash-checked Rig source files. Only retry.json changes.');
  const builds=new Map<string,Build>();
  function build(delay:2|3|4):Build{
    if(delay===4)git(engine,'switch','-qc',head);
    if(delay!==2){
      writeFileSync(join(engine,'retry.json'),policy(delay));
      commit(engine,delay===4?'WM-31 initial policy':'WM-31 repair');
      assert.equal(git(engine,'diff','--name-only',base,'HEAD'),'retry.json');
    }
    const oid=git(engine,'rev-parse','HEAD');
    const text=raw(engine,'show',oid+':retry.json').toString();
    assert.equal(text,policy(delay));
    const archive=raw(engine,'archive','--format=tar',oid);
    const result=inspectArchive(dir,archive);
    assert.equal(result.policyHash,sha(text));
    assert.equal(result.waitMs,delay*3000);
    const record:Build={oid,run:randomUUID(),artifact:sha(archive),artifactId:randomUUID(),text,
      snapshot:digest([['retry.json',digest(text)]]),checks:result.checks,observedAt:Date.now(),waitMs:result.waitMs,samples:result.samples};
    builds.set(oid,record);
    return record;
  }
  function verify(b:Build){
    assert.equal(git(engine,'rev-parse',base),baseOid);
    assert.equal(git(engine,'rev-parse',head),b.oid);
    assert.equal(sha(raw(engine,'archive','--format=tar',b.oid)),b.artifact);
    assert.equal(builds.get(b.oid)?.run,b.run);
    return checks.every(name=>b.checks[name]);
  }
  return {roots,baseOid,build,verify,oid:(i:number)=>git(roots[i],'rev-parse','HEAD')};
}
