import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {backup,DatabaseSync} from 'node:sqlite';
import {chmodSync,existsSync,linkSync,lstatSync,mkdtempSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {newRegistry} from '../src/registry.ts';
import {continuity,inspectStore} from '../src/storage.ts';
import {newWorkspace} from '../src/rpc.ts';
import {decode,type Data} from '../src/contracts.ts';
import {upgrade,workspaceSchemaVersion} from '../src/workspace.ts';

test('fresh startup tolerates interruption during registry creation and witness publication',async t=>{
  for(const boundary of ['tables','seal','publish','published']){
    const dir=mkdtempSync('/tmp/rig-first-'),file=join(dir,'registry.sqlite'),path=join(dir,'continuity.sqlite');
    t.after(()=>rmSync(dir,{force:true,recursive:true}));
    const stopped=spawnSync(process.execPath,['--input-type=module','-e',`
      import fs from 'node:fs';
      import {syncBuiltinESMExports} from 'node:module';
      import {DatabaseSync} from 'node:sqlite';
      import {newRegistry} from './src/registry.ts';
      import {continuity} from './src/storage.ts';
      import {upgrade} from './src/workspace.ts';
      const [,dir,boundary]=process.argv;
      process.umask(0o077);
      const halt=()=>process.exit(71);
      const run=DatabaseSync.prototype.exec;
      DatabaseSync.prototype.exec=function(sql){
        const split=sql.indexOf('CREATE TABLE IF NOT EXISTS sync_meta');
        if(boundary==='tables'&&split>=0){run.call(this,sql.slice(0,split));halt()}
        run.call(this,sql);
        if(boundary==='seal'&&sql.includes('CREATE TABLE seal('))halt();
      };
      const publish=fs.linkSync;
      fs.linkSync=(from,to)=>{
        if(to===dir+'/continuity.sqlite'&&boundary==='publish')halt();
        publish(from,to);
        if(to===dir+'/continuity.sqlite'&&boundary==='published')halt();
      };
      syncBuiltinESMExports();
      const db=newRegistry(dir+'/registry.sqlite','fixture').db;
      upgrade(db);
      continuity(db,dir);
    `,dir,boundary],{encoding:'utf8',timeout:10000});
    assert.equal(stopped.status,71,boundary+' '+stopped.stderr);
    assert.equal(existsSync(path),boundary==='published');
    await inspectStore(file,{binding:'fixture'});
    if(boundary==='published')assert.equal(lstatSync(path).nlink,2,'preflight is read-only');
    const reopened=newRegistry(file,'fixture');
    try{
      upgrade(reopened.db);
      continuity(reopened.db,dir).close();
      assert.equal(reopened.db.prepare("SELECT value FROM sync_meta WHERE key='binding'").get()?.value,'fixture');
      assert.equal(lstatSync(path).nlink,1);
      assert.equal(lstatSync(path).mode&0o777,0o600);
    }finally{reopened.close()}
    await inspectStore(file,{binding:'fixture'});
  }
});

test('bootstrap refuses unrelated aliases, altered seals and an existing receipt without unlinking evidence',async t=>{
  const dir=mkdtempSync('/tmp/rig-seal-'),file=join(dir,'registry.sqlite'),path=join(dir,'continuity.sqlite');
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  const store=newRegistry(file);
  try{
    upgrade(store.db);
    continuity(store.db,dir).close();
    for(const suffix of ['','-wal','-shm'])if(existsSync(file+suffix))chmodSync(file+suffix,0o600);
    const alias=path+'.bootstrap-'+randomUUID(),other=join(dir,'other');
    const denied=async (link:string)=>{
      await assert.rejects(inspectStore(file,{}));
      assert.throws(()=>continuity(store.db,dir));
      assert.ok(existsSync(link));
      assert.equal(lstatSync(link).ino,lstatSync(path).ino);
    };
    linkSync(path,other);await denied(other);
    linkSync(path,alias);await denied(alias);
    unlinkSync(other);
    writeFileSync(alias+'-journal','',{mode:0o600});
    await denied(alias);unlinkSync(alias+'-journal');
    const journal=new DatabaseSync(path);
    try{
      const {stamp,binding}=journal.prepare('SELECT * FROM seal').get()!;
      for(const field of ['stamp','binding']){
        journal.exec("UPDATE seal SET "+field+"='changed'");
        await denied(alias);
        journal.prepare('UPDATE seal SET stamp=?,binding=?').run(stamp,binding);
      }
    }finally{journal.close()}
    store.db.prepare('INSERT INTO local_receipts VALUES(?,?,?,?,?,?,?)').run(randomUUID(),randomUUID(),null,'fixture','fixture','{}',1);
    await denied(alias);
    unlinkSync(alias);unlinkSync(path);
    assert.throws(()=>continuity(store.db,dir));
    assert.equal(existsSync(path),false);
  }finally{store.close()}
});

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
