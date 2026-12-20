import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {newRegistry} from '../src/registry.ts';
import {syncWorker,type FixtureEvent} from '../src/sync.ts';
import {openTeamDevice} from '../src/teams/device.ts';
import {Enrollment,role,bytesDigest,type Data,type Identity} from '../server/team-access.ts';
import {FixtureLedger} from '../server/ledger.ts';
import {fresh,versions,type Store} from '../server/team-state.ts';
import {teamFixture} from '../server/teams.ts';
import {verifyLegacy} from '../server/team-import.ts';

test('Legacy feed · lost or missing acknowledgement never causes a second POST across restarts',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'rig-feed-')),file=join(dir,'registry.sqlite');
  const received:FixtureEvent[]=[];
  let confirm=false;
  const service=createServer(async(req,res)=>{
    if(req.url?.startsWith('/v1/sync/pull')){
      res.end(JSON.stringify({events:[],cursor:'0',hasMore:false}));return;
    }
    if(req.url?.startsWith('/v1/sync/receipt')){
      res.end(JSON.stringify({receipt:confirm?{...received[0],position:'1'}:null}));return;
    }
    let raw='';
    for await(const chunk of req)raw+=chunk;
    received.push(JSON.parse(raw).events[0]);
    res.destroy();
  }).listen(0,'127.0.0.1');
  await once(service,'listening');
  const address=service.address();assert.ok(address&&typeof address==='object');
  const config={origin:'http://127.0.0.1:'+address.port,token:randomUUID(),binding:randomUUID()};
  let registry=newRegistry(file,config.binding);
  t.after(()=>{registry.close();service.close();service.closeAllConnections();rmSync(dir,{recursive:true,force:true})});
  mkdirSync(join(dir,'work'));
  const project=registry.add(join(dir,'work'),'Private');
  registry.share(project.id,project.revision,'Public');
  await assert.rejects(syncWorker(config,registry)());
  assert.equal(received.length,1);
  registry.close();
  registry=newRegistry(file,config.binding);
  const sync=syncWorker(config,registry);
  await assert.rejects(sync(),/unresolved/);
  assert.equal(registry.pending(5).length,1);
  confirm=true;
  assert.deepEqual(await sync(),{pushed:0,pulled:0});
  assert.deepEqual(registry.pending(5),[]);
  assert.equal(received.length,1);
});

test('Sync · omitted offline grant, malformed first-share outcome and changed destination fail closed',async t=>{
  const projectId=randomUUID(),contextId=randomUUID();
  const scope={incarnation:randomUUID(),visibilityVersion:'1',policyVersion:'1'};
  const session={...scope,orgId:randomUUID(),principalId:randomUUID(),deviceId:randomUUID()};
  let wrong=false;
  const client={
    async open(){if(wrong)throw Error('PROFILE_MISMATCH');return session;},
    async call(path:string,input:Data={}){
      if(path==='sync/push'){
        const [e]=input.events as Data[];
        return {...scope,receipts:[{eventId:e.eventId,status:'accepted',revision:'2'}]};
      }
      return {...scope,hasMore:false,cursor:randomUUID(),events:[],
        projects:[{projectId,revision:'1',shareLabel:'Unclassified',state:'active'}]};
    }
  };
  const device=openTeamDevice({path:':memory:',client,origin:'http://127.0.0.1:14123',
    installationId:randomUUID(),localProfileId:randomUUID(),project:()=>({revision:'1',archived:false})});
  t.after(()=>device.close());
  await assert.rejects(device.refresh(),/INVALID_SYNC_DATA/);
  assert.deepEqual(device.historical(),[]);
  const preview=await device.preview({contextId,projectId,expectedRevision:'1',shareLabel:'Private alias'});
  await assert.rejects(device.confirm(preview.previewId,contextId),/OUTCOME_UNKNOWN/);
  assert.equal(device.pending()[0].phase,'unresolved');
  wrong=true;
  await assert.rejects(device.refresh(),/PROFILE_MISMATCH/);
  assert.throws(()=>device.historical(),/PROFILE_MISMATCH/);
  assert.throws(()=>device.pending(),/PROFILE_MISMATCH/);
  assert.ok(device.isBound(projectId));
});

test('Authority · pending key rotation, malformed roles and unverified migration cannot restore access',()=>{
  const now=Date.now(),projectId=randomUUID(),key=randomUUID(),url='http://127.0.0.1:1234';
  const actor:Identity={orgId:randomUUID(),principalId:randomUUID(),deviceId:randomUUID(),credentialVersion:'1',
    active:true,visibilityVersion:'1',policyVersion:'1',expiresAt:now+30_000};
  const enrollment=new Enrollment();
  enrollment.consume(enrollment.begin(actor,url,key,now),url,key,now);
  const rotation=enrollment.begin({...actor,credentialVersion:'2'},url,key,now);
  enrollment.revoke(actor.deviceId);
  assert.throws(()=>enrollment.consume(rotation,url,key,now),/UNAUTHENTICATED/);
  const bad={...actor,roles:{[projectId]:'review'}} as unknown as Identity;
  assert.equal(role(bad,projectId,'view'),false);
  assert.throws(()=>verifyLegacy({writersStopped:'false' as unknown as boolean,heads:[],feed:[],jobs:[]},[]),/WRITERS_ACTIVE/);
});

test('Review · lose the author grant between materialization and delivery, then require a new proposal',async t=>{
  const orgId=randomUUID(),projectId=randomUUID(),ledger=new FixtureLedger(':memory:');
  t.after(()=>ledger.close());
  const actor=():Identity=>({orgId,principalId:randomUUID(),deviceId:randomUUID(),credentialVersion:'1',visibilityVersion:'1',
    policyVersion:'1',active:true,expiresAt:Date.now()+60_000});
  const author=actor(),reviewer=actor();
  author.roles={[projectId]:['view','prepare','dispatch']};author.canCreateProject=true;
  reviewer.roles={[projectId]:['view','review']};
  const grant={projectId,id:randomUUID(),active:true,upstream:true,source:'ledger',operation:'fixture.record',
    resource:'fixture-ledger',purpose:'synthetic-review',destination:'fixture-ledger',revision:'1',expiresAt:author.expiresAt};
  author.grants=[grant];
  const state=fresh(orgId,ledger.epoch(orgId));
  let revoke=false;
  const store:Store={async mutate(_org,_epoch,fn){
    const result=fn(state);
    if(revoke){grant.upstream=false;revoke=false;}
    return result;
  }};
  const service=teamFixture({actors:[author,reviewer],store,ledger});
  const call=(operation:string,input:Data={},a=author)=>service.execute(a,operation.startsWith('sync/')?operation:
    'projects/'+projectId+'/'+operation,{...versions(state,a),version:2,requestId:randomUUID(),input});
  await call('sync/push',{events:[{projectId,eventId:randomUUID(),eventVersion:1,type:'project.registered',
    expectedRevision:'0',sourceTime:new Date().toISOString(),payload:{shareLabel:'Demo',offline:false}}]});
  const taskId=randomUUID(),proposalId=randomUUID(),artifact=Buffer.from('synthetic fixture'),digest=bytesDigest(artifact);
  await call('runs/submit',{taskId,workItemId:randomUUID(),targetId:'fixture-ledger',requiresTaskIds:[],inputDigest:digest});
  const {attemptId,generation}=await call('runs/claim');
  const args={taskId,attemptId,generation,proposalId};
  await call('runs/chunk',{...args,index:0,count:1,bytes:artifact.toString('base64'),digest});
  await call('runs/publish',{...args,artifactDigest:digest});
  revoke=true;
  await assert.rejects(call('reviews/get',{taskId,proposalId},reviewer),/ACCESS_DENIED|STALE_APPROVAL/);
  assert.deepEqual(state.jobs[taskId].proposal?.delivery,{});
  assert.equal(state.jobs[taskId].phase,'stale');
  grant.upstream=true;
  assert.equal((await call('runs/status',{taskId})).phase,'stale');
  await assert.rejects(call('reviews/get',{taskId,proposalId},reviewer),/STALE_APPROVAL/);
});

test('Legacy feed · unsafe old labels and 161 rejected rows cannot block archives or unrelated shares',async t=>{
  const archived=randomUUID(),other=randomUUID(),received:FixtureEvent[]=[];
  const events=[{position:'1',id:randomUUID(),projectId:randomUUID(),kind:'project.registered',name:'unsafe/path'},
    {position:'2',id:randomUUID(),projectId:archived,kind:'project.archived',name:''},
    {position:'3',id:randomUUID(),projectId:other,kind:'project.registered',name:'Visible'}];
  const service=createServer(async(req,res)=>{
    if(req.url?.startsWith('/v1/sync/pull')){
      res.end(JSON.stringify({events:req.url.endsWith('after=0')?events:[],cursor:'3',hasMore:false}));return;
    }
    let raw='';
    for await(const chunk of req)raw+=chunk;
    const event=JSON.parse(raw).events[0];
    received.push(event);
    res.end(JSON.stringify({receipts:[{id:event.id,status:'accepted',position:'4'}]}));
  }).listen(0,'127.0.0.1');
  await once(service,'listening');
  const address=service.address();assert.ok(address&&typeof address==='object');
  const config={origin:'http://127.0.0.1:'+address.port,token:randomUUID(),binding:randomUUID()};
  const registry=newRegistry(':memory:',config.binding),db=registry.db;
  t.after(()=>{registry.close();service.close();service.closeAllConnections()});
  db.prepare('INSERT INTO sync_projects VALUES(?,?,0)').run(archived,'Retired');
  function queue(projectId:string,name:string){
    const id=randomUUID();
    db.prepare('INSERT INTO explicit_shares VALUES(?,?)').run(projectId,name);
    db.prepare('INSERT INTO authorized_events VALUES(?)').run(id);
    db.prepare('INSERT INTO sync_outbox(id,project_id,kind,name) VALUES(?,?,?,?)').run(id,projectId,'project.registered',name);
  }
  for(let n=0;n<161;n++)queue(randomUUID(),'x'.repeat(121));
  queue(archived,'Retired');
  queue(randomUUID(),'Permitted');
  await assert.rejects(syncWorker(config,registry)(),/unresolved/);
  assert.deepEqual(received.map(e=>e.name),['Permitted']);
  assert.equal(registry.pending(-1).length,162);
  assert.equal(registry.position(),'3');
  assert.equal(db.prepare("SELECT count(*) AS count FROM sync_meta WHERE key LIKE 'quarantine.v1/%'").get()?.count,2);
  assert.deepEqual(registry.synced().map(p=>p.id),[other]);
});
