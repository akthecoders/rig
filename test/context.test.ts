import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {newRegistry} from '../src/registry.ts';
import {newWorkspace} from '../src/rpc.ts';
import {observe} from '../src/evidence.ts';
import type {Data} from '../src/contracts.ts';

test('checkpoint observations require an explicit current checkout read and stay local',async t=>{
  const dir=mkdtempSync('/tmp/rig-head-'),root=join(dir,'repo');
  const store=newRegistry(join(dir,'registry.sqlite'),'synthetic-only');
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true})});
  mkdirSync(join(root,'.git/refs/heads'),{recursive:true});
  const checkout=(name:string,character:string)=>{
    writeFileSync(join(root,'.git/HEAD'),'ref: refs/heads/'+name+'\n');
    writeFileSync(join(root,'.git/refs/heads',name),character.repeat(40)+'\n');
  };
  checkout('topic','a');
  const {id,revision}=store.add(root,'private checkout');
  for(const alias of ['/tmp/private','C:\\private','bad\u0007','\u202eabc',' leading','x'.repeat(121),'e\u0301']){
    assert.throws(()=>store.share(id,revision,alias),{status:400});
  }
  const dispatch=newWorkspace(store,dir);
  const invoke=(operation:string,input:Data={},projectId?:string)=>dispatch({version:2,operation,input,projectId,requestId:randomUUID()});
  try{
    const {contextId}=await invoke('project.list');
    const call=(op:string,input:Data={})=>invoke(op,{contextId,...input},id);
    const {workItemId,taskId}=(await call('work.list')).items[0];
    const {sessionId}=await call('session.open',{workItemId,taskId});
    const scope={workItemId,taskId,sessionId};
    const get=()=>call('work.get',scope);
    const grant=(enabled:boolean)=>store.evidencePolicy(id,store.get(id).revision,'read_git_revision',enabled);
    async function read(){
      const {p,action,gitHandle}=store.evidenceTarget(id,'read_git_revision');
      return store.recordEvidence(id,p.revision,action,await observe(p.root,action,gitHandle));
    }
    grant(true);
    assert.equal((await get()).contextSummary,'');
    await read();
    const draft=await call('work.saveDraft',{...scope,expectedRevision:'0',baseRevision:'1',patch:{nextStep:'Inspect checkout'}});
    await call('work.save',{...scope,draftId:draft.draftId,draftRevision:draft.revision,expectedRevision:'1'});
    checkout('fix','b');
    assert.match((await get()).contextSummary,/Last observed topic @ a{12}/);
    const {claims}=await read();
    const summary=(await get()).contextSummary;
    assert.match(summary,/Saved on topic @ a{12}\nLast observed fix @ b{12}/);
    const current=claims.find(c=>c.status==='provisional')!;
    const approve=()=>store.approve(id,store.get(id).revision,current.id,current.version,'approved');
    grant(false);
    assert.doesNotMatch((await get()).contextSummary,/topic|fix @/);
    assert.throws(approve,{status:409});
    grant(true);
    assert.throws(approve,{status:409});
    await read();
    assert.ok(approve().claims.some(c=>c.status==='verified'));
    renameSync(root,root+'-moved');mkdirSync(root);
    assert.throws(approve,{status:409});
    assert.equal(store.lastHead(id),undefined);
    assert.ok(store.knowledge(id).claims.every(c=>c.status==='unbacked'));
    assert.equal(store.pending(100).length,0);
  }finally{dispatch.close()}
});

test('review tokens bind exactly one visible task version and fixture context expires on grant loss',async t=>{
  const dir=mkdtempSync('/tmp/rig-attention-'),store=newRegistry(join(dir,'registry.sqlite'));
  const dispatch=newWorkspace(store,dir);
  t.after(()=>{dispatch.close();store.close();rmSync(dir,{recursive:true,force:true})});
  const invoke=(operation:string,input:Data={},projectId?:string)=>dispatch({version:2,operation,input,projectId,requestId:randomUUID()});
  const {contextId}=await invoke('project.list');
  const {projectId,items:[{workItemId,taskId},other]}=await invoke('lab.seed',{contextId,route:'direct'});
  const call=(op:string,input:Data={})=>invoke(op,{contextId,...input},projectId);
  const {sessionId}=await call('session.open',{workItemId,taskId});
  const scope={workItemId,taskId,sessionId};
  const get=()=>call('work.get',scope);
  const seen=(reviewToken:string)=>call('work.review',{...scope,reviewToken});
  assert.equal((await get()).unreviewed,false);
  await call('lab.read',{...scope,dataset:'work',case:'ci'});
  const first=await get();
  assert.match(first.contextSummary,/Consulted North fixture/);
  assert.ok(first.consulted[0].refs.length>0);
  const inbox=await call('inbox.list',{limit:1});
  assert.equal(inbox.items[0].reason,first.consulted[0].reason);
  assert.equal(inbox.items[0].unreviewed,true);
  assert.deepEqual((await call('inbox.list',{state:'unreviewed'})).items,[inbox.items[0]]);
  await assert.rejects(call('inbox.list',{state:'attention',cursor:inbox.nextCursor}),{code:'STALE_REVISION'});
  await assert.rejects(call('inbox.list',{state:'invalid'}));
  assert.equal((await call('work.get',{taskId:other.taskId,workItemId:other.workItemId})).contextSummary,'');
  await call('lab.read',{...scope,dataset:'work',case:'handover'});
  await assert.rejects(seen(first.reviewToken),{code:'STALE_REVISION'});
  const second=await get();
  assert.match(second.contextSummary,/unsent/);
  await seen(second.reviewToken);
  assert.equal((await get()).unreviewed,false);
  await assert.rejects(call('inbox.list',{cursor:inbox.nextCursor}),{code:'STALE_REVISION'});
  const draft=await call('work.saveDraft',{...scope,expectedRevision:'0',baseRevision:'0',patch:{blocker:'Awaiting review'}});
  await call('work.save',{...scope,draftId:draft.draftId,draftRevision:draft.revision,expectedRevision:'0'});
  await assert.rejects(seen(second.reviewToken),{code:'STALE_REVISION'});
  await seen((await get()).reviewToken);
  assert.equal((await call('inbox.list')).items[0].reason,'Blocked');
  assert.deepEqual((await call('inbox.list',{state:'unreviewed'})).items,[]);
  assert.ok((await call('inbox.list',{state:'attention'})).items.some((i:{reason:string})=>i.reason==='Blocked'));
  await call('lab.access',{enabled:false,expectedRevision:'1'});
  const after=await get();
  assert.equal(after.contextSummary,'');
  assert.deepEqual(after.consulted,[]);
  assert.equal(after.checkpoint.blocker,'Awaiting review');
  assert.equal(store.db.prepare('SELECT signals FROM checkpoint_context').get()?.signals,null);
  await call('lab.access',{enabled:true,expectedRevision:'2'});
  assert.deepEqual((await get()).consulted,[]);
});

test('v1 archive closes checkout access on the registering device, even when confirmation arrives late',t=>{
  const dir=mkdtempSync('/tmp/rig-lifecycle-'),store=newRegistry(join(dir,'registry.sqlite'),'private-fixture');
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true})});
  for(const first of ['receipt','archive','private']){
    const root=join(dir,first);mkdirSync(root);
    const {id}=store.add(root,first);
    const grant=store.evidencePolicy(id,1,'read_upload_contract',true);
    if(first!=='private')store.share(id,grant.revision,'Approved alias');
    const pending=store.pending(10).map(e=>e.id);
    if(first==='receipt')store.acknowledge(pending);
    store.ingest([{id:randomUUID(),projectId:id,kind:'project.archived',name:'Approved alias',position:'1'}],'1');
    if(first!=='receipt')assert.ok(store.get(id).available);
    if(first==='private')continue;
    if(first==='archive')store.acknowledge(pending);
    assert.throws(()=>store.get(id),{status:404});
    assert.equal(store.db.prepare('SELECT 1 FROM evidence_policy WHERE project_id=?').get(id),undefined);
  }
});

test('a missing or substituted team journal cannot convert a shared profile back to local authority',t=>{
  const dir=mkdtempSync('/tmp/rig-journal-'),store=newRegistry(join(dir,'registry.sqlite'));
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true})});
  const fixture={origin:'http://127.0.0.1:12345',token:randomUUID()};
  newWorkspace(store,dir,fixture).close();
  const path=join(dir,'team.sqlite');
  renameSync(path,path+'.saved');
  assert.throws(()=>newWorkspace(store,dir),/journal missing/);
  assert.throws(()=>newWorkspace(store,dir,fixture),/journal missing/);
  renameSync(path+'.saved',path);
  store.db.prepare("UPDATE sync_meta SET value=? WHERE key='team.journal.v1'").run(randomUUID());
  assert.throws(()=>newWorkspace(store,dir,fixture),/journal changed/);
});

test('resuming a session reads one current snapshot, enforces scope and cannot create a session or reveal a withdrawn draft',async t=>{
  const dir=mkdtempSync('/tmp/rig-resume-'),store=newRegistry(join(dir,'registry.sqlite'));
  const dispatch=newWorkspace(store,dir);
  t.after(()=>{dispatch.close();store.close();rmSync(dir,{recursive:true,force:true})});
  const invoke=(operation:string,input:Data={},projectId?:string)=>dispatch({version:2,operation,input,projectId,requestId:randomUUID()});
  const {contextId}=await invoke('project.list');
  const {projectId,items:[{workItemId,taskId},other]}=await invoke('lab.seed',{contextId,route:'direct'});
  const call=(op:string,input:Data={})=>invoke(op,{contextId,...input},projectId);
  const {sessionId}=await call('session.open',{workItemId,taskId});
  const scope={workItemId,taskId,sessionId};
  const checkpoint=await call('work.saveDraft',{...scope,expectedRevision:'0',baseRevision:'0',patch:{nextStep:'Pending'}});
  await call('lab.read',{...scope,case:'feature'});
  const {previewId,previewDigest}=await call('assistant.preview',{...scope,purpose:'design',expectedTaskRevision:'1'});
  const body=await call('document.create',{...scope,previewId,previewDigest,expectedRevision:'0'});
  await call('flow.saveDraft',{...scope,kind:'retry',draftId:randomUUID(),expectedRevision:'0',
    expectedTaskRevision:'1',payload:{delay:2,mode:'fixed',alternative:'Requires evidence'}});
  const counts=()=>store.db.prepare('SELECT (SELECT count(*) FROM sessions) sessions,(SELECT count(*) FROM local_receipts) receipts').get();
  const before=counts();
  const snap=await call('session.resume',scope);
  assert.equal(snap.sessionId,sessionId);
  assert.equal(snap.checkpoint.drafts[0].draftId,checkpoint.draftId);
  assert.equal(snap.flows.drafts[0].payload.alternative,'Requires evidence');
  assert.equal(snap.listing.documents[0].documentId,body.documentId);
  await assert.rejects(call('session.resume',{...scope,taskId:other.taskId,workItemId:other.workItemId}),{status:404});
  await assert.rejects(call('session.resume',{workItemId,taskId}),{status:400});
  store.db.prepare('UPDATE sessions SET principal_id=? WHERE session_id=?').run(randomUUID(),sessionId);
  await assert.rejects(call('session.resume',scope),{status:404});
  assert.deepEqual(counts(),before);
  const {sessionId:replacement}=await call('session.open',{workItemId,taskId});
  const next={...scope,sessionId:replacement};
  assert.deepEqual((await call('session.resume',next)).flows.drafts,[]);
  assert.equal((await call('work.list')).items[0].draftCount,0);
  await call('lab.access',{enabled:false,expectedRevision:'1'});
  const revoked=await call('session.resume',next);
  assert.deepEqual(revoked.listing.documents,[]);
  assert.deepEqual(revoked.checkpoint.drafts,[]);
});
