import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {backup,DatabaseSync} from 'node:sqlite';
import {projectContext} from '../src/context/index.ts';
import {grant, remember} from '../src/assistant.ts';
import type {Data} from '../src/contracts.ts';
import {newRegistry} from '../src/registry.ts';
import {newWorkspace} from '../src/rpc.ts';
import {continuity, inspectStore, rotateRestoredStore} from '../src/storage.ts';

const store = (dir: string) => join(dir, 'registry.sqlite');
const seal = (dir: string) => join(dir, 'continuity.sqlite');
const stale = {code: 'STALE_REVISION'}, hidden = {code: 'NOT_AVAILABLE'};

function privateArea(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'rig-restore-'));
  t.after(() => rmSync(base, {recursive: true, force: true}));
  return (name: string) => {
    const path = join(base, name);
    mkdirSync(path, {mode: 0o700});
    return path;
  };
}

async function session(registry: ReturnType<typeof newRegistry>, dir: string, witness: string) {
  const dispatch = newWorkspace(registry, dir);
  const history = continuity(registry.db, witness);
  const owner = await dispatch({version: 2, operation: 'project.list', requestId: randomUUID(), input: {}});
  async function call(projectId: string | undefined, operation: string, input: Data = {}, requestId: string = randomUUID()) {
    const result = await dispatch({version: 2, projectId, operation, requestId, input: {contextId: owner.contextId, ...input}});
    history.advance(); // Same acknowledgement boundary as the daemon.
    return result;
  }
  return {call, owner, close() { history.close(); dispatch.close(); registry.close(); }};
}

test('V11 · restore private work while fencing archived reviews, deletions, withdrawn sources and stale clients', async t => {
  const area = privateArea(t), source = area('source'), witness = area('independent');
  writeFileSync(store(source), '', {mode: 0o600, flag: 'wx'});
  const registry = newRegistry(store(source));
  const live = await session(registry, source, witness);
  const {call, owner} = live;
  const checkpoint = 'Synthetic acknowledged next step';
  const withdrawn = 'Synthetic withdrawn detail';
  const deleted = 'Synthetic pending comment';

  async function snapshot(name: string) {
    const dir = area(name);
    await backup(registry.db, store(dir), {rate: 1024});
    chmodSync(store(dir), 0o600);
    return dir;
  }
  async function seed(route: string) {
    const {projectId, items} = await call(undefined, 'lab.seed', {route});
    const {workItemId, taskId} = items[0];
    const {sessionId} = await call(projectId, 'session.open', {workItemId, taskId});
    const scope = {workItemId, taskId, sessionId};
    // Inject an already normalized fictional observation. No transport or service.
    const evidenceId = randomUUID();
    remember(registry.db, projectId, grant(registry.db, projectId), {
      feature: {revision: 3, budgetSeconds: 10},
      observations: [{id: 'DEV-284', route, evidenceId, revision: '3', value: {note: withdrawn}}]
    });
    const {previewId, previewDigest} = await call(projectId, 'assistant.preview',
      {...scope, purpose: 'design', expectedTaskRevision: '1'});
    return {projectId, scope, evidenceId, confirmation: {...scope, expectedRevision: '0', previewId, previewDigest}};
  }

  const remove = await seed('direct'), keep = await seed('current');
  const a = remove.projectId, b = keep.projectId;
  const {documentId} = await call(a, 'document.create', remove.confirmation);
  const doc = {...remove.scope, documentId};
  const body = await call(a, 'document.get', doc);
  const quote = 'Retry server errors twice with exponential backoff.';
  const blockId = body.blocks.find((row: Data) => row.text === quote).id;
  const {threadId} = await call(a, 'thread.create', {...doc, expectedRevision: '1', expectedThreadRevision: '0',
    anchor: {blockId, quote, from: 0, to: quote.length}, message: deleted});
  const discussion = {...doc, threadId, expectedRevision: '1', expectedThreadRevision: '1'};
  const {suggestionId} = await call(a, 'suggestion.prepare', discussion);
  const review = await call(a, 'suggestion.get', {...doc, threadId, suggestionId});
  assert.equal(review.state, 'pending');
  const decision = {...discussion, suggestionId, expectedSuggestionRevision: review.suggestionRevision,
    inspectionToken: review.inspectionToken, proposalDigest: review.proposalDigest, decision: 'accept'};

  const edit = {...keep.scope, expectedRevision: '0', baseRevision: '0', patch: {nextStep: checkpoint}};
  const savedId = randomUUID(), cancelledId = randomUUID();
  const saved = await call(b, 'work.saveDraft', edit, savedId);
  const fence = {originalRequestId: cancelledId, originalOperation: 'work.saveDraft',
    generation: owner.generation, deviceId: owner.deviceId};
  assert.equal((await call(b, 'request.fenceLocal', fence)).status, 'cancelled');
  const flowId = randomUUID();
  await call(b, 'flow.saveDraft', {...keep.scope, draftId: flowId, expectedRevision: '0', expectedTaskRevision: '1',
    kind: 'retry', payload: {delay: 2, mode: 'fixed', alternative: withdrawn}});
  assert.equal((await call(b, 'flow.get', {...keep.scope, draftId: flowId})).payload.alternative, withdrawn);
  const priorAccess = await snapshot('before-withdrawal');
  await call(b, 'lab.access', {enabled: false, expectedRevision: '1'});
  await call(a, 'project.archive', {authority: 'local', expectedRevision: '1'});
  await assert.rejects(call(a, 'suggestion.decide', decision), hidden);
  const preview = await call(a, 'project.deletePreview');
  assert.equal(preview.documents, 1);
  assert.equal(preview.tasks, 2);
  const deletion = {previewId: preview.previewId, previewDigest: preview.previewDigest};
  await assert.rejects(call(a, 'project.delete', {...deletion, previewDigest: 'changed'}), stale);
  const priorDeletion = await snapshot('before-deletion');
  const deletedId = randomUUID();
  assert.equal((await call(a, 'project.delete', deletion, deletedId)).deleted, true);
  const receipts = () => registry.db.prepare('SELECT rowid,* FROM local_receipts ORDER BY rowid').all();
  const acknowledged = receipts();
  for (const text of [checkpoint, withdrawn, deleted, review.inspectionToken, preview.previewId]) {
    assert.equal(JSON.stringify(acknowledged).includes(text), false);
  }
  const good = await snapshot('current');
  const outage = performance.now();
  live.close();

  // Only copy the surviving seal after the original writer has stopped. Each
  // candidate gets its own copy. A rejection cannot damage the next attempt.
  function clone(name: string) {
    const dir = area(name);
    copyFileSync(store(good), store(dir));
    return dir;
  }
  const missing = clone('gap'), divergent = clone('divergent'), orphan = clone('unwitnessed');
  const candidates = [priorAccess, priorDeletion, missing, divergent, orphan];
  for (const dir of candidates) {
    if (dir !== orphan) copyFileSync(seal(witness), seal(dir));
    await inspectStore(store(dir));
    const candidate = newRegistry(store(dir));
    try {
      const db = candidate.db;
      if (dir === missing || dir === divergent) {
        const statement = dir === missing ? 'DELETE FROM local_receipts' : "UPDATE local_receipts SET hash='different'";
        assert.equal(db.prepare(statement + ' WHERE request_id=?').run(cancelledId).changes, 1);
        assert.deepEqual(db.prepare('SELECT rowid,* FROM local_receipts ORDER BY rowid DESC LIMIT 1').get(), acknowledged.at(-1));
      }
      assert.throws(() => rotateRestoredStore(db, dir), dir === orphan ? /independent seal/ : /incomplete/);
      assert.equal(db.prepare('SELECT generation FROM store_identity').get()?.generation, owner.generation);
    } finally { candidate.close(); }
  }

  copyFileSync(seal(witness), seal(good));
  await inspectStore(store(good));
  const restored = newRegistry(store(good));
  const lock=join(good,'writer.sqlite');
  assert.equal(existsSync(lock),false);
  const exec=restored.db.exec.bind(restored.db);
  let observedLock=false;
  restored.db.exec=sql=>{
    if(sql.includes('BEGIN EXCLUSIVE')){
      assert.equal(statSync(lock).mode&0o777,0o600);
      const rival=new DatabaseSync(lock);
      try{assert.throws(()=>rival.exec('BEGIN EXCLUSIVE'),/locked|busy/i)}
      finally{rival.close()}
      observedLock=true;
    }
    exec(sql);
  };
  const generation = rotateRestoredStore(restored.db, good);
  restored.db.exec=exec;
  assert.ok(observedLock);
  const released=new DatabaseSync(lock);
  try{released.exec('BEGIN EXCLUSIVE; ROLLBACK')}finally{released.close()}
  assert.notEqual(generation, owner.generation);
  const recovered = await session(restored, good, good);
  t.after(() => recovered.close());
  assert.equal(recovered.owner.generation, generation);
  assert.notEqual(recovered.owner.contextId, owner.contextId);
  assert.deepEqual(recovered.owner.projects.map((p: Data) => p.id), [b]);
  const read = recovered.call;
  const work = await read(b, 'work.get', keep.scope);
  assert.equal(work.drafts.length, 1);
  assert.equal(work.drafts[0].body.nextStep, checkpoint);
  const elapsed = performance.now() - outage;
  const records = restored.db.prepare('SELECT rowid,* FROM local_receipts ORDER BY rowid').all();
  assert.deepEqual(records, acknowledged);
  assert.ok(elapsed < 15 * 60_000);
  t.diagnostic('Local outage through restored draft read ' + elapsed.toFixed(1) + ' ms including ' + candidates.length +
    ' refused copies. Lost ' + (acknowledged.length - records.length) + ' of ' + acknowledged.length +
    ' acknowledged receipts and fences. Retained 1 of 1 eligible drafts.');

  await assert.rejects(read(b, 'work.get', {...keep.scope, contextId: owner.contextId}), {code: 'INVALID_CONTEXT'});
  await assert.rejects(read(b, 'request.fenceLocal', fence), stale);
  await assert.rejects(read(b, 'document.create', keep.confirmation), stale);
  await assert.rejects(read(b, 'evidence.read', {evidenceId: keep.evidenceId}), {code: 'ACCESS_DENIED'});
  await assert.rejects(read(b, 'flow.get', {...keep.scope, draftId: flowId}), hidden);
  assert.deepEqual((await read(b, 'flow.list', keep.scope)).drafts, []);
  await assert.rejects(read(a, 'suggestion.decide', decision), hidden);
  await assert.rejects(read(a, 'project.delete', deletion, deletedId), hidden);
  assert.equal((await read(a, 'request.status', {originalRequestId: deletedId})).receipt.deleted, true);
  assert.equal((await read(b, 'request.status', {originalRequestId: cancelledId})).status, 'cancelled');
  await assert.rejects(read(b, 'work.saveDraft', edit, cancelledId), {code: 'REQUEST_CONFLICT'});
  const duplicate = await read(b, 'work.saveDraft', edit, savedId);
  assert.equal(duplicate.recovered, true);
  assert.equal(duplicate.draftId, saved.draftId);
  assert.equal((await read(b, 'work.get', keep.scope)).drafts.length, 1);
  for (const table of ['documents', 'document_revisions', 'document_threads', 'document_suggestions',
    'document_messages', 'tasks', 'sessions', 'lab_projects', 'lab_reports', 'lab_evidence']) {
    assert.equal(restored.db.prepare('SELECT count(*) n FROM ' + table + ' WHERE project_id=?').get(a)?.n, 0, table);
  }
  assert.equal(restored.db.prepare('SELECT payload FROM flow_draft WHERE draft_id=?').get(flowId)?.payload, null);
  assert.equal(restored.db.prepare('SELECT count(*) n FROM local_receipts').get()?.n, acknowledged.length);
});

test('loss of the working profile needs a surviving independent seal and a matching offline copy',async t=>{
  const area=privateArea(t),source=area('lost'),witness=area('survivor'),candidate=area('candidate'),empty=area('empty');
  writeFileSync(store(source),'',{mode:0o600,flag:'wx'});
  const registry=newRegistry(store(source));
  const live=await session(registry,source,witness);
  const {projectId,items}=await live.call(undefined,'lab.seed',{route:'direct'});
  const {workItemId,taskId}=items[0];
  const {sessionId}=await live.call(projectId,'session.open',{workItemId,taskId});
  const scope={workItemId,taskId,sessionId};
  const requestId=randomUUID(),edit={...scope,expectedRevision:'0',baseRevision:'0',patch:{objective:'Preserve private state'}};
  const before=await live.call(projectId,'work.saveDraft',edit,requestId);
  live.close();
  copyFileSync(store(source),store(candidate));
  // This directory belongs exclusively to the synthetic test. The separate
  // copy and independent receipt witness are all that survive the loss.
  rmSync(source,{recursive:true,force:true});
  const outage=performance.now();
  await inspectStore(store(candidate));
  const next=newRegistry(store(candidate));
  assert.throws(()=>rotateRestoredStore(next.db,empty),/independent seal/);
  copyFileSync(seal(witness),seal(candidate));
  const generation=rotateRestoredStore(next.db,candidate);
  assert.notEqual(generation,live.owner.generation);
  const restored=await session(next,candidate,candidate);
  t.after(()=>restored.close());
  assert.equal(restored.owner.projects[0].available,false);
  assert.throws(()=>next.evidenceTarget(projectId,'read_git_revision'),{status:403});
  const view=await restored.call(projectId,'work.get',scope);
  assert.equal(view.drafts[0].body.objective,'Preserve private state');
  assert.equal(view.drafts.length,1);
  const receipt=await restored.call(projectId,'work.saveDraft',edit,requestId);
  assert.equal(receipt.recovered,true);assert.equal(receipt.draftId,before.draftId);
  t.diagnostic('Synthetic profile loss to draft and receipt read '+(performance.now()-outage).toFixed(1)+' ms, no original checkout or active grants.');
});

test('rotation keeps private source bytes but cannot restore learning consent, observations or a briefing schedule',async t=>{
  const area=privateArea(t),source=area('source'),witness=area('witness'),candidate=area('restored');
  writeFileSync(store(source),'',{mode:0o600,flag:'wx'});
  const root=area('checkout');
  const registry=newRegistry(store(source)),project=registry.add(root,'Pine').id;
  const live=await session(registry,source,witness);
  const call=(op:string,body:Data={})=>live.call(project,op,body);
  const {workItemId}=await call('work.create',{title:'Archive export',reference:'EXP-203',kind:'feature'});
  const {taskId}=await call('task.create',{workItemId,objective:'Stream the archive',target:'checkout',expectedRevision:'1'});
  const {sessionId}=await call('session.open',{workItemId,taskId});
  const scope={workItemId,taskId,sessionId};
  const {fileId}=await call('file.import',{...scope,name:'lib/export.ts',kind:'source',text:'// v1'});
  const file={...scope,fileId};
  const {baseDigest}=await call('file.open',file);
  const text='// private change\r\n// preserved e\u0301';
  await call('file.saveDraft',{...file,baseDigest,expectedRevision:'0',expectedTaskRevision:'1',text});
  const schedule={hour:9,quietStart:20,quietEnd:7,onCall:true};
  const settings=await call('preference.configure',{learning:true,patternLearning:true,nextStepLearning:true,schedule,expectedRevision:'0'});
  await call('guide.template.save',{...scope,expectedTaskRevision:'1',name:'Find errors',
    steps:[{target:'attached.logs',parameter:'service',service:'media',level:'error',expectedOutcome:'logs.matches.v1'}]});
  assert.equal(registry.db.prepare('SELECT count(*) n FROM private_step_events').get()?.n,1);
  assert.equal(registry.db.prepare('SELECT count(*) n FROM private_patterns').get()?.n,1);
  await call('preference.observe',{...scope,style:'compact',expectedRevision:settings.revision,expectedTaskRevision:'1'});
  assert.equal(registry.db.prepare('SELECT count(*) n FROM private_choices').get()?.n,1);
  // This is an offline candidate. No poller or external destination is started.
  const actor=String(registry.db.prepare('SELECT principal_id FROM store_identity').get()!.principal_id);
  const bind=async(name:string,kind:string)=>{
    const {previewId}=await call('context.preview',{kind,name});
    const {generation,source}=await call('context.apply',{previewId});
    return {sourceId:source.id,version:source.version,generation};
  };
  const evidence=(id:string)=>String(registry.db.prepare('SELECT evidence_id FROM adaptive_map_files WHERE project_id=? AND source_id=?')
    .get(project,id)?.evidence_id);
  const manual=await bind('Checklist','folder');
  await call('context.refresh',{...manual,revision:'saved',files:[{path:'check.md',text:'Manual checklist'}]});
  const saved=evidence(manual.sourceId);
  assert.equal(projectContext(registry.db,project,actor).read(saved)?.text,'Manual checklist');
  let grant:string|undefined;
  if(live.owner.capabilities.includes('folder.v1')){
    mkdirSync(join(root,'.git','refs','heads'),{recursive:true});
    writeFileSync(join(root,'.git','HEAD'),'ref: refs/heads/main\n');
    writeFileSync(join(root,'.git','refs','heads','main'),'1'.repeat(40)+'\n');
    writeFileSync(join(root,'main.ts'),'export const live = 1;');
    const track=await bind('Live','repo');
    const {previewId,files}=await call('context.scanPreview',track);
    await call('context.scanApply',{previewId,files,track:true});
    grant=evidence(track.sourceId);
    assert.equal(projectContext(registry.db,project,actor).read(grant)?.text,'export const live = 1;');
  }
  const now=Date.now(),holder=randomUUID();
  registry.db.prepare("INSERT INTO private_monitoring_lease VALUES (1,?,?,?,'{}',?,?,?,10,0,0,?)")
    .run(holder,project,'offline-candidate',now,0,now+60000,now+5000);
  live.close();
  copyFileSync(store(source),store(candidate));
  copyFileSync(seal(witness),seal(candidate));
  const next=newRegistry(store(candidate));
  const before=next.db.prepare('SELECT generation FROM store_identity').get();
  assert.throws(()=>rotateRestoredStore(next.db,witness));
  assert.deepEqual(next.db.prepare('SELECT generation FROM store_identity').get(),before);
  rotateRestoredStore(next.db,candidate);
  const last=next.db.prepare('SELECT rowid,operation,hash FROM local_receipts ORDER BY rowid DESC LIMIT 1').get()!;
  assert.equal(last.operation,'monitoring.revoked');
  assert.equal(last.hash,holder);
  const journal=new DatabaseSync(seal(candidate),{readOnly:true});
  try{assert.equal(journal.prepare('SELECT high FROM seal').get()?.high,last.rowid)}finally{journal.close()}
  for(const table of ['private_monitoring_lease','adaptive_map_tracking','private_pattern_reviews'])
    assert.equal(next.db.prepare('SELECT count(*) n FROM '+table).get()?.n,0);
  if(grant)assert.equal(projectContext(next.db,project,actor).read(grant),null);
  assert.equal(projectContext(next.db,project,actor).read(saved)?.text,'Manual checklist');
  const restored=await session(next,candidate,candidate);
  t.after(()=>restored.close());
  assert.equal((await restored.call(project,'file.open',file)).text,text);
  const prefs=await restored.call(project,'preference.list');
  assert.equal(prefs.learning,false);
  assert.equal(prefs.schedule,null);
  assert.ok(!prefs.patternLearning);
  assert.ok(!prefs.nextStepLearning);
  for(const table of ['private_step_events','private_step_hidden','private_step_consent'])
    assert.equal(next.db.prepare('SELECT count(*) n FROM '+table).get()?.n,0);
  assert.equal(next.db.prepare('SELECT count(*) n FROM private_patterns').get()?.n,0);
  assert.equal(next.db.prepare('SELECT count(*) n FROM pattern_consent').get()?.n,0);
  assert.equal(next.db.prepare('SELECT count(*) n FROM private_choices').get()?.n,0);
});
