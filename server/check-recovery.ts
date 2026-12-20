// Disposable Compose control service only. This rolls back one new synthetic
// aggregate, not the PostgreSQL cluster. No listener, provider or host ledger.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import pg from 'pg';
import {FixtureLedger} from './ledger.ts';
import {bytesDigest, digest as stateDigest, type Data, type Identity} from './team-access.ts';
import {onboardForRecovery} from './check-recovery-board.ts';
import {serviceRehearsal} from './team-recovery.ts';
import {fresh, postgresStore, versions, type State, type Store} from './team-state.ts';
import {teamFixture} from './teams.ts';

const {PGHOST:host, PGUSER:user, PGDATABASE:database, PGPASSWORD:password} = process.env;
assert.ok(/^rig-verify-[a-f0-9]{20}$/.test(process.env.RIG_SERVICE_REHEARSAL ?? ''),
  'A dedicated rehearsal namespace is required');
assert.ok(host === 'db' && user === 'harness_fixture' && database === 'harness' && password,
  'Run only inside the disposable Compose control service');
const connect = () => new pg.Pool({host, user, database, password, port:5432, max:1,
  connectionTimeoutMillis:5000, statement_timeout:5000});
const org = randomUUID(), projectId = randomUUID(), actionId = randomUUID();
const dir = mkdtempSync(join(tmpdir(), 'rig-recovery-'));
const backup = join(mkdtempSync(join(dir,'backup-')), 'snapshot.json'), journal = join(dir, 'ledger.sqlite');
const recoveryFiles={backupPath:backup,witnessPath:join(mkdtempSync(join(dir,'witness-')),'latest.json')};
let now = Date.now();
const clock = () => now;

async function rehearse(ledger:FixtureLedger, primary:pg.Pool) {
  const epoch = ledger.epoch(org);
  const actor = ():Identity => ({orgId:org, principalId:randomUUID(), deviceId:randomUUID(),
    credentialVersion:'1', visibilityVersion:'1', policyVersion:'1', active:true, expiresAt:now+3600000});
  const owner = actor(), reviewer = actor(), resolver = actor();
  owner.canCreateProject = true;
  owner.roles = {[projectId]:['view','admin','prepare','dispatch']};
  reviewer.roles = {[projectId]:['view','review']};
  resolver.roles = {[projectId]:['resolve']};
  owner.grants = [{id:randomUUID(), revision:'1', projectId, active:true, upstream:true, source:'ledger',
    resource:'fixture-ledger', operation:'fixture.record', purpose:'synthetic-review',
    destination:'fixture-ledger', expiresAt:owner.expiresAt}];
  const actors = [owner, reviewer, resolver];
  const witness = serviceRehearsal(org, ledger, clock, recoveryFiles);
  const db = postgresStore(primary);
  let committing=Promise.resolve();
  const store:Store = {mutate(id, incarnation, write) {
    const outcome=committing.then(async()=>{
      assert.equal(id,org);
      witness.beginMutation();
      const committed=await db.mutate(id,incarnation,s=>{
        const value=write(s);
        return {value,state:structuredClone(s),roster:structuredClone(actors)};
      });
      witness.acknowledge(committed.state,committed.roster);
      return committed.value;
    });
    committing=outcome.then(()=>{},()=>{});
    return outcome;
  }};
  const read = async (pool:pg.Pool):Promise<State> => {
    const result = await pool.query('SELECT state FROM team_lab WHERE org_id=$1', [org]);
    assert.equal(result.rowCount, 1);
    return result.rows[0].state;
  };
  const before = teamFixture({actors, store, ledger, clock,
    beforeApply(){ throw Error('INTERRUPTED_BEFORE_APPLY'); }});
  const request = (s:State,a:Identity,input:Data) => ({requestId:randomUUID(),version:2,...versions(s,a),input});
  const call = async (path:string,input:Data={},a=owner) =>
    before.execute(a,path,request(await read(primary),a,input));
  const event = (shareLabel:string, revision:string) => ({eventId:randomUUID(),projectId,eventVersion:1,
    sourceTime:new Date(now).toISOString(),expectedRevision:revision,
    type:revision==='0'?'project.registered':'project.labelUpdated',
    payload:revision==='0'?{shareLabel,offline:true}:{shareLabel}});
  const route = (op:string) => 'projects/'+projectId+'/'+op;

  const initial = await call('sync/push',{events:[event('Before backup','0')]});
  assert.equal((initial.receipts as Data[])[0].status,'accepted');
  const boardTrial=await onboardForRecovery(projectId,actors,actor(),reviewer,now,call);
  const oldPage = await call('sync/snapshot');
  assert.equal(typeof oldPage.cursor,'string');
  const copy = witness.snapshot(await read(primary));
  const initialPin=witness.currentWitnessDigest();
  now += 15000;
  const update = await call('sync/push',{events:[event('After backup','1')]});
  assert.equal((update.receipts as Data[])[0].status,'accepted');
  await boardTrial.handoff(now);

  // The approved intent reaches the independent journal after the backup.
  // Interrupt before the counter changes, while its original lease is live.
  now += 270000;
  const taskId = randomUUID(), proposalId = randomUUID(), bytes = Buffer.from('inert recovery candidate');
  const digest = bytesDigest(bytes);
  await call(route('runs/submit'),{taskId,workItemId:randomUUID(),targetId:'fixture-ledger',
    requiresTaskIds:[],inputDigest:digest});
  const claim = await call(route('runs/claim'));
  const part = {taskId,proposalId,attemptId:claim.attemptId,generation:claim.generation};
  await call(route('runs/chunk'),{...part,index:0,count:1,bytes:bytes.toString('base64'),digest});
  const published = await call(route('runs/publish'),{...part,artifactDigest:digest});
  const review = await call(route('reviews/get'),{taskId,proposalId},reviewer);
  assert.equal(review.bytes,bytes.toString('base64'));
  const {manifestDigest} = review;
  const approved = await call(route('reviews/decide'),{taskId,proposalId,manifestDigest,
    expectedRevision:published.revision,decision:'approve',confirmed:true},reviewer);
  const reservation = await call(route('actions/reserve'),{taskId,proposalId,manifestDigest,
    approvalId:approved.approvalId,expectedRevision:approved.revision,actionId});
  const {attemptId,generation,brokerInstanceId,revision} = reservation;
  await assert.rejects(call(route('actions/begin'),{taskId,actionId,attemptId,generation,
    brokerInstanceId,expectedRevision:revision}),/INTERRUPTED_BEFORE_APPLY/);
  const prior = await read(primary);
  const pending = prior.actions[actionId].item;
  assert.equal(ledger.lookup(pending),undefined);
  assert.equal(ledger.head(org),copy.watermark+1);
  now += 15000;
  assert.ok(now < pending.deadline);
  const late = request(prior,owner,{events:[event('Late write','2')]});
  const pin=witness.currentWitnessDigest();
  assert.notEqual(pin,initialPin);
  witness.stop();
  const start = performance.now();
  await primary.end();
  const serving = connect();
  try {
    const replacement = postgresStore(serving);
    // Only the fixture DB connection, independent pin and comparison digests
    // cross the process boundary. Authority and board state come from disk.
    const recovery = spawnSync(process.execPath,['check-recovery-restore.ts'],{
      cwd:import.meta.dirname,encoding:'utf8',timeout:15000,maxBuffer:16*1024*1024,
      env:{PGHOST:host,PGUSER:user,PGDATABASE:database,PGPASSWORD:password,
        RIG_SERVICE_REHEARSAL:process.env.RIG_SERVICE_REHEARSAL},
      input:JSON.stringify({org,now,journal,recoveryFiles,pin,priorDigest:stateDigest(prior),backupDigest:stateDigest(copy)})});
    assert.equal(recovery.status,0,'A fresh service process could not establish recovery authority.');
    const result:ReturnType<typeof witness.recover>=JSON.parse(recovery.stdout);
    const {state,actors:rotated,snapshotAgeMs,lostLabels,oldestLostMs} = result;
    assert.equal(snapshotAgeMs,300000);
    assert.equal(lostLabels,1);
    assert.equal(oldestLostMs,285000);
    assert.notEqual(state.incarnation,epoch);
    assert.equal(state.incarnation,ledger.epoch(org));
    assert.deepEqual(await read(serving),state);
    const after = teamFixture({store:replacement,actors:rotated,ledger,clock});
    const freshCall = (path:string,input:Data={},a=rotated[0]) => after.execute(a,path,request(state,a,input));
    await boardTrial.checkRestored(freshCall,rotated[1]);
    await assert.rejects(freshCall('sync/open',{},owner),/UNAUTHENTICATED/);
    await assert.rejects(freshCall('sync/pull',{cursor:oldPage.cursor}),/RESYNC_REQUIRED/);
    await assert.rejects(after.execute(rotated[0],'sync/push',late),/RESYNC_REQUIRED/);
    const page = await freshCall('sync/snapshot');
    const recoveryMs = Math.ceil(performance.now()-start);
    assert.ok(recoveryMs < 900000);
    assert.deepEqual(page.projects,[{projectId,state:'active',revision:'2',offline:true,
      shareLabel:'Label awaiting confirmation'}]);
    assert.notEqual(page.cursor,oldPage.cursor);
    assert.throws(()=>ledger.apply(pending,pending.brokerInstanceId),/DENIED_SEND/);
    const status = await freshCall(route('actions/status'),{actionId},rotated[2]);
    const proof = status.proof as Data;
    assert.equal(status.state,'needs_reconciliation');
    assert.equal(proof.outcome,'not_applied');
    await freshCall(route('actions/resolve'),{actionId,expectedRevision:status.revision,
      evidenceIds:[proof.evidenceId],outcome:proof.outcome,reason:'Independent synthetic proof'},rotated[2]);
    return {incarnation:state.incarnation,pending,rotated,cursor:page.cursor,
      stats:{snapshotAgeMs,lostLabels,oldestLostMs,recoveryMs}};
  } finally { await serving.end(); }
}

async function main(){
  const primary = connect();
  let claimed = false, epoch = '', next = '';
  try {
    const ledger = new FixtureLedger(journal,clock);
    const restored = await (async()=>{
      try {
        epoch = ledger.epoch(org);
        // A collision fails here. Never adopt or clean up an existing row.
        await primary.query('INSERT INTO team_lab(org_id,state) VALUES($1,$2)',[org,fresh(org,epoch)]);
        claimed = true;
        return await rehearse(ledger,primary);
      } finally { next = ledger.epoch(org); ledger.close(); }
    })();
    const reopened = connect();
    const durable = new FixtureLedger(journal,clock);
    try {
      const {incarnation,pending,rotated,cursor,stats} = restored;
      assert.equal(durable.epoch(org),incarnation);
      assert.equal(durable.lookup(pending)?.outcome,'not_applied');
      assert.equal(durable.version(pending.targetKey),'0');
      const db = postgresStore(reopened);
      const state = await db.mutate(org,incarnation,s=>structuredClone(s));
      assert.equal(state.incarnation,incarnation);
      assert.equal(state.actions[actionId].state,'not_applied');
      assert.deepEqual(state.holds,{});
      assert.equal(state.projects[projectId].revision,'2');
      assert.doesNotMatch(JSON.stringify(state),/Before backup|After backup|Late write/);
      const resumed = teamFixture({store:db,actors:rotated,ledger:durable,clock});
      const delta = await resumed.execute(rotated[0],'sync/pull',{version:2,requestId:randomUUID(),
        ...versions(state,rotated[0]),input:{cursor}});
      assert.deepEqual(delta.events,[]);
      console.log(JSON.stringify({scope:'synthetic PostgreSQL aggregate',clock:'simulated loss, wall recovery',
        ...stats,coldReaderProcess:true,coldDatabaseRestore:true,lateWritesRejected:true,staleCursorRejected:true,
        organization:{photoRequired:false,individualAssignments:1,teamAssignments:1,onCallTransfers:1,
          removedMemberDenied:true,expiredSourceDenied:true,assignmentHistoryRetained:true},
        reopened:true,counterChanges:0}));
    } finally { durable.close(); await reopened.end(); }
  } finally {
    if(!primary.ended)await primary.end();
    if(claimed){
      const cleanup = connect();
      try{
        const removed = await cleanup.query(
          "DELETE FROM team_lab WHERE org_id=$1 AND state->>'incarnation' IN ($2,$3)",[org,epoch,next]);
        assert.equal(removed.rowCount,1);
      }finally{await cleanup.end();}
    }
  }
}
try { await main(); } finally { rmSync(dir,{recursive:true,force:true}); }
