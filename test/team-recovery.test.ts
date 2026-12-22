import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {authorizeSource, bytesDigest, fixtureIdentity, type Data, type Identity} from '../server/team-access.ts';
import {FixtureLedger} from '../server/ledger.ts';
import {fresh, versions, type State, type Store} from '../server/team-state.ts';
import {teamFixture} from '../server/teams.ts';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {recoverColdRehearsal, recoverySnapshotAge, serviceRehearsal} from '../server/team-recovery.ts';

test('restore checks the exact loss window, stale writer position and devices that expired during outage',t=>{
  let now=Date.UTC(2026,11,20);
  const clock=()=>now,org=randomUUID();
  assert.equal(recoverySnapshotAge(now,now+300_000,300_000),300_000);
  assert.equal(recoverySnapshotAge(now,now,0),0);
  for(const [at,end,max] of [[now,now+11,10],[now+1,now,300_000],[now,now,300_001],
    [now+.5,now+1,10],[now,now+.5,10],[now,now,1.5],[-1,1,10]]){
    assert.throws(()=>recoverySnapshotAge(at,end,max),/INVALID_SNAPSHOT/);
  }
  const actors:Identity[]=[1_000,10_000].map(ttl=>({orgId:org,principalId:randomUUID(),deviceId:randomUUID(),
    credentialVersion:'1',visibilityVersion:'1',policyVersion:'1',active:true,expiresAt:now+ttl,roles:{}}));
  const ledger=new FixtureLedger(':memory:',clock);
  t.after(()=>ledger.close());
  const witness=serviceRehearsal(org,ledger,clock),state=fresh(org,ledger.epoch(org));
  witness.acknowledge(state,actors);
  const copy=witness.snapshot(state);
  assert.throws(()=>witness.snapshot({...state,visibility:'999'}),/STALE_RECOVERY_WITNESS/);
  const history=witness.stop();
  now+=1_000;
  const restored=witness.recover(copy,history);
  assert.deepEqual(restored.actors.map(a=>[a.active,a.credentialVersion,a.visibilityVersion]),
    [[false,'2','2'],[true,'2','2']]);
  assert.equal(actors[0].active,true);
  now-=250;
  const stale=restored.actors.map(a=>({...a,active:true}));
  assert.throws(()=>ledger.bindOrganizations(stale)(org,restored.state),/RECOVERY_REQUIRED/);
  assert.equal(ledger.bindOrganizations(restored.actors)(org,restored.state),restored.state.incarnation);
});

test('startup retains disabled and expired devices without accepting invalid withdrawal records',()=>{
  const now=Date.UTC(2026,11,20),project=randomUUID();
  const actor={orgId:randomUUID(),principalId:randomUUID(),deviceId:randomUUID(),
    credentialVersion:'1',visibilityVersion:'1',policyVersion:'1',
    active:true,expiresAt:now+1000,roles:{[project]:['view']}};
  assert.deepEqual(fixtureIdentity(actor,now),actor);
  const disabled={...actor,active:false};
  assert.deepEqual(fixtureIdentity(disabled,now),disabled);
  assert.deepEqual(fixtureIdentity(actor,actor.expiresAt),disabled);
  assert.equal(actor.active,true);
  for(const bad of [{active:'false'},{active:null},{expiresAt:-1},{roles:{[project]:['publish']}},
    {grants:[{}]},{teams:[{id:randomUUID(),active:false,roles:{[project]:['owner']}}]}]){
    assert.throws(()=>fixtureIdentity({...disabled,...bad},now));
  }
});

test('five-minute service restore fences the old writer and reconciles a lost reply and an interrupted send', async t => {
  let now = Date.UTC(2026, 11, 20), interrupt = false;
  const clock = () => now;
  const org = randomUUID(), project = randomUUID(), retired = randomUUID();
  const actor = ():Identity => ({
    orgId:org, principalId:randomUUID(), deviceId:randomUUID(), credentialVersion:'1',
    visibilityVersion:'1', policyVersion:'1', active:true, expiresAt:now + 3_600_000,
    roles:{[project]:['view']}
  });
  const author = actor(), reviewer = actor(), resolver = actor(), withdrawn = actor();
  author.canCreateProject = true;
  author.roles![project].push('admin', 'prepare', 'dispatch');
  const grant = {id:randomUUID(), revision:'1', projectId:project, active:true, upstream:true,
    source:'ledger', resource:'fixture-ledger', operation:'fixture.record', purpose:'synthetic-review',
    destination:'fixture-ledger', expiresAt:author.expiresAt};
  author.grants = [grant];
  reviewer.roles![project].push('review');
  resolver.roles![project] = ['resolve'];
  let actors = [author, reviewer, resolver, withdrawn];
  const ledger = new FixtureLedger(':memory:', clock);
  t.after(() => ledger.close());
  const witness = serviceRehearsal(org, ledger, clock);
  function store(state:State, acknowledge = false):Store {
    return {async mutate(id, _epoch, fn) {
      assert.equal(id, org);
      const draft = structuredClone(state);
      const result = fn(draft);
      if (acknowledge) witness.acknowledge(draft, actors);
      Object.assign(state, draft);
      return result;
    }};
  }
  const primary = fresh(org, ledger.epoch(org));
  const before = teamFixture({actors, ledger, clock, store:store(primary, true),
    beforeApply(){ if (interrupt) throw Error('POWER_LOSS'); }});
  const request = (s:State, a:Identity, input:Data) =>
    ({version:2, requestId:randomUUID(), ...versions(s, a), input});
  const call = (path:string, input:Data = {}, a = author) => before.execute(a, path, request(primary, a, input));
  const route = (op:string) => 'projects/' + project + '/' + op;
  const time = () => new Date(now).toISOString();
  const register = (projectId:string, shareLabel:string) => ({projectId, eventId:randomUUID(), eventVersion:1,
    type:'project.registered', sourceTime:time(), expectedRevision:'0', payload:{shareLabel, offline:true}});
  const one = register(project, 'Original private alias'), two = register(retired, 'Removed alias');
  const registration = await call('sync/push', {events:[one, two]});
  assert.deepEqual((registration.receipts as Data[]).map(r => r.status), ['accepted', 'accepted']);
  const oldPage = await call('sync/snapshot');
  assert.equal((oldPage.projects as Data[]).length, 2);
  const formerViewer = structuredClone(withdrawn);
  assert.equal(((await call('sync/snapshot', {}, formerViewer)).projects as Data[]).length, 1);

  async function approve() {
    const taskId = randomUUID(), proposalId = randomUUID(), bytes = Buffer.from('inert candidate');
    await call(route('runs/submit'), {taskId, workItemId:randomUUID(), targetId:'fixture-ledger',
      requiresTaskIds:[], inputDigest:bytesDigest(bytes)});
    const {attemptId, generation} = await call(route('runs/claim'));
    const input = {taskId, proposalId, attemptId, generation};
    await call(route('runs/chunk'), {...input, index:0, count:1, bytes:bytes.toString('base64'), digest:bytesDigest(bytes)});
    const proposal = await call(route('runs/publish'), {...input, artifactDigest:bytesDigest(bytes)});
    const review = await call(route('reviews/get'), {taskId, proposalId}, reviewer);
    assert.equal(review.bytes, bytes.toString('base64'));
    const decision = await call(route('reviews/decide'), {taskId, proposalId, expectedRevision:proposal.revision,
      manifestDigest:review.manifestDigest, decision:'approve', confirmed:true}, reviewer);
    return {taskId, proposalId, actionId:randomUUID(), manifestDigest:review.manifestDigest,
      approvalId:decision.approvalId, expectedRevision:decision.revision};
  }
  async function reserve(input:Data) {
    const {taskId, actionId, attemptId, generation, brokerInstanceId, revision} =
      await call(route('actions/reserve'), input);
    return {taskId, actionId, attemptId, generation, brokerInstanceId, expectedRevision:revision};
  }

  const approved = await approve();
  const copy = witness.snapshot(primary);
  now += 15_000;
  const rename = {projectId:project, eventId:randomUUID(), eventVersion:1, type:'project.labelUpdated',
    expectedRevision:'1', sourceTime:time(), payload:{shareLabel:'Unreplicated alias'}};
  const updated = await call('sync/push', {events:[rename]});
  assert.equal((updated.receipts as Data[])[0].status, 'accepted');
  now += 270_000;
  const first = await reserve(approved);
  const sent = await call(route('actions/begin'), first);
  await call(route('actions/receipt'), {...first, expectedRevision:sent.revision});
  const applied = primary.actions[approved.actionId].item;
  assert.equal(ledger.lookup(applied)?.outcome, 'applied');
  const delayed = await reserve(await approve());
  interrupt = true;
  await assert.rejects(call(route('actions/begin'), delayed), /POWER_LOSS/);
  const pending = primary.actions[String(delayed.actionId)].item;
  assert.equal(ledger.lookup(pending), undefined);
  assert.equal(ledger.version(pending.targetKey), '1');
  now += 15_000;
  assert.ok(now < pending.deadline);
  await call('projects/' + retired + '/archive', {eventId:randomUUID(), expectedRevision:'1', sourceTime:time()});
  const cancelled = register(randomUUID(), 'Never registered');
  const fence = {eventId:cancelled.eventId, projectId:cancelled.projectId};
  assert.equal((await call('sync/fenceRegistration', fence)).status, 'fenced');
  withdrawn.active = false;
  grant.active = false;
  witness.acknowledge(primary, actors);
  const oldRequest = request(primary, author, {});
  const started = performance.now();
  const history = witness.stop();
  const gap = structuredClone(history);
  gap.actions.pop();
  assert.throws(() => witness.recover(copy, gap), /INCOMPLETE_HISTORY/);
  const unknown = structuredClone(history);
  unknown.actors.find(a => a.deviceId === withdrawn.deviceId)!.active = true;
  assert.throws(() => witness.recover(copy, unknown), /INCOMPLETE_HISTORY/);
  const divergent = structuredClone(copy);
  divergent.state.projects[project].shareLabel = 'Wrong branch';
  assert.throws(() => witness.recover(divergent, history), /INVALID_SNAPSHOT/);
  const oldActors = structuredClone(actors);
  const result = witness.recover(copy, history);
  const s = result.state;
  actors = result.actors;
  const [owner, reader, operator] = actors;
  const after = teamFixture({actors, ledger, clock, store:store(s)});
  const freshCall = (path:string, input:Data = {}, a = owner) => after.execute(a, path, request(s, a, input));
  const page = await freshCall('sync/snapshot');
  const elapsed = performance.now() - started;
  assert.equal(result.snapshotAgeMs, 300_000);
  assert.equal(result.lostLabels, 1);
  assert.equal(result.oldestLostMs, 285_000);
  assert.ok(elapsed < 900_000);
  assert.notEqual(s.incarnation, primary.incarnation);
  assert.equal(s.incarnation, ledger.epoch(org));
  assert.throws(() => witness.recover(copy, history), /RECOVERY_REQUIRED/);
  assert.deepEqual((page.projects as Data[]).map(p => p.projectId), [project]);
  assert.doesNotMatch(JSON.stringify(page), /private alias|Removed alias|Unreplicated alias/);
  assert.equal(s.projects[retired].state, 'archived');
  await assert.rejects(call('sync/open'), /RECOVERY_REQUIRED/);
  await assert.rejects(freshCall('sync/open', {}, formerViewer), /UNAUTHENTICATED/);
  await assert.rejects(freshCall('sync/open', {}, author), /UNAUTHENTICATED/);
  await assert.rejects(after.execute(owner, 'sync/snapshot', oldRequest), /RESYNC_REQUIRED/);
  await assert.rejects(freshCall('sync/pull', {cursor:oldPage.cursor}), /RESYNC_REQUIRED/);
  assert.throws(() => authorizeSource(owner, now, grant), /ACCESS_DENIED/);
  assert.equal((await freshCall('sync/receipt', fence)).status, 'fenced');
  const rejected = await freshCall('sync/push', {events:[cancelled]});
  assert.equal((rejected.receipts as Data[])[0].status, 'conflict');
  await assert.rejects(freshCall(route('actions/reserve'), approved), /STALE_APPROVAL/);
  assert.equal(s.jobs[pending.taskId], undefined);
  const queue = await freshCall(route('runs/list'), {phase:'needs_reconciliation'}, operator);
  assert.equal((queue.jobs as Data[]).length, 2);
  for (const item of [applied, pending]) {
    assert.ok(s.holds[item.targetKey]);
    assert.throws(() => ledger.apply(item, item.brokerInstanceId), /DENIED_SEND/);
    const {actionId} = item;
    const current = await freshCall(route('actions/status'), {actionId}, operator);
    const proof = current.proof as Data;
    assert.equal(proof.outcome, item === applied ? 'applied' : 'not_applied');
    const resolution = {actionId, outcome:proof.outcome, evidenceIds:[proof.evidenceId],
      expectedRevision:current.revision, reason:'Independent synthetic ledger proof'};
    await assert.rejects(freshCall(route('actions/resolve'), resolution, reader), /ACCESS_DENIED/);
    await assert.rejects(freshCall(route('actions/resolve'), {...resolution, evidenceIds:[]}, operator), /EVIDENCE_REQUIRED/);
    await freshCall(route('actions/resolve'), resolution, operator);
    await assert.rejects(freshCall(route('actions/resolve'), resolution, operator), /REVISION_CONFLICT/);
  }
  assert.deepEqual(s.holds, {});
  const boot=(roster:Identity[],state=s)=>teamFixture({actors:roster,ledger,clock,store:store(state)});
  // A newly opened process must not acquire fresh authority from a shared
  // journal when either the old directory or a blank state is mounted.
  const oldService=boot(oldActors);
  await assert.rejects(oldService.execute(author,'sync/open',request(s,author,{})),/RECOVERY_REQUIRED/);
  await assert.rejects(oldService.expire(org),/RECOVERY_REQUIRED/);
  const absent=boot(actors,fresh(org,s.incarnation));
  await assert.rejects(absent.execute(owner,'sync/open',request(s,owner,{})),/RECOVERY_REQUIRED/);
  const altered=structuredClone(actors);
  altered[0].roles![project].push('resolve');
  await assert.rejects(boot(altered).expire(org),/RECOVERY_REQUIRED/);
  owner.grants=[{...grant,active:true}];
  await assert.rejects(freshCall('sync/open'),/RECOVERY_REQUIRED/);
  owner.grants=[{...grant,id:randomUUID(),active:true}];
  await freshCall('sync/open');
  const priorGrant=structuredClone(actors);
  owner.grants[0].active=false;
  await freshCall('sync/open');
  await assert.rejects(boot(priorGrant).expire(org),/RECOVERY_REQUIRED/);
  const prior=structuredClone(actors);
  await assert.rejects(boot(actors.filter(a=>a.deviceId!==reader.deviceId)).expire(org),/RECOVERY_REQUIRED/);
  const roster=actors.map(a=>fixtureIdentity(a===reader?{...a,active:false}:a,now));
  const reboot=boot(roster);
  await reboot.execute(owner,'sync/open',request(s,owner,{}));
  await assert.rejects(reboot.execute(roster[1],'sync/open',request(s,reader,{})),/UNAUTHENTICATED/);
  reader.active=false;
  await assert.rejects(freshCall('sync/open',{},reader),/UNAUTHENTICATED/);
  await freshCall('sync/open');
  await assert.rejects(boot(prior).expire(org),/RECOVERY_REQUIRED/);
  await boot(actors).expire(org);
  assert.equal(ledger.version(pending.targetKey), '1');
  t.diagnostic('In-memory recovery to fresh snapshot ' + elapsed.toFixed(2) + ' ms. ' +
    result.lostLabels + ' label update lost, age ' + result.oldestLostMs / 1000 + ' s. Two outcomes reconciled, one counter increment.');
});

test('cold restore rejects a pending transaction, stale pin, corrupt backup and replay, retaining withdrawal',t=>{
  const dir=mkdtempSync(join(tmpdir(),'rig-cold-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const paths={backupPath:join(dir,'backup','one.json'),witnessPath:join(dir,'authority','latest.json')};
  for(const name of ['backup','authority'])mkdirSync(join(dir,name),{mode:0o700});
  const now=Date.UTC(2026,11,20),clock=()=>now,org=randomUUID();
  const ledger=new FixtureLedger(join(dir,'journal.sqlite'),clock);
  t.after(()=>ledger.close());
  const state=fresh(org,ledger.epoch(org));
  const actor:Identity={orgId:org,principalId:randomUUID(),deviceId:randomUUID(),credentialVersion:'1',
    visibilityVersion:'1',policyVersion:'1',active:true,expiresAt:now+600000,roles:{}};
  const witness=serviceRehearsal(org,ledger,clock,paths);
  witness.beginMutation();
  witness.acknowledge(state,[actor]);
  witness.snapshot(state);
  const first=witness.currentWitnessDigest();
  const recover=(pin:string)=>recoverColdRehearsal(org,ledger,clock,paths,pin);
  witness.beginMutation();
  assert.throws(()=>witness.currentWitnessDigest());
  assert.throws(()=>recover(first));
  assert.throws(()=>recover(bytesDigest(readFileSync(paths.witnessPath))));
  witness.acknowledge(state,[{...actor,active:false}]);
  const last=witness.currentWitnessDigest();
  witness.stop();
  assert.throws(()=>recover(first));
  const bytes=readFileSync(paths.backupPath);
  writeFileSync(paths.backupPath,Buffer.concat([bytes,Buffer.from(' ')]));
  assert.throws(()=>recover(last));
  assert.equal(ledger.epoch(org),state.incarnation);
  writeFileSync(paths.backupPath,bytes);
  const result=recover(last);
  assert.equal(result.actors[0].active,false);
  assert.equal(result.actors[0].credentialVersion,'2');
  assert.notEqual(result.state.incarnation,state.incarnation);
  assert.throws(()=>recover(last));
});

test('a second recovery retains the rotated roster after restart and fails closed on loss of the independent authority',t=>{
  const dir=mkdtempSync(join(tmpdir(),'rig-restart-fence-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'journal.sqlite'),clock=()=>Date.UTC(2026,11,20);
  let journal=new FixtureLedger(path,clock);
  t.after(()=>journal.close());
  const org=randomUUID();
  const actor=():Identity=>({orgId:org,principalId:randomUUID(),deviceId:randomUUID(),credentialVersion:'1',
    visibilityVersion:'1',policyVersion:'1',active:true,expiresAt:clock()+600000,roles:{}});
  const old=[actor(),actor()];
  const restore=(state:State,actors:Identity[])=>{
    const rehearsal=serviceRehearsal(org,journal,clock);
    rehearsal.acknowledge(state,actors);
    const snapshot=rehearsal.snapshot(state);
    return rehearsal.recover(snapshot,rehearsal.stop());
  };
  const one=restore(fresh(org,journal.epoch(org)),old);
  const superseded=structuredClone(one.actors);
  const first=journal.bindOrganizations(one.actors);
  one.actors[1].active=false;
  assert.equal(first(org,one.state),one.state.incarnation);
  journal.close();
  journal=new FixtureLedger(path,clock);
  assert.throws(()=>journal.bindOrganizations(old)(org,one.state),/RECOVERY_REQUIRED/);
  assert.throws(()=>journal.bindOrganizations(superseded)(org,one.state),/RECOVERY_REQUIRED/);
  assert.equal(journal.bindOrganizations(one.actors)(org,one.state),one.state.incarnation);
  const next=restore(one.state,one.actors);
  assert.equal(next.actors[1].active,false);
  assert.equal(next.actors[0].credentialVersion,'3');
  assert.throws(()=>journal.bindOrganizations(one.actors)(org,next.state),/RECOVERY_REQUIRED/);
  const current=journal.bindOrganizations(next.actors);
  assert.equal(current(org,next.state),next.state.incarnation);
  const replica=new DatabaseSync(path);
  try{
    assert.equal(replica.prepare('DELETE FROM recovery_authority_v1 WHERE org=?').run(org).changes,1);
    assert.throws(()=>current(org,next.state),/RECOVERY_REQUIRED/);
    assert.throws(()=>journal.epoch(org),/RECOVERY_REQUIRED/);
  }finally{replica.close()}
});
