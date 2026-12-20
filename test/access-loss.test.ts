import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {channel} from 'node:diagnostics_channel';
import {copyFileSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync} from 'node:fs';
import type {IncomingMessage} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {backup,DatabaseSync} from 'node:sqlite';
import {test,type TestContext} from 'node:test';
import {fileURLToPath} from 'node:url';
import type {Data} from '../src/contracts.ts';
import {newRegistry} from '../src/registry.ts';
import {newWorkspace} from '../src/rpc.ts';
import {continuity,rotateRestoredStore} from '../src/storage.ts';
import {openTeamDevice} from '../src/teams/device.ts';

const forbidden=/RESTRICTED_SENTINEL|MANAGED_ALIAS_SENTINEL|INC-9|Rae Kumar|payments/;
const personal='PROFILE_A_LOCAL_CHECKPOINT';
const hidden={code:'NOT_AVAILABLE'};
function scratch(t:TestContext){
  const home=mkdtempSync(join(realpathSync(tmpdir()),'rig-loss-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  return home;
}
function scan(home:string,pattern=forbidden){
  // Include SQLite data, index pages, journals, WAL and backups. These markers
  // are ASCII. The scan supplements checks on logical views and decoded rows.
  for(const entry of readdirSync(home,{withFileTypes:true})){
    const path=join(home,entry.name);
    if(entry.isDirectory())scan(path,pattern);
    else if(entry.isFile())assert.ok(!pattern.test(readFileSync(path).toString('latin1')),entry.name);
  }
}
async function profile(root:string){
  const dir=mkdtempSync(join(root,'profile-'));
  const registry=newRegistry(join(dir,'registry.sqlite')),db=registry.db;
  const dispatch=newWorkspace(registry,dir),seal=continuity(db,dir);
  const owner=await dispatch({version:2,requestId:randomUUID(),operation:'project.list',input:{}});
  const {contextId}=owner;
  const {projectId,items}=await dispatch({version:2,requestId:randomUUID(),operation:'lab.seed',input:{contextId,route:'direct'}});
  seal.advance();
  async function call(operation:string,input:Data={},project=projectId){
    const data=await dispatch({version:2,requestId:randomUUID(),operation,projectId:project,input:{contextId,...input}});
    seal.advance();
    return data;
  }
  const {taskId,workItemId}=items[0];
  const {sessionId}=await call('session.open',{taskId,workItemId});
  return {db,dir,call,owner,projectId,scope:{taskId,workItemId,sessionId},
    close(){seal.close();dispatch.close();registry.close()}};
}

// Interrupt actual paginated discovery after page one, before page two can
// reply. The test observes the request path only, never headers or bodies.
async function interrupt(call:Awaited<ReturnType<typeof profile>>['call'],revision:number,regrant:boolean){
  const requests=channel('http.server.request.start');
  let pages=0,change:Promise<Data>|undefined;
  const listener=(message:unknown)=>{
    const {request}=message as {request:IncomingMessage};
    if(request.url!=='/direct'||++pages!==2)return;
    change=call('lab.access',{expectedRevision:String(revision),enabled:false});
    if(regrant)change=change.then(()=>call('lab.access',{expectedRevision:String(revision+1),enabled:true}));
  };
  requests.subscribe(listener);
  try{
    await assert.rejects(call('catalog.discover'),{code:regrant?'STALE_REVISION':'ACCESS_DENIED'});
    assert.ok(pages>=2&&change);
    assert.equal((await change).enabled,regrant);
  }finally{requests.unsubscribe(listener)}
}

test('V10 · revoke during discovery and refuse stale results after regrant, profile switch and restore',async t=>{
  const home=scratch(t);
  const a=await profile(home),b=await profile(home);
  try{
    assert.notEqual(a.owner.profileId,b.owner.profileId);
    const {call,scope,db}=a;
    const search=await call('knowledge.search',{query:'RESTRICTED_SENTINEL'});
    assert.deepEqual(search.hits,[]);
    assert.doesNotMatch(JSON.stringify(search),forbidden);
    const report=await call('lab.read',{...scope,case:'feature'});
    const evidenceId=report.observations[0].evidenceId;
    assert.equal((await call('evidence.read',{evidenceId})).current,true);
    const vote={capability:'tracker.read',helpful:true};
    const {catalogVersion}=await call('catalog.rank');
    await call('catalog.feedback',{...vote,catalogVersion});
    const ranked=await call('catalog.rank');
    assert.ok(ranked.items.some((i:Data)=>i.helpful===true));
    const checkpoint=await call('work.saveDraft',{...scope,expectedRevision:'0',baseRevision:'0',patch:{nextStep:personal}});
    const {documentId}=await call('document.create',{...scope,title:'Local paper',expectedRevision:'0'});
    const before=await call('assistant.brief');
    const {draftId}=await call('document.saveDraft',{...scope,documentId,expectedRevision:'0',baseRevision:'1',
      title:'Local draft with a source',blocks:[],evidenceIds:[evidenceId]});
    const draft={...scope,documentId,draftId};
    assert.equal((await call('document.getDraft',draft)).draftId,draftId);
    assert.equal((await call('assistant.brief')).items[0].reason,'Document draft');
    const {previewId,previewDigest}=await call('assistant.preview',{...scope,expectedTaskRevision:'1',purpose:'design'});
    const create={...scope,previewId,previewDigest,expectedRevision:'0'};
    await assert.rejects(b.call('work.get',{...scope,contextId:a.owner.contextId}),{code:'INVALID_CONTEXT'});
    await assert.rejects(b.call('work.get',scope,a.projectId),hidden);
    await assert.rejects(b.call('document.getDraft',{...b.scope,documentId,draftId}),hidden);
    await assert.rejects(b.call('document.create',{...create,...b.scope}),{code:'STALE_REVISION'});
    assert.deepEqual((await b.call('work.get',b.scope)).drafts,[]);
    assert.deepEqual((await b.call('catalog.rank')).items,[]);
    const old=join(home,'before.sqlite');
    await backup(db,old);
    await interrupt(call,1,false);
    await assert.rejects(call('catalog.rank'),{code:'ACCESS_DENIED'});
    await assert.rejects(call('knowledge.search',{query:'DEV-284'}),{code:'ACCESS_DENIED'});
    await assert.rejects(call('document.create',create),{code:'ACCESS_DENIED'});
    await assert.rejects(call('document.getDraft',draft),hidden);
    assert.deepEqual(await call('assistant.brief'),before);
    for(const table of ['lab_catalog','lab_evidence','lab_reports']){
      assert.equal(db.prepare('SELECT count(*) n FROM '+table).get()?.n,0);
    }
    await call('lab.access',{expectedRevision:'2',enabled:true});
    await interrupt(call,3,true);
    assert.deepEqual((await call('catalog.rank')).items,[]);
    await call('lab.read',{...scope,case:'feature'});
    const renewed=await call('catalog.rank');
    assert.notEqual(renewed.catalogVersion,ranked.catalogVersion);
    await assert.rejects(call('catalog.feedback',{...vote,catalogVersion:ranked.catalogVersion}),{code:'STALE_REVISION'});
    assert.ok(renewed.items.length&&renewed.items.every((i:Data)=>i.helpful===null));
    await assert.rejects(call('document.create',create),{code:'STALE_REVISION'});
    await assert.rejects(call('document.getDraft',draft),hidden);
    assert.deepEqual((await call('document.get',{...scope,documentId})).drafts,[]);
    assert.deepEqual(await call('assistant.brief'),before);
    assert.doesNotMatch(JSON.stringify(before),forbidden);
    assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM local_receipts').all()),/RESTRICTED_SENTINEL|PROFILE_A_LOCAL|Local draft/);
    const stale=new DatabaseSync(old);
    try{assert.throws(()=>continuity(stale,a.dir),/history is incomplete/)}finally{stale.close()}

    const restored=mkdtempSync(join(home,'restore-')),file=join(restored,'registry.sqlite');
    await backup(db,file);
    copyFileSync(join(a.dir,'continuity.sqlite'),join(restored,'continuity.sqlite'));
    const fresh=newRegistry(file);
    try{
      assert.notEqual(rotateRestoredStore(fresh.db,restored),a.owner.generation);
      const dispatch=newWorkspace(fresh,restored);
      try{
        const {contextId}=await dispatch({version:2,requestId:randomUUID(),operation:'project.list',input:{}});
        const read=(operation:string,input:Data)=>dispatch({version:2,requestId:randomUUID(),operation,projectId:a.projectId,input:{contextId,...input}});
        await assert.rejects(read('document.getDraft',draft),hidden);
        assert.deepEqual(await read('assistant.brief',{}),before);
        const [remaining]=(await read('work.get',scope)).drafts;
        assert.equal(remaining.draftId,checkpoint.draftId);
        assert.equal(remaining.body.nextStep,personal);
      }finally{dispatch.close()}
    }finally{fresh.close()}
    scan(b.dir,/PROFILE_A_LOCAL_CHECKPOINT|Local draft/);
    scan(home);
  }finally{a.close();b.close()}
});

test('V10 · managed alias preview expires in memory and restricted lab CLI emits no protected facts',async t=>{
  const home=scratch(t);
  const registry=newRegistry(join(home,'registry.sqlite'));
  const local=newWorkspace(registry,home);
  const owner=await local({version:2,requestId:randomUUID(),operation:'project.list',input:{}});
  local.close();
  let now=Date.now(),calls=0;
  const session={orgId:randomUUID(),deviceId:randomUUID(),principalId:randomUUID(),incarnation:randomUUID(),
    policyVersion:'1',visibilityVersion:'1'};
  const settings={path:join(home,'team.sqlite'),origin:'http://127.0.0.1:12345',
    localProfileId:owner.profileId,installationId:owner.deviceId,clock:()=>now,
    project:()=>({revision:'1',archived:false}),
    client:{async open(){return session},async call(){calls++;throw Error('Unexpected dispatch')}}};
  const managed=openTeamDevice(settings);
  try{
    const {contextId}=owner;
    const preview=await managed.preview({projectId:randomUUID(),expectedRevision:'1',contextId,offline:false,
      shareLabel:'MANAGED_ALIAS_SENTINEL'});
    assert.equal(preview.shareLabel,'MANAGED_ALIAS_SENTINEL');
    now+=60_001;
    await assert.rejects(managed.confirm(preview.previewId,contextId),/STALE_PREVIEW/);
    assert.equal(calls,0);
    assert.deepEqual(managed.historical(),[]);
    assert.deepEqual(managed.pending(),[]);
  }finally{managed.close()}
  try{
    assert.throws(()=>openTeamDevice({...settings,localProfileId:randomUUID()}),/PROFILE_MISMATCH/);
    assert.throws(()=>newWorkspace(registry,home),/team fixture configuration/);
    await backup(registry.db,join(home,'snapshot.sqlite'));
  }finally{registry.close()}
  const result=spawnSync(fileURLToPath(new URL('../rig',import.meta.url)),['lab','work','restricted','direct'],
    {env:{PATH:process.env.PATH,HOME:home,HARNESS_HOME:home},encoding:'utf8',timeout:10_000});
  assert.equal(result.status,0,result.stderr);
  assert.doesNotMatch(result.stdout+result.stderr,forbidden);
  const output=JSON.parse(result.stdout);
  assert.equal(output.answer,'insufficient_evidence');
  assert.deepEqual(output.observations,[]);
  scan(home);
});

