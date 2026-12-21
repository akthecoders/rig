import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {backup,DatabaseSync} from 'node:sqlite';
import {chmodSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {newRegistry} from '../src/registry.ts';
import {continuity,inspectStore} from '../src/storage.ts';
import {newWorkspace} from '../src/rpc.ts';
import {decode,type Data} from '../src/contracts.ts';
import {upgrade,workspaceSchemaVersion} from '../src/workspace.ts';

test('legacy text and archived flags survive each migration interruption, queued private labels stay quarantined',async t=>{
  const dir=mkdtempSync('/tmp/rig-import-');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'private.sqlite');
  const initial=newRegistry(file,'fixture');
  const p=initial.add(dir,'Private name');
  initial.resume(p.id,1,{next:'retained',verified:'unchecked'});
  initial.db.prepare("INSERT INTO sync_outbox(id,project_id,kind,name) VALUES(?,?,'project.registered','Private name')").run(randomUUID(),p.id);
  initial.db.prepare("INSERT INTO projects(id,name,root,archived) VALUES(?, 'Old', 'unavailable',1)").run(randomUUID());
  initial.close();chmodSync(file,0o600);
  // The worker is only a short-lived copy of the database migration code.
  for(let boundary=1;boundary<=workspaceSchemaVersion;boundary++){
    const run=spawnSync(process.execPath,['--input-type=module','-e',`
      import {newRegistry} from './src/registry.ts';
      import {upgrade} from './src/workspace.ts';
      const {db}=newRegistry(process.argv[1],'fixture');
      const run=db.exec.bind(db);
      db.exec=(sql)=>{
        if(sql==='COMMIT')process.kill(process.pid,'SIGKILL');
        run(sql);
      };
      upgrade(db);
    `,file],{encoding:'utf8',timeout:5000});
    assert.equal(run.signal,'SIGKILL',run.stderr);
    const copy=newRegistry(file,'fixture');
    assert.equal(copy.db.prepare('SELECT COUNT(*) n FROM schema_migrations').get()?.n,boundary-1);
    // Commit just this boundary. The next simulated interruption starts with a durable prefix.
    const exec=copy.db.exec.bind(copy.db);
    let done=false;
    copy.db.exec=(sql:string)=>{
      if(done&&sql==='BEGIN IMMEDIATE')throw Error('stop after commit');
      exec(sql);
      if(sql==='COMMIT')done=true;
    };
    try{upgrade(copy.db)}catch(e){assert.match(String(e),/stop after commit/)}
    copy.close();
  }
  const active=newRegistry(file,'fixture');
  try{
    upgrade(active.db);upgrade(active.db);
    const checkpoints=active.db.prepare('SELECT * FROM checkpoints').all();
    assert.equal(checkpoints.length,2);
    const body=JSON.parse(String(checkpoints.find(r=>r.project_id===p.id)!.body));
    assert.equal(body.nextStep,'retained');assert.equal(body.legacyVerifiedNote,'unchecked');assert.equal(body.unresolved,'');
    assert.equal(active.list('').projects.length,1);assert.equal(active.pending(10).length,0);
    active.share(p.id,2,'Public');
    assert.deepEqual(active.pending(10).map(r=>r.name),['Public']);
    const older=new DatabaseSync(file);
    try{assert.throws(()=>older.exec("UPDATE projects SET name='overwritten'"),/rig_writer/)}finally{older.close()}
    active.db.prepare("UPDATE schema_migrations SET checksum='invalid' WHERE version=2").run();
    assert.throws(()=>upgrade(active.db),/Unrecognized/);
  }finally{active.close()}
});

test('checked WAL backup, scoped deletion, receipt continuity and unrecognized store refusal',async t=>{
  const dir=mkdtempSync('/tmp/rig-snapshot-');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'registry.sqlite'),other=join(dir,'older.sqlite');
  const registry=newRegistry(file);
  const p=registry.add(dir,'Before');
  registry.resume(p.id,1,{next:'Preserve private work'});
  for(const suffix of ['','-wal','-shm'])chmodSync(file+suffix,0o600);
  // The backup path is in the profile, independent from the process launch directory.
  await inspectStore(file);
  const copy=new DatabaseSync(join(dir,'before-v2.sqlite'),{readOnly:true});
  assert.equal(copy.prepare('SELECT next FROM projects').get()?.next,'Preserve private work');copy.close();
  const dispatch=newWorkspace(registry,dir),seal=continuity(registry.db,dir);
  const {contextId}=await dispatch({version:2,operation:'project.list',input:{},requestId:randomUUID()});
  const call=(operation:string,input:Data={})=>dispatch({version:2,operation,input:{contextId,...input},requestId:randomUUID(),projectId:p.id});
  try{
    const [{workItemId,taskId}]=(await call('work.list')).items;
    const {sessionId}=await call('session.open',{workItemId,taskId});
    const ctx={workItemId,taskId,sessionId};
    const doc=await call('document.create',{...ctx,title:'Private',expectedRevision:'0'});
    seal.advance();await backup(registry.db,other);
    await call('project.archive',{expectedRevision:'2',authority:'local'});
    await assert.rejects(call('document.get',{...ctx,documentId:doc.documentId}),{status:404});
    const {previewId,previewDigest}=await call('project.deletePreview');
    await assert.rejects(call('project.delete',{previewId,previewDigest:'other'}),{status:409});
    await call('project.delete',{previewId,previewDigest});seal.advance();
    for(const table of ['documents','checkpoints','sessions','tasks','work_items','projects']){
      assert.equal(registry.db.prepare('SELECT count(*) n FROM '+table).get()?.n,0);
    }
    assert.doesNotMatch(JSON.stringify(registry.db.prepare('SELECT * FROM local_receipts').all()),/Private|Preserve/);
  }finally{seal.close();dispatch.close();registry.close()}
  const restored=new DatabaseSync(other);
  assert.throws(()=>continuity(restored,dir),/incomplete/);restored.close();
  const invalid=join(dir,'invalid.sqlite'),db=new DatabaseSync(invalid);
  db.exec('CREATE TABLE projects(id TEXT)');db.close();chmodSync(invalid,0o600);
  await assert.rejects(inspectStore(invalid),/layout/);
});

test('ambiguous JSON is rejected before dispatch',()=>{
  for(const input of ['{"a":1,"\\u0061":2}','{"a": {"__proto__":0}}','{"x":"\\uD800"}','{"x":1.5}','{"x":1e309}'])
    assert.throws(()=>decode(input));
  assert.equal(decode('{"x":"café 😀"}').x,'café 😀');
});

test('startup rejects missing, changed and unexpected schema objects and ambiguous identities without repairing the evidence',async t=>{
  const dir=mkdtempSync('/tmp/rig-objects-');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for(const [index,change] of [
    'DROP TRIGGER monitoring_lease_revoked',
    'DROP TABLE private_step_hidden',
    'CREATE TRIGGER extra_trigger BEFORE INSERT ON tasks BEGIN SELECT 1; END',
    "INSERT INTO store_identity SELECT '00000000-0000-4000-8000-000000000000',device_id,principal_id,generation FROM store_identity",
    'DROP TRIGGER receipt_resolution_v1; CREATE TRIGGER receipt_resolution_v1 BEFORE INSERT ON local_receipts BEGIN SELECT 1; END'
  ].entries()){
    const file=join(dir,'candidate-'+index+'.sqlite'),store=newRegistry(file);
    upgrade(store.db);
    store.db.exec(change);
    const read=(db:DatabaseSync)=>db.prepare('SELECT type,name,sql FROM sqlite_schema ORDER BY type,name').all();
    const changed=read(store.db);
    store.close();chmodSync(file,0o600);
    await assert.rejects(inspectStore(file),{code:'SCHEMA'});
    const db=new DatabaseSync(file,{readOnly:true});
    try{assert.deepEqual(read(db),changed)}finally{db.close()}
  }
});
