import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {authorizeSource, bytesDigest, type Data, type Identity} from '../server/team-access.ts';
import {FixtureLedger} from '../server/ledger.ts';
import {fresh, versions, type State, type Store} from '../server/team-state.ts';
import {teamFixture} from '../server/teams.ts';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {recoverColdRehearsal, serviceRehearsal} from '../server/team-recovery.ts';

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
