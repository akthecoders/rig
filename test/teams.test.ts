import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {authorized,binding,bytesDigest,Enrollment,authorizeSource,type Identity,type Data} from '../server/team-access.ts';
import {FixtureLedger,type Intent} from '../server/ledger.ts';
import {fresh,versions,type State,type Store} from '../server/team-state.ts';
import {reconcileRestored,type Mapping} from '../server/team-runs.ts';
import {teamFixture} from '../server/teams.ts';
import {teamClient} from '../src/teams/client.ts';

function lab(){
  let now=1_000_000_000;
  const orgId=randomUUID(),projectId=randomUUID();
  function actor():Identity{
    return {orgId,deviceId:randomUUID(),principalId:randomUUID(),credentialVersion:'1',visibilityVersion:'1',policyVersion:'1',
      active:true,expiresAt:now+100000000,roles:{[projectId]:['view']}};
  }
  const author=actor(),reviewer=actor(),resolver=actor(),other=actor();
  author.canCreateProject=true;
  author.roles![projectId]=['view','admin','prepare','dispatch'];
  author.grants=[{id:randomUUID(),projectId,source:'ledger',resource:'fixture-ledger',operation:'fixture.record',
    purpose:'synthetic-review',destination:'fixture-ledger',revision:'2',active:true,upstream:true,expiresAt:now+86400000}];
  reviewer.roles![projectId].push('review');
  resolver.teams=[{active:true,id:randomUUID(),roles:{[projectId]:['resolve']}}];
  other.roles={};
  const actors=[author,reviewer,resolver,other];
  const clock=()=>now;
  const ledger=new FixtureLedger(':memory:',clock);
  const state=fresh(orgId,ledger.epoch(orgId));
  const store:Store={async mutate(org,_,fn){assert.equal(org,orgId);return fn(state);}};
  const mapping:Mapping={tenant:'lab',accountId:'test-actor',revision:'1',baseRef:'rev-C',bindingRevision:'1',checkoutGeneration:'1',
    checksPass:true,evidenceRevision:'checks-C'};
  let pause=0;
  const service=teamFixture({store,ledger,actors,clock,mapping,beforeApply:()=>{now+=pause;}});
  const call=(path:string,input:Data={},a=author,version=versions(state,a),requestId:string=randomUUID())=>
    service.execute(a,path.startsWith('sync/')?path:'projects/'+projectId+'/'+path,{version:2,requestId,...version,input});
  const event=(id:string=projectId,alias='Relay',offline=true)=>({eventVersion:1,type:'project.registered',projectId:id,eventId:randomUUID(),
    expectedRevision:'0',payload:{shareLabel:alias,offline},sourceTime:new Date(now).toISOString()});
  const register=async()=>{await call('sync/push',{events:[event()]});};
  const submit=async()=>{
    const taskId=randomUUID();
    await call('runs/submit',{taskId,workItemId:randomUUID(),targetId:'fixture-ledger',requiresTaskIds:[],inputDigest:bytesDigest('fixture')});
    return taskId;
  };
  const ready=async()=>{
    const taskId=await submit();
    const claim=await call('runs/claim');assert.equal(claim.taskId,taskId);
    const proposalId=randomUUID(),data=Buffer.from('inert text'),expected={taskId,proposalId,attemptId:claim.attemptId,generation:claim.generation};
    const chunk={...expected,index:0,count:1,bytes:data.toString('base64'),digest:bytesDigest(data)};
    await call('runs/chunk',chunk);
    await assert.rejects(call('runs/chunk',{...chunk,count:2}),/REVISION_CONFLICT/);
    const proposal=await call('runs/publish',{...expected,artifactDigest:chunk.digest});
    const decision={taskId,proposalId,decision:'approve',confirmed:true,manifestDigest:proposal.manifestDigest,expectedRevision:proposal.revision};
    await assert.rejects(call('reviews/decide',decision,reviewer),/STALE_APPROVAL/);
    const preview=await call('reviews/get',{taskId,proposalId},reviewer);
    assert.equal(preview.bytes,chunk.bytes);
    const approved=await call('reviews/decide',decision,reviewer);
    return {taskId,proposalId,manifestDigest:proposal.manifestDigest,approvalId:approved.approvalId,
      expectedRevision:approved.revision,actionId:randomUUID()};
  };
  const reserve=async()=>{
    const request=await ready(),out=await call('actions/reserve',request);
    const {actionId,taskId,attemptId,generation,brokerInstanceId}=out;
    return {actionId,taskId,attemptId,generation,brokerInstanceId,expectedRevision:out.revision};
  };
  const reconnect=()=>{
    const recovered=teamFixture({store,ledger,actors,clock,mapping});
    return (path:string,input:Data={},a=author)=>recovered.execute(a,'projects/'+projectId+'/'+path,
      {version:2,requestId:randomUUID(),...versions(state,a),input});
  };
  return {author,reviewer,resolver,other,projectId,ledger,service,state,mapping,event,call,register,submit,ready,reserve,clock,reconnect,
    advance:(ms:number)=>{now+=ms;},pause:(ms:number)=>{pause=ms;}};
}

test('enrollment, rotation, unknown access, purpose and device isolation',t=>{
  const x=lab();t.after(()=>x.ledger.close());
  const enrollment=new Enrollment(),url='http://127.0.0.1:12345',key=randomUUID();
  const challenge=enrollment.begin(x.author,url,key,x.clock());
  const actor=enrollment.consume(challenge,url,key,x.clock());
  assert.throws(()=>enrollment.consume(challenge,url,key,x.clock()));
  const next={...actor,credentialVersion:'2'};
  enrollment.consume(enrollment.begin(next,url,key,x.clock()),url,key,x.clock());
  assert.equal(binding(actor),binding(next));assert.throws(()=>enrollment.verify(actor,x.clock()));
  authorized(enrollment.verify(next,x.clock()),x.clock());
  const grant=x.author.grants![0];assert.equal(authorizeSource(x.author,x.clock(),grant).id,grant.id);
  assert.throws(()=>authorizeSource(x.author,x.clock(),{...grant,destination:'other'}));
  grant.upstream=false;assert.throws(()=>authorizeSource(x.author,x.clock(),grant));
  enrollment.revoke(next.deviceId);assert.throws(()=>enrollment.verify(next,x.clock()));
  assert.throws(()=>teamClient({origin:'https://external.example',token:key}));
});

test('first-share receipts and fences, per-event failures, protected labels, cursor freshness and archive',async t=>{
  const x=lab();t.after(()=>x.ledger.close());
  const one=x.event(),bad=x.event(randomUUID(),'a'.repeat(121)),hidden=x.event(randomUUID(),'Online only',false);
  const batch={events:[bad,one,hidden]};
  const r=await x.call('sync/push',batch);
  assert.deepEqual((r.receipts as Data[]).map(row=>row.status),['rejected','accepted','accepted']);
  assert.deepEqual(await x.call('sync/push',batch),r);
  const next=x.event(randomUUID()),fence={eventId:next.eventId,projectId:next.projectId};
  await x.call('sync/fenceRegistration',fence);
  assert.equal(((await x.call('sync/push',{events:[next]})).receipts as Data[])[0].status,'conflict');
  assert.equal((await x.call('sync/receipt',fence)).status,'fenced');
  const snap=await x.call('sync/snapshot');
  assert.equal((snap.projects as Data[]).length,1);
  assert.doesNotMatch(JSON.stringify(snap),/Online only/);
  assert.match(JSON.stringify(await x.call('sync/directory')),/Online only/);
  assert.deepEqual((await x.call('sync/snapshot',{},x.other)).projects,[]);
  await assert.rejects(x.call('sync/pull',{cursor:snap.cursor},x.other),/RESYNC_REQUIRED/);
  const archive={eventId:randomUUID(),expectedRevision:'1',sourceTime:new Date().toISOString()};
  await assert.rejects(x.call('archive',archive,x.reviewer),/NOT_AVAILABLE/);
  await x.call('archive',archive);
  await assert.rejects(x.call('sync/pull',{cursor:snap.cursor}),/RESYNC_REQUIRED/);
  assert.deepEqual((await x.call('sync/snapshot')).projects,[]);
});

test('immutable pages followed by new changes, revocation invalidates subsequent pages',async t=>{
  const x=lab();t.after(()=>x.ledger.close());
  for(let i=0;i<2;i++)await x.call('sync/push',{events:Array.from({length:28},()=>x.event(randomUUID()))});
  const first=await x.call('sync/snapshot');
  assert.equal((first.projects as Data[]).length,50);
  await x.register();
  const last=await x.call('sync/snapshot',{cursor:first.cursor});
  assert.equal((last.projects as Data[]).length,6);
  const changes=await x.call('sync/pull',{cursor:last.cursor});
  assert.equal((changes.events as Data[])[0].projectId,x.projectId);
  x.author.visibilityVersion='2';
  await assert.rejects(x.call('sync/snapshot',{cursor:first.cursor}),/RESYNC_REQUIRED/);
});

test('stale finish persists expiry and cannot alter another device',async t=>{
  const x=lab();t.after(()=>x.ledger.close());await x.register();
  const taskId=await x.submit(),claim=await x.call('runs/claim');
  const args={taskId,attemptId:claim.attemptId,generation:claim.generation};
  await assert.rejects(x.call('runs/heartbeat',args,x.reviewer),/STALE_LEASE/);
  x.advance(30000);await assert.rejects(x.call('runs/heartbeat',args),/STALE_LEASE/);
  assert.equal(x.state.jobs[taskId].phase,'failed');
});

test('exact review binds mapping, grant, quota, target hold, broker and one-use receipt',async t=>{
  const x=lab();t.after(()=>x.ledger.close());await x.register();
  const input=await x.ready();
  x.mapping.accountId='changed';
  await assert.rejects(x.call('actions/reserve',input),/STALE_APPROVAL/);
  x.mapping.accountId='test-actor';
  const other=await x.ready(),begin=await x.reserve();
  await assert.rejects(x.call('actions/reserve',other),/TARGET_BUSY/);
  await assert.rejects(x.call('actions/begin',{...begin,brokerInstanceId:'other'}),/STALE_LEASE/);
  const id=randomUUID();
  const send=()=>x.call('actions/begin',begin,x.author,versions(x.state,x.author),id);
  const sent=await send();assert.equal(sent.state,'sending');
  assert.equal((await send()).state,'sending');
  assert.equal(x.ledger.head(x.author.orgId),1);
  const item=x.state.actions[String(begin.actionId)].item;
  assert.equal(x.ledger.version(item.targetKey),'1');
  assert.throws(()=>x.ledger.apply(item,item.brokerInstanceId),/DENIED_SEND/);
  const receipt=await x.call('actions/receipt',{...begin,expectedRevision:sent.revision});
  assert.equal(receipt.state,'applied');
  assert.equal(receipt.proof,undefined);
  const query={actionId:begin.actionId};
  assert.equal((await x.call('actions/status',query,x.reviewer)).proof,undefined);
  assert.equal(((await x.call('actions/status',query,x.resolver)).proof as Data).outcome,'applied');
  assert.equal((await x.call('runs/status',{taskId:begin.taskId})).phase,'complete');
  await assert.rejects(x.call('actions/reserve',input),/STALE_APPROVAL/);
});

test('delayed send cannot apply, stale resolution and wrong resolver denied after archive and 101 jobs',async t=>{
  const x=lab();t.after(()=>x.ledger.close());await x.register();
  const begin=await x.reserve();x.pause(30001);
  await assert.rejects(x.call('actions/begin',begin),/OUTCOME_UNKNOWN/);
  for(let i=0;i<101;i++)await x.submit();
  await x.service.expire(x.author.orgId);
  const query={actionId:begin.actionId};
  const status=await x.call('actions/status',query,x.resolver);
  assert.equal(status.state,'needs_reconciliation');
  assert.equal((status.proof as Data).outcome,'not_applied');
  const decision={...query,expectedRevision:status.revision,outcome:'not_applied',evidenceIds:[(status.proof as Data).evidenceId],reason:'fenced by fixture'};
  await assert.rejects(x.call('actions/resolve',decision,x.reviewer),/ACCESS_DENIED/);
  await x.call('archive',{eventId:randomUUID(),expectedRevision:'1',sourceTime:new Date().toISOString()});
  const queue=await x.call('runs/list',{phase:'needs_reconciliation'},x.resolver);
  assert.equal((queue.jobs as Data[])[0].actionId,begin.actionId);
  const holds=()=>x.call('sync/resolutions',{},x.resolver);
  assert.deepEqual((await holds()).cases,[{...query,projectId:x.projectId,revision:status.revision,lifecycle:'archived'}]);
  for(const actor of [x.author,x.reviewer,x.other])assert.deepEqual((await x.call('sync/resolutions',{},actor)).cases,[]);
  await x.call('actions/resolve',decision,x.resolver);
  assert.deepEqual((await holds()).cases,[]);
  await assert.rejects(x.call('actions/resolve',decision,x.resolver),/REVISION_CONFLICT/);
  assert.deepEqual(x.state.holds,{});
});

test('restoring an interrupted transfer requires owner resumption and invalidates both devices',async()=>{
  for(const transferred of [false,true]){
    const x=lab();
    await x.register();
    // A second enrolled device belongs to this same engineer.
    const second=x.reviewer;
    second.principalId=x.author.principalId;
    second.roles![x.projectId]=['view','prepare'];
    const taskId=randomUUID(),inputDigest=bytesDigest('fixture');
    await x.call('runs/submit',{taskId,workItemId:randomUUID(),targetId:'fixture-ledger',requiresTaskIds:[],inputDigest,
      prepareRecovery:{version:1,maxAttempts:2,seconds:120}});
    const claim=await x.call('runs/claim');
    assert.equal(claim.taskId,taskId);
    x.advance(30001);
    const expired=await x.call('runs/status',{taskId});
    assert.equal((expired.prepareRecovery as Data).state,'awaiting_recovery');
    const pending=transferred?await x.call('runs/recover',{taskId,expectedRevision:expired.revision},second):expired;
    if(transferred)assert.equal((pending.prepareRecovery as Data).state,'requeued');
    const ordinary=await x.submit();
    reconcileRestored(x.state,x.ledger,0,x.clock());
    await assert.rejects(x.call('runs/status',{taskId}),{status:409});
    const recovered=x.reconnect();
    const status=await recovered('runs/status',{taskId});
    assert.equal(status.phase,'stale');
    assert.equal(status.prepareRecovery,undefined);
    assert.notEqual(status.revision,pending.revision);
    assert.equal((await recovered('runs/claim',{},second)).job,null);
    assert.equal((await recovered('runs/claim')).taskId,ordinary);
    const resume={taskId,expectedRevision:status.revision,inputDigest};
    await assert.rejects(recovered('runs/resume',resume,second));
    assert.equal((await recovered('runs/resume',resume)).phase,'queued');
  }
});

test('independent ledger survives restart and recovers a missing intent without authority',async t=>{
  const x=lab();t.after(()=>x.ledger.close());await x.register();
  const root=mkdtempSync(join(tmpdir(),'rig-journal-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'independent.sqlite'),before:State=structuredClone(x.state);
  const action=await x.reserve(),intent:Intent={...x.state.actions[String(action.actionId)].item};
  const first=new FixtureLedger(file,x.clock);
  intent.incarnation=first.epoch(x.author.orgId);first.append(intent);first.close();
  const next=new FixtureLedger(file,x.clock);t.after(()=>next.close());
  assert.throws(()=>next.rotate(x.author.orgId,2),/JOURNAL_GAP/);
  assert.throws(()=>next.append({...intent,targetKey:'other'}),/INTENT_CONFLICT/);
  reconcileRestored(before,next,0,x.clock());
  assert.equal(before.actions[intent.actionId].state,'needs_reconciliation');
  assert.equal(before.holds[intent.targetKey],intent.actionId);
  assert.throws(()=>next.apply(intent,intent.brokerInstanceId),/DENIED_SEND/);
  assert.equal(next.fence(intent).outcome,'not_applied');
});
