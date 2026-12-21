import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {Identity,Data} from '../server/team-access.ts';
import {FixtureLedger} from '../server/ledger.ts';
import {fresh,versions} from '../server/team-state.ts';
import {serviceRehearsal} from '../server/team-recovery.ts';
import {sweepFixture,teamFixture} from '../server/teams.ts';
import {stagedResearch} from '../src/context/research-stages.ts';
import {researchSubject} from '../src/research.ts';

test('Harbor teams retain assignments, require independent knowledge review and reject stale restores',async t=>{
  const now=Date.now(),ledger=new FixtureLedger(':memory:');
  t.after(()=>ledger.close());
  const orgId=randomUUID(),projectId=randomUUID(),sourceId=randomUUID();
  const teams=Array.from({length:4},()=>randomUUID());
  const actors:Identity[]=Array.from({length:12},(_,i)=>({
    orgId,deviceId:randomUUID(),principalId:randomUUID(),active:true,expiresAt:now+360000,
    credentialVersion:'1',visibilityVersion:'1',policyVersion:'1',canCreateProject:i===0,
    teams:[{id:teams[i%4],active:true,roles:{[projectId]:i===0?['view','prepare','admin','review']:i===1?['view','review']:['view','prepare']}}],
    grants:i>2?[]:[{id:randomUUID(),projectId,source:'knowledge',resource:sourceId,revision:'1',
      operation:'knowledge.read',purpose:'team-knowledge',destination:'team-board',active:true,upstream:true,expiresAt:now+360000}]
  }));
  const [admin,reviewer,writer,viewer]=actors;
  const otherDevice={...writer,deviceId:randomUUID()},outsider={...admin,orgId:randomUUID(),deviceId:randomUUID()};
  actors.push(otherDevice);
  const s=fresh(orgId,ledger.epoch(orgId)),outside=fresh(outsider.orgId,ledger.epoch(outsider.orgId));
  let revokeDuringDelivery=false;
  const service=teamFixture({ledger,actors:[...actors,outsider],clock:()=>now,store:{async mutate(org,_epoch,write){
    const result=write(org===orgId?s:outside);
    if(revokeDuringDelivery){writer.grants![0].active=false;revokeDuringDelivery=false}
    return result;
  }}});
  const send=(actor:Identity,path:string,input:Data,id:string=randomUUID())=>service.execute(actor,path,
    {version:2,requestId:id,...versions(actor===outsider?outside:s,actor),input});
  await send(admin,'sync/push',{events:[{eventVersion:1,eventId:randomUUID(),projectId,type:'project.registered',
    expectedRevision:'0',sourceTime:new Date(now).toISOString(),payload:{offline:false,shareLabel:'Harbor routing'}}]});
  const path='projects/'+projectId+'/work/';
  const list=(a:Identity)=>send(a,path+'list',{}) as Promise<Record<string,any>>;
  const act=async(a:Identity,op:string,input:Data)=>send(a,path+op,{expectedRevision:(await list(a)).revision,...input});
  assert.equal((await list(admin)).memberIds.length,12);
  await assert.rejects(list(outsider));
  const rid=randomUUID(),first={title:'Review dispatch limit',kind:'task',teamId:teams[2],ownerId:writer.principalId,expectedRevision:'0'};
  const {taskId}=await send(admin,path+'assign',first,rid);
  assert.equal((await send(admin,path+'assign',first,rid)).status,'recorded');
  assert.equal((await list(admin)).tasks.length,1);
  await assert.rejects(send(admin,path+'assign',first));
  const shift=await act(admin,'assign',{title:'Dispatch rotation',kind:'oncall',ownerId:writer.principalId});
  for(const task of [taskId,shift.taskId])
    await act(admin,'handoff',{taskId:task,ownerId:reviewer.principalId,teamId:teams[1]});
  assert.ok((await list(viewer)).tasks.every((row:Data)=>row.ownerId===reviewer.principalId));
  const candidate={title:'Size boundary',kind:'fact',taskId,sourceId,sourceRevision:'1',text:'Initial finding 2 MiB'};
  const prior=await act(admin,'propose',candidate);
  await assert.rejects(act(admin,'promote',{knowledgeId:prior.knowledgeId}));
  await act(reviewer,'promote',{knowledgeId:prior.knowledgeId});
  // A new grant to a later revision is not permission to supersede the
  // earlier publication or to hide what is being replaced from review.
  const priorWriter=writer.grants![0],priorReviewer=reviewer.grants![0];
  writer.grants=[{...priorWriter,revision:'2'}];
  await assert.rejects(act(writer,'propose',{...candidate,sourceRevision:'2',replaces:prior.knowledgeId}),/NOT_AVAILABLE/);
  const sourceB=randomUUID();
  const grantB={...priorWriter,id:randomUUID(),resource:sourceB};
  writer.grants=[priorWriter,grantB];
  reviewer.grants=[priorReviewer,{...grantB,id:randomUUID()}];
  const alternate=await act(writer,'propose',{...candidate,sourceId:sourceB,replaces:prior.knowledgeId,text:'Another source'});
  const proposed=async()=>((await list(reviewer)).knowledge as Data[]).find(row=>row.knowledgeId===alternate.knowledgeId);
  assert.equal((await proposed())?.replaces,prior.knowledgeId);
  for(const who of [writer,reviewer]){
    const grants=who.grants!;
    who.grants=grants.slice(1);
    assert.equal(await proposed(),undefined);
    assert.ok(!(await list(reviewer)).audit.some((row:Data)=>row.knowledgeId===alternate.knowledgeId));
    await assert.rejects(act(reviewer,'promote',{knowledgeId:alternate.knowledgeId}),/NOT_AVAILABLE/);
    who.grants=grants;
  }
  assert.equal((await proposed())?.replaces,prior.knowledgeId);
  const corrected=await act(writer,'propose',{...candidate,replaces:prior.knowledgeId,text:'Corrected finding 3 MiB'});
  await act(reviewer,'promote',{knowledgeId:corrected.knowledgeId});
  assert.equal(await proposed(),undefined);
  await assert.rejects(act(reviewer,'promote',{knowledgeId:alternate.knowledgeId}));
  writer.grants=[priorWriter];
  reviewer.grants=[priorReviewer];
  assert.doesNotMatch(JSON.stringify(s.boards),/Initial finding/);
  for(const kind of ['runbook','procedure']){
    const {knowledgeId}=await act(writer,'propose',{...candidate,kind,text:'Review the contract before any rollout'});
    await act(reviewer,'promote',{knowledgeId});
  }
  assert.equal((await list(otherDevice)).knowledge.length,3);
  assert.equal((await list(viewer)).knowledge.length,0);
  const original=writer.grants![0];
  for(const change of [{revision:'2',active:false},{revision:'2',expiresAt:now},{revision:'2',upstream:false},
      {revision:'1',id:randomUUID(),active:false}]){
    const denied={...original,...change};
    for(const pair of [[original,denied],[denied,original]]){
      writer.grants=pair;
      assert.equal((await list(writer)).knowledge.length,0,'No fallback to an older or conflicting source grant.');
    }
  }
  writer.grants=otherDevice.grants;
  revokeDuringDelivery=true;
  await assert.rejects(list(writer));
  assert.equal((await list(otherDevice)).knowledge.length,0);
  const witness=serviceRehearsal(orgId,ledger,()=>now);
  witness.acknowledge(s,actors);
  const snapshot=witness.snapshot(s);
  writer.active=otherDevice.active=false;
  await assert.rejects(list(writer));await assert.rejects(list(otherDevice));
  assert.equal((await list(reviewer)).knowledge.length,3);
  writer.active=true;writer.grants=[];writer.credentialVersion='2';
  assert.equal((await list(writer)).knowledge.length,0);
  await act(admin,'withdraw',{sourceId});
  assert.equal((await list(reviewer)).knowledge.length,0);
  assert.doesNotMatch(JSON.stringify(s.boards),/Corrected finding|Review the contract/);
  assert.equal((await list(admin)).tasks.length,2);
  witness.acknowledge(s,actors);
  const recovered=witness.recover(snapshot,witness.stop());
  assert.equal(Object.keys(recovered.state.boards?.[projectId].tasks??{}).length,2);
  assert.ok(recovered.state.boards?.[projectId].withdrawn[sourceId]);
  assert.doesNotMatch(JSON.stringify(recovered.state.boards),/Corrected finding/);
});

test('consent is per person, independent across teams and revoked before a stale promotion can return',async t=>{
  const now=Date.now(),ledger=new FixtureLedger(':memory:');
  t.after(()=>ledger.close());
  const orgId=randomUUID(),projectId=randomUUID(),red=randomUUID(),blue=randomUUID();
  const actors:Identity[]=Array.from({length:10},(_,i)=>({
    orgId,deviceId:randomUUID(),principalId:randomUUID(),active:true,expiresAt:now+360000,
    credentialVersion:'1',visibilityVersion:'1',policyVersion:'1',canCreateProject:i===0,
    teams:(i===6?[]:[red,blue]).map(id=>({id,active:true,roles:{[projectId]:i===0||i>=7?['view','admin','review']:['view']}})),
    roles:i===6?{[projectId]:['view']}:{}
  }));
  const admin=actors[0],duplicate={...actors[1],deviceId:randomUUID()},outsider=actors[6];
  actors.push(duplicate);
  const state=fresh(orgId,ledger.epoch(orgId));
  let beforeDelivery:(()=>void)|undefined;
  const service=teamFixture({ledger,actors,clock:()=>now,store:{async mutate(_org,_epoch,write){
    const result=write(state);
    if(beforeDelivery){beforeDelivery();beforeDelivery=undefined}
    return result;
  }}});
  const send=(actor:Identity,path:string,input:Data)=>service.execute(actor,path,{version:2,requestId:randomUUID(),...versions(state,actor),input});
  await send(admin,'sync/push',{events:[{eventVersion:1,eventId:randomUUID(),projectId,type:'project.registered',
    expectedRevision:'0',sourceTime:new Date(now).toISOString(),payload:{offline:false,shareLabel:'Harbor routing'}}]});
  const path='projects/'+projectId+'/work/';
  const list=(a:Identity)=>send(a,path+'list',{}) as Promise<Record<string,any>>;
  const act=async(a:Identity,teamId?:string,decision='share',extra:Data={})=>send(a,path+'pattern',{
    expectedRevision:(await list(a)).revision,decision,level:decision!=='promote'?'personal':teamId?'team':'organization',
    ...(teamId?{teamId}:{}),patternId:'guide.query-logs',...extra});
  const approve=(teamId?:string)=>act(actors[teamId===red?7:teamId===blue?8:9],teamId,'promote');
  // Exercise the same projection consumed by the leased view using three
  // reviewers who are independent of the six supporters and of one another.
  const researchAccess={checkAccess(){},checkPrivate(){},readBoard:async()=>{
    const view=await list(outsider);
    return {...view,principalId:outsider.principalId,validForMs:Math.min(view.validForMs,5000)};
  }};
  const researchPatterns=async()=>{
    const starter={...researchSubject('logs'),mode:'auto',basis:[],scopeTruncated:false,localBasis:'empty',evidenceBasis:{}};
    const team=await stagedResearch({action:'widen',scope:'team'},projectId,starter,researchAccess);
    assert.deepEqual(team.result.results,[]);
    return stagedResearch({action:'widen',scope:'organization'},projectId,team.next!,researchAccess);
  };
  const patternId='procedure.v1.inspect-source.verify-citation';
  const catalog=(decision:string)=>act(admin,undefined,decision,{level:'catalog',patternId});
  await assert.rejects(act(actors[1],red,'share',{patternId}));
  await catalog('approve');
  for(const member of actors.slice(0,3))await act(member,red,'share',{patternId});
  await act(admin,red,'promote',{patternId});
  assert.ok((await list(admin)).catalogPatterns.some((e:Data)=>e.patternId===patternId&&e.level==='team'&&e.status==='approved'));
  await catalog('withdraw');await catalog('approve');
  assert.deepEqual((await list(admin)).catalogPatterns,[]);
  await catalog('withdraw');
  const revision=(await list(admin)).revision;
  await assert.rejects(act(outsider,red));
  await assert.rejects(act(admin,red,'share',{note:'not part of this contract'}));
  await act(actors[1],red);await act(duplicate,red);await act(actors[2],red);
  assert.equal((await list(admin)).revision,revision);
  await assert.rejects(approve(red));
  await act(admin,red);
  await assert.rejects(act(actors[1],red,'promote'));
  await approve(red);
  assert.deepEqual((await list(outsider)).patterns,[]);
  for(const actor of actors.slice(0,3))await act(actor,blue);
  await approve(blue);await assert.rejects(approve());
  assert.equal((await researchPatterns()).result.status,'unknown');
  await act(actors[1],blue,'withdraw');
  for(const actor of actors.slice(3,6))await act(actor,blue);
  await approve(blue);await approve();
  const published=await list(outsider);
  assert.deepEqual(published.patterns,[{level:'organization',patternId:'guide.query-logs',status:'approved'}]);
  assert.ok(!JSON.stringify(published.patterns).includes(admin.principalId));
  const admitted=await researchPatterns();
  assert.deepEqual(admitted.result.results.map((hit:Data)=>hit.sourceId),['guide.query-logs']);
  await act(duplicate,red,'withdraw');
  await assert.rejects(stagedResearch({action:'check'},projectId,admitted.next!,researchAccess),{code:'STALE_REVISION'});
  assert.deepEqual((await researchPatterns()).result.results,[]);
  assert.deepEqual((await list(outsider)).patterns,[]);
  await act(actors[1],red);
  assert.deepEqual((await list(outsider)).patterns,[]);
  await approve(red);
  assert.deepEqual((await list(outsider)).patterns,[]);
  await approve();
  beforeDelivery=()=>{actors[2].active=false};
  await assert.rejects(list(outsider),/RESYNC_REQUIRED/);
  actors[2].active=true;
  assert.deepEqual((await list(outsider)).patterns,[]);
  assert.equal((await list(actors[2])).patterns.some((row:Data)=>row.level==='personal'&&row.teamId===red),false);
});

test('a fenced organization cannot starve another organization of a cleanup turn',async()=>{
  const seen:string[]=[];
  const failed=await sweepFixture(['first','second','second'],async()=>{throw Error('fixture jobs')},async org=>{
    seen.push(org);
    if(org==='first')throw Error('fenced organization');
  });
  assert.equal(failed,2);
  assert.deepEqual(seen,['first','second']);
  assert.equal(await sweepFixture(['second'],async()=>{},async()=>{}),0);
});
