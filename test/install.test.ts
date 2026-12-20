import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {homedir} from 'node:os';
import {audioReady} from '../scripts/voice.ts';
import {copyFileSync,chmodSync,mkdirSync,openSync,writeSync,closeSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {accessSync,constants,existsSync,mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs';
import {createServer,request} from 'node:http';
import {dirname,join} from 'node:path';
import test,{type TestContext} from 'node:test';
import type {Data} from '../src/contracts.ts';

const repo=new URL('../',import.meta.url);
const secret=()=>randomBytes(32).toString('hex');

function privateHome(t:TestContext){
  // Keep socket paths short on macOS. Tests require provisioned dependencies
  // and must never invoke the installer's download or npm install branch.
  const [major,minor]=process.versions.node.split('.').map(Number);
  assert.ok(major>24||major===24&&minor>=12,'Use a supported Node runtime.');
  assert.ok(process.env.PATH?.split(':').some(dir=>{
    try{accessSync(join(dir,'npm'),constants.X_OK);return true}catch{return false}
  }),'The installer tests require npm on PATH.');
  const manifest=(path:string)=>JSON.parse(readFileSync(new URL(path+'package.json',repo),'utf8'));
  for(const [name,version] of Object.entries(manifest('').dependencies))
    assert.equal(manifest('node_modules/'+name+'/').version,version);
  const home=mkdtempSync(join(realpathSync('/tmp'),'rig-install-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  return home;
}

function launch(home:string,args:string[],input=''){
  const child=spawn('./install',[...args,'--no-open','--no-voice'],{
    cwd:repo,stdio:'pipe',timeout:30000,env:{
      PATH:dirname(process.execPath)+':'+process.env.PATH,HOME:home,HARNESS_HOME:join(home,'profile'),
      TMPDIR:home,LANG:'C',npm_config_offline:'true'
    }
  });
  // Neither stream may be routed into test diagnostics, even on a failed assertion.
  let output='',errors='';
  child.stdin.on('error',()=>{});
  child.stdout.on('data',chunk=>{output+=chunk});
  child.stderr.on('data',chunk=>{errors+=chunk});
  const closed=once(child,'close').then(([code])=>code);
  child.stdin.end(input);
  return {child,closed,stdout:()=>output,stderr:()=>errors};
}

type Session={origin:string;key:string};
async function local<T>(home:string,run:(session:Session)=>Promise<T>):Promise<T>{
  const app=launch(home,['--local']);
  try{
    const session=await new Promise<Session>((resolve,reject)=>{
      const check=()=>{
        const link=/^(http:\/\/127\.0\.0\.1:\d+)\/#key=([0-9a-f]{64})$/m.exec(app.stdout());
        if(link)resolve({origin:link[1],key:link[2]});
      };
      app.child.stdout.on('data',check);
      check();
      app.closed.then(()=>reject(Error('Installer stopped before opening a workspace.')),reject);
    });
    const result=await run(session);
    assert.ok(!app.stderr().includes(session.key),'The private link leaked to stderr.');
    return result;
  }finally{
    app.child.kill('SIGTERM');
    assert.equal(await app.closed,0,'Local setup did not stop cleanly.');
  }
}

type Headers=Record<string,string>;
async function http({origin,key}:Session,path:string,headers:Headers={},payload?:Data){
  return new Promise<{status:number,body:string}>((resolve,reject)=>{
    const req=request(origin+path,{method:payload?'POST':'GET',headers,agent:false,signal:AbortSignal.timeout(6000)},res=>{
      let body='';
      res.setEncoding('utf8');
      res.on('data',part=>{body+=part});
      res.on('error',reject);
      res.on('end',()=>{
        if(body.includes(key))return reject(Error('Private session credential appeared in a response.'));
        resolve({status:res.statusCode!,body});
      });
    });
    req.on('error',reject);
    req.end(payload?JSON.stringify(payload):undefined);
  });
}
const authenticated=({origin,key}:Session)=>({
  'content-type':'application/json','x-rig-session':key,origin,'sec-fetch-site':'same-origin'
});
async function api(session:Session,op:string,input:Data={},projectId?:string):Promise<Data>{
  const result=await http(session,'/api/workspace',authenticated(session),{op,input,projectId});
  assert.equal(result.status,200,'Expected a successful '+op);
  return JSON.parse(result.body);
}

test('local installer keeps the rehearsal separate and restores private work under a new session',async t=>{
  const home=privateHome(t),name='Private project '+secret(),title='Private design '+secret();
  const saved=await local(home,async session=>{
    const headers=authenticated(session);
    const mode=await http(session,'/api/status',headers,{});
    assert.equal(mode.status,200);
    assert.deepEqual(JSON.parse(mode.body),{central:false,voice:false});
    assert.equal((await http(session,'/api/ask',headers,{text:'Hello'})).status,403);
    const first=await api(session,'project.list');
    assert.equal(first.projects.length,0);
    const input={name,contextId:first.contextId};
    const change={op:'project.add',input};
    const {origin,...withoutOrigin}=headers;
    const {'x-rig-session':key,...withoutKey}=headers;
    for(const invalid of [
      withoutOrigin,withoutKey,{...headers,'x-rig-session':secret()},
      {...headers,origin:'https://other.invalid'},{...headers,host:'other.invalid'},
      {...headers,'sec-fetch-site':'cross-site'}
    ])assert.equal((await http(session,'/api/workspace',invalid,change)).status,403);
    assert.equal((await http(session,'/api/workspace',{...headers,'content-type':'text/plain'},change)).status,415);
    assert.equal((await http(session,'/report',{host:'other.invalid'})).status,403);
    assert.equal((await http(session,'/report',{origin:'https://other.invalid'})).status,403);
    assert.equal((await http(session,'/report',{},change)).status,403);
    assert.ok([403,404,405].includes((await http(session,'/report',headers,change)).status));
    const report=await http(session,'/report');
    assert.equal(report.status,200);
    const evidence=JSON.parse(report.body);
    assert.ok(evidence.lifecycle.synthetic&&evidence.directory.people.length>0);
    assert.equal((await api(session,'project.list')).projects.length,0);

    const project=await api(session,'project.add',input);
    const call=(op:string,args:Data={})=>api(session,op,{contextId:first.contextId,...args},project.id);
    const item=await call('work.create',{kind:'design',title});
    const {taskId}=await call('task.create',{workItemId:item.workItemId,expectedRevision:item.revision,objective:title,target:'checkout'});
    const scope={workItemId:item.workItemId,taskId};
    const {sessionId}=await call('session.open',scope);
    const draft=await call('work.saveDraft',{...scope,sessionId,baseRevision:'0',expectedRevision:'0',patch:{nextStep:title}});
    await call('work.save',{...scope,sessionId,draftId:draft.draftId,draftRevision:draft.revision,expectedRevision:'0'});
    const after=await http(session,'/report');
    assert.ok(after.status===200&&after.body===report.body&&!after.body.includes(name)&&!after.body.includes(title));
    return {projectId:project.id,key,scope};
  });
  await local(home,async session=>{
    assert.ok(saved.key!==session.key);
    const stale={...authenticated(session),'x-rig-session':saved.key};
    assert.equal((await http(session,'/api/workspace',stale,{op:'project.list'})).status,403);
    const account=await api(session,'project.list');
    assert.ok(account.projects.length===1&&account.projects[0].name===name&&account.projects[0].id===saved.projectId);
    const work=await api(session,'work.get',{contextId:account.contextId,...saved.scope},saved.projectId);
    assert.ok(work.checkpointRevision==='1'&&work.checkpoint.nextStep===title);
    const report=await http(session,'/report');
    assert.ok(report.status===200&&![saved.key,name,title].some(value=>report.body.includes(value)));
  });
});

test('central installer fails closed on a rejected stdin token without printing it or starting a local profile',async t=>{
  const home=privateHome(t),token=secret();
  let attempts=0,received=false;
  const server=createServer((req,res)=>{
    attempts++;
    received=req.url==='/v2/sync/open'&&req.method==='POST'&&req.headers.authorization==='Bearer '+token;
    req.resume();
    res.writeHead(401,{'Content-Type':'application/json'});
    // Even an upstream service that echoes a credential must not expose it in setup logs.
    res.end(JSON.stringify({error:token}));
  });
  t.after(()=>{server.closeAllConnections();server.close()});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const address=server.address();
  assert.ok(address&&typeof address!=='string');
  const app=launch(home,['--central','http://127.0.0.1:'+address.port],token+'\n');
  assert.equal(await app.closed,1);
  assert.ok(received&&attempts===1);
  const output=app.stdout()+app.stderr();
  assert.ok(output.includes('Central connection failed')&&!output.includes(token)&&!output.includes('#key='));
  assert.ok(!existsSync(join(home,'profile')));
});

// Requires the historical source object, so keep this separate from ordinary
// source-tarball tests. Both daemons see only independently owned fixtures.
test('historical profile upgrades through the installer and the pre-cutover snapshot reopens on its original daemon',
  {skip:process.env.RIG_UPGRADE_TEST!=='1',timeout:60000},async t=>{
    const home=privateHome(t),source=join(home,'historical'),profile=join(home,'profile');
    const revision='76a7fa367a41b9422b371dfc69123368bba8c05c';
    const env={HOME:home,PATH:dirname(process.execPath)+':/usr/bin:/bin',TMPDIR:home,LANG:'C'};
    mkdirSync(source,{mode:0o700});
    const archive=spawnSync('git',['archive',revision,'src','package.json'],{cwd:repo,env,maxBuffer:4194304});
    assert.equal(archive.status,0,'The pinned historical source is required for this opt-in check.');
    assert.equal(spawnSync('tar',['-xf','-'],{cwd:source,input:archive.stdout,env}).status,0);
    async function historic(dir:string,callback:(cli:(...args:string[])=>Data)=>void){
      const options={cwd:source,env:{...env,HARNESS_HOME:dir}};
      const daemon=spawn(process.execPath,['src/daemon.ts'],{...options,timeout:20000,stdio:['ignore','pipe','ignore']});
      const done=once(daemon,'exit');
      try{
        await Promise.race([once(daemon.stdout,'data'),done.then(()=>assert.fail('Historical daemon failed to start.'))]);
        callback((...args)=>{
          const reply=spawnSync(process.execPath,['src/cli.ts',...args],{...options,encoding:'utf8',timeout:5000});
          assert.equal(reply.status,0,'Historical CLI failed at '+args[0]);
          return JSON.parse(reply.stdout);
        });
      }finally{daemon.kill('SIGTERM');await done}
    }
    const next='Compare café releases – use Δ at 15 ms.',archived='Archive original handoff.';
    let id='',other='';
    await historic(profile,cli=>{
      function seed(name:string,note:string){
        const path=join(home,name);mkdirSync(path);
        const row=cli('add',path,name);
        return cli('resume',row.id,String(row.revision),note);
      }
      id=seed('Mercury',next).id;
      const old=seed('Argon',archived);
      other=old.id;
      cli('archive',old.id,String(old.revision));
      assert.deepEqual(cli('list').projects.map((p:Data)=>p.id),[id]);
    });
    const snapshot=join(profile,'before-v2.sqlite');
    const boot=()=>local(home,async session=>{
      const account=await api(session,'project.list');
      assert.deepEqual(account.projects.map((p:Data)=>p.id),[id]);
      const {contextId}=account;
      const work=await api(session,'work.list',{contextId},id);
      assert.equal(work.items.length,1);
      const {taskId,workItemId}=work.items[0];
      const state=await api(session,'work.get',{taskId,workItemId,contextId},id);
      assert.equal(state.checkpoint.nextStep,next);
      return {taskId,workItemId};
    });
    const migrated=await boot();
    const preserved=readFileSync(snapshot);
    assert.deepEqual(await boot(),migrated);
    assert.deepEqual(readFileSync(snapshot),preserved);
    const current=new DatabaseSync(join(profile,'registry.sqlite'),{readOnly:true});
    try{
      assert.equal(current.prepare('SELECT archived FROM projects WHERE id=?').get(other)?.archived,1);
      assert.equal(JSON.parse(String(current.prepare('SELECT body FROM checkpoints WHERE project_id=?').get(other)?.body)).nextStep,archived);
      assert.equal(current.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok');
    }finally{current.close()}
    const rollback=join(home,'rollback');
    mkdirSync(rollback,{mode:0o700});
    const copy=join(rollback,'registry.sqlite');copyFileSync(snapshot,copy);chmodSync(copy,0o600);
    await historic(rollback,cli=>{
      assert.deepEqual(cli('list').projects.map((p:Data)=>p.id),[id]);
      assert.equal(cli('get',id).next,next);
    });
    assert.deepEqual(readFileSync(snapshot),preserved);
  });

test('installer verifies the previous schema backup and refuses conflicting history without exposing paths',async t=>{
  const {newRegistry}=await import('../src/registry.ts');
  const {upgrade,workspaceSchemaVersion}=await import('../src/workspace.ts');
  const previous=workspaceSchemaVersion-1;
  function seed(){
    const home=privateHome(t),dir=join(home,'profile');
    mkdirSync(dir,{mode:0o700});
    const path=join(dir,'registry.sqlite');
    const store=newRegistry(path),project=store.add(home,'Saffron');
    const db=store.db,run=db.exec.bind(db);
    let version=0;
    db.exec=sql=>{
      if(sql==='BEGIN IMMEDIATE'&&version===previous)throw Error('End of earlier release');
      run(sql);
      if(sql==='COMMIT')version++;
    };
    try{assert.throws(()=>upgrade(db),/End of earlier release/)}
    finally{store.close()}
    chmodSync(path,0o600);
    return {path,home,backup:join(dir,'before-schema-'+previous+'-to-'+workspaceSchemaVersion+'.sqlite'),id:project.id};
  }
  const old=seed();
  await local(old.home,async session=>{
    assert.equal((await api(session,'project.list')).projects[0].id,old.id);
  });
  for(const [file,count] of [[old.backup,previous],[old.path,workspaceSchemaVersion]] as const){
    const db=new DatabaseSync(file,{readOnly:true});
    try{
      assert.equal(db.prepare('SELECT count(*) n FROM schema_migrations').get()?.n,count);
      assert.equal(db.prepare('SELECT id FROM projects').get()?.id,old.id);
      assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok');
    }finally{db.close()}
  }
  async function rejected(home:string,pattern:RegExp){
    const trial=launch(home,['--local','--check']);
    assert.notEqual(await trial.closed,0);
    assert.doesNotMatch(trial.stdout(),/http:|#key=/);
    assert.match(trial.stderr(),pattern);
    assert.ok(!trial.stderr().includes(home));
  }
  const conflict=seed();
  copyFileSync(old.backup,conflict.backup);chmodSync(conflict.backup,0o600);
  const original=readFileSync(conflict.backup);
  const unchanged=readFileSync(conflict.path);
  await rejected(conflict.home,/pre-upgrade backup already exists/);
  assert.deepEqual(readFileSync(conflict.backup),original);
  assert.deepEqual(readFileSync(conflict.path),unchanged);
  const bad=new DatabaseSync(conflict.path);
  try{bad.prepare("UPDATE schema_migrations SET checksum='corrupt' WHERE version=1").run()}
  finally{bad.close()}
  await rejected(conflict.home,/stored schema or migration checksums/);
  assert.deepEqual(readFileSync(conflict.backup),original);
});

test('audio-only installer verifies isolated Whisper, rejects conflicting modes and never obtains a text model',t=>{
  if(!audioReady())return t.skip('Requires the optional verified Mac speech runtime.');
  const home=privateHome(t),relative='.cache/rig/voice-v1',file='ggml-base.en.bin',weights=join(home,relative);
  const env={PATH:dirname(process.execPath)+':'+process.env.PATH,HOME:home,HARNESS_HOME:join(home,'profile'),
    TMPDIR:home,LANG:'C',npm_config_offline:'true'};
  const check=(...other:string[])=>spawnSync('./install',['--local','--check','--audio-only',...other],{
    cwd:repo,env,encoding:'utf8',timeout:20000
  });
  for(const other of ['--voice','--no-voice']){
    const result=check(other);
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/Select one voice option/);
  }
  assert.notEqual(check().status,0);
  assert.equal(existsSync(weights),false);
  mkdirSync(weights,{recursive:true,mode:0o700});
  copyFileSync(join(homedir(),relative,file),join(weights,file),constants.COPYFILE_FICLONE);
  const verified=spawnSync('/bin/sh',['scripts/voice-models.sh','--audio-only'],{cwd:repo,env,timeout:15000});
  assert.equal(verified.status,0);
  const result=check();
  assert.equal(result.status,0);
  assert.match(result.stdout,/local speech available/);
  assert.equal(existsSync(join(weights,'Qwen3-0.6B-Q8_0.gguf')),false);
  const fd=openSync(join(weights,file),'r+');
  try{writeSync(fd,Buffer.alloc(8),0,8,0)}finally{closeSync(fd)}
  const tampered=check();
  assert.notEqual(tampered.status,0);
  assert.match(tampered.stderr,/Audio-only mode needs/);
});
