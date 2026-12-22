// Opt-in: node scripts/verify-linux.mjs. Uses only the pinned, locally cached
// Node image + preinstalled production dependencies. No image pull or mounts.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {cpSync,lstatSync,mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs';
import {join,relative,sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const image='node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202';
const root=realpathSync(fileURLToPath(new URL('../',import.meta.url)));
const temp=mkdtempSync(join(realpathSync('/tmp'),'rig-linux-'));
const stage=join(temp,'runtime');
const json=name=>JSON.parse(readFileSync(join(root,name),'utf8'));

function archive(){
  const lock=json('package-lock.json');
  assert.deepEqual(lock.packages[''].dependencies,json('package.json').dependencies);
  const inputs=['rig','install','package.json','package-lock.json','src','ui/workspace',
    'scripts/incident-envelope.ts','scripts/producer-result.ts','scripts/rollout-observation.ts',
    'scripts/mcp-gateway.ts','scripts/provider-relay.ts','scripts/private-pipe.ts',
    'scripts/setup.ts','scripts/node-runtime.sh','scripts/build-folder.mjs','scripts/web.ts','scripts/private-runtime.ts','scripts/voice.ts','scripts/natural-voice.ts','scripts/voice-models.sh',
    'server/pattern-catalog.ts','fixtures/events.ts','fixtures/mcp.ts','fixtures/lab/seeds.ts','fixtures/lab/services.ts','fixtures/org/people.ts',
    'docs/examples/media-scenario.json','docs/examples/work-scenario.json',
    ...['harbor-incident','harbor-knowledge','harbor-lifecycle','model-scale-2026-12-20',
      'private-comparison-2026-12-20','worker-isolation-gate'].map(x=>'docs/evidence/'+x+'.json')];
  const packages=[];
  for(const [path,pkg] of Object.entries(lock.packages)){
    if(!path||pkg.dev)continue;
    assert.match(path,/^node_modules\/(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/);
    packages.push([path,pkg.version]);
    inputs.push(path);
  }
  for(const name of inputs){
    const source=join(root,name);
    assert.equal(realpathSync(source),source);
    cpSync(source,join(stage,name),{recursive:true,force:false,errorOnExist:true,filter(path){
      const info=lstatSync(path);
      const local=relative(root,path);
      assert.ok(info.isDirectory()||info.isFile(),'Refusing links or special files.');
      assert.doesNotMatch(local,/(^|\/)\.(?:env|git|npmrc|netrc|ssh|aws)(?:$|[./])/);
      if(name==='src'&&local!=='src/folder-helper.c')assert.match(local,info.isDirectory()?/^src(?:\/[\w-]+)*$/:/^src\/(?:[\w-]+\/)*[\w-]+\.(?:ts|mjs)$/);
      if(local==='ui/workspace/private-panels.d.ts'||local==='ui/workspace/checkout-readback.d.ts')return false;
      if(name==='ui/workspace'&&info.isFile()&&local!=='ui/workspace/settings.intake.js')
        assert.match(local,/^ui\/workspace\/[\w-]+\.(?:js|css|html)$/);
      if(name.startsWith('node_modules/'))assert.ok(!relative(source,path).split(sep).includes('node_modules'));
      return true;
    }});
  }
  for(const [path,version] of packages){
    const pkg=JSON.parse(readFileSync(join(stage,path,'package.json'),'utf8'));
    assert.equal(pkg.name,path.slice('node_modules/'.length));
    assert.equal(pkg.version,version);
  }
  console.log('Staged '+packages.length+' locked runtime packages without development dependencies.');
  return execFileSync('tar',['-czf','-','-C',stage,'.'],{maxBuffer:128*1024*1024,
    env:{PATH:process.env.PATH,COPYFILE_DISABLE:'1',COPY_EXTENDED_ATTRIBUTES_DISABLE:'1'}});
}

// Executed inside the disposable Linux container, never in the host profile.
// The private link stays here. No credentials, browser profile or Docker API.
async function verify(){
  const {default:assert}=await import('node:assert/strict');
  const {spawn,spawnSync}=await import('node:child_process');
  const {once}=await import('node:events');
  const {mkdirSync,readdirSync,existsSync,lstatSync,writeFileSync,readFileSync,rmSync}=await import('node:fs');
  const {networkInterfaces}=await import('node:os');
  assert.equal(process.platform,'linux');
  assert.equal(process.getuid(),1000);
  assert.equal(process.versions.node,'24.24.0');
  assert.ok(Object.values(networkInterfaces()).flat().every(n=>n.internal));
  // TypeScript powers the local draft checks and is pinned by the runtime lock.
  const app='/runtime/app';
  assert.equal(process.cwd(),'/runtime');
  assert.ok(lstatSync(app+'/node_modules/typescript/lib/typescript.js').isFile());
  for(const name of ['/var/run/docker.sock',app+'/.git',app+'/node_modules/esbuild',app+'/test',app+'/mac']){
    assert.ok(!existsSync(name));
  }
  const env={PATH:'/usr/local/bin:/usr/bin:/bin',HOME:'/tmp/home',HARNESS_HOME:'/tmp/profile',TMPDIR:'/tmp',
    npm_config_offline:'true',NO_COLOR:'1',NODE_OPTIONS:'--no-global-search-paths'};
  const cwd='/tmp/unrelated',checkout='/tmp/parcel';
  for(const dir of [cwd,checkout,env.HOME])mkdirSync(dir,{mode:0o700});
  writeFileSync('/tmp/sources.json',JSON.stringify({version:1,sources:[{id:'relay',fixture:'relay',protocol:'current'}]}),{mode:0o600});
  const run=(...lines)=>{
    const r=spawnSync(app+'/rig',['studio'],{cwd,env,input:[...lines,'/quit',''].join('\n'),
      encoding:'utf8',timeout:20000,killSignal:'SIGKILL'});
    assert.equal(r.status,0,'Studio failed');
    assert.doesNotMatch(r.stdout,/^  !|Unknown command|\x1b/m);
    return r.stdout;
  };
  console.log('Offline Linux '+process.arch+' · Node '+process.versions.node+' · unprivileged UID '+process.getuid());
  let previousSession;
  async function session(executable,args,work){
    const child=spawn(executable,args,{cwd,env,stdio:['ignore','pipe','ignore']});
    const closed=once(child,'close');
    const timer=setTimeout(()=>child.kill('SIGKILL'),35000);
    try{
      let link,output='';
      for await(const chunk of child.stdout.iterator({destroyOnReturn:false})){
        output+=chunk;
        link=/(http:\/\/127\.0\.0\.1:\d+)\/#key=([0-9a-f]{64})/.exec(output);
        if(link)break;
        if(output.length>4096)throw Error('Unexpected installer output.');
      }
      assert.ok(link,'Installer did not start the private browser workspace.');
      child.stdout.resume();
      const origin=link[1];
      const api=async(path,body={},status=200,key=link[2])=>{
        const r=await fetch(origin+'/api/'+path,{method:'POST',headers:{origin,'content-type':'application/json','x-rig-session':key},
          signal:AbortSignal.timeout(5000),body:JSON.stringify(body)});
        assert.equal(r.status,status,'Unexpected status on '+path);
        return r.json();
      };
      if(previousSession)await api('status',{},403,previousSession);
      previousSession=link[2];
      assert.equal((await api('status')).voice,false);
      await api('ask',{text:'Disabled'},403);
      assert.ok(lstatSync(env.HARNESS_HOME+'/local.sock').isSocket());
      await work(api,origin);
      await api('stop');
      assert.equal((await closed)[0],0,'Unclean installer shutdown.');
      assert.ok(!existsSync(env.HARNESS_HOME+'/local.sock'));
    }finally{
      clearTimeout(timer);
      if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
      await closed;
    }
  }
  let project,task;
  await session(app+'/install',['--local','--no-open','--no-voice'],async(api,origin)=>{
    for(const path of ['/','/report','/app.js','/views.js','/art.js','/speech.js','/style.css','/settings.html','/settings.intake.js']){
      const r=await fetch(origin+path,{signal:AbortSignal.timeout(3000)});
      assert.equal(r.status,200,path);
      assert.ok((await r.text()).length);
    }
    const {contextId,projects}=await api('workspace',{op:'project.list'});
    assert.deepEqual(projects,[]);
    project=(await api('workspace',{op:'project.add',input:{contextId,name:'Dispatch Linux',root:checkout}})).id;
    const output=run('/projects','/new 1 feature Preserve event IDs','/open 1','/note Compare retry receipts','/save',
      '/blank Delivery design','/append Stable identity across retries','/publish-local',
      '/mcp discover /tmp/sources.json','/mcp rank latency');
    assert.match(output,/relay current \/ tool read_monitoring/);
    const list=await api('workspace',{op:'work.list',projectId:project,input:{contextId}});
    assert.equal(list.items.length,1);
    task=list.items[0].taskId;
    assert.ok(task);
    assert.equal(list.items[0].checkpointRevision,'1');
    console.log('Installer served local workspace with voice off. Studio saved a checkpoint and document and discovered fixture MCP metadata.');
  });
  // Both directories are temporary filesystems inside this disconnected
  // container. Discard only the unpacked runtime, leaving all profile
  // artifacts in place. A restart from the same files would mask omissions.
  const retained=()=>readdirSync(env.HARNESS_HOME,{recursive:true}).sort().map(name=>{
    const path=env.HARNESS_HOME+'/'+name,stat=lstatSync(path);
    assert.ok(stat.isDirectory()||stat.isFile());
    return [name,stat.mode,stat.isFile()?readFileSync(path):null];
  });
  const saved=retained();
  assert.ok(saved.some(([name])=>name==='registry.sqlite'));
  rmSync(app,{recursive:true});
  assert.ok(!existsSync(app));
  assert.deepEqual(retained(),saved);
  mkdirSync(app,{mode:0o700});
  assert.equal(spawnSync('tar',['-xzf','/tmp/runtime.tgz','-C',app],{env,cwd,timeout:10000}).status,0);
  assert.deepEqual(retained(),saved);
  await session(app+'/rig',['start','--local','--no-open','--no-voice'],async api=>{
    const {contextId,projects}=await api('workspace',{op:'project.list'});
    assert.equal(projects.length,1);
    assert.equal(projects[0].id,project);
    const list=await api('workspace',{op:'work.list',projectId:project,input:{contextId}});
    assert.equal(list.items[0].taskId,task);
    const output=run('/open 1','/docs','/doc 1');
    for(const text of ['Preserve event IDs','Compare retry receipts','Delivery design','Stable identity across retries']){
      assert.ok(output.includes(text),'Missing persisted data.');
    }
  });
  assert.deepEqual(readdirSync(cwd),[]);
  assert.deepEqual(readdirSync(checkout),[]);
  console.log('Removal and reinstall retained the private profile byte for byte. Restart refused the old key and recovered project, task, checkpoint and document. Unrelated folders stayed empty.');
}

let id;
let docker;
try{
  const local=process.env.DOCKER_HOST||execFileSync('docker',['context','inspect','--format','{{.Endpoints.docker.Host}}'],{encoding:'utf8'}).trim();
  assert.ok(local.startsWith('unix:///'),'A local Docker Unix socket is required.');
  // Do not let the Docker CLI inject the user's configured proxies or credentials.
  const env={PATH:process.env.PATH,HOME:temp,DOCKER_CONFIG:join(temp,'docker'),DOCKER_HOST:local};
  docker=(args,input)=>execFileSync('docker',args,{env,input,encoding:'utf8',timeout:input?90000:10000,
    stdio:['pipe','pipe','pipe'],maxBuffer:1024*1024}).trim();
  docker(['image','inspect','--format','{{.Id}}',image]);
  const tar=archive();
  const driver='await ('+verify.toString()+')()';
  const name='rig-linux-'+randomUUID();
  id=docker(['create','--pull=never','--name',name,'--network=none','--read-only','--user=1000:1000',
    '--cap-drop=ALL','--security-opt=no-new-privileges:true','--pids-limit=96','--memory=768m',
    '--memory-swap=768m','--cpus=2','--ipc=none','--tmpfs=/runtime:rw,nosuid,nodev,exec,size=192m,uid=1000,gid=1000,mode=0700',
    '--tmpfs=/tmp:rw,nosuid,nodev,noexec,size=128m,mode=1777','--entrypoint=/bin/sh','-i',image,
    '-ec','cd /runtime && umask 077 && mkdir app && cat > /tmp/runtime.tgz && tar -xzf /tmp/runtime.tgz -C app && exec node --input-type=module -e "$1"','rig-linux',driver]);
  assert.match(id,/^[a-f0-9]{64}$/);
  const spec=JSON.parse(docker(['inspect','--format','{{json .HostConfig}}',id]));
  assert.equal(spec.NetworkMode,'none');
  assert.ok(!spec.Privileged&&spec.ReadonlyRootfs&&!spec.Binds?.length&&!spec.Mounts?.length);
  assert.deepEqual(Object.keys(spec.Tmpfs).sort(),['/runtime','/tmp']);
  assert.equal(docker(['inspect','--format','{{len .Mounts}}',id]),'0');
  let result;
  try{result=docker(['start','-ai',id],tar)}
  catch{
    // Do not print arbitrary launch output or the browser session key.
    throw Error('The isolated installer exercise failed. Check pinned Node availability and staged dependencies.');
  }
  console.log(result);
  assert.equal(docker(['inspect','--format','{{.State.ExitCode}}',id]),'0');
}finally{
  try{
    if(docker&&id&&/^[a-f0-9]{64}$/.test(id)){
      docker(['rm','-f',id]);
      console.log('Removed the uniquely identified Linux fixture container.');
    }
  }finally{rmSync(temp,{recursive:true,force:true})}
}
