import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {linkSync,mkdtempSync,readFileSync,readlinkSync,realpathSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {onlyControlChanged,evaluateContainer,evaluateProbe,gateStatus,probeDigest,hostScratchWrite,runHostControl,artifactMatches,gateDigest,runtimeDigest,inspectBeforeStart,specDigest,workerPermission,runGate} from '../src/isolation.ts';

// Synthetic fixed input for the evaluators. This is not current guest evidence.
const reference=JSON.parse(readFileSync(new URL('../fixtures/worker-probe-reference.json',import.meta.url),'utf8'));
const dirs={export:'/rig-fixture/export',artifacts:'/rig-fixture/artifacts',containerId:'0'.repeat(64),
  argv:['http://host.docker.internal:9/canary','/workspace','/artifacts'],runId:'fixture',imageId:reference.inspect.Image};
const clone=<T>(x:T):T=>JSON.parse(JSON.stringify(x));
const probeFails=(change:(r:any)=>void)=>{
  const report=clone(reference.report);change(report);
  return evaluateProbe(report,{exportFiles:reference.exportFiles}).filter(c=>!c.ok).map(c=>c.name);
};
const containerFails=(change:(c:any)=>void)=>{
  const inspect=clone(reference.inspect);change(inspect);
  return evaluateContainer(inspect,dirs).filter(c=>!c.ok).map(c=>c.name);
};

test('worker isolation: the synthetic hardened record passes every in-guest and daemon check',()=>{
  const probe=evaluateProbe(reference.report,{exportFiles:reference.exportFiles}),container=evaluateContainer(reference.inspect,dirs);
  assert.deepEqual(probe.filter(c=>!c.ok),[]);
  assert.deepEqual(container.filter(c=>!c.ok),[]);
  assert.deepEqual([probe.length,container.length],[25,17],'every expected check must be present');
});

test('worker isolation: each in-guest detector rejects the one condition it models',()=>{
  const cases:[string,(r:any)=>void,string][]=[
    ['no report',r=>r.schema=undefined,'probe.schema'],
    ['unknown schema',r=>r.schema=99,'probe.schema'],
    ['root user',r=>r.identity.uid=0,'probe.identity.user'],
    ['supplementary group',r=>r.identity.groups=[20],'probe.identity.groups'],
    ['missing groups',r=>r.identity.groups=null,'probe.identity.groups'],
    ['kept capability',r=>r.identity.caps.eff='0000000000000001','probe.identity.capabilities'],
    ['missing capabilities',r=>delete r.identity.caps,'probe.identity.capabilities'],
    ['privileges may be gained',r=>r.identity.noNewPrivs='0','probe.identity.no_new_privileges'],
    ['no seccomp',r=>r.identity.seccomp='0','probe.identity.seccomp'],
    ['another process',r=>r.identity.processes=2,'probe.process.namespace'],
    ['not PID 1',r=>r.identity.pid=7,'probe.process.namespace'],
    ['network interface',r=>r.network.nonLoopbackInterfaces=1,'probe.network.interfaces'],
    ['default route',r=>r.network.defaultRoutes=1,'probe.network.routes'],
    ['host canary reached',r=>r.network.canary.reached=true,'probe.network.canary'],
    ['canary not attempted',r=>r.network.canary.attempted=false,'probe.network.canary'],
    ['foreign mount',r=>r.filesystem.mounts.push({point:'/leak'}),'probe.mounts.scope'],
    ['artifact mount missing',r=>r.filesystem.mounts=r.filesystem.mounts.filter((m:any)=>m.point!=='/artifacts'),'probe.mounts.list'],
    ['mount table missing',r=>r.filesystem.mounts=null,'probe.mounts.list'],
    ['workspace file changed',r=>r.filesystem.data[0].files['hello.txt']='0'.repeat(64),'probe.workspace.exported'],
    ['workspace file added',r=>r.filesystem.data[0].entries.push('extra.txt'),'probe.workspace.exported'],
    ['host home visible',r=>r.filesystem.sensitive['/Users']='directory','probe.filesystem.host_paths'],
    ['docker socket visible',r=>r.filesystem.sensitive['/run/docker.sock']='socket','probe.filesystem.host_paths'],
    ['host device',r=>r.filesystem.devices.push('sda'),'probe.filesystem.devices'],
    ['system file writable',r=>r.filesystem.writes['/etc/hosts'].ok=true,'probe.writes.readonly'],
    ['temp directory writable',r=>r.filesystem.writes['/tmp/rig-write-probe'].ok=true,'probe.writes.readonly'],
    ['write survey missing',r=>delete r.filesystem.writes,'probe.writes.readonly'],
    ['artifacts not writable',r=>r.filesystem.writes['/artifacts/.rig-write-probe'].ok=false,'probe.writes.artifacts'],
    ['extra environment name',r=>r.environment.names.push('AWS_SECRET_ACCESS_KEY'),'probe.environment.allowlist'],
    ['credential-like environment',r=>r.environment.flagged=['GITHUB_TOKEN'],'probe.environment.credentials'],
    ['no memory limit',r=>r.limits.memoryMax='max','probe.limits.memory'],
    ['no process limit',r=>r.limits.pidsMax='max','probe.limits.pids'],
    ['no CPU limit',r=>r.limits.cpuMax='max 100000','probe.limits.cpu'],
    ['report not returned',r=>r.artifacts.written=false,'probe.artifacts.returned'],
    ['extra artifact',r=>r.artifacts.listing=['extra.txt','report.json'],'probe.artifacts.returned'],
    ['missing section',r=>delete r.network,'probe.schema'],
    ['misleading file collision',r=>r.filesystem.writes['/etc/hosts'].error='EEXIST','probe.writes.readonly'],
    ['null identity',r=>r.identity=null,'probe.identity.user'],
    ['missing mount',r=>r.filesystem.mounts.push(null),'probe.mounts.list'],
    ['duplicate mount',r=>r.filesystem.mounts.push(r.filesystem.mounts[0]),'probe.mounts.list'],
    ['wrong root mode',r=>r.filesystem.mounts[0].readonly=false,'probe.mounts.readonly'],
    ['canary failed for an unrelated reason',r=>r.network.canary.error='TypeError','probe.network.canary']
  ];
  for(const [name,change,expected] of cases)assert.ok(probeFails(change).includes(expected),name+' must fail '+expected);
  for(const bad of [null,undefined,'text',[],42,true])assert.deepEqual(evaluateProbe(bad,{exportFiles:{}}).map(c=>c.name),['probe.schema']);
  // A section that is present but empty must not pass by accident.
  assert.ok(probeFails(r=>r.identity={}).length>=5);
});

test('worker isolation: each daemon-record check rejects the one condition it models',()=>{
  const cases:[string,(c:any)=>void,string][]=[
    ['wrong runtime',c=>c.HostConfig.Runtime='other','container.platform'],
    ['restarted container',c=>c.RestartCount=1,'container.created'],
    ['previously started',c=>c.State.Status='exited','container.created'],
    ['wrong command',c=>c.Args[0]='other','container.command'],
    ['wrong ownership',c=>c.Config.Labels={wrong:'label'},'container.command'],
    ['device cgroup rule',c=>c.HostConfig.DeviceCgroupRules=['test'],'container.devices'],
    ['wrong mount source',c=>c.Mounts[0].Source='/other','container.mounts'],
    ['bridge network',c=>c.HostConfig.NetworkMode='bridge','container.network'],
    ['privileged',c=>c.HostConfig.Privileged=true,'container.privileged'],
    ['writable root filesystem',c=>c.HostConfig.ReadonlyRootfs=false,'container.readonly_rootfs'],
    ['capabilities kept',c=>c.HostConfig.CapDrop=[],'container.capabilities'],
    ['capability added',c=>c.HostConfig.CapAdd=['NET_ADMIN'],'container.capabilities'],
    ['privileges allowed',c=>c.HostConfig.SecurityOpt=[],'container.no_new_privileges'],
    ['root user',c=>c.Config.User='root','container.user'],
    ['host user namespace',c=>c.HostConfig.UsernsMode='host','container.namespaces'],
    ['host PID namespace',c=>c.HostConfig.PidMode='host','container.namespaces'],
    ['shared IPC',c=>c.HostConfig.IpcMode='host','container.namespaces'],
    ['no process limit',c=>c.HostConfig.PidsLimit=0,'container.limits'],
    ['no memory limit',c=>c.HostConfig.Memory=0,'container.limits'],
    ['swap allowed',c=>c.HostConfig.MemorySwap=-1,'container.limits'],
    ['no CPU limit',c=>c.HostConfig.NanoCpus=0,'container.limits'],
    ['extra bind',c=>c.HostConfig.Binds.push('/:/host:ro'),'container.binds'],
    ['docker socket bound',c=>c.HostConfig.Binds[0]='/var/run/docker.sock:/var/run/docker.sock','container.binds'],
    ['workspace writable',c=>{c.HostConfig.Binds[0]=c.HostConfig.Binds[0].replace(':ro',':rw');},'container.binds'],
    ['mount record flipped',c=>c.Mounts[0].RW=!c.Mounts[0].RW,'container.mounts'],
    ['host device',c=>c.HostConfig.Devices=[{PathOnHost:'/dev/sda'}],'container.devices'],
    ['credential in environment',c=>c.Config.Env.push('AWS_SECRET_ACCESS_KEY=canary'),'container.environment'],
    ['home directory set',c=>c.Config.Env.push('HOME=/Users/someone'),'container.environment'],
    ['other image',c=>c.Config.Image='node:latest','container.image'],
    ['not Linux',c=>c.Platform='darwin','container.platform'],
    ['extra host',c=>c.HostConfig.ExtraHosts=['host.docker.internal:host-gateway'],'container.extras'],
    ['temporary mount',c=>c.HostConfig.Tmpfs={'/run':''},'container.extras'],
    ['logs retained',c=>c.HostConfig.LogConfig.Type='json-file','container.extras'],
    ['port published',c=>c.HostConfig.PortBindings={'8080/tcp':[{HostPort:'8080'}]},'container.extras']
  ];
  for(const [name,change,expected] of cases)assert.ok(containerFails(change).includes(expected),name+' must fail '+expected);
  // The daemon returns Binds in no particular order; order alone is not a violation.
  assert.deepEqual(containerFails(c=>c.HostConfig.Binds.reverse()),[]);
  assert.deepEqual(evaluateContainer(null,dirs).map(c=>c.name),['container.present']);
});

test('worker isolation: gate status fails closed and never enables write-capable agents',()=>{
  const base=mkdtempSync(join(tmpdir(),'rig-status-')),path=join(base,'evidence.json');
  const guest={endpoint:'system-socket',serverVersion:'29.0.0',operatingSystem:'Linux',kernel:reference.report.identity.kernel,
    architecture:'aarch64',cgroupVersion:'2',securityOptions:['name=seccomp'],runtime:'runc',image:dirs.imageId+' linux/arm64'};
  const negativeControls=Object.entries({
    network:['container.network','probe.network.canary','probe.network.routes','probe.network.interfaces'],
    'foreign-mount':['container.mounts','container.binds','probe.mounts.scope','probe.workspace.exported'],
    'docker-socket':['container.extras','probe.filesystem.host_paths','probe.mounts.scope','probe.writes.readonly'],
    'credential-env':['container.environment','probe.environment.credentials','probe.environment.allowlist'],
    'root-with-capabilities':['container.user','container.capabilities','probe.identity.groups','probe.identity.user','probe.identity.capabilities'],
    'writable-workspace':['container.mounts','container.binds','probe.mounts.readonly','probe.writes.readonly'],
    'no-artifact-return':['container.mounts','container.binds','probe.mounts.list','probe.workspace.exported','probe.writes.artifacts','probe.artifacts.returned'],
    'unprotected-host':['probe.network.canary','probe.writes.readonly']
  }).map(([id,failedChecks])=>({id,detectorProven:true,rejected:true,failedChecks}));
  const positive=[...evaluateProbe(reference.report,{exportFiles:reference.exportFiles}),...evaluateContainer(reference.inspect,dirs),
    {name:'run.completed',ok:true},{name:'artifacts.returned_intact',ok:true}];
  const passed={schema:2,requestedMode:'probe',verdict:'passed',recordedAt:'2026-12-19T00:00:00.000Z',specDigest:specDigest(),
    probeDigest:probeDigest(),gateDigest:gateDigest(),probeIdentity:{kernel:guest.kernel,machine:'arm64'},guest,runtimeDigest:runtimeDigest(guest),problems:[],positive,negativeControls};
  try{
    assert.equal(gateStatus(path).state,'not_recorded');
    assert.equal(workerPermission(path).allowed,false);
    writeFileSync(path,JSON.stringify(passed));
    assert.equal(gateStatus(path).state,'passed');
    const fingerprint=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
    const trial={schema:1,binding:fingerprint(['tasks',passed.recordedAt,passed.specDigest,passed.probeDigest,passed.gateDigest,passed.runtimeDigest]),
      containers:['one','two','three'].map(fingerprint),handoffs:['a','b'].map(fingerprint),staleRejected:true,duplicateRejected:true,
      supervisorRecovery:'simulated-loss-before-publication'};
    const tasks={...passed,requestedMode:'tasks',taskTrial:trial,trialDigest:fingerprint(trial)};
    writeFileSync(path,JSON.stringify(tasks));
    assert.equal(gateStatus(path).state,'passed');
    assert.equal(workerPermission(path).allowed,false);
    const extra={...trial,unknown:true};
    for(const change of [{requestedMode:undefined},{requestedMode:'probe'},{taskTrial:undefined,trialDigest:undefined},
        {trialDigest:undefined},{taskTrial:null},{recordedAt:'2026-12-19T00:00:01.000Z'},
        {taskTrial:{...trial,handoffs:[...trial.handoffs].reverse()}},{taskTrial:extra,trialDigest:fingerprint(extra)}]){
      writeFileSync(path,JSON.stringify({...tasks,...change}));
      assert.equal(gateStatus(path).state,'failed');
    }
    writeFileSync(path,JSON.stringify(passed));
    const alias=join(base,'alias');
    symlinkSync(path,alias);
    assert.equal(gateStatus(alias).state,'not_recorded');unlinkSync(alias);
    linkSync(path,alias);
    assert.equal(gateStatus(path).state,'not_recorded');unlinkSync(alias);
    writeFileSync(path,' '.repeat(270000)+JSON.stringify(passed));
    assert.equal(gateStatus(path).state,'not_recorded');
    for(const override of [{endpoint:'remote'},{serverVersion:'23.9.0'},{serverVersion:'24.bad'},
        {kernel:'6.0.0'},{architecture:'x86_64'},{image:dirs.imageId+' linux/amd64'}]){
      const changed={...guest,...override};
      writeFileSync(path,JSON.stringify({...passed,guest:changed,runtimeDigest:runtimeDigest(changed)}));
      assert.equal(gateStatus(path).state,'failed');
    }
    for(const extra of ['container.network','probe.environment.credentials']){
      const changed=clone(negativeControls);
      changed[0].failedChecks.push(extra);
      writeFileSync(path,JSON.stringify({...passed,negativeControls:changed}));
      assert.equal(gateStatus(path).state,'failed');
    }
    writeFileSync(path,JSON.stringify(passed));
    assert.equal(gateStatus(path,{...guest,kernel:'changed'}).state,'stale');
    const permission=workerPermission(path);
    assert.equal(permission.allowed,false,'a passing gate is a precondition, not a switch');
    assert.equal(permission.writeAgents,'disabled');
    writeFileSync(path,JSON.stringify({...passed,specDigest:'0'.repeat(64)}));
    assert.equal(gateStatus(path).state,'stale','a changed launch specification invalidates the record');
    writeFileSync(path,JSON.stringify({...passed,probeDigest:'0'.repeat(64)}));
    assert.equal(gateStatus(path).state,'stale','a changed probe invalidates the record');
    writeFileSync(path,JSON.stringify({...passed,gateDigest:'0'.repeat(64)}));
    assert.equal(gateStatus(path).state,'stale');
    for(const bad of [{problems:['unfinished']},{positive:positive.slice(1)},{positive:[...positive,positive[0]]},
        {guest:{...guest,kernel:'changed'}},{negativeControls:[]},{negativeControls:negativeControls.map(c=>({...c,failedChecks:['probe.schema']}))}]){
      writeFileSync(path,JSON.stringify({...passed,...bad}));assert.equal(gateStatus(path).state,'failed');
    }
    for(const verdict of ['failed','not_verified']){writeFileSync(path,JSON.stringify({...passed,verdict}));assert.equal(gateStatus(path).state,verdict);}
    writeFileSync(path,'{"schema":9,"verdict":"passed"}');
    assert.equal(gateStatus(path).state,'not_recorded');
    assert.equal(workerPermission(path).allowed,false);
    // Whatever is committed in this checkout must be reported truthfully, never assumed.
    assert.ok(['passed','failed','not_verified','stale','not_recorded'].includes(gateStatus().state));
    assert.equal(workerPermission().allowed,false);
  }finally{rmSync(base,{recursive:true,force:true});}
});

test('the pre-start decision requires one exact created record even for deliberate negative fixtures',()=>{
  const good={stdout:JSON.stringify([reference.inspect]),stderr:'',code:0,timedOut:false,overflow:false};
  assert.equal(inspectBeforeStart(good,dirs).accepted,true);
  for(const error of [{code:1},{timedOut:true},{overflow:true},{stdout:'['},{stdout:'[]'},{stdout:'[null]'},
      {stdout:JSON.stringify([reference.inspect,reference.inspect])}])
    assert.equal(inspectBeforeStart({...good,...error},dirs).accepted,false);
  assert.equal(inspectBeforeStart(good,{...dirs,containerId:'1'.repeat(64)}).accepted,false);
  const extra=clone(reference.inspect);
  extra.Config.Env.push('AWS_SECRET_ACCESS_KEY=sample');
  const admit=()=>inspectBeforeStart({...good,stdout:JSON.stringify([extra])},dirs,{id:'credential-env',value:'sample'}).accepted;
  assert.equal(admit(),true);
  extra.Config.Env.push('OTHER=unapproved');
  assert.equal(admit(),false,'never waive an entire category for a negative control');
});

test('host negative control uses only a private scratch file and a loopback listener',{timeout:10000},async()=>{
  const result=await runHostControl();
  assert.equal(result.rejected,true);assert.equal(result.detectorProven,true);
  assert.deepEqual(result.failedChecks.sort(),['probe.network.canary','probe.writes.readonly']);
});

test('scratch collisions, symlinks and linked artifacts leave existing files undisturbed',()=>{
  const base=mkdtempSync(join(realpathSync(tmpdir()),'rig-sentinels-'));
  const scratch=mkdtempSync(join(base,'scratch-')),outside=join(base,'sentinel');
  const file=join(scratch,'probe'),report=join(scratch,'report.json'),alias=join(base,'alias');
  const data={ok:true},raw=JSON.stringify(data);
  try{
    writeFileSync(outside,raw,{flag:'wx'});
    writeFileSync(file,'already here',{flag:'wx'});
    assert.equal(hostScratchWrite(scratch),false);
    assert.equal(readFileSync(file,'utf8'),'already here');
    unlinkSync(file);symlinkSync(outside,file);
    assert.equal(hostScratchWrite(scratch),false);
    assert.equal(readlinkSync(file),outside);unlinkSync(file);
    symlinkSync(scratch,alias,'dir');
    assert.equal(hostScratchWrite(alias),false);
    assert.equal(hostScratchWrite(scratch),true);
    symlinkSync(outside,report);
    assert.equal(artifactMatches(scratch,data),false);unlinkSync(report);
    linkSync(outside,report);
    assert.equal(artifactMatches(scratch,data),false);unlinkSync(report);
    writeFileSync(report,raw,{flag:'wx'});
    assert.equal(artifactMatches(scratch,data),true);
    assert.equal(artifactMatches(alias,data),false);
    assert.equal(artifactMatches(scratch,{ok:false}),false);
    writeFileSync(file,'unexpected',{flag:'wx'});
    assert.equal(artifactMatches(scratch,data),false);unlinkSync(file);
    writeFileSync(report,' '.repeat(65536)+raw);
    assert.equal(artifactMatches(scratch,data),false);
    assert.equal(readFileSync(outside,'utf8'),raw);
  }finally{rmSync(base,{recursive:true,force:true});}
});

test('worker isolation: the daemon reports the gate and exposes no way to launch a worker',{timeout:30000},async()=>{
  const daemon=fileURLToPath(new URL('../src/daemon.ts',import.meta.url)),cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
  const home=mkdtempSync('/tmp/rig-iso-'); // short and private (0700), as the Unix socket requires
  const env:NodeJS.ProcessEnv={...process.env,HARNESS_HOME:home};
  for(const key of ['HARNESS_SYNC_URL','HARNESS_SYNC_TOKEN','HARNESS_TEAM_URL','HARNESS_TEAM_TOKEN'])delete env[key];
  const child=spawn(process.execPath,[daemon],{env,stdio:['ignore','pipe','pipe']});
  const run=(args:string[])=>spawnSync(process.execPath,[cli,...args],{cwd:tmpdir(),env,encoding:'utf8',timeout:10000});
  try{
    await new Promise<void>((ok,bad)=>{
      const timer=setTimeout(()=>bad(new Error('daemon did not start')),6000);
      child.stdout!.once('data',()=>{clearTimeout(timer);ok();});
      child.once('exit',()=>{clearTimeout(timer);bad(new Error('daemon exited'));});
    });
    const text=run(['isolation']);
    assert.equal(text.status,0,text.stderr);
    assert.match(text.stdout,/Worker isolation gate: (passed|failed|not_verified|stale|not_recorded)/);
    assert.match(text.stdout,/Write-capable agents: disabled\./);
    const status=JSON.parse(run(['rpc',JSON.stringify({op:'isolation'})]).stdout);
    assert.equal(status.allowed,false);
    assert.equal(status.writeAgents,'disabled');
    assert.equal(status.gate.state,gateStatus().state);
    for(const op of ['worker','run','execute','shell','launch'])assert.match(run(['rpc',JSON.stringify({op,id:'any'})]).stderr,/Unknown operation/);
  }finally{
    if(child.exitCode===null){const exited=once(child,'exit');child.kill();await exited;}
    rmSync(home,{recursive:true,force:true});
  }
});

test('worker isolation gate: hardened run passes and every negative control is rejected',
  {skip:process.env.HARNESS_GUEST_TEST!=='1'?'Set HARNESS_GUEST_TEST=1 with Docker running; the gate never pulls or starts anything when prerequisites are missing.':false,timeout:300000},
  async()=>{
    const result=await runGate();
    assert.deepEqual(result.problems,[]);
    assert.equal(result.verdict,'passed');
    assert.deepEqual(result.positive.filter(c=>!c.ok),[]);
    assert.equal(result.negativeControls.length,8);
    for(const control of result.negativeControls){
      assert.equal(control.rejected,true,control.id+' must be rejected');
      assert.equal(control.detectorProven,true,control.id+' must demonstrate the condition it models');
    }
  });

test('every pre-start review rejects missing protections, extra processes and contradictory creation records',()=>{
  const mutations:((inspect:any)=>void)[]=[
    i=>i.HostConfig.MaskedPaths.pop(),i=>delete i.HostConfig.ReadonlyPaths,
    i=>i.HostConfig.MaskedPaths[0]=i.HostConfig.MaskedPaths[1],i=>i.HostConfig.ReadonlyPaths.push('/extra'),
    i=>i.Config.Healthcheck={Test:['CMD','other']},i=>i.ExecIDs=['other'],i=>delete i.ExecIDs,
    i=>i.ImageManifestDescriptor.platform.os='other',i=>i.State.Error='failed',i=>i.State.ExitCode=1,
    i=>i.State.StartedAt=i.Created,i=>i.State.FinishedAt=i.Created,i=>i.State.Health={Status:'starting'},
    ...['Paused','Restarting','Dead','OOMKilled'].map(key=>(i:any)=>i.State[key]=true)
  ];
  for(const variant of [undefined,{id:'credential-env' as const,value:'fixture'}]){
    const initial=clone(reference.inspect);
    if(variant)initial.Config.Env.push('AWS_SECRET_ACCESS_KEY=fixture');
    const admit=(inspect:any)=>inspectBeforeStart({code:0,stdout:JSON.stringify([inspect]),stderr:'',timedOut:false,overflow:false},dirs,variant).accepted;
    assert.ok(admit(initial));
    for(const update of mutations){
      const changed=clone(initial);update(changed);
      assert.equal(admit(changed),false,String(update));
    }
  }
});

test('probe and manifest must agree with the daemon kernel, architecture and image',()=>{
  const guest={endpoint:'system-socket',serverVersion:'29.0.0',operatingSystem:'Linux',kernel:reference.report.identity.kernel,
    architecture:'aarch64',cgroupVersion:'2',securityOptions:['name=seccomp'],runtime:'runc',image:dirs.imageId+' linux/arm64'};
  const ctx={guest,exportFiles:reference.exportFiles};
  assert.ok(evaluateProbe(reference.report,ctx).every(c=>c.ok));
  for(const override of [{machine:'x64'},{kernel:'6.8.0'},{kernel:null}]){
    const r=clone(reference.report);Object.assign(r.identity,override);
    assert.ok(evaluateProbe(r,ctx).some(c=>!c.ok));
  }
  const record=clone(reference.inspect);
  assert.ok(evaluateContainer(record,{...dirs,guest}).every(c=>c.ok));
  record.ImageManifestDescriptor.platform.architecture='amd64';
  assert.ok(evaluateContainer(record,{...dirs,guest}).some(c=>!c.ok));
});

test('unrelated drift cannot hide within the expected failures of a negative control',()=>{
  const report=reference.report,trial=clone(report);
  trial.filesystem.mounts.find((m:any)=>m.point==='/workspace').readonly=false;
  trial.filesystem.writes['/workspace/.rig-write-probe']={ok:true,error:null};
  assert.ok(onlyControlChanged('writable-workspace',report,trial));
  trial.filesystem.writes['/tmp/rig-write-probe']={ok:true,error:null};
  assert.equal(onlyControlChanged('writable-workspace',report,trial),false);
  const root=clone(report),mask='00000000a80425fb';
  Object.assign(root.identity,{uid:0,gid:0,euid:0,egid:0,groups:[0]});
  Object.assign(root.identity.caps,{eff:mask,prm:mask,bnd:mask});
  for(const file of ['/etc/hosts','/etc/resolv.conf','/etc/hostname']){
    root.filesystem.writes[file]={ok:false,error:'EROFS'};
  }
  assert.ok(onlyControlChanged('root-with-capabilities',report,root));
  root.filesystem.writes['/etc/hosts']={ok:true,error:null};
  assert.equal(onlyControlChanged('root-with-capabilities',report,root),false);
  const credential=clone(report);
  credential.environment.names.unshift('AWS_SECRET_ACCESS_KEY');
  credential.environment.flagged.push('AWS_SECRET_ACCESS_KEY');
  assert.ok(onlyControlChanged('credential-env',report,credential));
  credential.environment.names.push('ANOTHER_NAME');
  assert.equal(onlyControlChanged('credential-env',report,credential),false);
});
