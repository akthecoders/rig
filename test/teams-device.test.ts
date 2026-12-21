import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {writeFileSync,copyFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {newRegistry} from '../src/registry.ts';
import {upgrade} from '../src/workspace.ts';
import {continuity,inspectStore} from '../src/storage.ts';
import {teamRegistrationWitness} from '../src/teams/registration-witness.ts';
import {type Identity,type Data} from '../server/team-access.ts';
import {FixtureLedger} from '../server/ledger.ts';
import {fresh,versions,type Store} from '../server/team-state.ts';
import {teamFixture} from '../server/teams.ts';
import {openTeamDevice} from '../src/teams/device.ts';

function setup(t:TestContext){
  const base=mkdtempSync(join(realpathSync(tmpdir()),'rig-device-'));
  const path=join(base,'private.sqlite');
  const origin='http://127.0.0.1:12345';
  let time=Date.now(),revision='1',contextId=randomUUID(),projectId=randomUUID(),pushes=0;
  const clock=()=>time;
  const actor:Identity={orgId:randomUUID(),principalId:randomUUID(),deviceId:randomUUID(),credentialVersion:'1',
    visibilityVersion:'1',policyVersion:'1',active:true,canCreateProject:true,expiresAt:time+864000000};
  const ledger=new FixtureLedger(':memory:',clock);
  const state=fresh(actor.orgId,ledger.epoch(actor.orgId));
  const store:Store={async mutate(_,__,fn){return fn(state);}};
  const service=teamFixture({store,ledger,actors:[actor],clock});
  let remove='',before='',captured:Data={},dropFence=false;
  const send=(path:string,input:Data,requestId:string=randomUUID())=>service.execute(actor,path,{requestId,input,version:2,...versions(state,actor)});
  const client={
    async open(){return {orgId:actor.orgId,principalId:actor.principalId,deviceId:actor.deviceId,...versions(state,actor)};},
    async call(path:string,input:Data={},requestId?:string){
      if(path==='sync/push'){pushes++;captured=input;}
      if(before===path){before='';throw new Error('disconnected');}
      const out=await send(path,input,requestId);
      if(remove===path||dropFence&&path==='sync/fenceRegistration'){
        remove='';dropFence=false;throw new Error('lost reply');
      }
      return out;
    }
  };
  const config={path,client,origin,localProfileId:randomUUID(),installationId:randomUUID(),clock,
    project:()=>({revision,archived:false}),activeContext:(id:string)=>id===contextId};
  const start=()=>openTeamDevice(config);
  let d=start();
  const preview=(shareLabel:string,offline=false)=>d.preview({projectId,contextId,expectedRevision:revision,shareLabel,offline});
  const confirm=async(shareLabel:string,offline=false)=>d.confirm((await preview(shareLabel,offline)).previewId,contextId);
  t.after(()=>{d.close();ledger.close();rmSync(base,{recursive:true,force:true});});
  return {device:()=>d,preview,confirm,actor,state,service,projectId,contextId,config,client,
    crash:()=>{d.close();d=start();},rotate:()=>{actor.credentialVersion='2';},advance:(ms:number)=>{time+=ms;},
    revoke:()=>{actor.active=false;},before:(path:string)=>{before=path;},drop:(path:string)=>{remove=path;},
    next:()=>{projectId=randomUUID();},revise:()=>{revision='2';},pushes:()=>pushes,
    loseFence:()=>{dropFence=true;},late:()=>send('sync/push',captured),
    scan:()=>readdirSync(base).map(file=>readFileSync(join(base,file)).toString('utf8')).join('')};
}

test('status rechecks exact cached labels when membership changes without issuer counter increments',async t=>{
  for(const modern of [false,true]){
    const x=setup(t);
    const {actor,projectId,state}=x;
    const {service}=x;
    let opens=0;
    const open=async(optIn:boolean)=>service.execute(actor,'sync/open',{version:2,requestId:randomUUID(),input:{}},optIn);
    const before=await open(false);
    assert.equal(before.offlineView,undefined);
    const original=x.client.open;
    x.client.open=async()=>{opens++;return {...await original(),...await open(modern)}};
    await x.confirm('Hillside',true);
    state.projects[projectId].admin=randomUUID();
    actor.teams=[{id:randomUUID(),active:true,roles:{[projectId]:['view']}}];
    const first=await x.device().refresh();
    assert.equal(first.length,1);
    assert.equal((await x.device().status()).historical[0].shareLabel,'Hillside');
    const seen=await open(modern);
    assert.equal(!!seen.offlineView,modern);
    actor.teams[0].active=false;
    x.crash();
    const lost=await x.device().status();
    assert.deepEqual(lost.historical,[]);
    assert.doesNotMatch(JSON.stringify(lost),/Hillside/);
    assert.equal(x.device().historical().length,1,'Withdrawing access must not erase the private snapshot');
    actor.teams[0].active=true;
    assert.equal((await x.device().status()).historical.length,1);
    state.projects[projectId].revision='2';
    state.projects[projectId].shareLabel='Hilltop';
    assert.equal((await x.device().status()).historical.length,0);
    actor.teams[0].active=false;
    assert.equal((await x.device().refresh()).length,0);
    assert.equal((await x.device().status()).historical.length,0);
    const prior=opens;
    x.before('sync/lifecycle');
    await x.device().connection();
    assert.equal(opens-prior,1);
  }
});

test('legacy sync rechecks a revocation that happens during final open, even without a counter change',async t=>{
  for(const status of [false,true]){
    const x=setup(t);
    await x.confirm('Harbor private snapshot',true);
    const membership:NonNullable<Identity['teams']>[number]={id:randomUUID(),active:true,roles:{[x.projectId]:['view']}};
    x.actor.teams=[membership];
    x.state.projects[x.projectId].admin=randomUUID();
    if(status)await x.device().refresh();
    let count=0;
    const open=x.client.open;
    x.client.open=async()=>{
      const session=await open();
      if(++count===2)membership.active=false;
      return session;
    };
    if(status){
      const result=await x.device().status();
      assert.deepEqual(result.historical,[]);
      assert.equal(x.device().historical().length,1);
    }else{
      await assert.rejects(x.device().refresh(),/RESYNC_REQUIRED/);
      assert.deepEqual(x.device().historical(),[]);
    }
    assert.equal(count,2);
  }
});

test('a dismissed connection report never opens after waiting in the device queue',async t=>{
  const {client,device}=setup(t),open=client.open;
  const started=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  let calls=0;
  client.open=async()=>{calls++;started.resolve();await release.promise;return open()};
  const entered=device().status();
  await started.promise;
  const dismiss=new AbortController(),queued=device().status(dismiss.signal);
  const denial=assert.rejects(queued,{name:'AbortError'});
  dismiss.abort();release.resolve();
  await entered;await denial;
  assert.equal(calls,1);
});

test('share preview checks context, revision, expiry and destination before sending',async t=>{
  const x=setup(t),d=x.device();
  await assert.rejects(x.preview('bad/name'),/INVALID_SYNC_DATA/);
  let p=await x.preview('Valid');
  await assert.rejects(d.confirm(p.previewId,randomUUID()),/STALE_PREVIEW/);
  p=await x.preview('Valid');x.revise();
  await assert.rejects(d.confirm(p.previewId,x.contextId),/STALE_REVISION/);
  p=await x.preview('Valid');x.advance(60_000);
  await assert.rejects(d.confirm(p.previewId,x.contextId),/STALE_PREVIEW/);
  p=await x.preview('Valid');x.actor.visibilityVersion='2';
  await assert.rejects(d.confirm(p.previewId,x.contextId),/STALE_PREVIEW/);
  assert.equal(x.pushes(),0);
  assert.equal(d.isBound(x.projectId),false);
});

test('lost registration response survives restart and rotation without storing a protected alias',async t=>{
  const x=setup(t);x.drop('sync/push');
  const alias='Never persist this personal marker';
  await assert.rejects(x.confirm(alias),/OUTCOME_UNKNOWN/);
  assert.equal(x.device().isBound(x.projectId),true);
  x.crash();x.rotate();
  const id=String(x.device().pending()[0].eventId);
  assert.equal((await x.device().recover(id,true)).status,'installed');
  assert.equal((await x.device().recover(id)).status,'installed');
  assert.deepEqual(await x.device().refresh(),[]);
  assert.deepEqual(await x.device().lifecycle(),[{projectId:x.projectId,revision:'1',state:'active'}]);
  assert.equal(x.pushes(),1);
  const live=await x.device().directory(x.contextId);
  assert.deepEqual(live.projects,[{projectId:x.projectId,revision:'1',shareLabel:alias}]);
  assert.ok(live.validForMs>0&&live.validForMs<=5000);
  await assert.rejects(x.device().directory(randomUUID()),/INVALID_CONTEXT/);
  assert.deepEqual(x.device().historical(),[]);
  assert.ok(!x.scan().includes(alias));
  await assert.rejects(x.preview('Again'),/SHARE_BLOCKED/);
  assert.throws(()=>openTeamDevice({...x.config,localProfileId:randomUUID()}),/PROFILE_MISMATCH/);
});

test('uncertain registration cancellation fences delayed sends even when its own response is lost',async t=>{
  const x=setup(t);x.before('sync/push');
  await assert.rejects(x.confirm('Fixture'),/OUTCOME_UNKNOWN/);
  const id=String(x.device().pending()[0].eventId);
  await assert.rejects(x.device().recover(id),/OUTCOME_UNKNOWN/);
  x.loseFence();
  await assert.rejects(x.device().recover(id,true),/OUTCOME_UNKNOWN/);
  x.crash();assert.equal((await x.device().recover(id)).status,'fenced');
  assert.equal(x.device().isBound(x.projectId),false);
  const page=await x.late();assert.equal((page.receipts as Data[])[0].status,'conflict');
  assert.deepEqual(x.state.projects,{});
  assert.equal((await x.confirm('Replacement')).status,'installed');
});

test('staged snapshots activate atomically, interrupted pages and expired cursors recover',async t=>{
  const x=setup(t);
  await x.confirm('Initial',true);
  assert.equal((await x.device().refresh()).length,1);
  for(let i=0;i<52;i++){x.next();await x.confirm('Next '+i,true);}
  x.actor.visibilityVersion='2';
  x.drop('sync/pull');
  await assert.rejects(x.device().refresh(),/lost reply/);
  x.crash();assert.equal(x.device().historical().length,1);
  assert.equal((await x.device().refresh()).length,53);
  const device=x.device(),first=await x.config.client.call('sync/browse');
  assert.equal((await device.status()).historical.length,0,'large legacy caches have no atomic freshness proof');
  assert.equal(first.hasMore,true);
  assert.ok(Array.isArray(first.projects));
  assert.equal((await device.directory(x.contextId)).projects.length,53);
  x.next();await x.confirm('Newest',true);
  await assert.rejects(x.config.client.call('sync/browse',{after:first.projects.at(-1).projectId,revision:first.revision}),/RESYNC_REQUIRED/);
  assert.equal((await x.device().refresh()).length,54);
  x.advance(8*86400000);
  assert.equal((await x.device().refresh()).length,54);
  x.actor.deviceId=randomUUID();
  await assert.rejects(x.device().refresh(),/PROFILE_MISMATCH/);
  assert.throws(()=>x.device().historical(),/PROFILE_MISMATCH/);
});

test('incarnation change blocks installation and never replays pending operations',async t=>{
  const x=setup(t);x.drop('sync/push');await assert.rejects(x.confirm('Fixture'));
  const eventId=String(x.device().pending()[0].eventId);
  x.state.incarnation=randomUUID();
  await assert.rejects(x.device().recover(eventId,true),/OUTCOME_UNKNOWN/);
  assert.equal(x.device().isBound(x.projectId),true);assert.equal(x.pushes(),1);
});

test('team status requires a verified destination after token changes',async t=>{
  const x=setup(t);
  await x.confirm('Permitted history',true);
  await x.device().refresh();
  const valid=await x.device().status();
  assert.equal(valid.historical.length,1);
  x.crash();
  x.actor.principalId=randomUUID();
  await assert.rejects(x.device().status(),/PROFILE_MISMATCH/);
});

test('a queued board change expires before dispatch and a lost response cannot reuse the review',async t=>{
  const x=setup(t);
  await x.confirm('Controlled board');
  const d=x.device();
  const list=()=>d.board(x.projectId,'list',{},randomUUID(),x.contextId) as Promise<Data>;
  const change=(board:Data)=>d.board(x.projectId,'assign',{
    expectedRevision:board.revision,expectedView:[board.incarnation,board.policyVersion,board.visibilityVersion].join(':'),
    kind:'task',title:'Policy check',ownerId:x.actor.principalId
  },randomUUID(),x.contextId);
  const before=await list();
  const calls=t.mock.method(x.client,'call');
  const sent=()=>calls.mock.calls.filter(c=>String(c.arguments[0]).endsWith('/work/assign')).length;
  const started=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const original=x.client.open;
  const gate=t.mock.method(x.client,'open',async()=>{started.resolve();await release.promise;return original()});
  const prior=d.directory(x.contextId);
  await started.promise;
  const pending=assert.rejects(change(before),/RESYNC_REQUIRED/);
  const later=performance.now()+5500;
  const clock=t.mock.method(performance,'now',()=>later);
  release.resolve();
  try{await Promise.all([prior.catch(()=>{}),pending])}finally{clock.mock.restore();gate.mock.restore()}
  assert.equal(sent(),0);
  const refreshed=await list();
  x.drop('projects/'+x.projectId+'/work/assign');
  await assert.rejects(change(refreshed));
  await assert.rejects(change(refreshed),/RESYNC_REQUIRED/);
  assert.equal(sent(),1);
  const {tasks}=await list();
  assert.ok(Array.isArray(tasks)&&tasks.length===1);
});

test('losing access while an assignment waits in the device queue prevents dispatch',async t=>{
  const x=setup(t);
  await x.confirm('Restricted project');
  const d=x.device(),request=()=>randomUUID();
  const review=await d.board(x.projectId,'list',{},request(),x.contextId) as Data;
  const calls=t.mock.method(x.client,'call'),original=x.client.open;
  const started=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  t.mock.method(x.client,'open',async()=>{started.resolve();await release.promise;return original()});
  const ahead=d.directory(x.contextId).catch(()=>{});
  await started.promise;
  const queued=d.board(x.projectId,'assign',{expectedRevision:review.revision,
    expectedView:[review.incarnation,review.policyVersion,review.visibilityVersion].join(':'),
    kind:'task',title:'Private rehearsal',ownerId:x.actor.principalId},request(),x.contextId);
  x.revoke();
  x.actor.visibilityVersion='2';
  release.resolve();
  await Promise.all([ahead,assert.rejects(queued,/RESYNC_REQUIRED|UNAUTHENTICATED/)]);
  assert.equal(calls.mock.calls.filter(c=>String(c.arguments[0]).endsWith('/work/assign')).length,0);
  assert.ok(!x.scan().includes('Private rehearsal'));
  assert.ok(!Object.keys(x.state.boards?.[x.projectId]?.tasks??{}).length);
});

test('a team journal with the correct identity cannot forget a registration or roll back a confirmed fence', async t=>{
  for(const mode of ['installed','fenced','seal-failure'] as const){
    const x=setup(t);
    const dir=mkdtempSync(join(realpathSync(tmpdir()),'rig-journal-copy-'));
    const registryPath=join(dir,'registry.sqlite'),path=join(dir,'team.sqlite');
    writeFileSync(registryPath,'',{mode:0o600,flag:'wx'});
    const registry=newRegistry(registryPath);
    const owner=upgrade(registry.db),history=continuity(registry.db,dir);
    const markers=()=>registry.db.prepare("SELECT rowid,* FROM local_receipts WHERE principal='internal.team.registration' ORDER BY rowid").all();
    const sequence=()=>markers().map(m=>String(m.operation).split('.').at(-1));
    let failSeal=false,submitted=0;
    const current=()=>new DatabaseSync(join(dir,'continuity.sqlite'),{readOnly:true});
    const options={...x.config,path,localProfileId:owner.profileId,installationId:owner.deviceId,
      registrationWitness:teamRegistrationWitness(registry.db,()=>{
        if(failSeal)throw Error('no space');
        history.advance();
      }),
      client:{...x.client,async call(verb:string,args:Data={},id?:string){
        if(verb==='sync/push'){
          submitted++;
          assert.deepEqual(sequence(),['pending']);
          const seal=current();
          try{assert.equal(seal.prepare('SELECT high FROM seal').get()?.high,markers().at(-1)?.rowid)}
          finally{seal.close()}
        }
        return x.client.call(verb,args,id);
      }}};
    let device=openTeamDevice(options);
    t.after(()=>{device.close();history.close();registry.close();rmSync(dir,{recursive:true,force:true})});
    registry.db.prepare("INSERT INTO sync_meta VALUES('team.journal.v1',?)").run(device.journalId);
    device.verifyRegistrations();
    const prior=join(dir,'before.sqlite'),after=join(dir,'after.sqlite');
    device.close();
    copyFileSync(path,prior);
    device=openTeamDevice(options);
    device.verifyRegistrations();
    const {previewId}=await device.preview({projectId:x.projectId,contextId:x.contextId,expectedRevision:'1',shareLabel:'Delicate label'});
    if(mode==='seal-failure'){
      failSeal=true;
      await assert.rejects(device.confirm(previewId,x.contextId),{code:'CONTINUITY'});
      assert.equal(device.isBound(x.projectId),true);
      assert.equal(submitted,0);
      failSeal=false;
      device.close();device=openTeamDevice(options);
      device.verifyRegistrations();
      assert.equal(device.isBound(x.projectId),true);
      assert.equal(submitted,0);
      continue;
    }
    if(mode==='installed'){
      assert.equal((await device.confirm(previewId,x.contextId)).status,'installed');
      assert.deepEqual(sequence(),['pending','accepted','installed']);
    }else{
      x.before('sync/push');
      await assert.rejects(device.confirm(previewId,x.contextId),/OUTCOME_UNKNOWN/);
      const event=String(device.pending()[0].eventId);
      device.close();copyFileSync(path,prior);
      // A change to the sidecar alone cannot release an unresolved project.
      const journal=new DatabaseSync(path);
      journal.exec("UPDATE journal SET phase='fenced'");journal.close();
      await assert.rejects(inspectStore(registryPath,{team:true}),{code:'CONTINUITY'});
      copyFileSync(prior,path);
      device=openTeamDevice(options);device.verifyRegistrations();
      assert.equal((await device.recover(event,true)).status,'fenced');
      assert.deepEqual(sequence(),['pending','unresolved','fence-confirmed','fenced']);
    }
    assert.ok(!JSON.stringify(markers()).includes(x.projectId));
    assert.doesNotMatch(JSON.stringify(markers()),/Delicate label/);
    device.close();
    await inspectStore(registryPath,{team:true});
    copyFileSync(path,after);copyFileSync(prior,path);
    await assert.rejects(inspectStore(registryPath,{team:true}),{code:'CONTINUITY'});
    device=openTeamDevice(options);
    assert.throws(()=>device.verifyRegistrations(),{code:'CONTINUITY'});
    assert.ok(device.isBound(x.projectId));
    device.close();copyFileSync(after,path);
    device=openTeamDevice(options);device.verifyRegistrations();
    assert.equal(device.isBound(x.projectId),mode==='installed');
    const other=new DatabaseSync(path);
    other.exec("UPDATE device SET cursor='unexpected'");other.close();
    assert.ok(device.isBound(randomUUID()));
    await assert.rejects(device.refresh(),/CONTINUITY/);
    assert.equal(submitted,1);
  }
});
